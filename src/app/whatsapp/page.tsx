"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { TIMEZONE } from "@/lib/timezone";

interface Conversa {
  id: string;
  telefone: string;
  estado: string;
  canalRotulo?: string; // "Agenda" | "Consultório" | "Lead (teste)"
  janelaAbertaAte: string | null;
  pacienteNome: string | null;
  ultimaMensagemEm: string;
  ultimaMensagem: { texto: string; direcao: string } | null;
  // "Zerar conversa de teste" (§10.24): o servidor só devolve true para ADMIN
  // e número de WHATSAPP_LEAD_TESTE_NUMEROS.
  podeZerarTeste?: boolean;
  zeradoEm?: string | null;
}

interface PacienteBusca {
  id: string;
  nome: string;
  telefone: string | null;
}

// Remove acentos e normaliza pra minúsculas — mesmo critério de busca usado
// na lista de pacientes do painel (src/app/painel/page.tsx).
function normalizar(texto: string) {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

interface Mensagem {
  id: string;
  direcao: string;
  texto: string;
  tipo: string;
  respondidaPorIa: boolean;
  criadoEm: string;
}

const POLL_MS = 15000;

function formatarHora(iso: string) {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: TIMEZONE });
}

function formatarDataHora(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TIMEZONE,
  });
}

function estadoLabel(estado: string) {
  switch (estado) {
    case "aguardando_humano":
      return { texto: "Aguardando humano", classe: "bg-orange/10 text-orange" };
    case "fechada":
      return { texto: "Fechada", classe: "bg-muted/10 text-muted" };
    case "reagendamento":
      return { texto: "Reagendamento", classe: "bg-gold/10 text-gold" };
    default:
      return { texto: "Aberta", classe: "bg-green/10 text-green" };
  }
}

function janelaAberta(conversa: Conversa | undefined) {
  if (!conversa?.janelaAbertaAte) return false;
  return new Date(conversa.janelaAbertaAte).getTime() > Date.now();
}

export default function WhatsappInboxPage() {
  const router = useRouter();

  const [conversas, setConversas] = useState<Conversa[]>([]);
  const [carregandoConversas, setCarregandoConversas] = useState(true);
  const [conversaId, setConversaId] = useState<string | null>(null);

  const [mensagens, setMensagens] = useState<Mensagem[]>([]);
  const [carregandoMensagens, setCarregandoMensagens] = useState(false);

  const [texto, setTexto] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erroEnvio, setErroEnvio] = useState("");

  const [enviandoTemplate, setEnviandoTemplate] = useState(false);
  const [erroTemplate, setErroTemplate] = useState("");

  const [zerandoTeste, setZerandoTeste] = useState(false);
  const [erroZerar, setErroZerar] = useState("");

  const [modalNovaConversaAberto, setModalNovaConversaAberto] = useState(false);
  const [buscaPaciente, setBuscaPaciente] = useState("");
  const [pacientesBusca, setPacientesBusca] = useState<PacienteBusca[]>([]);
  const [carregandoPacientes, setCarregandoPacientes] = useState(false);
  const [criandoConversaId, setCriandoConversaId] = useState<string | null>(null);
  const [erroNovaConversa, setErroNovaConversa] = useState("");

  const chatFimRef = useRef<HTMLDivElement>(null);

  async function carregarConversas() {
    try {
      const res = await fetch("/api/whatsapp/conversas");
      if (res.ok) setConversas(await res.json());
    } finally {
      setCarregandoConversas(false);
    }
  }

  async function carregarMensagens(id: string) {
    setCarregandoMensagens(true);
    try {
      const res = await fetch(`/api/whatsapp/conversas/${id}/mensagens`);
      if (res.ok) setMensagens(await res.json());
    } finally {
      setCarregandoMensagens(false);
    }
  }

  useEffect(() => {
    // ?conversa=<id> (cartão do Funil, ARCHITECTURE.md §16): seleciona a
    // conversa depois da primeira carga da lista.
    carregarConversas().then(() => {
      const inicial = new URLSearchParams(window.location.search).get("conversa");
      if (inicial) selecionarConversa(inicial);
    });
    const intervalo = setInterval(carregarConversas, POLL_MS);
    return () => clearInterval(intervalo);
  }, []);

  useEffect(() => {
    if (!conversaId) return;
    carregarMensagens(conversaId);
    const intervalo = setInterval(() => carregarMensagens(conversaId), POLL_MS);
    return () => clearInterval(intervalo);
  }, [conversaId]);

  useEffect(() => {
    chatFimRef.current?.scrollIntoView({ block: "end" });
  }, [mensagens]);

  function selecionarConversa(id: string) {
    setConversaId(id);
    setErroEnvio("");
    setErroTemplate("");
    setErroZerar("");
  }

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    if (!conversaId || !texto.trim()) return;

    setEnviando(true);
    setErroEnvio("");
    try {
      const res = await fetch(`/api/whatsapp/conversas/${conversaId}/enviar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texto: texto.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErroEnvio(data?.erro ?? "Falha ao enviar mensagem.");
        return;
      }
      setTexto("");
      await Promise.all([carregarMensagens(conversaId), carregarConversas()]);
    } finally {
      setEnviando(false);
    }
  }

  async function enviarTemplateInicial() {
    if (!conversaId) return;
    setEnviandoTemplate(true);
    setErroTemplate("");
    try {
      const res = await fetch(`/api/whatsapp/conversas/${conversaId}/template`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErroTemplate(data?.erro ?? "Falha ao enviar template.");
        return;
      }
      await Promise.all([carregarMensagens(conversaId), carregarConversas()]);
    } finally {
      setEnviandoTemplate(false);
    }
  }

  async function zerarConversaTeste() {
    if (!conversaId) return;
    const ok = window.confirm(
      "Zerar esta conversa de TESTE?\n\nO histórico continua aqui, mas a IA passa a ignorar as mensagens anteriores: volta para \"aberta\", limpa o encaminhamento pendente e a regra \"equipe escreveu nas últimas 24h\" recomeça agora."
    );
    if (!ok) return;
    setZerandoTeste(true);
    setErroZerar("");
    try {
      const res = await fetch(`/api/whatsapp/conversas/${conversaId}/zerar-teste`, { method: "POST" });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErroZerar(data?.erro ?? "Falha ao zerar a conversa.");
        return;
      }
      await Promise.all([carregarMensagens(conversaId), carregarConversas()]);
    } finally {
      setZerandoTeste(false);
    }
  }

  async function handleSair() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  async function abrirModalNovaConversa() {
    setModalNovaConversaAberto(true);
    setBuscaPaciente("");
    setErroNovaConversa("");
    if (pacientesBusca.length === 0) {
      setCarregandoPacientes(true);
      try {
        const res = await fetch("/api/pacientes?filtro=ativos");
        if (res.ok) setPacientesBusca(await res.json());
      } finally {
        setCarregandoPacientes(false);
      }
    }
  }

  async function selecionarPacienteNovaConversa(pacienteId: string) {
    setCriandoConversaId(pacienteId);
    setErroNovaConversa("");
    try {
      const res = await fetch("/api/whatsapp/conversas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pacienteId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setErroNovaConversa(data?.erro ?? "Falha ao iniciar conversa.");
        return;
      }
      setModalNovaConversaAberto(false);
      await carregarConversas();
      selecionarConversa(data.id);
    } finally {
      setCriandoConversaId(null);
    }
  }

  const pacientesFiltrados = useMemo(() => {
    const termo = normalizar(buscaPaciente.trim());
    if (!termo) return pacientesBusca;
    return pacientesBusca.filter((p) => normalizar(p.nome).includes(termo));
  }, [pacientesBusca, buscaPaciente]);

  const conversaAtual = conversas.find((c) => c.id === conversaId);
  const podeEnviar = janelaAberta(conversaAtual);
  const semMensagens = !carregandoMensagens && mensagens.length === 0;
  // Posição do separador "conversa de teste zerada" (§10.24): antes da
  // primeira mensagem do reset em diante; sem nenhuma, no fim.
  const indiceAposZerar = (() => {
    if (!conversaAtual?.zeradoEm) return -1;
    const corte = new Date(conversaAtual.zeradoEm).getTime();
    const i = mensagens.findIndex((m) => new Date(m.criadoEm).getTime() >= corte);
    return i === -1 ? mensagens.length : i;
  })();

  return (
    <div className="flex h-screen flex-col bg-bg">
      <header className="shrink-0 border-b border-border bg-surface">
        <div className="mx-auto flex max-w-[1360px] items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <button onClick={() => router.push("/painel")} className="text-sm text-muted hover:text-fg">
              ← Painel
            </button>
            <h1 className="font-serif text-lg font-semibold text-fg">Atendimento WhatsApp</h1>
          </div>
          <button
            onClick={handleSair}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-fg hover:bg-bg"
          >
            Sair
          </button>
        </div>
      </header>

      <div className="mx-auto flex w-full min-h-0 max-w-[1360px] flex-1 gap-4 overflow-hidden px-6 py-6">
        {/* Lista de conversas */}
        <div className="flex w-80 shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-surface">
          <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
            <p className="text-sm font-semibold text-fg">Conversas</p>
            <button
              onClick={abrirModalNovaConversa}
              className="rounded-lg border border-gold px-2.5 py-1 text-xs font-medium text-gold hover:bg-gold/10"
            >
              + Nova conversa
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {carregandoConversas ? (
              <p className="px-4 py-6 text-center text-sm text-muted">Carregando...</p>
            ) : conversas.length === 0 ? (
              <p className="px-4 py-6 text-center text-sm text-muted">Nenhuma conversa ainda.</p>
            ) : (
              conversas.map((c) => {
                const estado = estadoLabel(c.estado);
                return (
                  <button
                    key={c.id}
                    onClick={() => selecionarConversa(c.id)}
                    className={`block w-full border-b border-border px-4 py-3 text-left hover:bg-bg ${
                      conversaId === c.id ? "bg-gold/10" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-fg">
                        {c.pacienteNome ?? c.telefone}
                      </span>
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${estado.classe}`}>
                        {estado.texto}
                      </span>
                    </div>
                    {c.canalRotulo && (
                      <span className="mt-1 inline-block rounded border border-border px-1.5 py-0.5 text-[10px] text-muted">
                        {c.canalRotulo}
                      </span>
                    )}
                    {c.ultimaMensagem && (
                      <p className="mt-1 truncate text-xs text-muted">
                        {c.ultimaMensagem.direcao === "saida" ? "Você: " : ""}
                        {c.ultimaMensagem.texto}
                      </p>
                    )}
                    <p className="mt-1 text-[10px] text-muted">{formatarDataHora(c.ultimaMensagemEm)}</p>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Chat da conversa selecionada */}
        <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-border bg-surface">
          {!conversaAtual ? (
            <div className="flex flex-1 items-center justify-center text-sm text-muted">
              Selecione uma conversa à esquerda.
            </div>
          ) : (
            <>
              <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
                <div>
                  <p className="text-sm font-semibold text-fg">
                    {conversaAtual.pacienteNome ?? conversaAtual.telefone}
                  </p>
                  <p className="text-xs text-muted">{conversaAtual.telefone}</p>
                </div>
                <div className="flex items-center gap-2">
                  {conversaAtual.podeZerarTeste && (
                    <button
                      onClick={zerarConversaTeste}
                      disabled={zerandoTeste}
                      title="Só para números de teste: a IA passa a ignorar as mensagens anteriores (nada é apagado)."
                      className="rounded border border-border px-2 py-1 text-xs font-medium text-fg hover:bg-bg disabled:opacity-50"
                    >
                      {zerandoTeste ? "Zerando..." : "Zerar conversa de teste"}
                    </button>
                  )}
                  <span
                    className={`rounded px-2 py-1 text-xs font-medium ${estadoLabel(conversaAtual.estado).classe}`}
                  >
                    {estadoLabel(conversaAtual.estado).texto}
                  </span>
                </div>
              </div>
              {erroZerar && <p className="border-b border-border px-4 py-2 text-xs text-red-600">{erroZerar}</p>}

              <div className="flex-1 space-y-2 overflow-y-auto px-4 py-4">
                {carregandoMensagens && mensagens.length === 0 ? (
                  <p className="text-center text-sm text-muted">Carregando...</p>
                ) : mensagens.length === 0 ? (
                  <p className="text-center text-sm text-muted">Nenhuma mensagem ainda.</p>
                ) : (
                  mensagens.map((m, i) => (
                    <div key={m.id}>
                    {indiceAposZerar === i && (
                      <p className="my-2 text-center text-[11px] text-muted">
                        — conversa de teste zerada em {formatarDataHora(conversaAtual.zeradoEm!)} —
                      </p>
                    )}
                    <div className={`flex ${m.direcao === "saida" ? "justify-end" : "justify-start"}`}>
                      <div
                        className={`max-w-[75%] rounded-lg px-3 py-2 text-sm ${
                          m.direcao === "saida" ? "bg-gold/10 text-fg" : "bg-bg text-fg"
                        }`}
                      >
                        <p className="whitespace-pre-wrap">{m.texto}</p>
                        <p className="mt-1 text-[10px] text-muted">
                          {formatarHora(m.criadoEm)}
                          {m.respondidaPorIa && " · IA"}
                        </p>
                      </div>
                    </div>
                    </div>
                  ))
                )}
                {conversaAtual.zeradoEm && indiceAposZerar === mensagens.length && mensagens.length > 0 && (
                  <p className="my-2 text-center text-[11px] text-muted">
                    — conversa de teste zerada em {formatarDataHora(conversaAtual.zeradoEm)} —
                  </p>
                )}
                <div ref={chatFimRef} />
              </div>

              <div className="shrink-0 border-t border-border px-4 py-3">
                {!podeEnviar && semMensagens ? (
                  <div className="mb-2 rounded-lg bg-orange/10 px-3 py-2 text-xs text-orange">
                    <p className="mb-2">
                      Janela de 24h fechada — pra iniciar contato é preciso enviar o template aprovado
                      "confirmacao_agenda" (usa a próxima sessão futura do paciente).
                    </p>
                    {erroTemplate && <p className="mb-2 text-red">{erroTemplate}</p>}
                    <button
                      onClick={enviarTemplateInicial}
                      disabled={enviandoTemplate}
                      className="rounded-lg bg-whatsapp px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {enviandoTemplate ? "Enviando..." : "Enviar template de confirmação"}
                    </button>
                  </div>
                ) : (
                  !podeEnviar && (
                    <p className="mb-2 rounded-lg bg-orange/10 px-3 py-2 text-xs text-orange">
                      Janela de 24h fechada — o paciente precisa mandar uma mensagem antes de você poder responder.
                    </p>
                  )
                )}
                {erroEnvio && (
                  <p className="mb-2 rounded-lg bg-red/10 px-3 py-2 text-xs text-red">{erroEnvio}</p>
                )}
                <form onSubmit={enviar} className="flex gap-2">
                  <input
                    type="text"
                    value={texto}
                    onChange={(e) => setTexto(e.target.value)}
                    disabled={!podeEnviar || enviando}
                    placeholder={podeEnviar ? "Escreva uma mensagem..." : "Janela fechada"}
                    className="flex-1 rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={!podeEnviar || enviando || !texto.trim()}
                    className="rounded-lg bg-whatsapp px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {enviando ? "..." : "Enviar"}
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      </div>

      {modalNovaConversaAberto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="flex max-h-[80vh] w-full max-w-md flex-col rounded-xl border border-border bg-surface">
            <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
              <p className="text-sm font-semibold text-fg">Nova conversa</p>
              <button
                onClick={() => setModalNovaConversaAberto(false)}
                className="text-sm text-muted hover:text-fg"
              >
                ✕
              </button>
            </div>
            <div className="shrink-0 border-b border-border px-4 py-3">
              <input
                type="text"
                autoFocus
                value={buscaPaciente}
                onChange={(e) => setBuscaPaciente(e.target.value)}
                placeholder="Buscar paciente por nome..."
                className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg placeholder:text-muted"
              />
              {erroNovaConversa && <p className="mt-2 text-xs text-red">{erroNovaConversa}</p>}
            </div>
            <div className="flex-1 overflow-y-auto">
              {carregandoPacientes ? (
                <p className="px-4 py-6 text-center text-sm text-muted">Carregando...</p>
              ) : pacientesFiltrados.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted">Nenhum paciente encontrado.</p>
              ) : (
                pacientesFiltrados.map((p) => (
                  <button
                    key={p.id}
                    onClick={() => selecionarPacienteNovaConversa(p.id)}
                    disabled={criandoConversaId === p.id}
                    className="flex w-full items-center justify-between border-b border-border px-4 py-3 text-left hover:bg-bg disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <div>
                      <p className="text-sm font-medium text-fg">{p.nome}</p>
                      {p.telefone && <p className="text-xs text-muted">{p.telefone}</p>}
                    </div>
                    {criandoConversaId === p.id && <span className="text-xs text-muted">...</span>}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
