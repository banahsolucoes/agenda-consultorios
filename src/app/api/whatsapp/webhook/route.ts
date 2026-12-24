import crypto from "node:crypto";
import { NextRequest, NextResponse, after } from "next/server";
import { prisma } from "@/lib/prisma";
import { responderMensagemWhatsapp } from "@/lib/ia/responderWhatsapp";
import { ehAlunoDoCurso } from "@/lib/curso/envio";
import { consultarHumanoRecente, responderMensagemLead } from "@/lib/ia/responderLead";
import { responderMensagemPaciente } from "@/lib/ia/responderPaciente";
import { processarComandoEquipe } from "@/lib/ia/comandoEquipe";
import { MODO_EQUIPE, ehNumeroEquipe, ehTextoComandoEquipe } from "@/lib/whatsapp/comandoEquipe";
import { decidirModoPaciente, iaPacienteHabilitada, somenteTestePaciente } from "@/lib/ia/pacienteRegras";
import {
  entradaDisparaResposta,
  estadoAposEcoHumano,
  iaLeadHabilitada,
  motivoBloqueioCanalLead,
  motivoParaNaoResponder,
  somenteTesteCanalLead,
} from "@/lib/ia/leadRegras";
import { normalizarTelefoneE164, telefoneMetaE164 } from "@/lib/whatsapp/telefone";
import { houveLembrete30minRecente } from "@/lib/whatsapp/lembrete30minEnvio";
import { ORIGEM_LEAD_PLANILHA } from "@/lib/whatsapp/leadsPlanilha";
import { processarStatusLeadsPlanilha } from "@/lib/whatsapp/leadsPlanilhaEnvio";
import { planejarRespostaConfirmacaoDia } from "@/lib/whatsapp/confirmacaoDiaEnvio";
import { ehNumeroAvisoEquipe, falhasDeAvisoEquipe } from "@/lib/whatsapp/avisoEquipe";
import { classificarEntradaWebhook, textoDaMensagem } from "@/lib/whatsapp/edicaoMensagem";
import {
  classificarCanal,
  decidirModo,
  ehNumeroTesteLead,
  parseNumerosTeste,
  type CanalWhatsAppResolvido,
  type ModoAtendimento,
} from "@/lib/whatsapp/canal";

// Janela de conversação do WhatsApp Business: 24h a partir da última
// mensagem do paciente, período em que a clínica pode responder livremente
// (fora dela, só template aprovado).
const JANELA_24H_MS = 24 * 60 * 60 * 1000;

// As IAs lead e paciente rodam em after(), na mesma função. Pior caso
// estimado (ARCHITECTURE.md §10.34): espera de 25s + vez na fila (até 90s
// esperando outra resposta da conversa) + IA até ~41s + até 7 envios do lead
// (6 balões + PDF), cada um com "digitando" (até 5s de timeout) + pausa (até
// 6s) + envio e gravação (~1,5s) ≈ 87s → ≈ 245s. No extremo das variáveis
// (espera 60s, digitando 8s) ≈ 294s. 300s é o máximo do Hobby com Fluid
// Compute (sem ele, o Hobby limita a 60s e o deploy recusa este valor).
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const modo = req.nextUrl.searchParams.get("hub.mode");
  const token = req.nextUrl.searchParams.get("hub.verify_token");
  const challenge = req.nextUrl.searchParams.get("hub.challenge");

  if (modo === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    return new NextResponse(challenge ?? "", { status: 200 });
  }
  return new NextResponse("forbidden", { status: 403 });
}

function assinaturaValida(corpoBruto: string, assinaturaHeader: string | null): boolean {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !assinaturaHeader) return false;

  const [, assinaturaRecebida] = assinaturaHeader.split("sha256=");
  if (!assinaturaRecebida) return false;

  const assinaturaEsperada = crypto.createHmac("sha256", secret).update(corpoBruto).digest("hex");

  const bufRecebido = Buffer.from(assinaturaRecebida, "hex");
  const bufEsperado = Buffer.from(assinaturaEsperada, "hex");
  if (bufRecebido.length !== bufEsperado.length) return false;

  return crypto.timingSafeEqual(bufRecebido, bufEsperado);
}

// Resolve a clínica dona do número que recebeu a mensagem. Hoje o produto
// atende uma única clínica de verdade em produção (Fono Pâmela Rachid,
// slug "pamela-rachid") e não há campo de mapeamento phone_number_id →
// Clinica no schema; quando existir mais de uma clínica conectada ao
// WhatsApp, trocar isso por um lookup real usando value.metadata.phone_number_id.
//
// Bug corrigido em 2026-07-24: a versão anterior usava findFirst() sem
// orderBy — sem ordem explícita, o Postgres/Prisma não garante qual linha
// volta primeiro, e na prática estava retornando "Clínica Teste" em vez de
// "Fono Pâmela Rachid" (confirmado: as duas ConversaWhatsapp criadas até
// aqui foram gravadas com o clinicaId errado, e por isso nunca apareciam no
// inbox — GET /api/whatsapp/conversas filtra por clinicaId do usuário
// logado, que é sempre "Fono Pâmela Rachid"). Filtrar pelo slug real é
// explícito e determinístico, em vez de depender de ordem incidental de
// linhas no banco.
async function resolverClinicaId(): Promise<string | null> {
  const clinica = await prisma.clinica.findFirst({
    where: { slug: "pamela-rachid" },
    select: { id: true },
  });
  return clinica?.id ?? null;
}

const extrairTextoMensagem = textoDaMensagem;

// Erro de chave única do Prisma (wamid já gravado por outra chamada).
function ehDuplicada(erro: unknown): boolean {
  return (erro as { code?: string } | null)?.code === "P2002";
}

// Paciente.telefone está salvo em formatos inconsistentes (com/sem DDI, com/
// sem máscara — mesmo achado da auditoria em enviarTemplate.ts), enquanto o
// telefone que a Meta manda (`value.messages[0].from`) é sempre dígitos com
// DDI. Comparar direto (`WHERE telefone = ...`) quase nunca batia. Normaliza
// os dois lados com normalizarTelefoneE164() e compara em memória — sem
// índice único em Paciente.telefone, não dá pra fazer isso via WHERE no
// banco sem mudar o dado na origem (cadastro), fora de escopo aqui. Volume
// por clínica é baixo, então buscar todos e comparar em memória é barato.
// O lado da Meta é lido como internacional (telefoneMetaE164): "14073081482"
// é EUA, não um número brasileiro sem DDI (§10.21).
async function buscarPacientePorTelefone(clinicaId: string, telefoneMeta: string): Promise<string | null> {
  const alvo = telefoneMetaE164(telefoneMeta);
  if (!alvo) return null;

  const pacientes = await prisma.paciente.findMany({
    where: { clinicaId, telefone: { not: null } },
    select: { id: true, telefone: true },
  });

  const match = pacientes.find((p) => normalizarTelefoneE164(p.telefone!) === alvo);
  return match?.id ?? null;
}

// Paciente com cadastro ATIVO para o modo paciente (§10.22). Mesmo casamento
// de buscarPacientePorTelefone, só entre pacientes ativos (cadastro duplicado
// cancelado não atrapalha).
async function buscarPacienteAtivoPorTelefone(clinicaId: string, telefoneMeta: string): Promise<string | null> {
  const alvo = telefoneMetaE164(telefoneMeta);
  if (!alvo) return null;
  const pacientes = await prisma.paciente.findMany({
    where: { clinicaId, telefone: { not: null }, statusGeral: "ATIVO" },
    select: { id: true, telefone: true },
  });
  return pacientes.find((p) => normalizarTelefoneE164(p.telefone!) === alvo)?.id ?? null;
}

// Resolve o canal pelo phone_number_id do payload (value.metadata), ver
// whatsapp/canal.ts. null = número desconhecido ou CanalWhatsApp inativo.
async function resolverCanal(phoneNumberId: string): Promise<CanalWhatsAppResolvido | null> {
  const envPhoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (envPhoneNumberId && phoneNumberId === envPhoneNumberId) return { tipo: "AGENDA" };
  const registro = await prisma.canalWhatsApp.findUnique({
    where: { phoneNumberId },
    select: { id: true, clinicaId: true, phoneNumberId: true, accessToken: true, ativo: true },
  });
  return classificarCanal(phoneNumberId, envPhoneNumberId, registro);
}

// Conversa é separada por modo e canal de origem (§10.13): o mesmo telefone
// tem uma conversa AGENDA no número da agenda e outra LEAD por canal.
// canalWhatsAppId null = número da agenda (envs).
interface ChaveConversa {
  modo: ModoAtendimento | typeof MODO_EQUIPE;
  canalWhatsAppId: string | null;
}

// Grava conversa (busca/cria por clinicaId+telefone+modo+canal, renova a
// janela de 24h) e as mensagens de entrada, pulando wamid duplicado. Devolve
// os textos das mensagens efetivamente gravadas agora. Comum aos dois modos.
async function gravarMensagensEntrada(clinicaId: string, telefone: string, mensagens: any[], chave: ChaveConversa) {
  let conversa = await prisma.conversaWhatsapp.findFirst({
    where: { clinicaId, telefone, modo: chave.modo, canalWhatsAppId: chave.canalWhatsAppId },
  });

  const agora = new Date();
  const janelaAbertaAte = new Date(agora.getTime() + JANELA_24H_MS);

  if (!conversa) {
    const pacienteId = await buscarPacientePorTelefone(clinicaId, telefone);

    conversa = await prisma.conversaWhatsapp.create({
      data: {
        clinicaId,
        telefone,
        pacienteId,
        janelaAbertaAte,
        ultimaMensagemEm: agora,
        modo: chave.modo,
        canalWhatsAppId: chave.canalWhatsAppId,
      },
    });
  } else {
    conversa = await prisma.conversaWhatsapp.update({
      where: { id: conversa.id },
      data: { janelaAbertaAte, ultimaMensagemEm: agora },
    });
  }

  const novas: {
    id: string;
    texto: string;
    wamid: string | null;
    tipo: string;
    payload: string | null; // payload do botão (confirmação do dia, §10.18)
    contextoId: string | null; // wamid da mensagem respondida
  }[] = [];
  for (const mensagem of mensagens) {
    const wamid: string | undefined = mensagem.id;

    // Edição (§10.33): nunca vira mensagem nova nem dispara resposta; no
    // máximo atualiza o texto gravado da original. A IA que ainda vai
    // responder (espera de 25s) já lê o texto novo.
    const entrada = classificarEntradaWebhook(mensagem);
    if (entrada.tipo !== "mensagem") {
      let atualizada = 0;
      if (entrada.tipo === "edicao" && entrada.wamidOriginal && entrada.textoNovo) {
        const r = await prisma.mensagemWhatsapp.updateMany({
          where: { wamid: entrada.wamidOriginal, conversaId: conversa.id, direcao: "entrada" },
          data: { texto: entrada.textoNovo },
        });
        atualizada = r.count;
      }
      console.log("[whatsapp webhook] edição de mensagem, sem nova resposta", {
        conversaId: conversa.id,
        tipo: entrada.tipo,
        textoAtualizado: atualizada > 0,
      });
      continue;
    }

    // Idempotência por wamid: reenvio da Meta (ou chamada em paralelo) da
    // mesma mensagem não grava de novo nem dispara outra resposta.
    if (wamid) {
      const jaExiste = await prisma.mensagemWhatsapp.findUnique({ where: { wamid } });
      if (jaExiste) {
        console.log("[whatsapp webhook] mensagem repetida (mesmo wamid), ignorada", { conversaId: conversa.id });
        continue;
      }
    }

    const texto = extrairTextoMensagem(mensagem);

    let criada;
    try {
      criada = await prisma.mensagemWhatsapp.create({
        data: {
          conversaId: conversa.id,
          direcao: "entrada",
          texto,
          tipo: mensagem.type ?? "desconhecido",
          wamid: wamid ?? null,
        },
      });
    } catch (erro) {
      // Duas chamadas com o mesmo wamid ao mesmo tempo: a segunda perde aqui.
      if (ehDuplicada(erro)) {
        console.log("[whatsapp webhook] mensagem repetida (mesmo wamid, em paralelo), ignorada", { conversaId: conversa.id });
        continue;
      }
      throw erro;
    }
    novas.push({
      id: criada.id,
      texto,
      wamid: wamid ?? null,
      tipo: mensagem.type ?? "desconhecido",
      payload: mensagem.button?.payload ?? mensagem.interactive?.button_reply?.id ?? null,
      contextoId: mensagem.context?.id ?? null,
    });
  }

  return { conversa, janelaAbertaAte, novas };
}

// Modo AGENDA: comportamento de sempre (grava + IA de confirmação/handoff).
async function processarMensagensEntrada(clinicaId: string, telefone: string, mensagens: any[]) {
  const { conversa, janelaAbertaAte, novas } = await gravarMensagensEntrada(clinicaId, telefone, mensagens, {
    modo: "AGENDA",
    canalWhatsAppId: null,
  });

  // Resposta automática por IA só faz sentido pra conversa já ligada a um
  // paciente cadastrado, e só enquanto nenhum humano assumiu a conversa
  // (estado "aguardando_humano" — setado pela própria IA ao detectar pedido
  // de reagendamento — trava qualquer resposta automática até alguém tratar).
  // Kill switch: WHATSAPP_IA_ATIVA="false" desliga a IA sem reverter código —
  // mensagem continua sendo gravada normalmente, só não gera resposta nem
  // custo de IA. Qualquer outro valor (ou ausente) mantém a IA ativa.
  const iaAtiva = process.env.WHATSAPP_IA_ATIVA !== "false";
  const podeResponderPorIa =
    iaAtiva && Boolean(conversa.pacienteId) && conversa.estado !== "aguardando_humano";
  const nomePaciente = podeResponderPorIa
    ? (await prisma.paciente.findUnique({ where: { id: conversa.pacienteId! }, select: { nome: true } }))?.nome
    : null;

  for (const { texto } of novas) {
    if (podeResponderPorIa && nomePaciente && texto.trim()) {
      const conversaId = conversa.id;
      const pacienteId = conversa.pacienteId!;
      after(() =>
        responderMensagemWhatsapp({
          conversaId,
          pacienteId,
          telefone,
          nomePaciente,
          textoRecebido: texto,
          janelaAbertaAte,
        })
      );
    }
  }
}

// Número da equipe (WHATSAPP_NUMEROS_EQUIPE) no canal do consultório (§10.23):
// conversa EQUIPE, nunca modo lead nem paciente. Só texto pode ser comando: a
// última mensagem de texto nova do lote vai para o interpretador. Áudio,
// imagem, figurinha, reação etc. ficam só gravados, sem resposta (a equipe
// também conversa normalmente por esse número).
async function processarMensagensEquipe(
  clinicaId: string,
  telefone: string,
  mensagens: any[],
  canal: Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>
) {
  const { conversa, novas } = await gravarMensagensEntrada(clinicaId, telefone, mensagens, {
    modo: MODO_EQUIPE,
    canalWhatsAppId: canal.canalId,
  });
  if (novas.length === 0) return;
  const ultima = [...novas].reverse().find((m) => ehTextoComandoEquipe(m));
  if (!ultima) {
    console.log("[comando equipe] mensagem sem texto, ignorada (sem resposta)", {
      conversaId: conversa.id,
      tipos: novas.map((m) => m.tipo),
    });
    return;
  }
  console.log("[comando equipe] mensagem recebida", { conversaId: conversa.id, novas: novas.length });
  after(() =>
    processarComandoEquipe({ clinicaId, conversaId: conversa.id, mensagemId: ultima.id, telefoneEquipe: telefone, canal })
  );
}

// Modo LEAD: grava no histórico e agenda a IA do lead (responderLead.ts) só
// para a última mensagem nova do lote; as anteriores entram no histórico.
// Nunca chama responderMensagemWhatsapp, então mensagem de número de teste
// nunca passa pela lógica de confirmação de sessão.
// Canal LEAD → conversa ligada ao CanalWhatsApp; número de teste no canal
// AGENDA → conversa LEAD com canalWhatsAppId null (separada da conversa AGENDA).
async function processarMensagensLead(
  clinicaId: string,
  telefone: string,
  mensagens: any[],
  canal: CanalWhatsAppResolvido,
  nomeContato: string | null
) {
  const { conversa, novas: gravadas } = await gravarMensagensEntrada(clinicaId, telefone, mensagens, {
    modo: "LEAD",
    canalWhatsAppId: canal.tipo === "LEAD" ? canal.canalId : null,
  });
  // Mensagem apagada (revoke) fica só gravada, sem resposta (§10.33).
  const novas = gravadas.filter((m) => entradaDisparaResposta({ direcao: "entrada", tipo: m.tipo }));
  const ultima = novas[novas.length - 1];
  if (!ultima) return;
  console.log("[lead] mensagem recebida", { conversaId: conversa.id, novas: novas.length });

  // Nome do perfil do WhatsApp para o cartão do Funil (§16). Melhor esforço:
  // falhar aqui não pode barrar a resposta.
  if (nomeContato && nomeContato !== conversa.contatoNome) {
    await prisma.conversaWhatsapp
      .update({ where: { id: conversa.id }, data: { contatoNome: nomeContato } })
      .catch((e) => console.error("[lead] falha ao gravar contatoNome", { conversaId: conversa.id, erro: String(e?.message ?? e) }));
  }

  // Confirmação do dia (§10.18): clique SIM/NÃO, resposta digitada a uma
  // confirmação pendente ou conversa em modo REAGENDAMENTO. Tratada fora da
  // IA do modo LEAD (não depende de WHATSAPP_IA_LEAD_ATIVA nem das travas
  // abaixo); a IA do lead não roda para estas mensagens.
  if (canal.tipo === "LEAD") {
    const tarefa = await planejarRespostaConfirmacaoDia({
      clinicaId,
      conversa: { id: conversa.id, estado: conversa.estado, telefone },
      canal,
      novas,
    });
    if (tarefa) {
      after(tarefa);
      return;
    }
  }

  // Modo PACIENTE (§10.22): paciente ativo no número do consultório, com a IA
  // paciente ligada. Vem antes das travas do lead: lá, paciente cadastrado
  // fica sem resposta e aguardando_humano (deixado pelos ecos do celular)
  // cala a IA. As travas do modo paciente (equipe nas últimas 24h,
  // encaminhamento pendente, rajada) rodam em responderMensagemPaciente.
  if (canal.tipo === "LEAD" && iaPacienteHabilitada(process.env)) {
    const pacienteId = await buscarPacienteAtivoPorTelefone(clinicaId, telefone);
    const modoPaciente = decidirModoPaciente({
      pacienteAtivo: pacienteId !== null,
      iaHabilitada: true,
      somenteTeste: somenteTestePaciente(process.env),
      ehNumeroTeste: ehNumeroTesteLead(telefone, parseNumerosTeste(process.env.WHATSAPP_LEAD_TESTE_NUMEROS)),
    });
    if (modoPaciente === "PACIENTE" && pacienteId) {
      console.log("[paciente] mensagem recebida", { conversaId: conversa.id });
      after(() =>
        responderMensagemPaciente({
          conversaId: conversa.id,
          mensagemId: ultima.id,
          wamidEntrada: ultima.wamid,
          telefone,
          pacienteId,
          canal,
        })
      );
      return;
    }
  }

  // Aluno pago do curso Voz Exponencial (§18): responde às mensagens do curso
  // pelo mesmo número. Não é lead: só grava, sem IA (a equipe responde pelo
  // inbox). Paciente ativo já foi tratado acima.
  if (await ehAlunoDoCurso(telefone)) {
    console.log("[curso] mensagem de aluno do curso gravada, sem IA de lead", { conversaId: conversa.id });
    return;
  }

  // Checagem antecipada (flag e estado) para não agendar à toa. A regra
  // completa, com a rajada, roda de novo dentro de responderMensagemLead.
  const motivo = motivoParaNaoResponder({
    iaHabilitada: iaLeadHabilitada(process.env),
    estadoConversa: conversa.estado,
    mensagemId: ultima.id,
    ultimaEntradaId: ultima.id,
  });
  if (motivo) {
    console.log("[lead] IA não agendada", { conversaId: conversa.id, motivo });
    return;
  }

  // Travas do canal do consultório (§10.15): paciente cadastrado, aviso de 30
  // min nas últimas 24h (§10.16), humano nas últimas 24h e
  // WHATSAPP_LEAD_CANAL_SOMENTE_TESTE. A mensagem já está
  // gravada; só não chama a IA e não notifica ninguém.
  if (canal.tipo === "LEAD") {
    const bloqueio = motivoBloqueioCanalLead({
      ehPacienteCadastrado: (await buscarPacientePorTelefone(clinicaId, telefone)) !== null,
      houveHumanoRecente: await consultarHumanoRecente(conversa.id),
      somenteTeste: somenteTesteCanalLead(process.env),
      ehNumeroTeste: ehNumeroTesteLead(telefone, parseNumerosTeste(process.env.WHATSAPP_LEAD_TESTE_NUMEROS)),
      houveLembrete30minRecente: await houveLembrete30minRecente(clinicaId, canal.canalId, telefone),
      // Recebeu o modelo da planilha (§10.17): a trava "somente teste" não vale.
      recebeuModeloPlanilha: conversa.leadOrigem === ORIGEM_LEAD_PLANILHA,
    });
    if (bloqueio) {
      console.log("[lead] IA não agendada", { conversaId: conversa.id, motivo: bloqueio });
      return;
    }
  }

  const conversaId = conversa.id;
  // Lead da planilha (§10.17): nome usado no modelo, palavra do CTA e origem.
  const daPlanilha = conversa.leadOrigem === ORIGEM_LEAD_PLANILHA;
  after(() =>
    responderMensagemLead({
      conversaId,
      mensagemId: ultima.id,
      wamidEntrada: ultima.wamid,
      telefone,
      nomeContato: (daPlanilha ? conversa.leadNome : null) ?? nomeContato,
      canal,
      palavraCta: daPlanilha ? conversa.leadCta : null,
      origem: daPlanilha ? ORIGEM_LEAD_PLANILHA : "pessoa_escreveu",
    })
  );
}

// Coexistência (§10.15): campo "smb_message_echoes" = mensagens que o humano
// mandou pelo app WhatsApp Business do celular. Cada eco vira saída humana
// (respondidaPorIa false) na conversa LEAD daquele canal e telefone (criada se
// não existir), com idempotência por wamid. Se a conversa estava aberta para a
// IA, passa a aguardando_humano. Não notifica ninguém.
async function processarEcosCoexistencia(canal: Extract<CanalWhatsAppResolvido, { tipo: "LEAD" }>, ecos: any[]) {
  const porTelefone = new Map<string, any[]>();
  for (const eco of ecos) {
    const telefone: string | undefined = eco?.to;
    if (!telefone) continue;
    porTelefone.set(telefone, [...(porTelefone.get(telefone) ?? []), eco]);
  }

  for (const [telefone, lista] of porTelefone) {
    const novos = [];
    for (const eco of lista) {
      if (eco.id && (await prisma.mensagemWhatsapp.findUnique({ where: { wamid: eco.id } }))) continue;
      novos.push(eco);
    }
    if (novos.length === 0) continue;

    // Eco para um número da equipe vai para a conversa EQUIPE (§10.23).
    const modoEco = ehNumeroEquipe(telefone) ? MODO_EQUIPE : "LEAD";
    const chave = { clinicaId: canal.clinicaId, telefone, modo: modoEco, canalWhatsAppId: canal.canalId };
    const agora = new Date();
    let conversa = await prisma.conversaWhatsapp.findFirst({ where: chave });
    if (!conversa) {
      conversa = await prisma.conversaWhatsapp.create({
        data: {
          ...chave,
          pacienteId: await buscarPacientePorTelefone(canal.clinicaId, telefone),
          janelaAbertaAte: null, // a janela de 24h só abre com mensagem do contato
          ultimaMensagemEm: agora,
        },
      });
    } else {
      await prisma.conversaWhatsapp.update({ where: { id: conversa.id }, data: { ultimaMensagemEm: agora } });
    }

    for (const eco of novos) {
      await prisma.mensagemWhatsapp.create({
        data: {
          conversaId: conversa.id,
          direcao: "saida",
          texto: extrairTextoMensagem(eco),
          tipo: eco.type ?? "desconhecido",
          respondidaPorIa: false,
          wamid: eco.id ?? null,
        },
      });
    }

    // Regra "equipe escreveu, a IA cala" (§10.15) não vale para a conversa
    // EQUIPE (§10.23): o comando/consulta seguinte é respondido normalmente.
    const novoEstado = modoEco === MODO_EQUIPE ? null : estadoAposEcoHumano(conversa.estado);
    if (novoEstado) {
      await prisma.conversaWhatsapp.updateMany({
        where: { id: conversa.id, estado: conversa.estado },
        data: { estado: novoEstado },
      });
    }
    console.log("[lead] eco do app gravado", { conversaId: conversa.id, ecos: novos.length, novoEstado });
  }
}

// Status "failed" do webhook → o que logar (sem conteúdo da mensagem).
function falhasDeEntrega(statuses: unknown[]) {
  return statuses.flatMap((bruto) => {
    const s = bruto as { id?: string; status?: string; recipient_id?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] };
    if (s?.status !== "failed") return [];
    const e = s.errors?.[0];
    return [{ wamid: s.id, destinatario: s.recipient_id, codigo: e?.code, titulo: e?.title, detalhe: e?.error_data?.details ?? e?.message }];
  });
}

// Campos tratados. Sem `field` no payload = "messages" (comportamento antigo).
// Qualquer outro campo (ex.: smb_app_state_sync, history da Coexistência) só é
// logado (sem conteúdo, que pode ter dados de contatos) e responde 200.
const CAMPOS_PROCESSADOS = new Set(["messages", "smb_message_echoes"]);

export async function POST(req: NextRequest) {
  const corpoBruto = await req.text();

  if (!assinaturaValida(corpoBruto, req.headers.get("x-hub-signature-256"))) {
    console.error("[whatsapp webhook] assinatura inválida");
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  try {
    const payload = JSON.parse(corpoBruto);
    const change = payload?.entry?.[0]?.changes?.[0];
    const campo: string = change?.field ?? "messages";
    const value = change?.value;

    // Roteamento por número: sem metadata → canal AGENDA (comportamento antigo).
    const phoneNumberId: string | undefined = value?.metadata?.phone_number_id;

    if (!CAMPOS_PROCESSADOS.has(campo)) {
      console.log("[whatsapp-webhook] campo não processado", { campo, phoneNumberId });
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    const canal: CanalWhatsAppResolvido | null = phoneNumberId
      ? await resolverCanal(phoneNumberId)
      : { tipo: "AGENDA" };
    if (!canal) {
      console.log("[whatsapp-webhook] canal desconhecido ou inativo", { phoneNumberId });
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (campo === "smb_message_echoes") {
      if (canal.tipo === "LEAD") {
        await processarEcosCoexistencia(canal, value?.message_echoes ?? []);
      } else {
        console.log("[whatsapp-webhook] eco fora de canal LEAD, ignorado", { phoneNumberId });
      }
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    if (value?.messages) {
      const clinicaId = canal.tipo === "LEAD" ? canal.clinicaId : await resolverClinicaId();
      if (!clinicaId) {
        console.error("[whatsapp webhook] nenhuma clínica encontrada para associar a conversa");
      } else {
        const telefone: string = value.messages[0]?.from ?? value.contacts?.[0]?.wa_id ?? "";
        if (telefone) {
          const modo = decidirModo(canal, telefone, parseNumerosTeste(process.env.WHATSAPP_LEAD_TESTE_NUMEROS));
          if (canal.tipo === "LEAD" && ehNumeroEquipe(telefone)) {
            // Comando da equipe (§10.23): nunca modo lead nem paciente.
            await processarMensagensEquipe(clinicaId, telefone, value.messages, canal);
          } else if (canal.tipo === "AGENDA" && (ehNumeroAvisoEquipe(telefone) || ehNumeroEquipe(telefone))) {
            // Número que recebe os avisos da equipe escrevendo para o número
            // da agenda (ex.: respondendo um aviso): só grava, o que renova a
            // janela de 24h dos avisos em texto livre. Nenhuma IA: a IA da
            // agenda poderia confirmar sessão de quem é paciente e a IA do lead
            // responderia como se fosse lead (o número pode estar também em
            // WHATSAPP_LEAD_TESTE_NUMEROS). No canal do consultório o número
            // segue o fluxo normal.
            await gravarMensagensEntrada(clinicaId, telefone, value.messages, { modo, canalWhatsAppId: null });
            console.log("[whatsapp webhook] mensagem do número de aviso da equipe gravada, sem IA", { modo });
          } else if (modo === "LEAD") {
            const nomeContato: string | null = value.contacts?.[0]?.profile?.name?.trim() || null;
            await processarMensagensLead(clinicaId, telefone, value.messages, canal, nomeContato);
          } else {
            await processarMensagensEntrada(clinicaId, telefone, value.messages);
          }
        }
      }
    }

    if (value?.statuses) {
      console.log("[whatsapp webhook] status de entrega recebido", JSON.stringify(value.statuses));
      // Qualquer envio não entregue: erro visível com código e título da Meta
      // (o envio em si voltou 200; a falha só chega aqui). §10.21.
      if (Array.isArray(value.statuses)) {
        for (const falha of falhasDeEntrega(value.statuses)) {
          console.error("[whatsapp webhook] FALHA NA ENTREGA", { canal: canal.tipo, ...falha });
        }
      }
      // Aviso à equipe não entregue (ex.: 131047, janela de 24h fechada):
      // erro visível no log, porque o envio em si voltou 200.
      if (canal.tipo === "AGENDA" && Array.isArray(value.statuses)) {
        for (const falha of falhasDeAvisoEquipe(value.statuses)) {
          console.error("[aviso equipe] FALHA NA ENTREGA do aviso à equipe (status da Meta)", falha);
        }
      }
      // Falha de entrega do modelo da planilha → coluna H (§10.17). Só no
      // canal do consultório, que é por onde o modelo sai.
      if (canal.tipo === "LEAD" && Array.isArray(value.statuses)) {
        const statuses: unknown[] = value.statuses;
        after(() => processarStatusLeadsPlanilha(statuses));
      }
    }
  } catch (erro) {
    console.error("[whatsapp webhook] falha ao processar payload", erro);
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}
