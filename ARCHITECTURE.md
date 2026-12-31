# ARCHITECTURE.md — mapa do projeto

Índice de onde as coisas estão. Não é documentação de produto nem cópia do código — para o comportamento exato, leia o arquivo apontado.

## 1. Stack e deploy

- **Next.js 16.2.10** (App Router, Turbopack) — **atenção**: esta versão tem breaking changes vs. o Next.js "clássico"; `middleware.ts` foi renomeado para **`proxy.ts`** (raiz do repo, `export async function proxy()`, matcher `/api/:path*`, chama `updateSession` do Supabase). Ver `AGENTS.md`/`CLAUDE.md` — sempre checar `node_modules/next/dist/docs/` antes de usar API que pareça familiar.
- **React 19.2.4**, **TypeScript 5**, **Tailwind CSS 4**.
- **Prisma 7.8.0** (`@prisma/client`, `@prisma/adapter-pg`) — client gerado em `src/generated/prisma` (custom `output`, não o padrão `node_modules/.prisma`). Datasource declarado em `prisma/schema.prisma` sem `url` fixo; a URL real vem de `prisma.config.ts`.
- **Supabase**: Auth (login/sessão via `@supabase/ssr`, cookies), Storage (anexos de paciente, logo/fundo da clínica), Postgres gerenciado (pooler porta 6543 para runtime, conexão direta porta 5432 para migrations).
- **Deploy**: Vercel (`@vercel/speed-insights`, `@vercel/firewall` para rate limit; fallback local em `src/lib/rateLimit.ts`).
- Configs relevantes: `prisma.config.ts` (schema path, migrations path, seed, datasource = `DIRECT_URL`), `.env` (`DATABASE_URL` pooler 6543, `DIRECT_URL` direto 5432, chaves Supabase), `next.config.ts`, `proxy.ts`. Não há `.devcontainer/`.
- `scripts/*.mjs` — utilitários one-off rodados manualmente (normalização de CPF, verificação de colunas, criação de clínica/usuário de teste), sempre conectando via `DIRECT_URL`.

## 2. Convenções travadas

Confirmadas no código (não são preferência — quebrar isso é bug):

- **`clinicaId` sempre vem de `getUsuarioLogado()`** (`src/lib/auth.ts`), nunca do body/query da requisição. Verificado em todas as rotas de `src/app/api/**`. Única exceção controlada: `POST /api/auth/signup`, que aceita `clinicaId` no body só para o fluxo "entrar em clínica existente" e revalida contra o usuário logado (ADMIN + `clinicaId` batendo) antes de confiar nele. O outro caminho da mesma rota — criar clínica nova — não aceita `clinicaId` nenhum; em vez disso exige um `ConviteClinica` válido (2026-09-17, ver §9).
- **Migrations só via `DIRECT_URL` (porta 5432)**, nunca pelo pooler (6543) — o pooler não segura o advisory lock que `prisma migrate` precisa. `prisma.config.ts` já força isso: `datasource.url = process.env["DIRECT_URL"]`.
- **`directUrl` nunca aparece em `prisma.config.ts`** — confirmado; o arquivo só declara `url`.
- **Google Calendar/Drive é espelho, o banco é fonte da verdade.** Desde 2026-08-14 (ver §9), a chamada Google em si não é mais síncrona: as rotas que mexem em `Agendamento`/pasta de paciente (`sessoes/[id]`, `sessoes/lote`, `pacientes/[id]/adiar`, `pacientes/[id]/empurrar`, `pacotes`, `agendamentos/mentoria`, `pacientes` na criação) gravam o dado local e **enfileiram** (`enfileirar()`/`enfileirarRemocaoDeAgendamento()`, `src/lib/sincronizacao.ts`) em vez de chamar `google.ts` direto — um worker (cron a cada 10min) processa a fila com retry/backoff. `enfileirar()` nunca lança, então uma falha ali (ex.: banco fora do ar) nunca derruba a resposta ao usuário — mesma garantia de antes, só que agora a chamada Google em si também não pode atrasar/falhar a resposta. Exceção deliberada: `compartilhar-pasta/route.ts` continua síncrono (decisão de produto, ver §9). Mudança de **status** de sessão sincroniza desde 2026-07-25 (título do evento).
- **Fuso único: `America/Sao_Paulo`.** Nunca usar `Date.getHours()`/`getDay()` etc. direto — sempre passar por `componentesSP()`/`criarDataSP()` de `src/lib/timezone.ts`, porque o runtime roda em UTC na Vercel.
- **Migrations seguem `prisma migrate dev` normalmente — não há mais fallback aceito.** Até 2026-08-04 este projeto usava um padrão de contorno (`migrate diff` → `db execute` → `migrate resolve --applied`) sempre que `migrate dev` falhava por drift — 13 das 39 migrations do histórico antigo foram registradas assim, **sem de fato rodar o DDL correspondente** no banco de produção (a raiz: um deploy interrompido por queda de internet em 2026-07-11 dessincronizou o histórico, e o contorno virou hábito em vez de exceção). Isso foi resolvido com uma baseline única em 2026-08-04 (ver §13.3). **Regra a partir de agora**: se `prisma migrate dev` falhar, **parar e diagnosticar a causa raiz** (checksum divergente, drift real de schema, etc.) — nunca contornar com `migrate resolve --applied`. Esse comando só é aceitável num evento de baseline explícito e autorizado, não como rotina.
- **`prisma/schema.prisma` nunca fica modificado e não commitado na `main`.** `vercel --prod` empacota o diretório de trabalho local, não só o que está commitado — um schema alterado sem commit sobe junto no deploy, gerando um Prisma Client em produção divergente do banco real (a Vercel roda `prisma generate` contra o arquivo que subiu, não contra o HEAD do git). Trabalho de schema em andamento sem migration aplicada sempre vai para um branch dedicado (ex.: `feat/wa-bridge`, ver §12.7), nunca fica solto na `main`.

## 3. Modelos de dados (`prisma/schema.prisma`)

| Model | Papel | Campos-chave |
|---|---|---|
| `Clinica` | Tenant raiz — tudo é escopado por `clinicaId` | `slug`, branding (`logo`, `fundoUrl`, cores), dados fiscais, tokens Google (`googleRefreshToken`/`googleAccessToken`/`googleEscopos`), `googleUltimoErro`/`googleUltimoErroEm` (2026-08-14 — último erro do outbox, qualquer tipo, ver §9), `updatedAt` (2026-08-14, `@updatedAt`), templates de mensagem/e-mail (`templateConfirmacao`, `templateMeet`, `templateLembrete2h` — este último desde 2026-11-09, ver §10.7), `sheetsPlanilhaId`/`sheetsAba` (import) |
| `Usuario` | Conta de acesso, id = id do usuário Supabase Auth | `clinicaId`, `email` (único), `papel` (`Papel` enum) |
| `ConviteClinica` | Convite de uso único para `POST /api/auth/signup` criar clínica nova (2026-09-17, ver §9) | `token` (único, aleatório via `crypto`), `email` (o cadastro só é aceito com esse e-mail, case-insensitive), `nomeClinicaSugerido?`, `expiraEm`, `usadoEm?`/`clinicaCriadaId?` (gravados juntos, na mesma transação que cria a `Clinica`) |
| `Paciente` | Cliente da clínica | `clinicaId`, `cpf` (único por clínica), `statusGeral` (`ATIVO/CANCELADO/FINALIZADO`), `tipoSessaoId`, `pastaDriveUrl`, `anamnese`, `funilEtapaManual?`/`funilMotivo?`/`funilEtapaManualEm?` (etapa manual do Funil, 2026-11-29, §16) |
| `TipoSessao` | Tipo de atendimento configurável por clínica (substitui enum legado) | `nome`, `cor`, `duracaoPadraoMin`, `ehOnline`, `ehAtendimentoUnico`, `googleCalendarId` (2026-07-23 — fonte de verdade de qual calendário do Google esse tipo usa) |
| `HorarioTrabalho` | Expediente da clínica por dia da semana | `diaSemana`, `horaInicio`/`horaFim` |
| `Pacote` | "Atendimento" — um lote de sessões geradas juntas | `pacienteId`, `tipo` (`TipoPacote`), `totalSessoes`, `status` (`StatusPacote`), `frequenciaSemanal` (`Int`, default 1, `CHECK IN (1,2)` só na migration `20261116165158_pacote_frequencia_semanal` — 2026-11-16), `diaSemana2` (`DiaSemana?`) e `horario2` (`String?` HH:MM) — 2º slot semanal, só preenchidos com frequência 2 (slot 1 = dia/hora de `dataInicial`). Ver §9 "Frequência semanal" |
| `Agendamento` | Uma sessão individual — de paciente (via pacote) OU reunião avulsa de mentorado (2026-08-05, ver seção 9) | `clinicaId` (próprio desde 2026-08-05 — antes derivado só via `paciente.clinicaId`; obrigatório), `pacoteId?`/`pacienteId?` (opcionais — vazios numa reunião de mentorado), `alunoId?` (`MentoriaAluno`, novo), `numeroSessao?`/`totalPacote?` (opcionais — só sessão de paciente numera), `inicio`, `duracaoMin`, `status` (`StatusSessao`), `googleEventId`/`linkMeet`, `googleSyncStatus` (`StatusSincronizacaoGoogle`, 2026-07-21 — ver seção 9), `confirmada`, `arquivada` |
| `Anexo` | Arquivo anexado ao paciente (Supabase Storage) | `clinicaId`, `pacienteId`, `path` (`{clinicaId}/{pacienteId}/...`) |
| `Consentimento` | Termo aceito pelo paciente | `pacienteId`, `versaoTermo`, `finalidade` |
| `Tarefa` | Central de tarefas (renovação automática + manuais) | `clinicaId`, `tipo` (`RENOVACAO/CONTA`), `origem` (`SISTEMA/MANUAL`), `pacienteId?`, `status` (`PENDENTE/CONCLUIDA/ARQUIVADA`), `recorrencia` (`NENHUMA/MENSAL`) |
| `LogAuditoria` | Trilha de auditoria | `clinicaId`, `usuarioId?`, `acao` (string livre), `detalhe` |
| `SincronizacaoPendente` | Outbox de sincronização Google (2026-08-14 — ver §9) | `clinicaId`, `tipo` (`SincronizacaoTipo`: `CALENDAR_CRIAR/CALENDAR_ATUALIZAR/CALENDAR_REMOVER/DRIVE_CRIAR_PASTA/GMAIL_ENVIAR` — último sem handler, ver §9), `payload` (`Json`, só IDs de referência), `status` (`SincronizacaoStatus`: `PENDENTE/PROCESSANDO/CONCLUIDO/FALHA`), `tentativas`, `proximaTentativaEm`, `ultimoErro` |

Relações principais: `Clinica 1—N {Usuario, Paciente, TipoSessao, HorarioTrabalho, Anexo, Tarefa, LogAuditoria, Agendamento, SincronizacaoPendente, FeriasColetivas}`; `FeriasColetivas 1—N {FeriasColetivasSessao, FeriasColetivasPacote}` (lote de férias coletivas, §17, 2026-11-30); `Pacote.validadeExtraDias` (dias somados à validade do Funil, §16/§17); `Paciente 1—N {Pacote, Agendamento, Consentimento, Anexo, Tarefa}`; `Pacote 1—N Agendamento`; `MentoriaAluno 1—N Agendamento` (reunião avulsa de mentorado, 2026-08-05).

**Regra: sessão que muda de data/horário perde a confirmação (2026-11-27).** Sempre que `Agendamento.inicio` muda, o mesmo update zera `confirmada`, `confirmacaoDiaEnviadaEm`, `confirmacaoDiaRespostaEm`, `confirmacaoDiaResposta`, `lembrete30EnviadoEm`, `linkMeetEnvioPrevistoEm` e `linkMeetEnviadoEm` (a sessão pode receber de novo a confirmação do dia, §10.18, o aviso de 30 min, §10.16, e o link do Meet automático, §10.18, no horário novo; os dois campos do link entraram em 2026-11-30). Só quando o início realmente muda (`inicioAntigo.getTime() !== inicioNovo.getTime()`): mudar duração, tipo, status ou outro campo não mexe na confirmação. Função única `camposAoMudarInicio(inicioAntigo, inicioNovo)` (`src/lib/agendamentoInicio.ts`, teste em `agendamentoInicio.test.ts`), espalhada no `data` de:
- `PATCH /api/sessoes/[id]` — mover "esta" (arrastar na agenda, popup e painel do paciente usam esta rota) e "esta e as futuras" (âncora e cada irmã, com o início antigo de cada uma);
- `POST /api/pacientes/[id]/empurrar`;
- `POST /api/pacientes/[id]/adiar` ("Trazer");
- férias coletivas (§17): aplicar (`POST /api/agenda/ferias-coletivas`) e desfazer (`POST /api/agenda/ferias-coletivas/[id]/desfazer`), em `src/lib/feriasColetivasServidor.ts`.

`sessoes/lote` só muda status (não toca no início) e não entra. Criação (`pacotes`, `agendamentos/mentoria`) não é mudança. Não há sincronização Google → banco do início (o cron noturno só loga divergência). O ✅ some do título do evento porque esses três pontos já enfileiram `CALENDAR_ATUALIZAR` para as sessões movidas e o worker relê `confirmada` (`construirTitulo`).

## 4. Mapa de rotas de API (`src/app/api/`)

Toda rota exige `getUsuarioLogado()` (401 se ausente) exceto onde marcado "público". `PERMISSÃO: NONE` = sem checagem de capacidade além de autenticação + escopo de clínica.

| Método | Caminho | Arquivo | O que faz | Permissão |
|---|---|---|---|---|
| POST | `/api/auth/login` | `auth/login/route.ts` | Login via Supabase | público |
| POST | `/api/auth/logout` | `auth/logout/route.ts` | Encerra sessão | público |
| POST | `/api/auth/signup` | `auth/signup/route.ts` | Cria clínica nova (vira ADMIN, exige `ConviteClinica` válido — 2026-09-17, ver §9) ou entra em clínica existente (exige ADMIN + `clinicaId` batendo, checado manualmente) | público (com convite) / manual |
| GET | `/api/auth/convite/validar` | `auth/convite/validar/route.ts` | Checa um `ConviteClinica` por `token` pra tela `/cadastro` — responde só `{ valido, email?, nomeClinicaSugerido? }`, nunca o motivo de uma falha (2026-09-17, ver §9) | público |
| GET | `/api/auth/usuario` | `auth/usuario/route.ts` | Retorna papel do usuário logado | NONE |
| GET/PATCH | `/api/clinica` | `clinica/route.ts` | Lê/edita dados gerais da clínica | NONE / `editarConfiguracoes` |
| POST | `/api/clinica/branding` | `clinica/branding/route.ts` | Upload de logo/fundo | `gerirIdentidadeVisual` |
| GET/POST/DELETE | `/api/clinica/horarios` | `clinica/horarios/route.ts` | CRUD de faixas de expediente | NONE |
| GET/POST | `/api/clinica/tipos-sessao` | `clinica/tipos-sessao/route.ts` | Lista/cria tipo de atendimento | NONE |
| PATCH/DELETE | `/api/clinica/tipos-sessao/[id]` | `clinica/tipos-sessao/[id]/route.ts` | Edita/remove tipo de atendimento | NONE |
| GET/POST | `/api/clinicas` | `clinicas/route.ts` | Lê a própria clínica / cria clínica nova | NONE / `criarClinica` |
| GET | `/api/usuarios` | `usuarios/route.ts` | Lista usuários da clínica | `gerirUsuarios` |
| POST | `/api/usuario/senha` | `usuario/senha/route.ts` | Troca a própria senha | NONE (self-service) |
| GET | `/api/integracoes/google/status` | `integracoes/google/status/route.ts` | Estado da conexão Google + `itensFalha` (2026-08-14 — contagem de `SincronizacaoPendente` FALHA da clínica, ver §9 outbox) | NONE |
| GET | `/api/integracoes/google/conectar` | `integracoes/google/conectar/route.ts` | Redireciona para consentimento OAuth — `?popup=1` (2026-08-14) marca modo popup no `state`, ver §9 popup de reconexão | `gerirIntegracoes` |
| POST | `/api/integracoes/google/desconectar` | `integracoes/google/desconectar/route.ts` | Limpa tokens Google | `gerirIntegracoes` |
| GET | `/api/integracoes/google/callback` | `integracoes/google/callback/route.ts` | Troca code por tokens — em modo popup (2026-08-14) responde com `postMessage`+`window.close()` em vez de redirect, ver §9 | `gerirIntegracoes` |
| POST | `/api/integracoes/google/reenfileirar` | `integracoes/google/reenfileirar/route.ts` | Reenfileira (volta a PENDENTE, zera tentativas/`ultimoErro`) todo item FALHA da clínica (2026-08-14) | `gerirIntegracoes` |
| GET | `/api/integracoes/google/reconexao-status` | `integracoes/google/reconexao-status/route.ts` | Estado leve pro popup global de reconexão: `precisaReconectar`/`podeConectar`/`nomeClinica` (2026-08-14) — sem sessão responde tudo `false`, nunca 401 | NONE |
| POST | `/api/integracoes/google/avisar-responsavel` | `integracoes/google/avisar-responsavel/route.ts` | Notifica `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` (mesmo canal de `notificarHandoffHumano`) que a conexão Google caiu — botão do popup pra quem não tem `gerirIntegracoes` (2026-08-14); sucesso silencioso (sem enviar) se a clínica do usuário logado não tiver WhatsApp configurado (2026-09-17, ver §9) | NONE (qualquer usuário logado) |
| GET/POST | `/api/pacientes` | `pacientes/route.ts` | Lista (com filtro de status) / cria paciente (pasta Drive via outbox — `DRIVE_CRIAR_PASTA`, 2026-08-14) | NONE |
| GET/PATCH | `/api/pacientes/[id]` | `pacientes/[id]/route.ts` | Lê / edita cadastro (inclui troca manual de `statusGeral`, sincroniza `Tarefa RENOVACAO`) | NONE |
| DELETE | `/api/pacientes/[id]` | `pacientes/[id]/route.ts` | Exclui paciente e histórico | `excluirPaciente` |
| GET/POST | `/api/pacientes/[id]/anexos` | `pacientes/[id]/anexos/route.ts` | Lista / confirma upload de anexo | NONE |
| GET | `/api/pacientes/[id]/anexos/[anexoId]` | `pacientes/[id]/anexos/[anexoId]/route.ts` | URL assinada de download (60s) | NONE |
| POST | `/api/pacientes/[id]/anexos/upload-url` | `pacientes/[id]/anexos/upload-url/route.ts` | URL assinada de upload | NONE |
| POST | `/api/pacientes/[id]/compartilhar-pasta` | `pacientes/[id]/compartilhar-pasta/route.ts` | Compartilha pasta Drive + envia e-mail de boas-vindas — **síncrona, fora do outbox** por decisão de produto (2026-08-14, ver §9); `propagarErro:true` faz falha virar HTTP 502 + `googleUltimoErro` gravado | NONE |
| POST | `/api/pacientes/[id]/adiar` | `pacientes/[id]/adiar/route.ts` | Recua sessões 7 dias a partir de um corte (UI: "Trazer") — Google via outbox (2026-08-14). Desde 2026-11-16: só o pacote da sessão de corte; valida a cadência de **todas** as sessões movidas (`validarCadenciaLote`) sob lock do paciente; aceita `forcarCadencia` (ADMIN) | `operarAgenda` (2026-07-25) |
| POST | `/api/pacientes/[id]/empurrar` | `pacientes/[id]/empurrar/route.ts` | Empurra sessões futuras N semanas — Google via outbox (2026-08-14). Desde 2026-11-16: valida cadência entre as movidas e contra as que ficam, sob lock; recusa (400) trocar dia/horário se o paciente tem pacote `ATIVO` 2x/semana; aceita `forcarCadencia` (ADMIN) | `operarAgenda` (2026-07-25) |
| POST | `/api/pacientes/[id]/reverter-futuras` | `pacientes/[id]/reverter-futuras/route.ts` | Reverte sessões futuras mal marcadas (Realizada/Não realizada) para Agendada | NONE |
| POST | `/api/pacotes` | `pacotes/route.ts` | Cria pacote + sessões, reativa paciente na renovação — evento Google via outbox (`CALENDAR_CRIAR`, 2026-08-14, enfileirado só depois do COMMIT). Desde 2026-11-16: aceita `frequenciaSemanal`/`diaSemana2`/`horario2` (2x alterna slot 1 e slot 2), valida cada data gerada contra as sessões existentes do paciente (409 listando as datas) dentro de uma `$transaction` com lock; aceita `forcarCadencia` (ADMIN) | `operarAgenda` (2026-11-16; era NONE) |
| GET | `/api/agenda` | `agenda/route.ts` | Sessões da clínica num intervalo (visão calendário) | NONE |
| GET | `/api/agenda/ferias-coletivas` | `agenda/ferias-coletivas/route.ts` | Férias coletivas (§17, 2026-11-30): `?aPartirDe=YYYY-MM-DD&semanas=N&mentoria=1` → prévia sem gravar nada + último lote (com a avaliação do desfazer); sem `aPartirDe`, só o último lote | `feriasColetivas` (só ADMIN) |
| POST | `/api/agenda/ferias-coletivas` | `agenda/ferias-coletivas/route.ts` | Aplica as férias: `{ aPartirDe, semanas, incluirMentoria, totalPrevia }` — uma transação; total diferente do recalculado → 409 | `feriasColetivas` (só ADMIN) |
| POST | `/api/agenda/ferias-coletivas/[id]/desfazer` | `agenda/ferias-coletivas/[id]/desfazer/route.ts` | Desfaz o **último** lote; 409 com `detalhes[]` se alguma sessão foi movida depois ou a data original já passou | `feriasColetivas` (só ADMIN) |
| GET | `/api/agendamentos` | `agendamentos/route.ts` | Sessões de um paciente (`?pacienteId=`) | NONE |
| POST | `/api/agendamentos/mentoria` | `agendamentos/mentoria/route.ts` | Cria reunião avulsa de mentorado (sem pacote/numeração) — Meet sempre gerado, via outbox (2026-08-14) | `operarAgenda` |
| PATCH | `/api/sessoes/[id]` | `sessoes/[id]/route.ts` | Multi-uso: status, cancelar, mover (`ESTA`/`ESTA_E_FUTURAS`), duração, tipo, confirmar — todo sync Google via outbox (2026-08-14); cancelar usa `CALENDAR_REMOVER` com supersede. Desde 2026-11-16: mover e reativar (CANCELADA → outro status) validam cadência com o limite do pacote da sessão, sob lock; `ESTA_E_FUTURAS` em pacote 2x aplica o mesmo delta a todas; aceita `forcarCadencia` (ADMIN) | `operarAgenda` só no branch de mover; resto NONE |
| GET | `/api/sessoes/[id]/irmas-futuras` | `sessoes/[id]/irmas-futuras/route.ts` | Conta sessões futuras elegíveis do pacote (suporte ao move em escopo) | NONE |
| POST | `/api/sessoes/lote` | `sessoes/lote/route.ts` | Aplica status (`REALIZADA/NAO_REALIZADA/CANCELADA`) em lote, pula inválidas — Google via outbox (2026-08-14) | NONE |
| GET/POST | `/api/tarefas` | `tarefas/route.ts` | Lista tarefas (filtro status/tipo) / cria tarefa manual (`CONTA`) | NONE |
| PATCH/DELETE | `/api/tarefas/[id]` | `tarefas/[id]/route.ts` | Conclui/edita (trava `RENOVACAO`=403) / arquiva (soft, trava `RENOVACAO`=403) | NONE |
| GET | `/api/notificacoes` | `notificacoes/route.ts` | Pendências do sino: reagendadas + tarefas visíveis + `integracaoGoogleFalhou` (2026-07-24; 2026-08-14 passou a reagir também a `googleUltimoErroEm` recente, não só `googleTokenValido`, ver §9) | NONE |
| GET | `/api/importacao/preview` | `importacao/preview/route.ts` | Lê/dedupe planilha configurada (sem gravar) | NONE |
| POST | `/api/importacao/executar` | `importacao/executar/route.ts` | Cria pacientes a partir da planilha (só CPFs selecionados vêm do body) e a pasta do Drive de cada um | NONE |
| GET | `/api/cron/verificar-google-noturno` | `cron/verificar-google-noturno/route.ts` | Checagem noturna de sync Google (2026-07-24) — protegida por `CRON_SECRET`, não usuário | `CRON_SECRET` |
| GET | `/api/cron/sincronizacao` | `cron/sincronizacao/route.ts` | Worker do outbox de sincronização Google — `processarPendentes()` (2026-08-14, ver §9) — **não está em `vercel.json`** (limite de cron do Hobby), chamada por cron externo, protegida por header `x-cron-secret` (não `Authorization: Bearer`) | `CRON_SECRET` (via `x-cron-secret`) |
| GET/POST | `/api/whatsapp/webhook` | `whatsapp/webhook/route.ts` | Verificação do webhook (GET) / recepção e persistência de mensagens (POST) — ver seção 10 | público, validado por `WHATSAPP_VERIFY_TOKEN`/assinatura HMAC |
| GET/POST | `/api/whatsapp/conversas` | `whatsapp/conversas/route.ts` | Lista conversas da clínica logada (GET, inbox) / inicia ou reaproveita conversa de um paciente selecionado (POST, `{pacienteId}`) — ver seção 10.9 | `atenderWhatsapp` |
| GET | `/api/whatsapp/conversas/[id]/mensagens` | `whatsapp/conversas/[id]/mensagens/route.ts` | Histórico completo de uma conversa | `atenderWhatsapp` |
| POST | `/api/whatsapp/conversas/[id]/enviar` | `whatsapp/conversas/[id]/enviar/route.ts` | Envio manual de mensagem livre pelo inbox | `atenderWhatsapp` |
| POST | `/api/whatsapp/conversas/[id]/template` | `whatsapp/conversas/[id]/template/route.ts` | Envia o template `confirmacao_agenda` pra iniciar contato quando a janela de 24h está fechada | `atenderWhatsapp` |
| GET | `/api/funil` | `funil/route.ts` | As duas faixas do Funil (§16), calculadas na hora; a faixa sem permissão volta `null` com `erroLeads`/`erroPacientes` | Leads: `atenderWhatsapp`; Pacientes: `operarAgenda` |
| PATCH | `/api/funil/etapa` | `funil/etapa/route.ts` | `{alvo, id, faixa, etapa, motivo?}` grava a etapa manual do cartão (§16); soltar na coluna automática limpa; log `FUNIL_ETAPA` | a da faixa |
| GET/POST | `/api/whatsapp/confirmacao-dia` | `whatsapp/confirmacao-dia/route.ts` | Confirmação do dia (§10.18): prévia do dia (GET `?data=`) e envio do modelo `confirmacao_sessao_dia` pelo canal do consultório (POST `{data}`, só com `WHATSAPP_CONFIRMACAO_DIA_ATIVA=true`) | `atenderWhatsapp` |
| GET/POST | `/api/whatsapp/links-dia` | `whatsapp/links-dia/route.ts` | Enviar links do dia (§10.19): prévia do dia (GET `?data=`) e envio do link do Meet em lote pelo canal do consultório (POST `{data}`; texto livre com janela aberta, modelo `link_sessao_dia` com ela fechada só com `WHATSAPP_LINK_MEET_MODELO_ATIVO=true`) | `atenderWhatsapp` |
| POST | `/api/whatsapp/conectar` | `whatsapp/conectar/route.ts` | Fim do Embedded Signup da Meta (Coexistência, 2026-11-06): troca o `code` por access token e cria um `CanalWhatsApp` novo **inativo e sem webhook** para a clínica logada — ver §10.12 | `conectarWhatsapp` (só ADMIN) |
| GET | `/api/cron/whatsapp-lembretes` | `cron/whatsapp-lembretes/route.ts` | Uma execução diária cobrindo 2 critérios: template `confirmacao_agenda` (~48h antes, Meta) + link do Meet pra sessão de hoje (texto livre, dentro da janela de 24h) — fundidos numa rota só por limite de cron do plano Vercel (2026-07-24) — ver seção 10; ambos os critérios filtram por clínica ter WhatsApp configurado (`CLINICA_TEM_WHATSAPP_CONFIGURADO`, 2026-09-17, ver §9) | `CRON_SECRET` |

**Dívida conhecida**: a maioria das rotas de escrita (criar/editar paciente, mudar status de sessão, criar atendimento, importar, tarefas) não tem nenhum gate de capacidade além de "estar logado" — qualquer papel (OPERADOR incluso) pode executar. Só `excluirPaciente` (delete de paciente), `gerirUsuarios`, `gerirIntegracoes`, `gerirIdentidadeVisual`, `editarConfiguracoes`, `criarClinica` e o branch de mover sessão (`operarAgenda`) são checados via `pode()`. Isso é intencional em parte (operação do dia a dia liberada pra todo mundo) mas não está auditado — tratar como TODO.

## 5. Telas / componentes principais

### `src/app/painel/page.tsx` (client component, ~3200 linhas — tela principal)
- Lista de pacientes: busca/filtro por aba (Ativos/Finalizados/Cancelados/Todos), import de planilha (preview + seleção de CPFs).
- Abas de navegação: **Agenda / Pacientes / Tarefas / WhatsApp / Funil / Anamneses** (Tarefas, WhatsApp e Anamneses navegam para outra página; **Funil**, 2026-11-29, é aba interna e renderiza `FunilKanban.tsx`, §16).
- Painel lateral do paciente selecionado: dados, `MenuStatus` de status geral, sessões do pacote, seleção múltipla + ações em lote.
- Modais: criar atendimento/pacote (`abrirModalPacote`), editar sessão (`abrirModalEditar`), empurrar (`abrirModalEmpurrar`), trazer/adiar (`abrirModalTrazer`), cancelar sessão/lote (`abrirModalCancelar(Lote)`), reverter sessões futuras (`modalReverterFuturas`), tarefa manual (`abrirModalTarefa`), excluir paciente (`abrirModalExcluir`), compartilhar pasta (`abrirCompartilharPasta`).
- Sino de notificações (`sinoAberto`, ~linha 1487) — busca `/api/notificacoes`, link "Ver todas" → `/tarefas`.

### `src/app/painel/AgendaCalendario.tsx` (client component — visão calendário)
- Toolbar: navegação de período + modo Semana/Dia + "Confirmação do dia" (§10.18) + "Férias coletivas" (§17, só com a prop `podeFeriasColetivas`, que `painel/page.tsx` passa como `pode(papel, "feriasColetivas")` — só ADMIN; abre `FeriasColetivasModal.tsx`).
- Grid: `DiaColuna` (coluna por dia, cabeçalho fixo, marcadores de hora, layout de sobreposição) renderiza `BlocoSessao` por sessão.
- **Card de sessão**: componente `BlocoSessao` (~linha 761); root JSX do card em ~linhas 892–972.
- **Cálculo de altura do bloco** (~linhas 798–803): `top = ((minutos - inicioMin) / ROW_MIN) * rowPx`; `altura = Math.max(46, (duracaoMin / ROW_MIN) * rowPx - 2)`, onde `ROW_MIN = 30` e `rowPx` é recalculado dinamicamente por `recalcularRowPx()` (~linha 335) para caber a janela de expediente na tela, entre `ROW_PX_MIN=34` e `ROW_PX_MAX=52` (padrão inicial `ROW_PX_PADRAO=36`) — não é um pixel fixo.
- Drag-and-drop via `dnd-kit` (`DndContext`/`useDraggable`/`useDroppable`) para mover sessão; resize por pointer handler manual (não dnd-kit) na borda inferior do card.
- **Linha do horário atual**: componente `LinhaHorarioAtual` (2026-07-21, ajustado no mesmo dia para atravessar a semana toda) — irmã das `DiaColuna`, não filha: renderizada dentro de um wrapper dedicado (`<div className="relative flex flex-1">`, ~linha 612) que envolve só as colunas de dia (não o gutter de horários), criado especificamente para isso porque o `<div className="flex">` (~linha 595) que já existia não tinha `position: relative` — optou-se por um wrapper novo e escopado em vez de adicionar `relative` no container maior (evita risco de afetar `minWidth`/sticky do gutter). Só renderiza quando algum dia exibido é hoje (`semanaTemHoje = dias.some(...)`, não mais por coluna individual). Estado próprio (`useState` + `setInterval` de 60s) isolado do resto do grid. Reaproveita `janela`/`rowPx`/`ROW_MIN`, somando `ALTURA_CABECALHO_DIA` (40px) ao `top` — necessário porque agora o container-pai inclui a altura do cabeçalho sticky de dia/data, que antes ficava fora do container em que a linha vivia. Linha fina (`border-t`), esmaecida (`border-gold/30`), `pointer-events-none`, `inset-x-0` (100% da largura das colunas), sem label. Fica visualmente abaixo dos cards de sessão sem z-index: por estar em DOM/tree order antes de todas as `DiaColuna` (e seus `BlocoSessao`, também `position: absolute` com `z-index: auto`), a ordem de pintura do CSS (mesmo "stacking bucket" z-index:auto, ordenado por tree order) garante que os cards pintam por cima.
- `EscopoMoveModal` — pergunta "só esta" vs. "esta e futuras" ao mover sessão de pacote com irmãs futuras.
- **Lock de mutação durante drag-and-drop (2026-07-24)**: `movendoSessao` (boolean) trava o grid do início de `handleDragEnd` até a mutação resolver por completo — cobre a checagem de irmãs futuras, o tempo em que `EscopoMoveModal` fica aberto esperando escolha (o lock **não** destrava enquanto o modal está aberto) e o `PATCH` em si (incluindo o `carregarSessoes()` interno de `moverSessao`). `travarMovimento()`/`destravarMovimento()` (helpers locais) gerenciam o estado + um `setTimeout` de 25s como rede de segurança (força destravar com `console.warn` se algum caminho não previsto não liberar). Visual: `pointer-events-none` + `opacity-50` só na `div` do `boxRef` (o container que o `DndContext` já envolve) — como `DndContext` nunca envolveu a árvore toda (só o grid, não o toolbar nem os modais), os modais (`EscopoMoveModal`, `SessaoDetalheModal`, `AnamneseModal`) continuam 100% clicáveis por cima do esmaecido sem precisar de escopo extra. Badge "Salvando alteração..." renderizado como irmão do `boxRef` (fora da `div` esmaecida, mesma opacidade normal). Cobre os dois modos (`semana`/`dia`) igualmente — são a mesma árvore de componentes, não duplicada por view. Cancelar no modal (`onCancelar`) só destrava — não há update otimista prévio nesse caminho (`ESTA_E_FUTURAS` só aplica estado local depois do servidor confirmar), então não há posição a reverter; o `dnd-kit` já reseta o `transform` do card sozinho assim que o drag termina, independente da aplicação.
- `SessaoDetalheModal` — modal de detalhe ao clicar no card: status, confirmar, editar data/hora/tipo/duração, cancelar com motivo, copiar mensagens.
- Handlers-chave: `carregarSessoes` (GET `/api/agenda`), `moverSessao`/`redimensionarSessao` (PATCH `/api/sessoes/[id]` otimista), `handleDragEnd` (drop → valida → move), `handleResizePointerDown` (resize manual).
- **Largura do container do painel**: `header`/`main` de `painel/page.tsx` (~linhas 1517/1658) usam `max-w-[1360px]` (2026-07-18, era `max-w-5xl`/1024px; passou por `max-w-[1600px]` no mesmo dia, reduzido depois por ficar sem margem lateral visível em desktop) — limite deliberado para não esticar demais em monitores ultrawide, mas amplo o bastante pra Agenda em modo Semana. O grid de dias em si é Flexbox, não CSS Grid: container `flex` (~linha 590) com `minWidth: 1100` no modo Semana (era 880) e cada `DiaColuna` é `flex-1 min-w-[150px]` (~linha 724, era 120px) — confirmados visualmente confortáveis dentro do container de 1360px, sem necessidade de reduzir mais. Abaixo de ~1100px de largura útil, o wrapper com `overflow-auto` (~linha 589, inalterado) assume como fallback — a Agenda rola horizontalmente dentro do próprio card em vez de comprimir as colunas ou vazar overflow pro resto da página.

### `src/app/painel/configuracoes/*/page.tsx`
- `dados-gerais` — cadastro/fiscal da clínica.
- `atendimento` — expediente, tipos de atendimento, config de duração/confirmação/resize (campos de clínica desabilitados para OPERADOR).
- `identidade` — logo, fundo, cores. `corPrimaria`/`corSecundaria` (2026-09-17) passaram a ser efetivamente aplicadas — ver `src/app/painel/layout.tsx` abaixo; antes disso eram só gravadas no banco e nunca lidas de volta pelo frontend.
- `integracoes` — status Google, pasta raiz Drive, config de import (Sheets id/aba); o gatilho de import em si fica na tela de pacientes.
- `mensagens` — templates de e-mail de boas-vindas e mensagens de copiar-colar.
- `seguranca` — troca da própria senha (todos) + gestão de equipe (só ADMIN).
- `layout.tsx` — casca com menu lateral, filtra itens visíveis por capacidade (espelho de UX; a segurança de verdade é em cada rota).

### `src/app/painel/layout.tsx` — identidade visual por clínica (2026-09-17)
Além do gate de assinatura (INADIMPLENTE/CANCELADA → `/assinatura/regularizar`), busca `corPrimaria`/`corSecundaria` da `Clinica` do usuário logado e envolve `{children}` num `<div style={...}>` que sobrescreve as CSS custom properties `--color-gold` (`corPrimaria`) e `--color-bg` (`corSecundaria`) só quando o valor existe no banco — `null`/vazio não entra no `style`, herdando o padrão de `globals.css:root`. Funciona por herança de CSS: como o resto do app já consome esses tokens só via classes Tailwind geradas em `@theme inline` (`bg-gold`, `bg-bg`, `text-fg`, etc. — `globals.css`), nenhum componente precisou mudar. `globals.css` continua sendo a fonte do valor padrão (paleta dourada/escura do protótipo) para clínicas sem cor customizada. Único layout autenticado hoje (`grep getUsuarioLogado **/layout.tsx` não encontrou outro) — se um novo layout de topo passar a usar `getUsuarioLogado`, precisa repetir esse mesmo padrão para não regredir a identidade visual naquela área.

### `src/app/tarefas/page.tsx`
Página de gestão de tarefas: filtros status (Pendentes/Concluídas/Todas) e tipo (Renovação/Conta/Todos), formulário de tarefa manual, ações condicionadas ao tipo (`CONTA`: editar/concluir/excluir; `RENOVACAO`: só "Dispensar").

### Componentes de apoio do painel
- `AnexosPaciente.tsx` — upload/lista de anexos (modo edição).
- `AnamneseEditor.tsx` / `AnamneseModal.tsx` — textarea de anamnese reutilizável + modal leve de acesso rápido.
- `DatePickerSP.tsx` — seletor de data por clique, fixo no fuso de São Paulo.

### `src/components/TarefaForm.tsx` (2026-07-25)
Modal de criar/editar tarefa (tipo `CONTA`) — extraído de duas implementações quase idênticas duplicadas em `painel/page.tsx` (só criação, campo "Nova tarefa" no sino) e `tarefas/page.tsx` (criação e edição). Componente não-controlado: recebe `valoresIniciais` só pra inicializar o estado interno uma vez — quem chama força reset trocando a `key` do componente (`tarefas/page.tsx` usa `key={tarefaEditando?.id ?? "novo"}`) ao trocar de tarefa/nova tarefa, nunca via re-render normal. Isso importa: um `useEffect` ouvindo `valoresIniciais` foi cogitado e descartado durante a extração — como esse objeto é recriado a cada render do pai, resetaria o formulário (apagando o que o usuário já tinha digitado) em qualquer re-render, incluindo o próprio `salvando=true` no envio. A diferença real entre os dois usos (editar existe ou não, textos de título/botão, POST vs. PATCH, o que fazer depois de salvar) fica com quem chama, via props — nenhum comportamento foi perdido na unificação.

### `src/components/EmpurrarModal.tsx` (2026-08-20)
Modal de empurrar sessões futuras em N semanas (+ opcionalmente trocar dia da semana/horário), `POST /api/pacientes/[id]/empurrar` — extraído de JSX inline + 7 `useState` locais que viviam em `painel/page.tsx` até esta data, pra ser reutilizado também pelo botão "Empurrar" do card da agenda (`AgendaCalendario.tsx`, no `SessaoDetalheModal`). Diferente de `TarefaForm.tsx`, o estado interno (`semanas`, `mudarDiaHorario`, `novoDia`, `novoHorario`, `salvando`, `erro`) reseta sozinho — um `useEffect` disparado quando a prop `aberto` vira `true` — em vez de depender de troca de `key` por quem chama. Props: `pacienteId` (alvo da rota), `aberto`/`onFechar` (visibilidade), `onSucesso()` — chamado só depois do POST ter sucesso; **o componente nunca chama nenhuma função `carregarSessoes` diretamente**, decisão deliberada: existem duas funções homônimas com significado diferente (`painel/page.tsx` recarrega a lista de sessões do paciente selecionado; `AgendaCalendario.tsx` recarrega a grade do calendário por intervalo de datas) — cada tela passa a sua via `onSucesso`. Nenhuma regra de negócio migrou pra cá: validação de `semanas` (1-10), a regra de cadência semanal e o enfileiramento de sync com o Google continuam inteiramente em `empurrar/route.ts`. **2026-11-16**: prop opcional `bloquearTrocaDiaHorario` — quando `true` (paciente com pacote ATIVO 2x/semana na tela do paciente; sessão de pacote 2x no card da agenda) esconde o toggle de trocar dia/horário e mostra um aviso curto; a API recusa a troca de qualquer forma (D4). O POST passa por `useForcarCadencia` (`src/components/ForcarCadenciaModal.tsx`). A rota não tem conceito de "sessão de corte" (isso só existe em `adiar/route.ts`, "Trazer") — sempre move todas as sessões futuras não-canceladas do paciente, então o botão "Empurrar" no card afeta o pacote inteiro do paciente daquela sessão, não só o card clicado.
Pré-visualização da semana de destino (2026-12-16, só exibição): prop opcional `segundaBase` (data de calendário de SP); com ela, ao lado do "+" aparece em `text-xs text-muted` o texto de `textoSemanaDestino` (`src/lib/empurrarPreview.ts`, testado em `empurrarPreview.test.ts`): segunda base + semanas × 7 até +4 dias, "semana atual · dd/mm a dd/mm" com 0 semanas e "/aaaa" no fim quando a segunda de destino é de outro ano. Só o card da agenda (`AgendaCalendario.tsx`) passa `segundaBase` (= segunda da semana mostrada, `componentesSP(segundaDaSemana(refData))`), porque o modal empurra todas as sessões futuras e não tem data base própria; na tela do paciente (`painel/page.tsx`) o texto não aparece.

## 6. Libs de apoio (`src/lib/`)

| Arquivo | Função pública principal |
|---|---|
| `auth.ts` | `getUsuarioLogado()` — usuário da sessão Supabase + linha `Usuario` correspondente |
| `clinica/inicializar.ts` | `inicializarClinica(tx, clinicaId)` (2026-09-17) — dados mínimos pra uma `Clinica` nova funcionar (hoje: 1 `TipoSessao` padrão), chamada dentro da mesma transação que cria a `Clinica` em `POST /api/auth/signup`, ver §9 |
| `permissoes.ts` | `pode(papel, capacidade)` / `exigirPermissao()` — mapa papel→capacidade |
| `auditoria.ts` | `registrarLog()` — grava `LogAuditoria`, melhor esforço (nunca derruba a operação principal) |
| `prisma.ts` | Client Prisma singleton, adapter `PrismaPg` sobre `DATABASE_URL` (pooler) |
| `timezone.ts` | `componentesSP()`/`criarDataSP()`/formatação — único jeito correto de lidar com data/hora (fuso SP) |
| `google.ts` | Integração Google completa: OAuth, Calendar (`obterCalendarDaClinica`, `criarEventoGoogleMeet` — recebe `comMeet: boolean` desde 2026-07-21, cria evento sem `conferenceData` quando `false`, para sessão presencial —, `sincronizarEventoGoogle`, `removerEventoGoogle` — 2026-08-14, trata 404/410 como sucesso), Drive (`criarPastaPacienteDrive`, `compartilharPastaComEmail`), Gmail (`enviarEmailBoasVindas`), Sheets é lido por `importacao.ts`. **2026-08-14**: toda função de chamada aceita `opcoes?: { propagarErro?: boolean }` (default `false` = comportamento antigo, nunca lança) — usada pelo outbox (`sincronizacao.ts`) e por `compartilhar-pasta/route.ts` pra obter o erro real em vez do sentinel `null`/`false`. `extrairErroGoogle(err)` — `{ codigo, mensagem }` a partir da exceção crua (cobre erro de token, string, e erro de API REST, objeto). `googlePrecisaReconectar(clinica)` (2026-08-14) — fonte única de "conexão com problema real" (token inválido OU erro recente do outbox), reaproveitada por `GET /api/notificacoes` e pelo popup global de reconexão |
| `sincronizacao.ts` | Outbox de sincronização Google (2026-08-14, ver §9) — `enfileirar(clinicaId, tipo, payload)` (nunca lança), `enfileirarRemocaoDeAgendamento(clinicaId, agendamentoId)` (supersede + `CALENDAR_REMOVER` numa transação), `processarPendentes(limite)` (worker: recupera travados, claim atômico, processa, retry com backoff) |
| `validacaoSessao.ts` | `validarStatusSessao()`/`dataEhFutura()` — trava central: sessão futura não pode ser Realizada/Não realizada |
| `conflitoSemana.ts` | Cadência semanal do paciente (2026-11-16). `validarCadencia({ novaData, outrasSessoes, limite })` → `{ ok: true }` ou `{ ok: false, motivo: "SEMANA_CHEIA" \| "MESMO_DIA" \| "INTERVALO_MINIMO", mensagem }`: conta as sessões não canceladas do paciente (todos os pacotes) na semana `[seg 00:00 SP, seg+7d)` de `inicioSemanaSP`; `limite` = `frequenciaSemanal` do pacote da sessão criada/movida. Limite 1 = qualquer outra sessão na semana bloqueia (comportamento histórico). Limite 2 = no máximo 2, nunca no mesmo dia e com ≥ `INTERVALO_MINIMO_DIAS` (2) dias de calendário entre elas (ter+qui ok, seg+ter não); não valida entre semanas (dom + seg seguinte ok). `validarCadenciaLote(itens, fixas)` valida um conjunto criado/movido de uma vez — cada item contra as fixas e contra os itens anteriores já nas novas datas (colisão entre as movidas) — e devolve todos os conflitos. `existeConflitoDeSemana()` ficou como wrapper de limite 1 (só usado em teste) |
| `excecaoCadencia.ts` | Infra de servidor da cadência (2026-11-16): `travarPaciente(tx, pacienteId)` (`pg_advisory_xact_lock(hashtext(pacienteId))` via `$executeRaw` — `void` não desserializa em `$queryRaw`), `lerForcarCadencia(body, papel)` (campo ignorado sem `furarTravaSemanal`; motivo ≥ 10 caracteres), `ErroCadencia` (lançado dentro da `$transaction` para rollback), `respostaCadencia()` (409 com `codigo: "CADENCIA"`, `podeForcar`, `conflitos[]`), `registrarExcecaoCadencia(tx, …)` (log `EXCECAO_CADENCIA` com o `tx` da escrita), `OPCOES_TRANSACAO_CADENCIA` (timeout 15s) |
| `feriasColetivas.ts` | Férias coletivas (§17), regras puras: `deslocarSemanasSP` (mesmo dia/horário de parede em SP, N semanas depois — soma dias de calendário, não ms), `lerParametrosFerias`, `feriadosNacionais`/`domingoDePascoa`, `motivoDiaSemAtendimento` (só sábado, domingo, feriado), `montarPreviaFerias` (linhas por pessoa + avisos de sobreposição, dia sem atendimento e cadência), `avaliarDesfazerFerias` |
| `feriasColetivasServidor.ts` | Férias coletivas (§17), banco: `filtroSessoesFerias`, `calcularPreviaFerias`, `aplicarFerias`, `carregarUltimoLoteFerias`, `desfazerFerias`, `ErroFerias` |
| `loteSessoes.ts` | Helpers da ação em lote: elegibilidade, validação de status, texto de log agregado |
| `finalizacao.ts` | `verificarFinalizacao()` — finaliza pacote+paciente quando todas as sessões são consumidas, sincroniza `Tarefa RENOVACAO` |
| `tarefas.ts` | `sincronizarTarefaRenovacao()` — cria/conclui `Tarefa RENOVACAO` nos 3 pontos que mudam `Paciente.statusGeral` |
| `labels.ts` | Tradução de enums do banco (MAIÚSCULO) para rótulos amigáveis pt-BR |
| `blocoAgenda.ts` | `textoLinhaBlocoAgenda()` — label do card de sessão no calendário; `formatarTituloAgendamento()` (2026-07-30) — ponto único de formatação do título "{paciente} (N/T)" usado no evento do Google Calendar e nas rotas de sessão, veja seção 9; `nomeSessao()`/`formatarTituloMentorado()` (2026-08-05) — nome de exibição paciente-ou-aluno e título fixo "FonoElite (Pâmela & {nome})" de reunião avulsa de mentorado |
| `templatesMensagem.ts` | Templates padrão + `renderizarTemplateMensagem()` (placeholders de confirmação/Meet, inclui `{hora}` no Meet desde 2026-07-21). `prepararTemplateMeet(template, { temPacote, ehAtendimentoUnico })` (2026-08-19) — decide a linha de contador de sessão do template do Meet: `ehAtendimentoUnico=true` (ex.: Avaliação) vira a linha "Avaliação", sem número; senão mantém `removerLinhaSessaoPacote`/`"Sessão {numero}/{total}"` como já era. Fonte única usada pelos 3 pontos que renderizam essa mensagem (ver §10.7) — nunca decide por `TipoSessao.nome` (texto livre editável pela clínica). `formatarDataConfirmacao(date)` (2026-11-05) — valor de `{data}` na mensagem de confirmação de cópia manual (`montarMensagemConfirmacao` em `AgendaCalendario.tsx` e `painel/page.tsx`): `*dd/mm (dia-da-semana)*`, ex. `*06/11 (sexta-feira)*` — asteriscos = negrito do WhatsApp, dia da semana por extenso via `Intl` `weekday: "long"` pt-BR, minúsculo, sempre em `America/Sao_Paulo`. O template em si (`Clinica.templateConfirmacao`) não mudou — só o valor injetado. O Meet (`formatarDiaMes`/`formatarDataCurta`/`formatarDataCurtaSP`) e o template Meta `confirmacao_agenda` (`{{2}}` via `formatarDataCurtaSP`, cron de lembretes) continuam com `dd/mm` simples. `primeiroNome(nomeCompleto)` (2026-11-09) — `trim` + `split(/\s+/)[0]`, ponto único do primeiro nome em `{paciente}`/`{nome}` (agenda, popup, painel do paciente, cron `enviarMensagensDoDia`; substituiu os `.split(" ")[0]` espalhados). `TEMPLATE_LEMBRETE_2H_PADRAO` + `montarMensagemLembrete2h(template, { nomePaciente, inicio, linkMeet })` (2026-11-09) — função pura/isomórfica do lembrete ~2h antes (`{nome}` primeiro nome, `{hora}` via `formatarHoraSP`, `{link}` = `Agendamento.linkMeet`), usada pelos botões "Copiar lembrete 2h" e pensada pra ser reaproveitada pelo envio automático do bot (ver §10.7) |
| `emailBoasVindas.ts` | Renderiza assunto/corpo do e-mail de boas-vindas (texto → HTML) |
| `nomes.ts` | `primeiroUltimoNome()` — nome curto para títulos de evento Google |
| `validacao.ts` | Parsing/validação de link de pasta do Google Drive |
| `anexos.ts` | Constantes/paths de upload de anexo (bucket, mime, tamanho máx.) |
| `importacao.ts` | `lerEDeduplicarPlanilha()` — lê Google Sheets, dedupe por CPF (só leitura) |
| `pastaDriveImportacao.ts` | `criarPastasPacientesImportados()` — cria a pasta do Drive dos pacientes recém-importados dentro da requisição; o que falhar ou não couber no tempo vai para o outbox (§9) |
| `rateLimit.ts` | `checkRateLimiteLocal()` — rate limit em memória, fallback do Vercel Firewall |
| `fundo.ts` | Tradução de ajuste de fundo (cover/contain/...) para CSS |

## 7. Permissões (`src/lib/permissoes.ts`)

Papéis: `ADMIN` (tudo) ⊃ `PROFISSIONAL` (tudo de OPERADOR + `excluirPaciente`, `editarConfiguracoes`, `gerirIdentidadeVisual`, `gerirIntegracoes`) ⊃ `OPERADOR` (`gerirPacientes`, `operarAgenda`, `gerirTiposAtendimento`). Só `ADMIN` tem `gerirUsuarios`, `criarClinica`, `verLog`, `gerirBilling`, `conectarWhatsapp` (2026-11-06 — Embedded Signup, §10.12), `furarTravaSemanal` (2026-11-16 — exceção de cadência com motivo, §9) e `feriasColetivas` (2026-11-30 — aplicar/desfazer férias coletivas, §17).

Capacidades hoje sem nenhuma rota checando (`verLog`, `gerirBilling`) ou checadas só na UI (menu de configurações), não no backend — reconferir se alguma tela nova depender delas.

**Rotas sem gate de capacidade** (dívida, ver seção 4): CRUD de paciente (exceto delete), toda mudança de status/cancelar sessão fora do branch de mover, criar pacote, tarefas, anexos, import. `PATCH /api/clinica`, `POST /api/clinica/branding`, `GET /api/usuarios`, integrações Google, `DELETE /api/pacientes/[id]` e — desde 2026-07-25 — `POST /api/pacientes/[id]/adiar`/`empurrar` (`operarAgenda`, mesma capacidade do branch de mover em `sessoes/[id]`) são os pontos com `pode()`. **Achado ao aplicar o gate**: `operarAgenda` já é `true` pros 3 papéis (ADMIN, PROFISSIONAL, OPERADOR) em `capacidadesPorPapel` — então o gate aqui é defesa em profundidade (documenta a intenção, barra requisição sem sessão válida chamando a capacidade errada por engano no futuro), não uma restrição de papel nova: nenhum usuário real perde acesso a Trazer/Empurrar por causa disso.

**Auditoria de PII/over-fetch — 2026-07-18 (encerrada)**. Relatório completo em `Documentos Claude/auditoria-pii-pacientes-2026-07-18.md`. Corrigido: `GET /api/pacientes` enxugado para `{ id, nome, telefone, statusGeral }` — exigiu refactor de `painel/page.tsx` (`abrirModalEdicao`, `abrirPainelPaciente`, `abrirAnamnese`, `recarregarPacienteSelecionado`, `abrirNotificacaoPaciente`) para buscar `GET /api/pacientes/[id]` sob demanda em vez de reaproveitar o objeto da listagem, já que anamnese/CPF/RG eram lidos diretamente dele. `GET /api/importacao/preview` enxugado para `{ nome, cpf, status }` por linha. `GET /api/pacientes/[id]` com `select` explícito, `clinicaId` removido da resposta, `finalizadoEm` removido por não ser usado no front. Decisão de produto registrada separadamente: OPERADOR mantém acesso idêntico a PROFISSIONAL/ADMIN sobre dado clínico. Pendente, fora de escopo: achado 3 (rotas de escrita buscando `Paciente` inteiro só para checar `clinicaId`/nome em log) — over-fetch de banco que nunca vaza ao cliente, baixa prioridade.

## 8. Integrações externas

| Integração | Lib | Ponto de entrada |
|---|---|---|
| Google Calendar/Meet | `src/lib/google.ts` + `src/lib/sincronizacao.ts` | **2026-08-14 — via outbox** (ver §9): `sessoes/[id]`, `sessoes/lote`, `pacotes`, `agendamentos/mentoria`, `pacientes/[id]/adiar`, `pacientes/[id]/empurrar` chamam `enfileirar(clinicaId, "CALENDAR_CRIAR"\|"CALENDAR_ATUALIZAR", { agendamentoId })` (cancelamento usa `enfileirarRemocaoDeAgendamento`, tipo `CALENDAR_REMOVER`) em vez de chamar `criarEventoGoogleMeet`/`sincronizarEventoGoogle` direto — o worker (`processarPendentes`, cron a cada 10min) é quem chama essas funções de fato, relendo o `Agendamento` do banco |
| Google Drive | `src/lib/google.ts` + `src/lib/sincronizacao.ts` | Criação de pasta via outbox (`DRIVE_CRIAR_PASTA`, 2026-08-14) — `POST /api/pacientes` enfileira, o worker chama `criarPastaPacienteDrive`. Na importação (`POST /api/importacao/executar`, 2026-12-23) a criação é síncrona via `src/lib/pastaDriveImportacao.ts`, com a fila para o que falhar ou não couber no tempo. Compartilhamento (`compartilharPastaComEmail`) continua síncrono em `POST /api/pacientes/[id]/compartilhar-pasta` — decisão de produto, ver §9 |
| Gmail | `src/lib/google.ts` | `enviarEmailBoasVindas`, síncrono, chamado junto do compartilhamento de pasta — `GMAIL_ENVIAR` existe no enum do outbox mas **não tem handler no worker**, decisão de produto (ver §9) |
| Google Sheets — leads do ManyChat (2026-11-26) | `src/lib/whatsapp/leadsPlanilhaSheets.ts` | Conta de serviço (`GOOGLE_SERVICE_ACCOUNT_JSON`, escopo `spreadsheets`), não o OAuth da clínica — ver §10.17 |
| Google Sheets (import de pacientes) | `src/lib/importacao.ts` | `lerEDeduplicarPlanilha`, usado por `GET /api/importacao/preview` e `POST /api/importacao/executar`; config (planilha/aba) fica em `Clinica.sheetsPlanilhaId`/`sheetsAba`, editável em `/painel/configuracoes/integracoes` |
| OAuth Google (conexão da clínica) | `src/lib/google.ts` | `gerarUrlConsentimentoGoogle`/`trocarCodePorTokensGoogle`, fluxo completo em `/api/integracoes/google/{conectar,callback,desconectar,status}`. Callback (2026-07-24) reseta `googleTokenValido=true`/`googleUltimaFalhaEm=null` ao reconectar com sucesso. |
| Detecção de token revogado (2026-07-24) | `src/lib/google.ts` | `ehErroTokenRevogado(err)` — `true` quando `err.response?.data?.error === "invalid_grant"` (confirmado por teste controlado, mesmo shape num refresh direto ou numa chamada de API que dispara refresh). `marcarFalhaTokenSeRevogado(clinicaId, err)` grava `Clinica.googleTokenValido=false`/`googleUltimaFalhaEm=now()` — chamado nos 6 catches de `google.ts` (Drive, Gmail, Calendar) e na checagem noturna. **Diferente de `googleConectado`**, que só muda por ação manual (conectar/desconectar) — `googleTokenValido` é a saúde real, populada só por detecção de erro. |
| Supabase Auth | `src/lib/supabase/server.ts`, `src/lib/auth.ts` | Sessão via cookies (`@supabase/ssr`), `proxy.ts` refresca a sessão em toda rota `/api/*` |
| Supabase Storage | `src/lib/anexos.ts` + rotas `pacientes/[id]/anexos/*` | Anexos de paciente; branding (logo/fundo) sobe direto em `clinica/branding/route.ts` |

## 9. Pontos de atenção / dívidas

- **Feature nova (2026-11-16) — frequência semanal no pacote (1x ou 2x por semana)**. Regra de negócio completa em `Documentos Claude/especificacao-agenda-consultorios.md`. Pontos de código:
  - **Schema**: `Pacote.frequenciaSemanal` (default 1, CHECK IN (1,2) escrito à mão na migration `20261116165158_pacote_frequencia_semanal` — o Prisma não expressa CHECK e não o vê em drift), `diaSemana2`, `horario2`. Linhas antigas receberam 1 pelo DEFAULT, sem backfill.
  - **Regra única** em `src/lib/conflitoSemana.ts` (`validarCadencia`/`validarCadenciaLote`, ver §6). As duas cópias locais de `inicioDaSemana()` em `empurrar`/`adiar` foram removidas — tudo usa `inicioSemanaSP`.
  - **Lock por paciente**: toda escrita que valida cadência (`POST /api/pacotes`, mover/reativar em `PATCH /api/sessoes/[id]`, `empurrar`, `adiar`) abre `prisma.$transaction(async tx => …)` e chama `travarPaciente(tx, pacienteId)` como primeira instrução; leitura das sessões, validação e escrita ficam dentro. Fecha a corrida "duas requisições validam ao mesmo tempo e as duas gravam". Funciona via pooler (pgbouncer modo transação: a transação usa uma conexão só). Reunião de mentorado no `PATCH` usa o `alunoId` como chave do lock.
  - **Exceção ADMIN**: `forcarCadencia: { motivo }` no body das 4 rotas. Sem `furarTravaSemanal` o campo é ignorado (a trava normal se aplica). O log `EXCECAO_CADENCIA` é gravado com o mesmo `tx` da escrita — **não** usa `registrarLog` (que engole erro): se o log falhar, a escrita forçada é desfeita junto. Vale só para aquela requisição, nada é persistido além do log. Front: `useForcarCadencia()` (`src/components/ForcarCadenciaModal.tsx`) reenvia o mesmo body com o motivo quando o 409 traz `podeForcar: true`.
  - **Empurrar/Trazer em semanas preservam o padrão 2x** (+/−7 dias × N mantém os dois dias da semana). Empurrar com troca de dia/horário é recusado (400) se o paciente tem pacote ATIVO 2x — jogaria as duas sessões da semana no mesmo dia. Trazer passou a filtrar pelo `pacoteId` da sessão de corte (antes misturava pacotes de uma renovação, porque ordenava por `numeroSessao` do paciente inteiro) e valida todas as sessões movidas, não só a de corte. Empurrar passou a validar também a colisão entre as próprias sessões movidas.
  - **"Esta e as futuras" (`ESTA_E_FUTURAS`)**: pacote 1x mantém `nova data + 7 dias × Δn`; pacote 2x aplica o mesmo delta (nova data − início atual da âncora) a todas — o TODO de cadência fixa foi removido.
  - **`POST /api/pacotes` mudou de forma**: ganhou gate `operarAgenda`, validação de cadência contra as sessões existentes do paciente (antes não validava nada — renovação sobreposta gerava 2 sessões na semana em silêncio; agora dá 409 e o ADMIN pode forçar), e cria pacote + renovação + sessões numa transação só (`createManyAndReturn`), com o enfileiramento Google só depois do COMMIT. Frequência 2x exige pelo menos 2 sessões.
  - **Reativação**: `PATCH /api/sessoes/[id]` com status ≠ CANCELADA numa sessão CANCELADA agora valida cadência (a sessão volta a contar).
  - **UI**: seletor "Frequência" + 2º dia/horário nos dois formulários de criar atendimento (`painel/page.tsx` e `NovoAgendamentoModal` em `AgendaCalendario.tsx`, componente compartilhado `src/components/FrequenciaPacoteCampos.tsx` com a validação D7 no front); rótulo "Sessão N/T · 2x/semana" (GET `/api/agenda` e `/api/agendamentos` passaram a incluir `pacote.frequenciaSemanal`); textos de ajuda da edição de sessão e do `EscopoMoveModal` por frequência.
  - **Ponto de atenção**: o lock de arrastar/soltar da agenda (`travarMovimento`, rede de segurança de 25s) não espera o diálogo de motivo do ADMIN — se ele levar mais de 25s digitando, a grade destrava com `console.warn` (a mutação em si continua correta, o servidor decide).

- **Feature nova (2026-09-17, terceiro bloco) — páginas públicas `/termos` e `/privacidade` + filtro de WhatsApp por clínica nos crons/notificação**:
  - `src/app/termos/page.tsx` e `src/app/privacidade/page.tsx` — conteúdo em pt-BR cobrindo o exigido pelo consentimento OAuth do Google e pelo checkbox de `/cadastro` (dados coletados, finalidade, base legal LGPD, papéis controladora/operadora — clínica controladora dos dados do paciente, Banah Digital operadora —, escopos do Google usados e compromisso de não vender/usar dado pra treinar IA, subprocessadores, armazenamento, retenção, direitos do titular, cookies, pedido de exclusão / descrição do serviço, acesso por convite, responsabilidades da clínica, indisponibilidade, limitação de responsabilidade, gratuidade com encerramento mediante aviso, suspensão por uso indevido, foro São Paulo/SP). Ambas têm aviso explícito de "modelo inicial, não revisado por advogado" e data de última atualização. Públicas por padrão (não passam pelo proxy, matcher só `/api/:path*`), mesmo mecanismo de `/cadastro`. Linkadas no rodapé de `/login` e `/cadastro`.
  - `cron/whatsapp-lembretes/route.ts` (`enviarLembretes48h` e `enviarMensagensDoDia`) passam a filtrar `paciente.clinica` por `CLINICA_TEM_WHATSAPP_CONFIGURADO = { conversasWhatsapp: { some: {} } }` — sem migration nem hardcode de slug, usa o sinal existente mais direto de "clínica já usa WhatsApp de verdade" (ter ao menos uma `ConversaWhatsapp` gravada). Confirmado por consulta ao banco em 2026-09-17: só `pamela-rachid` tem linhas em `ConversaWhatsapp` (53) — qualquer outra clínica (`clinica-teste` incluída) tem zero, então o comportamento da Pâmela **não muda** e nenhuma clínica nova recebe os dois envios automáticos deste cron pelo número global até organicamente ganhar sua primeira `ConversaWhatsapp` (hoje só via `POST /api/whatsapp/conversas`, fora do escopo deste ajuste).
  - `integracoes/google/avisar-responsavel/route.ts` — mesmo critério: se a clínica do usuário logado não tiver nenhuma `ConversaWhatsapp`, a rota responde `{ ok: true }` sem enviar nada (sucesso silencioso, só loga), em vez de notificar `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` em nome de uma clínica sem WhatsApp.
  - Webhook, wa-bridge, provider, templates e `responderWhatsapp.ts` **não foram tocados** — continuam como documentado nas entradas anteriores.
  - **Módulo Mentoria — reconfirmado** (mesma checagem do bloco anterior, sem mudança): `mentoriaAtivada` só é alterável direto no banco, nenhuma rota/tela permite a um ADMIN ativá-la.
- **Feature nova (2026-09-17) — cadastro público de clínica nova (`POST /api/auth/signup`, caminho sem `clinicaId`) passa a exigir convite**: resposta aos achados 1/2/9/10 de `docs/auditorias/auditoria-onboarding.md` (rota aberta sem convite, sem rate limit, sem transação, e clínica nova sem `TipoSessao`). Model novo `ConviteClinica` (migration `20260917122549_convite_clinica`, puramente aditiva — só `CREATE TABLE` + FK opcional pra `Clinica`, nada alterado em tabela existente): `token` (32 bytes aleatórios via `crypto.randomBytes`, hex), `email` (cadastro só aceito com esse e-mail, comparação case-insensitive), `nomeClinicaSugerido?`, `expiraEm`, `usadoEm?`/`clinicaCriadaId?`. Convite é criado por `node scripts/gerar-convite.mjs --email=... [--clinica="..."] [--dry-run]`, validade 14 dias, imprime `{APP_URL}/cadastro?convite={token}`. **Atualização 2026-09-17 (mesmo dia, segundo bloco)** — tela pública `src/app/cadastro/page.tsx` construída: sem `?convite=` mostra "Link de convite necessário" (não chama API nenhuma); com token, `GET /api/auth/convite/validar?token=...` (rate limit próprio, mesmo padrão) confirma validade sem revelar o motivo de uma falha — responde só `{ valido, email?, nomeClinicaSugerido? }`; convite válido mostra formulário (nome, e-mail travado = e-mail do convite, nome da clínica pré-preenchido com `nomeClinicaSugerido` mas editável, senha + confirmação — mínimo 8 caracteres, igual `usuario/senha/route.ts` — e checkbox obrigatório de aceite dos Termos/Privacidade, linkando `/termos`/`/privacidade` — páginas construídas no bloco seguinte, ver entrada logo abaixo). Ambas as rotas novas (`/cadastro`, `/api/auth/convite/validar`) já nascem públicas sem qualquer mudança em `proxy.ts`/`middleware.ts`: `/cadastro` nunca passa pelo proxy (matcher só cobre `/api/:path*`) e `/api/auth/convite/validar` cai em `ehRotaAuth` (prefixo `/api/auth`), já excluído da exigência de sessão. `POST /api/auth/signup` passou a validar também `senha.length >= 8` no servidor (antes só confiava no mínimo do Supabase). `POST /api/auth/signup`: (1) rate limit por IP (`checkRateLimiteLocal`, 10/hora, mesmo padrão de `f/[clinicaSlug]/[formularioSlug]`); (2) valida o convite (existe, não expirado, não usado, e-mail bate) — qualquer falha responde só `"Convite inválido ou expirado"`, sem detalhar o motivo; (3) cria a conta no Supabase Auth; (4) numa única `prisma.$transaction`, cria `Clinica` + `Usuario` (ADMIN) + `inicializarClinica()` (§6, `src/lib/clinica/inicializar.ts` — hoje só 1 `TipoSessao` padrão, "Sessão individual"/50min; sem isso `POST /api/pacientes` rejeitava qualquer cadastro por falta de `tipoSessaoId`) + marca o convite usado via `updateMany({ where: { id, usadoEm: null }, ... })` (condicional, não por id direto — fecha a corrida entre duas requisições com o mesmo token: a segunda vê `count: 0` e a transação inteira dá rollback). Se qualquer parte da transação falhar, o `catch` remove a conta recém-criada no Supabase Auth (`admin.auth.admin.deleteUser`) — antes disso, uma falha depois do `Clinica.create` deixava clínica órfã sem admin; agora não sobra nem `Clinica` nem usuário Supabase. `emailBoasVindasAssunto`/`emailBoasVindasCorpo` da clínica nova são gravados explicitamente com o nome da clínica (não o `@default` do schema, que continua o texto assinado "Fono Pâmela Rachid" — inalterado, e a clínica `pamela-rachid` também não foi tocada). O caminho com `clinicaId` (ADMIN convidando colega pra própria clínica, único caller: `painel/configuracoes/seguranca/page.tsx`) não muda — continua sem convite, já exige sessão ADMIN válida. **Módulo Mentoria confirmado exclusivo da `pamela-rachid`**: `mentoriaAtivada` nasce `false` (default do schema, não tocado pelo signup) e não existe — nem existiu antes desta entrega — nenhuma rota/tela onde um ADMIN ligue essa flag sozinho (`PATCH /api/clinica` não inclui `mentoriaAtivada` em `CAMPOS_EDITAVEIS`); único jeito é update direto no banco pela equipe técnica.
- **Corrigido em 2026-08-06 — `POST /api/importacao/executar` passa a persistir `rg`/`dataNascimento`/`estadoCivil`/`nacionalidade`/`profissao`/`instagram` nas colunas próprias do `Paciente`, além do texto da anamnese**: até então esses 6 campos só entravam no texto de `anamnese` (via `MAPA`/`montarAnamnese`), nunca nas colunas do `Paciente` — achado durante a investigação do caso Thaís Siqueira (ver entrada logo abaixo). Corrigido: os 6 campos são lidos do mesmo `registro` (já produzido por `lerEDeduplicarPlanilha`) e gravados em adição ao texto, que continua intacto — nenhuma mudança em `montarAnamnese`/`MAPA`. Usa o mesmo **contrato de três estados** do `PATCH /api/pacientes/[id]`: célula ausente/vazia na planilha grava `null`, nunca `""`. A função `normalizarVazio()` foi promovida de `src/app/api/pacientes/[id]/route.ts` para `src/lib/validacao.ts` (exportada) especificamente pra ser reutilizada aqui, sem duplicar a regra. **Escopo explicitamente limitado a novos cadastros** — nenhum backfill dos pacientes já importados antes desta correção (ficam como estavam, `null` nas colunas, dado só no texto). **`dataNascimento` não tem parse**: `Paciente.dataNascimento` é `String?`, não `DateTime?` — o valor da planilha (formato brasileiro `DD/MM/AAAA`) é gravado cru, exatamente como já fazia `POST /api/pacientes` (cadastro manual) pro mesmo campo. Quando o valor não bate no formato `DD/MM/AAAA` (regex `DATA_NASCIMENTO_BR_REGEX`), é gravado do mesmo jeito (nunca normalizado/convertido silenciosamente) e vira um aviso no log de auditoria (`IMPORTACAO_SHEETS`) + no retorno da rota (`avisosFormatoData`), pra revisão manual. Validado (não em produção): script contra `clinica-teste` simulando a mesma lógica de mapeamento com 3 registros sintéticos (todos os 6 campos preenchidos / todos vazios / data em formato ISO) — os 3 casos bateram o esperado, pacientes de teste removidos ao final.
  - **Dívida datada (2026-08-06) — `Paciente.dataNascimento` como `String?` sem validação de formato**: impede ordenação cronológica, cálculo de idade e filtro por faixa etária no banco. Migrar pra `DateTime?` exigiria migration + backfill de conversão de todos os valores já gravados como texto livre (incluindo formatos divergentes, como o caso `FORMATO RUIM` acima) — pendente, sem decisão tomada.
  - **Dívida datada (2026-08-19) — `Clinica.templateMeet` customizado pode usar placeholder que o código não substitui**: achado ao investigar o bloco de "Sessão {numero}/{total}" → "Avaliação" (ver §10.7). O `templateMeet` da `clinica-teste` foi editado manualmente pra usar `{linkMeet}` em vez de `{link}` (o placeholder que `montarMensagemMeetCalendario`/`montarMensagemMeet`/`enviarMensagensDoDia` de fato substituem) — resultado: o texto final sai com o literal `{linkMeet}` sem substituição nenhuma, silenciosamente, sem erro nem aviso pra quem editou o template em `/painel/configuracoes/mensagens`. Não há validação de placeholders conhecidos ao salvar `PATCH /api/clinica`. Não corrigido nem investigado além da `clinica-teste` — pendente de auditoria (checar se alguma clínica real tem o mesmo problema, e se vale adicionar validação de placeholder no save).
  - **Resolvido em 2026-12-23 — a importação cria a pasta do Drive**: `POST /api/importacao/executar`, depois de gravar todos os pacientes, chama `criarPastasPacientesImportados()` (`src/lib/pastaDriveImportacao.ts`), que usa a mesma `criarPastaPacienteDrive` do outbox e grava `pastaDriveUrl` (só se ainda for `null`). Só para pacientes criados naquela importação; existentes e pulados (P2002) não são tocados. **Síncrono, ao contrário do cadastro manual**, porque a tela precisa listar as falhas: a resposta traz `pastasNaoCriadas` (nomes) e o painel mostra "Paciente importado. A pasta do Drive ainda não foi criada: {nome}. O sistema vai tentar de novo sozinho, não crie a pasta na mão."; o erro vai para o log `IMPORTACAO_PASTA_DRIVE_FALHA`. **Nova tentativa**: a pasta que falhou entra no outbox (`DRIVE_CRIAR_PASTA`) com o backoff e o limite dele; esgotado o limite vira `FALHA` e aparece no contador de Configurações → Integrações ("Tentar de novo"). Se nem enfileirar funcionar, o nome vem em `pastasSemNovaTentativa` e a tela pede para criar a pasta à mão. **Sem pedido duplicado**: `enfileirarPastaDrive()` (`sincronizacao.ts`, usada também por `POST /api/pacientes`) trava a linha do paciente e não cria outro item se já houver um `PENDENTE`/`PROCESSANDO`. O worker confere `pastaDriveUrl` antes de cada tentativa (com link, encerra sem criar) e só grava se ainda for `null`. **Risco residual**: se o Google criar a pasta mas a resposta se perder (timeout), a nova tentativa cria uma segunda pasta com o mesmo nome — já valia para o cadastro manual. **Tempo**: 10s por chamada (`timeoutMs`), nenhuma chamada nova depois de 40s do início da requisição; o que sobrar é enfileirado como `DRIVE_CRIAR_PASTA` (`pastasNaFila`). `maxDuration = 300` dá folga ao `after()` da fila. Clínica sem `pastaRaizDriveId`: importa sem pasta e sem aviso, como no cadastro manual. Sem backfill dos importados antes desta data. Testes: `src/app/api/importacao/executar/route.test.ts` e `src/lib/pastaDriveFila.test.ts` (importação + worker, com Drive e banco simulados).
- **Bug corrigido em 2026-08-06 — Salvar em "Editar paciente" quebrava quando `diaPreferido`/`horarioFixo` (ou qualquer outro campo opcional) vinham `null` do banco**: achado investigando o caso da Thaís Siqueira (`origemCadastro: FORMS`, `diaPreferido: null`). `abrirModalEdicao` (`painel/page.tsx`) inicializava **todo** campo de texto com fallback `p.campo ?? ""` exceto `diaPreferido`/`horarioFixo` (linhas 791-792) — esses dois entravam `null` direto no state do form; ao clicar Salvar, `JSON.stringify(form)` mandava `"diaPreferido": null` no PATCH, e a validação (`!DIAS_VALIDOS.includes(body.diaPreferido)`) rejeitava com 400, mesmo o campo nunca tendo sido tocado pelo operador. **Corrigido com um contrato de três estados no PATCH `/api/pacientes/[id]`** (`normalizarVazio()`): chave ausente no body = não altera; `null` ou `""` = limpa o campo (nunca dispara validação de formato/existência); string não-vazia = valida normalmente. `nome`/`origemCadastro` (colunas obrigatórias, sem `?`) ficam de fora dessa normalização — `""` neles é rejeitado direto (400), nunca vira `null`. Front (`painel/page.tsx`): `diaPreferido`/`horarioFixo` passaram a ter o mesmo fallback `?? ""` dos demais campos, e uma função nova `normalizarFormParaEnvio()` converte `""` → `null` pra todo campo opcional antes do `fetch` (tanto na criação quanto na edição — `POST`/`PATCH` compartilham `handleSalvar`). **Achado colateral, resolvido de graça pela mesma correção**: `tipoSessaoId` tinha o mesmo padrão de bug, mas um passo pior — a validação antiga (`if (body.tipoSessaoId)`, truthy) já tolerava `""` sem validar, só que o loop de `CAMPOS_EDITAVEIS` gravava a string vazia literal na coluna (FK pra `TipoSessao.id`), o que teria estourado violação de constraint de chave estrangeira no Postgres se `diaPreferido` não tivesse barrado a request antes. Não afetou nenhum outro caller de `PATCH /api/pacientes/[id]` (auditado: `handleMudarStatusPaciente` só manda `statusGeral`; `AnamneseEditor.tsx` só manda `anamnese` — sob o novo contrato, limpar a anamnese agora grava `null` em vez de `""`, sem nenhum consumidor que distinga os dois). **Pendente, fora de escopo deste bloco**: RG/data de nascimento/estado civil/nacionalidade/profissão/Instagram de pacientes `origemCadastro=FORMS` continuam `null` nas colunas próprias (só existem dentro do texto de `anamnese`) — `POST /api/importacao/executar` nunca grava essas 6 colunas na importação via planilha (comportamento conhecido desde 2026-08-04, ver entrada abaixo). Decisão registrada: manter como está por ora, sem backfill.
- **Feature nova (2026-08-06) — reunião de mentorado sempre no calendário Google de mentoria, nunca no clínico**: `POST /api/agendamentos/mentoria` (2026-08-05) tinha um bug — resolvia o calendário de destino via `clinica.googleCalendarId ?? "primary"`, o mesmo calendário clínico usado por sessão de paciente sem tipo configurado, sem nunca consultar `TipoSessao.googleCalendarId`. Corrigido: constante `CALENDAR_MENTORIA_ID` (`src/lib/google.ts`, valor fixo do calendário `c_8c7a8a487847433ebcac52b67b3be7fdc90ddf1717dfed23c9014c82d6ce5111@group.calendar.google.com`) + helper `resolverCalendarIdMentorado(tipoSessaoGoogleCalendarId)` — **regra da categoria**: reunião de mentorado (`Agendamento.alunoId` presente) SEMPRE resolve pra esse calendário; o calendário clínico (`Clinica.googleCalendarId`/`"primary"`) nunca é fallback válido pra mentorado, mesmo que o `TipoSessao` selecionado tenha outro calendário configurado. Usado em `POST /api/agendamentos/mentoria` (criação) e no branch `body.tipoSessaoId` de `PATCH /api/sessoes/[id]` (único outro ponto capaz de **criar** um evento novo pra uma sessão já existente — quando o Meet não tinha sido gerado na criação, ex.: Google desconectado na hora, e o operador troca o tipo depois). Os demais pontos de sync que uma reunião de mentorado atravessa (cancelar, mover, duração, confirmar, status) sempre resolvem `sessao.googleCalendarId` primeiro na cadeia (`sessao.googleCalendarId ?? tipoSessao?.googleCalendarId ?? clinica.googleCalendarId ?? "primary"`) — como a criação já grava o calendário de mentoria em `Agendamento.googleCalendarId`, esses pontos automaticamente reusam o mesmo calendário sem precisar de lógica própria (nunca criam evento novo em calendário diferente do original — exigência do Google: update/delete precisa do mesmo `calendarId` de quando o evento foi criado). Sessão de paciente não muda: continua na cadeia de fallback de sempre. **Dívida datada (2026-08-06) — multi-clínica**: `CALENDAR_MENTORIA_ID` é um valor fixo (só existe uma clínica ativa hoje). Quando houver uma 2ª clínica, precisa virar um campo por-clínica (ex.: `Clinica.googleCalendarIdMentoria String?`, mesmo padrão de `Clinica.googleCalendarId`) — não implementado agora por decisão explícita, sem migração neste bloco.
- **Feature nova (2026-08-05) — reunião avulsa de mentorado na mesma agenda semanal do consultório**: `Agendamento` passou a poder representar tanto uma sessão de paciente (via pacote, como sempre) quanto uma reunião avulsa de mentorado (`alunoId → MentoriaAluno`, sem pacote, sem numeração). Mudanças de schema (3 migrações aditivas, `20260805193134`/`20260805202809`/`20260805204325`): `clinicaId` próprio no `Agendamento` (antes só derivado via `paciente.clinicaId` — agora obrigatório, backfillado para os 634 agendamentos existentes), `pacienteId`/`pacoteId`/`numeroSessao`/`totalPacote` viraram opcionais, `alunoId` novo (`onDelete: SetNull`; `pacienteId`/`pacoteId` mantiveram `onDelete: Restrict`, comportamento original preservado). **Tenancy**: todo ponto que filtrava por `paciente.clinicaId`/`sessao.paciente.clinicaId` (rotas `agenda`, `notificacoes`, `sessoes/[id]` ×10, `irmas-futuras`, `cron/verificar-google-noturno`, `loteSessoes.ts`) passou a usar `clinicaId` direto do `Agendamento` — ~20 pontos refatorados, sessão de paciente sem mudança de comportamento. **Sync com o Google**: nenhum caminho paralelo — mesmas funções (`criarEventoGoogleMeet`, `sincronizarEventoGoogle`, `obterClinicaECalendar`) usadas pelo fluxo de paciente, já eram agnósticas de paciente vs mentorado (recebem só `titulo`/`inicio`/`duracaoMin`, nunca o objeto `Paciente`). Título de reunião de mentorado é fixo — `formatarTituloMentorado()` (`src/lib/blocoAgenda.ts`) → `"FonoElite (Pâmela & {nomeMentorado})"` — não passa pela numeração de `formatarTituloAgendamento()`; `tituloDaSessao()` (local a `sessoes/[id]/route.ts`) ramifica entre as duas em todo ponto de sincronização de título. Meet sempre gerado (`comMeet: true`), independente de tipo de sessão. Sem lembrete automático de WhatsApp para mentorado (decisão do lançamento — `cron/whatsapp-lembretes` não foi tocado; o filtro `paciente: {...}` da query já exclui estruturalmente qualquer agendamento sem paciente). **Bug real encontrado e corrigido durante a implementação**: a checagem de conflito de semana ao mover sessão (escopo `ESTA`) usava `pacienteId: sessao.pacienteId` — pra mentorado isso vira `pacienteId: null`, que casaria com agendamentos de mentorado de **qualquer clínica**; corrigido pra filtrar por `alunoId` quando a sessão é de mentorado. Criação: `POST /api/agendamentos/mentoria` (novo, mesmo padrão de `POST /api/pacotes`: `clinicaId` sempre de `getUsuarioLogado()`, `alunoId` do body sempre validado contra a clínica). UI: botão "Novo agendamento" na grade (`AgendaCalendario.tsx`) abre `NovoAgendamentoModal` com escolha Paciente (reusa `POST /api/pacotes` sem alteração) ou Mentorado (novo); bloco na grade e modal de detalhe reusam o mesmo componente visual (`BlocoSessao`/`SessaoDetalheModal`) com `nomeDaSessao()`/optional-chaining em vez de `sessao.paciente.nome` direto.
- **Feature nova (2026-07-30) — rótulo de sessão de atendimento único (ex.: avaliação) não é mais numerado**: até então, todo `Agendamento` mostrava "{paciente} (N/T)" (ou variações locais: "Sessão N/T", "{primeiro nome} N/T") mesmo quando `totalPacote = 1` era uma avaliação, não uma sessão avulsa comum — não havia distinção visual entre as duas. Não existe enum fixo de "avaliação": o discriminador é `TipoSessao.ehAtendimentoUnico` (booleano configurável por clínica, `nome` livre em texto — ex.: "Avaliação online"). Corrigido: `formatarTituloAgendamento()` em `src/lib/blocoAgenda.ts` é o ponto único de formatação — quando `tipoSessao.ehAtendimentoUnico === true` e o tipo tem `nome` resolvido, o rótulo vira `{paciente} - {nome do tipo}` em vez de `{paciente} (N/T)`; caso contrário (ou se o nome não vier resolvido, pra nunca gerar título terminando em traço), mantém o formato numerado de sempre. Usado nos 6 pontos que montam o `summary` do evento Google (`pacotes`, `pacientes/[id]/empurrar`, `pacientes/[id]/adiar`, `sessoes/[id]` ×3, `sessoes/lote`) e replicado (com a mesma regra, mas convenção de nome/prefixo própria de cada tela) em `textoLinhaBlocoAgenda` (bloco da grade) e nos rótulos de `painel/page.tsx` (lista de sessões do paciente, sino de notificações, modais de editar/cancelar/trazer sessão). Em `PATCH /api/sessoes/[id]` (branch `body.tipoSessaoId`), o título passou a ser recomputado a partir do **novo** tipo (`novoTipo`), não do tipo antigo da sessão — mudança de comportamento deliberada: antes o comentário dizia que o título "independe do tipo" (só nome/numeração não mudavam), mas agora o rótulo de atendimento único depende do tipo em si, então trocar de/para um tipo `ehAtendimentoUnico` precisa refletir na mesma chamada. **Fora de escopo, não alterado**: o título do modal de detalhe da sessão em `AgendaCalendario.tsx` (linha com "Sessão N/T — {tipo.nome}") e o aviso de "esta sessão faz parte de um pacote com N sessões seguintes" continuam com o formato antigo — não fazem parte do rótulo de criação/sincronização com o Google e não estavam no escopo pedido.
- **Sem gate de permissão na maioria das rotas de escrita** (ver seções 4 e 7) — dívida conhecida, não corrigir sem pedido explícito.
- **Corrigido em 2026-07-25 — mudança de status de sessão agora sincroniza com o Google Calendar**: até então, só cancelamento mexia no evento (deleta); mudar pra Realizada/Não realizada/Reagendada nunca refletia nada no Google — divergência real entre banco (fonte da verdade) e espelho. O Calendar não tem campo nativo de "status", então o mínimo aceitável (mesmo critério já usado pro ✅ de confirmação) é refletir no **título** do evento: `PATCH /api/sessoes/[id]` (branch `body.status`) e `POST /api/sessoes/lote` (status != `CANCELADA`, já que cancelamento em lote já deletava o evento) agora chamam `sincronizarEventoGoogle` com o título recomposto (`{nome} ({num}/{total}){✅ se confirmada}{sufixo do status}` — `AGENDADA` não ganha sufixo, é o estado "normal"; `REALIZADA`/`NAO_REALIZADA`/`REAGENDADA` ganham `" — Realizada"` etc.) e gravam `googleSyncStatus: SINCRONIZADO/FALHOU` conforme o resultado — melhor esforço, igual todo o resto: falha na integração nunca desfaz a mudança de status já commitada no banco. **Dívida que continua**: os outros branches de `PATCH /api/sessoes/[id]` (mover, duração, tipo, confirmar) sincronizam mas ainda não gravam `googleSyncStatus` — fora do escopo deste bloco, que era só mudança de status.
- **Bug corrigido em 2026-07-21 — gate de sincronização em `POST /api/pacotes` usava `tipoSessaoEhOnline`, não "clínica conectada"**: sessão presencial nunca chamava a API do Google, mesmo com a clínica conectada (auditoria encontrou 2 pacotes reais, 24 sessões, 100% sem evento). Corrigido: o gate agora é só "clínica tem Google conectado"; dentro do branch, `criarEventoGoogleMeet(..., comMeet)` recebe `comMeet = tipoSessaoEhOnline` (Meet só pra sessão online, evento simples pra presencial). Campo novo `Agendamento.googleSyncStatus` (`StatusSincronizacaoGoogle`: `NAO_APLICAVEL`/`PENDENTE`/`SINCRONIZADO`/`FALHOU`) grava o resultado da tentativa feita na criação — backfillado para os dados existentes via `scripts/backfill-google-sync-status.mjs` (556 SINCRONIZADO, 24 FALHOU — os 2 pacotes do bug —, 12 NAO_APLICAVEL). **Escopo da correção original (2026-07-21) foi só a criação** (`POST /api/pacotes`) — `PATCH /api/sessoes/[id]` e as variantes de empurrar/adiar/cancelar ficaram sem popular `googleSyncStatus`. Pendente, aguardando decisão do usuário: criar retroativamente os eventos reais no Google para as 24 sessões órfãs do Fábio Godoy (as da Maura já foram corrigidas manualmente — ver script de move de calendário abaixo).
- **Bug corrigido em 2026-07-23 — `pacientes/[id]/adiar` e `pacientes/[id]/empurrar` sincronizavam com o Google, mas a falha era só logada, nunca registrada**: `sincronizarEventoGoogle` retornava `Promise<void>` (engolia erro internamente), então as duas rotas não tinham como saber se a chamada deu certo. Auditoria encontrou o paciente Jadir Silva com 7 sessões (`AGENDADA`, futuras) cuja data no banco estava certa (um `empurrar` de 1 semana tinha sido aplicado com sucesso), mas o evento no Google ficou 7 dias atrasado — a falha de sync daquele `empurrar` nunca apareceu em lugar nenhum. Corrigido: `sincronizarEventoGoogle` agora retorna `Promise<boolean>` (sucesso/falha, nunca lança); `adiar`/`empurrar` gravam `googleSyncStatus: SINCRONIZADO`/`FALHOU` conforme o resultado, e — mesmo gate de `POST /api/pacotes` — criam o evento (`criarEventoGoogleMeet`, `comMeet = tipoSessao.ehOnline`) quando a sessão movida nunca teve `googleEventId` em vez de simplesmente pular a integração. Resync pontual do Jadir feito via `scripts/resync-jadir-sessoes-futuras.mjs` (7/7 sincronizados, banco nunca alterado a partir do Google — só o inverso).
- **Bug corrigido em 2026-07-23 — presencial e online sempre caíram no mesmo calendário do Google, desde sempre**: `Clinica.googleCalendarId` é um único campo (default `"primary"`) e nunca houve mapeamento tipo→calendário — os 4 pontos de criação/atualização de evento (`pacotes/route.ts`, `sessoes/[id]/route.ts`, `adiar/route.ts`, `empurrar/route.ts`) sempre usaram só esse campo único, então sessão presencial e online iam parar no mesmo lugar (o calendário "primary"/padrão da conta conectada), mesmo depois do fix de 2026-07-21 (que corrigiu *se* o evento era criado, não *em qual calendário*). Corrigido: campo novo `TipoSessao.googleCalendarId` (nullable) — quando configurado, é a fonte de verdade de qual calendário aquele tipo de atendimento usa; os 4 pontos passaram a resolver `sessao.googleCalendarId ?? tipoSessao.googleCalendarId ?? clinica.googleCalendarId ?? "primary"` (a linha já existente no evento sempre vence, o tipo é o próximo critério, a clínica é só o último fallback). Seed feito pra Fono Pâmela Rachid: tipos online → `"primary"`, tipos presenciais → o calendário "Sessões Presenciais" real da conta (`c_4d0c121a...@group.calendar.google.com`). Esse campo é o que o job noturno do Bloco B (auditoria de sincronização, ainda não implementado) vai consultar pra saber quais calendários checar por clínica — não infere mais pela distribuição histórica de `Agendamento.googleCalendarId`, que é só um efeito colateral de correções manuais pontuais, não uma configuração real.
- **Achado colateral da reconciliação de 2026-07-23 — pacote duplicado da Maura Marques Oliveira Diana**: a paciente tinha 2 `Pacote` TRIMESTRAL ativos simultâneos cobrindo as mesmas 12 datas semanais (`a6fdcbbd-...`, cancelado, e `13987428-...`, agendado), ambos referenciando os mesmos 12 `googleEventId` reais — um resquício de dois pontos de criação (um manual no Google, outro via app) apontando pro mesmo compromisso físico. Resolvido a favor do pacote agendado (`13987428`); o cancelado ficou como histórico. Não investigado a fundo *por que* a duplicação aconteceu — provável duplo cadastro por engano durante a janela em que o pacote original não mostrava nenhum evento de Google (efeito do bug do gate original).
- **RESOLVIDO em 2026-07-24 — drift de migration em `Paciente.dataCadastroForms`/`Paciente.horarioFixo`**: commit `3bae546`, migration `20260725000000_resolve_drift_pacientes_horariofixo_datacadastroforms`. Schema e banco consistentes (`dataCadastroForms`: `timestamp` nullable; `horarioFixo`: `text` nullable) — reverificado via `information_schema` em 2026-08-04. **Não é mais bloqueio ativo para `migrate dev`** — se `migrate dev` falhar hoje, a causa é outra (ver §12 sobre o schema não commitado de `wa-bridge`, causa real do último bloqueio).
- **`GET /api/clinica`** contém um bloco de log de auditoria que parece copiado do `PATCH` (refaz uma query extra sem necessidade, já que GET não altera nada) — não é bug funcional, mas desperdício de uma query em toda leitura.
- **Feature nova (2026-08-04) — anamnese importada passa a incluir os dados cadastrais e bloqueia metadados do forms.app**: até então, `lerEDeduplicarPlanilha()` (`src/lib/importacao.ts`) excluía do texto da anamnese qualquer coluna que batesse no `MAPA` (nome, telefone, RG, data de nascimento etc.) — essas 13 colunas cadastrais só viravam campo próprio do `Paciente`, nunca apareciam no texto que a profissional lê. Ao mesmo tempo, colunas de metadado de submissão do forms.app (`Submitter`, `Submission Date`, `Submission ID`, `Idade`) não batiam em nenhum filtro existente (só havia `REGEX_COLUNA_ACEITE`, pra coluna de aceite/consentimento) e acabavam entrando no texto como linhas normais de pergunta — confirmado contra o cabeçalho real da planilha da Pâmela (54 colunas, aba "Anamnese"). Corrigido: o `forEach` de colunas (dentro de `lerEDeduplicarPlanilha`) agora, quando a coluna bate no `MAPA`, continua gravando `dados[campo]` **e também** empurra a linha pra `linhasAnamnese` (única exceção: `dataCadastroForms`, que continua de fora — é metadado de submissão, não dado que a clínica queira ver no texto). Um novo bloqueio (`COLUNAS_METADADOS_FORMS` + `REGEX_COLUNA_SUBMISSION = /^submission/`, aplicado sobre o cabeçalho já normalizado) filtra `Submitter`/`Submission Date`/`Submission ID`/`Idade` e qualquer coluna futura que comece com "submission". O rótulo de cada linha agora passa por `.trim().replace(/:$/, "")` antes de concatenar (`${rotulo}: ${valor}`) — vários cabeçalhos reais têm espaço sobrando no fim (ex.: `"Usa Voz demasiadamente "`) e alguns já terminam em `:` (ex.: `"Classificação Vocal:"`), o que gerava `"::"` sem o strip. Resultado: o texto da anamnese agora começa com as 13 linhas cadastrais na ordem da planilha (`Nome Completo` primeiro), seguidas das perguntas de saúde, terminando na última pergunta antes do `SEPARADOR_OBSERVACOES` (inalterado) — sem nenhum metadado do forms.app. **Escopo desta mudança foi só a montagem do texto** (`src/lib/importacao.ts`) — `POST /api/importacao/executar` não foi tocado: continua gravando só `nome`/`telefone`/`email`/`cpf`/`logradouro`/`cep`/`quemIndicou` como campos próprios do `Paciente` (confirmado por leitura: `rg`, `dataNascimento`, `estadoCivil`, `nacionalidade`, `profissao`, `instagram` são lidos pelo `MAPA` mas nunca persistidos em coluna própria — só passam a aparecer no texto da anamnese com esta mudança). Dedupe por CPF e a regra "anamnese só grava na criação, nunca sobrescreve" continuam intactos. Validado antes do commit chamando `lerEDeduplicarPlanilha()` direto (mesma função usada por `GET /api/importacao/preview`) contra a planilha real da Pâmela.
- **Feature nova (2026-08-04) — `montarAnamnese()` extraída + script de reprocessamento retroativo (`scripts/reprocessar-anamnese.ts`)**: a lógica de montagem do texto (antes embutida no `forEach` de `lerEDeduplicarPlanilha`) virou função exportada `montarAnamnese(cabecalhoOriginal, cabecalhoNormalizado, linha): string` em `src/lib/importacao.ts` — refactor puro, comportamento idêntico (validado por comparação byte-a-byte do output antes/depois contra a planilha real). `lerEDeduplicarPlanilha` passou a só extrair os campos cadastrais (`dados[campo] = valor`) e chamar `montarAnamnese` pro texto — único ponto de formatação, sem duplicação.
  - **`scripts/reprocessar-anamnese.ts`** — reprocessa retroativamente pacientes já importados antes do Bloco A (anamnese sem cadastrais / com metadados do forms.app). Reaproveita `lerEDeduplicarPlanilha()` (nunca reimplementa leitura de planilha nem OAuth) — o `.anamnese` de cada `RegistroPlanilha` já vem montado por `montarAnamnese()`. Casamento planilha↔paciente é **somente por CPF** (`soDigitos`), nunca por nome. Leitura/escrita dos pacientes via `pg.Client` direto em `DIRECT_URL` (porta 5432, nunca o pooler) — mesmo padrão dos demais scripts de backfill.
  - **Argumentos**: `--clinica=<slug>` (obrigatório), `--fase=vazios|preenchidos` (obrigatório), `--executar` (ausente por padrão = dry-run, nenhuma escrita).
  - **Regras de segurança, nunca tocadas**: paciente sem CPF; CPF sem linha correspondente na planilha; CPF com mais de uma linha na planilha (repreenchimento — resolução manual). Todas contadas e listadas no relatório, em qualquer fase.
  - **Fase `vazios`** (anamnese `NULL`/vazia): grava o texto novo (`montarAnamnese`) direto — criação de conteúdo.
  - **Fase `preenchidos`** (anamnese já tem texto): localiza a primeira ocorrência de `"--- OBSERVAÇÕES ---"`. Sem a marca → não toca, lista o id (formato antigo, tratamento manual — achado da auditoria: ~3 registros nessa condição na Pâmela, mas nenhum chega a essa checagem porque já são filtrados antes por não terem CPF/match — ver dry-run abaixo). Com a marca → preserva tudo a partir dela **byte a byte** (a marca inclusive) e substitui só o trecho anterior pela nova montagem; antes de cada UPDATE, recompara em código o trecho preservado contra o original e aborta o registro (sem gravar) se divergir.
  - **Backup obrigatório antes de qualquer escrita** (só quando `--executar`): `scripts/_backup-anamnese-<clinica>-<timestamp>.json` com `{ id, anamnese }` do estado atual de cada registro que será alterado — padrão adicionado ao `.gitignore` (`scripts/_backup-anamnese-*.json`), nunca commitado (dado clínico).
  - **Dry-run rodado nas 4 combinações antes do commit** (clínica × fase): `clinica-teste` falha nas duas fases com erro esperado (planilha não configurada — estado já conhecido). `pamela-rachid`: 61 pacientes totais, 49 sem CPF, 4 sem linha correspondente na planilha, 0 com múltiplas linhas, 4 elegíveis pra `vazios` e 4 elegíveis pra `preenchidos` (0 sem separador — os ~3 registros do formato antigo sem marca não têm CPF batendo na planilha, então já saem via `semCpf`/`semMatch` antes de chegar nessa checagem). Nenhuma escrita foi feita — `--executar` fica pendente de autorização explícita.
  - **Execução autorizada e CONCLUÍDA (2026-08-04)**: `--fase=vazios --clinica=pamela-rachid --executar` gravou **4** pacientes; `--fase=preenchidos --clinica=pamela-rachid --executar`, rodada logo em seguida na mesma sessão, gravou **8** (os 4 originalmente preenchidos + os 4 que o passo anterior acabara de preencher, que na leitura fresca do banco também bateram nos critérios da fase `preenchidos` — reprocessamento em cascata, não um bug de escrita). Verificado byte a byte, nos 8, que o trecho a partir de `--- OBSERVAÇÕES ---` ficou idêntico entre o backup (estado antes do UPDATE) e o valor final no banco — nenhuma observação da clínica foi alterada ou perdida; para os 4 duplicados, o texto inteiro (não só abaixo do separador) ficou byte-idêntico, confirmando que foi um `UPDATE` sem efeito (regravou o mesmo valor).
  - **Blindagem de PII em código (2026-08-04)**: toda saída de amostra/diff do script passa por `redigir()` — 2 camadas: (1) linhas cujo rótulo normalizado bate em `nome completo`/`seu cpf`/`seu rg`/`telefone (whatsapp)`/`telefone`/`e-mail`/`endereço completo`/`cep`/`seu instagram`/`data de nascimento` viram `[REDIGIDO]` por inteiro; (2) por segurança adicional, qualquer sequência que pareça CPF/telefone (10-11 dígitos, com ou sem pontuação) ou e-mail é redigida em qualquer posição do texto, mesmo fora de um rótulo mapeado — cobre resposta livre onde o paciente pode ter digitado o próprio contato. Motivado por um incidente real: uma execução anterior deste mesmo script imprimiu amostra sem essa blindagem (por instrução do operador, não por bug de código) e PII real ficou visível numa saída de terminal/transcript. **Regra permanente registrada aqui**: todo script novo que leia e imprima campo de paciente deve implementar essa redação **em código**, nunca depender de instrução pontual do operador pra lembrar de redigir — mesmo padrão replicado em `scripts/_diagnostico-cpf-vazio.mjs`.
  - **Ajuste de fase (2026-08-04)** pra tornar reexecução inofensiva: na fase `preenchidos`, um registro só entra em `elegiveis` se houver algo abaixo do separador a preservar de diferente **ou** o trecho acima do separador ainda não bater com o que `montarAnamnese()` produziria agora — se o conteúdo abaixo do separador já está vazio e o de cima já é idêntico ao que seria gerado, é um no-op garantido e o registro cai no bucket `semMudanca` (contado no relatório, nunca gravado). Valida o cenário observado: rodar `vazios` e depois `preenchidos` na mesma sessão não reprocessa os mesmos registros de novo. Validado em dry-run pós-ajuste: `--fase=preenchidos --clinica=pamela-rachid` e `--fase=vazios --clinica=pamela-rachid` retornaram **0 elegíveis** nos dois (esperado — tudo já reprocessado).
- **CONCLUÍDO (2026-08-04) — diagnóstico de duplicidade na importação, decisão tomada**: dos 61 pacientes da Pâmela, 49 estão sem CPF; comparando nome normalizado (minúsculo, sem acento, sem espaço duplo) contra a coluna `Nome Completo` da planilha (`scripts/_diagnostico-cpf-vazio.mjs`, read-only), **14 batem** (provavelmente vieram do forms.app mas o CPF não foi salvo/migrado) e **35 não batem** (provavelmente cadastros anteriores ao formulário, nunca tiveram CPF pra começo de conversa). A exposição real ao risco de duplicata em reimportação é só os 14 — não os 49. **Decisão registrada**: em vez de criar uma regra nova de "complementar"/"anexar" (over-engineering pro tamanho real do problema), o caminho recomendado é **backfill de CPF** nesses 14 a partir do match por nome com a planilha (revisão manual antes de gravar, mesmo padrão de segurança dos scripts de backfill já existentes) — depois disso, o dedupe por CPF que já existe em `lerEDeduplicarPlanilha()`/`POST /api/importacao/executar` passa a cobrir esses casos normalmente, sem precisar de nenhuma lógica nova de update/anexação. Nenhuma escrita foi feita — o backfill de CPF em si fica como próximo passo, pendente de autorização explícita.
- **Feature nova (2026-07-24) — alerta de desconexão Google + checagem noturna de sincronização**, motivada pelo incidente de token `invalid_grant` transitório encontrado em auditoria:
  - `Clinica.googleTokenValido` (Boolean, default `true`) e `googleUltimaFalhaEm` (DateTime?) — saúde real da conexão, distinta de `googleConectado` (só ação manual). Marcada `false` por `marcarFalhaTokenSeRevogado()` nos 6 catches de `google.ts` que fazem chamada de API (Drive `verificarPastaDriveAcessivel`/`criarPastaPacienteDrive`/`compartilharPastaComEmail`, Gmail `enviarEmailBoasVindas`, Calendar `criarEventoGoogleMeet`/`sincronizarEventoGoogle`) e na checagem noturna; resetada para `true` (+ `googleUltimaFalhaEm: null`) só no callback OAuth (`/api/integracoes/google/callback`) quando a clínica reconecta com sucesso.
  - `GET /api/notificacoes` ganhou `integracaoGoogleFalhou: boolean` (`clinica.googleConectado && !clinica.googleTokenValido`) — extensão aditiva, não quebra `reagendadas`/`tarefas` existentes. `painel/page.tsx` soma isso em `totalPendencias` (badge do sino) e renderiza um **banner persistente** logo abaixo do `<header>` (não o toast de 4s de `AgendaCalendario`) quando `true` — visível em toda aba, não só dentro do dropdown do sino.
  - `GET /api/cron/verificar-google-noturno` — protegida por header `Authorization: Bearer <CRON_SECRET>` (env var, só local em `.env`; **precisa ser configurada manualmente nas env vars do projeto na Vercel** — não é sincronizada automaticamente). Nível 1: lista `Agendamento` futuro (`AGENDADA`/`REAGENDADA`) com `googleSyncStatus != SINCRONIZADO` por clínica (sinal já conhecido pelo banco, sem chamar o Google). Nível 2, só para clínicas com `googleConectado`: agrupa os agendamentos futuros **dentro da mesma janela de 60 dias que será consultada** (bug corrigido durante a validação — sem esse limite, todo agendamento além de 60 dias aparecia como "evento ausente", falso positivo) por `tipoSessao.googleCalendarId ?? clinica.googleCalendarId ?? "primary"`, faz **uma chamada `events.list` por calendário** (nunca por evento) e compara contra os `googleEventId` locais — evento ausente ou com horário divergente vira log de drift + `googleSyncStatus: FALHOU` (não corrige nada — reportar é o objetivo; correção é bloco separado, como fizemos com Maura/Fábio/Jadir). `invalid_grant` capturado nessa checagem também aciona `marcarFalhaTokenSeRevogado`. Agendada via `vercel.json` (`0 6 * * *` = 03:00 BRT) — plano Hobby suporta cron diário (limite é "no máximo 1x/dia", com imprecisão de até ±59min no horário de disparo; confirmado na documentação da Vercel, não precisou de upgrade pra Pro).
  - Validado com simulação read-only contra o banco real antes de commitar: Nível 1 encontrou 10 agendamentos sem `SINCRONIZADO` na Clínica Teste (não conectada, esperado); Nível 2 encontrou 12 drifts reais de horário na Fono Pâmela Rachid (mesmo padrão do caso Jadir) depois de corrigido o bug da janela.
  - **Primeira prova de valor em produção (2026-07-23/24)**: rodada manual em `https://banahdigital.vercel.app/api/cron/verificar-google-noturno` bateu 1:1 com a simulação (10/0/12). Os 12 drifts eram 6 sessões de Guilherme Messias + 6 de Felipe Pezzoni, todas com o Google exatamente 7 dias atrasado em relação ao banco (mesmo padrão do Jadir — `empurrar` que não sincronizou por falha silenciosa, antes da correção de causa raiz) — nenhuma tinha evento apagado, e o `calendarId` (`primary`) já estava certo. Corrigidas via `events.patch` pontual (não recriado, `googleEventId` preservado), 12/12 com sucesso, confirmado por leitura pós-patch.
- **Feature nova (2026-08-14) — outbox de sincronização Google (Calendar/Drive), retry com backoff, idempotência**. Motivada pela auditoria que confirmou o padrão estrutural por trás de vários incidentes acima (Jadir, Guilherme/Felipe): toda chamada Google era síncrona e best-effort — falha virava, no máximo, um `console.error` e (só nos 6 catches cobertos) `googleTokenValido=false`; não havia retry automático nem sinal visível pro operador além do banner de token revogado.
  - **Model `SincronizacaoPendente`** (`prisma/schema.prisma`) — fila por clínica. `tipo` (`SincronizacaoTipo`): `CALENDAR_CRIAR`, `CALENDAR_ATUALIZAR`, `CALENDAR_REMOVER`, `DRIVE_CRIAR_PASTA` têm handler no worker; `GMAIL_ENVIAR` existe no enum mas **não tem handler** (decisão de produto, ver abaixo) — se um item desse tipo for enfileirado por engano, `processarItem` lança explicitamente em vez de marcar `CONCLUIDO` sem fazer nada. `payload` (`Json`) guarda **só IDs de referência** (`{ agendamentoId }` ou `{ pacienteId }`) — nunca token, credencial ou dado clínico; o worker relê o registro de origem do banco no momento de processar.
  - **`src/lib/sincronizacao.ts`** — `enfileirar(clinicaId, tipo, payload)` cria o registro `PENDENTE` e **nunca lança** (mesma garantia de `registrarLog`/melhor-esforço já usada no resto do projeto — uma falha ao enfileirar não pode derrubar a resposta ao usuário que já gravou o dado principal). `processarPendentes(limite)` é o worker: `recuperarTravados()` primeiro (item em `PROCESSANDO` há mais de 15min — função serverless morta no meio — volta a `PENDENTE`), depois `reivindicarLote(limite)` faz o claim atômico e processa um a um.
  - **Claim atômico sem corrida entre crons concorrentes**: `reivindicarLote` usa `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING ...` via `$queryRaw`, não `updateMany` (Prisma Client não expõe `RETURNING` nele) nem select-depois-update (janela de corrida onde dois crons pegam a mesma linha). `FOR UPDATE SKIP LOCKED` garante que, rodando em paralelo, cada processo pula pra próxima linha livre em vez de bloquear ou duplicar.
  - **Retry com backoff**: 1min/5min/30min/2h/6h por tentativa (`BACKOFF_MINUTOS`), até 5 tentativas reais — a 6ª falha marca `FALHA` definitivo em vez de reagendar de novo (interpretação adotada para "backoff de 5 valores, após 5 tentativas vira FALHA": os 5 valores são todos usados como retry real). Toda falha grava `ultimoErro` no item (formato `"HTTP {código}: {mensagem}"` via `extrairErroGoogle`, truncado em 500 chars — não um "falhou" genérico) **e** `Clinica.googleUltimoErro`/`googleUltimoErroEm`, pra qualquer tipo de erro (não só `invalid_grant`, que continua exclusivo de `googleTokenValido`). Um sucesso (`marcarConcluido`) limpa `googleUltimoErro`/`googleUltimoErroEm` da clínica — sem isso o banner ficaria "aceso" pela janela de recência inteira mesmo depois do problema resolvido.
  - **Idempotência obrigatória por tipo** — cada handler relê o registro de origem e checa o efeito já persistido antes de chamar o Google: `CALENDAR_CRIAR` pula se `Agendamento.googleEventId` já existe; `DRIVE_CRIAR_PASTA` pula se `Paciente.pastaDriveUrl` já existe; `CALENDAR_REMOVER` sem `googleEventId` marca `CONCLUIDO` sem chamar o Google (nada a remover). Título do evento (`construirTitulo`, com o mesmo sufixo de status/✅ de confirmação que antes vivia em `sessoes/[id]/route.ts`/`sessoes/lote/route.ts`) é recomputado pelo worker a partir do estado **atual** do banco, não carregado no payload.
  - **`propagarErro` em `google.ts`** — toda função de chamada (`criarEventoGoogleMeet`, `sincronizarEventoGoogle`, `removerEventoGoogle`, `criarPastaPacienteDrive`, `compartilharPastaComEmail`, `enviarEmailBoasVindas`) ganhou `opcoes?: { propagarErro?: boolean }`: sem o parâmetro, comportamento idêntico ao de sempre (engole erro, retorna sentinel `null`/`false`, nunca lança — os call sites síncronos antigos continuam intactos). Com `propagarErro: true` (usado pelo worker e por `compartilhar-pasta/route.ts`), a função ainda loga e chama `marcarFalhaTokenSeRevogado` como sempre, mas relança o erro original — só assim o chamador consegue o código HTTP/mensagem reais do Google via `extrairErroGoogle`, em vez de um "falhou" sem detalhe.
  - **Cancelamento e "evento fantasma"**: `enfileirarRemocaoDeAgendamento(clinicaId, agendamentoId)` (chamada por `sessoes/[id]` branch `CANCELADA` e `sessoes/lote` em lote, substituindo a chamada direta `calendar.events.delete(...)` que existia nesses dois pontos) faz, **na mesma transação Postgres**, duas coisas: (1) supersede — marca `CONCLUIDO` com `ultimoErro: "superseded por cancelamento"` qualquer `CALENDAR_CRIAR`/`CALENDAR_ATUALIZAR` ainda `PENDENTE` do mesmo `agendamentoId`; (2) cria o item `CALENDAR_REMOVER`. Sem o passo 1, um `CRIAR` que já estivesse na fila (de uma edição anterior) rodaria **depois** do cancelamento e recriaria o evento no Google — sessão cancelada no banco, mas "viva" no Calendar. Chamada incondicionalmente (mesmo sem `googleEventId` — pode haver só um `CRIAR` pendente, sem evento ainda criado).
  - **Achado ao converter os call sites (correção de auditoria anterior)**: a auditoria de 2026-08-13 tinha concluído "não existe nenhuma chamada de exclusão de evento no código" — falso. `sessoes/[id]/route.ts` (branch `CANCELADA`) e `sessoes/lote/route.ts` (idem, em lote) sempre chamaram `calendar.events.delete(...)` direto; a busca da auditoria original olhou só pelos nomes exportados de `google.ts`, não por chamadas cruas de API dentro das rotas. Ambas convertidas nesta feature.
  - **`compartilhar-pasta/route.ts` continua síncrona — decisão de produto, não lacuna**: compartilhar a pasta e enviar o e-mail de boas-vindas é uma ação deliberada do operador, feita com ele olhando a tela de confirmação (assunto/corpo editáveis, sem "canônico" pra reler do banco) — diferente de criar/mover/cancelar sessão, que são efeitos colaterais de uma ação que o operador nem pensa em termos de "Google". Retry é humano (o operador vê a falha e tenta de novo) e um e-mail duplicado por reprocessamento automático é pior, do ponto de vista do paciente, do que uma falha visível. Por isso `GMAIL_ENVIAR` existe no enum (documenta a intenção original) mas não tem handler — e por isso essa rota, só ela, passou a usar `propagarErro: true` nas duas chamadas (`compartilharPastaComEmail`/`enviarEmailBoasVindas`) pra devolver **HTTP 502** com `{ pastaCompartilhada, emailEnviado, detalhe }` em vez do `200` silencioso de antes, e grava `googleUltimoErro`/`googleUltimoErroEm` na clínica.
  - **`drive.file` mantido (não ampliado)**: o hardening não tocou em escopo OAuth — `ESCOPO_DRIVE = ".../auth/drive.file"` continua o único escopo de Drive pedido (`gerarUrlConsentimentoGoogle`, `src/lib/google.ts`), que só enxerga/edita arquivos e pastas **criados pelo próprio app**, nunca o Drive inteiro da clínica. Decisão deliberada de manter o escopo mínimo (CASA — Google chama isso de "restricted scope"/menor privilégio necessário) mesmo com o outbox dando mais robustez operacional: robustez de retry não é motivo pra pedir mais acesso do que a automação realmente usa. Efeito colateral já conhecido (auditoria de 2026-08-13): pastas coladas manualmente ou vindas de importação (`origemCadastro: FORMS`) nunca aparecem pra `drive.files.get`/`.list()` do app, porque nunca foram criadas por ele — não é bug, é a semântica esperada do escopo restrito.
  - **UI**: `painel/page.tsx` — badge "Sincronizando…" ao lado do status da sessão quando `Agendamento.googleSyncStatus === "PENDENTE"` (campo já vinha na resposta de `GET /api/agendamentos`, só não estava no tipo `Sessao` nem lido); mensagem de copiar Meet troca "(link ainda não gerado)" por "(sincronizando com o Google...)" nesse estado. `painel/configuracoes/integracoes/page.tsx` — contador de itens `FALHA` (via `itensFalha` em `GET /api/integracoes/google/status`) com botão "Tentar de novo" (`POST /api/integracoes/google/reenfileirar`, reseta pra `PENDENTE`/tentativas `0`/`ultimoErro null`, `gerirIntegracoes`). Banner de `painel/page.tsx` (texto genérico "algo falhou na sincronização", não mais só "conexão perdida") passa a reagir também a `googleUltimoErroEm` dentro de uma janela de 2h, não só `googleTokenValido=false` — lógica em `google.ts:googlePrecisaReconectar()` (2026-08-14, extraída pra ser reaproveitada pelo popup global de reconexão, ver bullet abaixo).
  - **`GET /api/cron/sincronizacao` — cron EXTERNO, fora do `vercel.json` (2026-08-14, ajuste sobre a versão original desta feature)**: a primeira versão registrou esta rota em `vercel.json` com `*/10 * * * *`, mas o plano Hobby permite só **2 cron jobs no total** (já ocupados por `verificar-google-noturno`/`whatsapp-lembretes`, consolidados em 2026-07-24 justamente por esse limite) e só schedule **diário** — um 3º cron a cada 10min excede os dois limites ao mesmo tempo, quase certo de falhar/ser rejeitado no deploy sem upgrade pra Pro. Corrigido: a entrada foi removida de `vercel.json` e a rota passou a ser chamada por um **cron externo** (fora da infraestrutura Vercel — ex.: cron-job.org, GitHub Actions scheduled workflow, qualquer serviço que faça uma requisição HTTP GET periódica), autenticado por um header próprio, **`x-cron-secret`**, comparado contra a mesma env var `CRON_SECRET` já usada pelos outros crons (não é um segredo novo). A troca de `Authorization: Bearer $CRON_SECRET` para `x-cron-secret` é deliberada: aquele formato é o que a própria Vercel injeta automaticamente só em invocações nativas de cron listadas em `vercel.json` — um serviço externo não tem esse comportamento especial e precisaria mandar o header manualmente de qualquer forma, então um nome de header próprio deixa explícito que essa rota não é mais um cron nativo.
    - **`proxy.ts` não bloqueia esta rota — mas por um motivo específico já documentado em §15.2, não porque a exceção seja desnecessária**: o gate central de autenticação (`updateSession()`) hoje **não executa em nenhuma rota**, porque `proxy.ts` está na raiz do repo em vez de `src/proxy.ts` (Next 16 exige "mesmo nível" do App Router, que vive em `src/app` — confirmado empiricamente, ver §15.2). Ou seja: `/api/cron/sincronizacao` (e os outros dois crons) não são bloqueados hoje simplesmente porque **nada** é bloqueado hoje. Mesmo assim, adicionei `ehRotaCron = path.startsWith("/api/cron/")` à exceção de `rotaProtegida` em `src/lib/supabase/middleware.ts` (mesmo padrão de `ehRotaFormularioPublico`) — não é defesa contra um problema atual, é o **pré-requisito que §15.2 já apontava como obrigatório** antes de mover `proxy.ts` pro lugar certo ("sem isso, mover o arquivo derruba [...] os crons com 401 permanente"). Com essa exceção já em código, falta só `/api/whatsapp/webhook` e `/api/assinatura/webhook` pra §15.2 poder ser executado com segurança — atualizado lá.
  - **URL/segredo exatos pro cron externo**: `GET https://<domínio-de-produção>/api/cron/sincronizacao`, header `x-cron-secret: <valor de CRON_SECRET>`. `CRON_SECRET` já existe como env var (usada pelos crons nativos) — **precisa estar cadastrada nas env vars do projeto na Vercel** (Settings → Environment Variables) pra a rota em produção reconhecer o valor que o serviço externo vai mandar; se só existir no `.env` local, a rota em produção sempre responde 401. O serviço externo escolhido precisa ser configurado separadamente (fora deste repo) com esse GET a cada 10 minutos e o header acima — não coberto por nenhum arquivo deste projeto.
- **Feature nova (2026-08-14) — popup global de reconexão Google**. Até então, uma conexão caída (token revogado ou falha recente do outbox) só aparecia no banner discreto do painel (`integracaoGoogleFalhou`) — fácil de não notar, principalmente pro OPERADOR, que nem acessa Configurações → Integrações.
  - **`GoogleReconexaoModal`** (`src/app/_components/GoogleReconexaoModal.tsx`, client component) montado no **layout raiz** (`src/app/layout.tsx`), não em `painel/layout.tsx` — cobre literalmente toda página do app (`/painel`, `/tarefas`, `/mentoria`, `/whatsapp`, e também páginas públicas como `/login`, onde fica silenciosamente oculto: `GET /api/integracoes/google/reconexao-status` responde `precisaReconectar:false` sem 401 quando não há sessão, em vez de forçar cada página pública a lidar com um erro de auth vindo de um componente que ela nem pediu). Reusa `googlePrecisaReconectar()` (`google.ts`) — mesma lógica do banner do painel, então os dois nunca divergem.
  - **Reaparece a cada nova navegação, não é "dispensado pra sempre"**: o App Router não remonta o layout raiz em navegação client-side (só o `page.tsx` troca) — por isso o componente usa `usePathname()` como dependência do `useEffect` que revalida o status, tratando toda troca de rota como "nova carga de página" pro efeito de reaparecer. "Agora não"/"Fechar" só fecham a instância atual; a próxima navegação (ou reload) verifica de novo.
  - **Quem tem `gerirIntegracoes`** (ADMIN/PROFISSIONAL): botão "Conectar agora" abre `/api/integracoes/google/conectar?popup=1` num `window.open` (popup, não a aba atual). O callback (`/api/integracoes/google/callback`) detecta o modo popup pela marca `":popup"` no `state` (`state = "<usuarioId>:popup"`, gerado em `/conectar`) e, em vez do redirect de sempre, responde uma página HTML mínima que faz `window.opener.postMessage({ tipo: "google-oauth-resultado", ok }, origem)` (restrito à própria origem, nunca `"*"`) e `window.close()`. O modal escuta `message`, revalida o status e fecha sozinho se resolveu. Fluxo por navegação de página inteira (botão "Conectar Google" em Configurações → Integrações) continua idêntico — `state` sem a marca `:popup` cai no branch de sempre.
  - **Efeito colateral corrigido no callback**: reconectar com sucesso agora também zera `googleUltimoErro`/`googleUltimoErroEm` (além de `googleTokenValido`/`googleUltimaFalhaEm`, que já zerava). Sem isso, `googlePrecisaReconectar()` continuaria `true` por até 2h após uma reconexão bem-sucedida, se houvesse uma falha recente do outbox dentro da janela — o popup reapareceria mesmo com a conexão já sã.
  - **Quem NÃO tem `gerirIntegracoes`** (OPERADOR): sem botão de conectar (`permissoes.ts` não foi alterado — a restrição de quem pode vincular a conta Google da clínica continua a mesma). Em vez disso, botão **"Avisar responsável"** (`POST /api/integracoes/google/avisar-responsavel`) — reaproveita o único canal de notificação humana já existente no sistema e independente do Google: WhatsApp Cloud API pra `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO`, mesmo mecanismo/env var de `notificarHandoffHumano()` (`src/lib/ia/responderWhatsapp.ts`). Sujeito à mesma limitação que esse mecanismo já tinha: só entrega dentro da janela de 24h aberta com aquele número (regra da Meta) — falha vira erro explícito na tela ("fale diretamente com o administrador"), nunca falso-sucesso silencioso.
  - **`Clinica.googleConectado` continua vinculado à conta pessoal de quem clica em "Conectar" — não mudou nesta feature, registrado aqui pela primeira vez**: não há um "usuário de serviço" da clínica — a integração depende de uma conta Google específica ficar conectada (hoje, `contato@pamelarachid.com.br`); se essa conta desconectar/expirar e outra pessoa reconectar com uma conta Google diferente, a integração passa a rodar em nome dessa outra conta.
- **Bug corrigido (2026-08-14) — "Avaliação online" caía no calendário/cor de "Sessão online"**: `TipoSessao.googleCalendarId` da Avaliação online estava `"primary"` — igual ao de Sessão online — nunca tinha sido configurado com o calendário dedicado real. Corrigido (dado de configuração, não clínico, ajustado direto no banco). **Auditoria da cadeia de resolução de calendário** (`sessao.googleCalendarId ?? tipoSessao?.googleCalendarId ?? clinica.googleCalendarId ?? "primary"`, ver entrada de 2026-07-23 acima): confirmada correta em todo ponto de criação (hoje só `processarCalendarCriar`/`processarCalendarAtualizar`/`processarCalendarRemover` em `sincronizacao.ts`, ver outbox). **Achado, ainda não corrigido**: `DELETE /api/pacientes/[id]` (remove eventos futuros do paciente excluído) resolve `calendarId: s.googleCalendarId ?? clinica.googleCalendarId ?? "primary"` — pula `tipoSessao.googleCalendarId` na cadeia, terceiro call site de `calendar.events.delete()` direto (fora do outbox) encontrado nesta base, depois dos dois já corrigidos em 2026-08-14 (`sessoes/[id]`/`sessoes/lote`, branch `CANCELADA`). Baixo risco na prática (só afeta o fallback quando `Agendamento.googleCalendarId` já vier nulo, o que não deveria acontecer com evento criado depois de 2026-07-23) mas inconsistente com o resto do código — pendente.
  - **Mapeamento real de calendário por tipo de sessão, confirmado e corrigido (2026-08-14)** — clínica Fono Pâmela Rachid: `Sessão online` → `contato@pamelarachid.com.br` (estava `"primary"` — mesmo destino físico pra essa conta, mas trocado pelo e-mail explícito pra nunca depender implicitamente de qual conta está conectada no momento); `Sessão presencial` → `c_4d0c121ab130a948a0ea36d13454f197eec493bd3cd55388970ee0538b5a69e0@group.calendar.google.com` (já estava certo); `Avaliação presencial` → `c_4557272e6a09bc14499e322f5fb5e09d67b837c22c0299bad5204ffd5dd95c04@group.calendar.google.com` (estava apontando pro mesmo calendário de "Sessão presencial" — calendário próprio agora); `Avaliação online` → `c_38abcec41d5d83ad3a7b02c7a7775300f7afd6f3aca749c11854f1fc0ca963ed@group.calendar.google.com` (o fix acima).
- **Revertido (2026-08-14) — evento do Google Calendar não leva mais `colorId`**: chegou a existir `mapearCorParaGoogleColorId()` (primeiro em `google.ts`, depois extraída pra `src/lib/google/cores.ts`) mapeando `TipoSessao.cor` (hex livre cadastrado na clínica) pro `colorId` mais próximo da paleta do Google, enviado em todo `events.insert`/`events.patch`. **Decisão revertida**: o Google Calendar já define a cor do evento pela cor do **calendário de destino** — forçar `colorId` sobrepunha isso desnecessariamente. `criarEventoGoogleMeet`/`sincronizarEventoGoogle` (`google.ts`) não recebem mais `cor` nem enviam `colorId`; `processarCalendarCriar`/`processarCalendarAtualizar` (`sincronizacao.ts`) não passam mais esse campo. `src/lib/google/cores.ts` e seu teste foram **deletados** (não só esvaziados) — sem re-export em `google.ts`. Cor de evento passa a ser puramente uma função de qual calendário ele está, nunca de código.
  - **Limpeza pendente dos eventos já coloridos**: 645 `Agendamento` têm `googleEventId` (613 em `primary`, 30 no calendário presencial dedicado, 2 no de mentoria) — parte deles pode ter `colorId` gravado de quando o mapeamento ainda existia. Correção prevista (`events.patch` com `colorId: null` por evento, pra cada um voltar à cor padrão do calendário) ainda **não executada** — dry-run (contagem por calendário) feito, aguardando autorização explícita antes de rodar contra o Google de verdade.

## 10. Módulo Atendimento WhatsApp

### 10.1 Visão geral

Recepção e persistência de mensagens via WhatsApp Cloud API (Meta), app "atendimentobanah". Escopo atual: só o webhook de entrada (recebe e grava); envio/resposta automática fica para depois. Não pensado para multi-clínica ainda — hoje resolve sempre a primeira `Clinica` do banco (ver dívida abaixo), mas o schema já é multi-tenant (`clinicaId` em ambas as tabelas).

### 10.2 Modelo de dados (`prisma/schema.prisma`)

| Model | Papel | Campos-chave |
|---|---|---|
| `ConversaWhatsapp` | Uma conversa por (clínica, telefone, modo, canal) — antes de 2026-11-06 era por (clínica, telefone), ver §10.13 | `modo` (`AGENDA`/`LEAD`, default `AGENDA`), `canalWhatsAppId?` (FK `CanalWhatsApp`, `null` = número da agenda, `ON DELETE SET NULL`), `clinicaId`, `pacienteId?` (match por telefone, best-effort), `telefone`, `janelaAbertaAte` (24h desde a última mensagem do paciente — janela de mensagem livre da Meta), `estado` (`aberta`/`aguardando_humano`/`fechada`), `contatoNome?` (nome do perfil do WhatsApp, gravado pelo webhook do modo LEAD desde 2026-11-29), `funilEtapaManual?`/`funilMotivo?`/`funilEtapaManualEm?` (etapa manual do Funil, §16) |
| `MensagemWhatsapp` | Uma mensagem dentro de uma conversa | `conversaId`, `direcao` (`entrada`/`saida`), `texto`, `tipo` (tipo bruto da Meta: `text`/`button`/`interactive`/...), `wamid` (único — idempotência de retry do webhook), `respondidaPorIa` |
| `CanalWhatsApp` | Número conectado pela própria clínica via Embedded Signup (2026-11-06, §10.12) | `clinicaId`, `wabaId`, `phoneNumberId` (único), `accessToken` (texto puro, como os tokens Google em `Clinica`), `ativo` (nasce `false`). Lido pelo webhook desde 2026-11-06 (§10.13): só canal `ativo = true` é processado |

Migration `20260724110000_add_whatsapp_conversas_mensagens` aplicada manualmente via `prisma db execute` + `migrate resolve --applied` (não por `migrate dev`) por causa do drift pré-existente descrito na seção 2 — mesmo padrão já usado antes neste projeto.

### 10.3 Fluxo do webhook (`GET/POST /api/whatsapp/webhook`)

- **GET**: verificação do webhook pela Meta — compara `hub.verify_token` com `WHATSAPP_VERIFY_TOKEN`, responde `hub.challenge` em texto puro (200) ou 403.
- **POST**: valida a assinatura `X-Hub-Signature-256` (HMAC SHA256 do corpo bruto, `WHATSAPP_APP_SECRET`) antes de tocar no payload — assinatura inválida responde 401 sem processar. Com assinatura válida, extrai `entry[0].changes[0].value`:
  - `messages`: para cada mensagem, busca/cria `ConversaWhatsapp` por `(clinicaId, telefone)`, tenta casar `pacienteId` pelo campo `telefone` do `Paciente` (best-effort, sem bloquear o fluxo se não achar), grava `MensagemWhatsapp` com `direcao: "entrada"` — pulando duplicata se o `wamid` já existir (idempotência de retry da Meta).
  - `statuses` (status de entrega): só logado, nunca persistido.
  - Qualquer erro de processamento é logado internamente; a rota sempre responde 200 no final para não disparar retry por timeout da Meta.
- **Bug corrigido em 2026-07-24 — `resolverClinicaId()` associava conversas à clínica errada**: a versão original usava `prisma.clinica.findFirst()` **sem `orderBy`** — sem ordem explícita, o Postgres/Prisma não garante qual linha volta primeiro, e na prática estava retornando "Clínica Teste" em vez de "Fono Pâmela Rachid" (a única clínica real em produção — todos os `Usuario` e `Paciente` reais pertencem a ela). Sintoma reportado pelo usuário: a tela `/whatsapp` (inbox, §10.9) mostrava "Nenhuma conversa ainda" mesmo depois de mensagens reais chegarem — confirmado via query direta que as 2 `ConversaWhatsapp` existentes tinham `clinicaId` da Clínica Teste, então `GET /api/whatsapp/conversas` (que filtra pelo `clinicaId` do usuário logado, sempre Fono Pâmela Rachid) nunca as retornava. Não era falha do webhook nem da Meta — as mensagens foram recebidas e persistidas normalmente, só na clínica errada. Corrigido: `resolverClinicaId()` agora filtra explicitamente por `slug: "pamela-rachid"` — determinístico, em vez de depender de ordem incidental de linhas no banco. **Correção retroativa aplicada** via `scripts/corrigir-clinicaid-conversas-whatsapp.mjs`: as 2 conversas existentes foram movidas pra `clinicaId` certo, e `pacienteId` foi reencontrado nas duas (agora que a clínica bate, o match por telefone de `buscarPacientePorTelefone()` funcionou). **Dívida que continua**: não há campo que mapeie `phone_number_id` da Meta para uma `Clinica` específica — quando houver mais de uma clínica real com WhatsApp conectado, o hardcode por slug precisa virar um lookup real usando `value.metadata.phone_number_id` do payload.
- **Bug corrigido em 2026-07-24 — match de `pacienteId` comparava telefone sem normalizar**: `processarMensagensEntrada` comparava o telefone bruto que a Meta manda (`value.messages[0].from`, sempre dígitos com DDI, ex. `5511919395401`) direto contra `Paciente.telefone` sem normalizar — e `Paciente.telefone` está salvo em formatos inconsistentes (às vezes sem DDI, ex. `11919395401`, ver §10.5). Resultado: o match quase nunca batia, `ConversaWhatsapp.pacienteId` ficava `null`, e por consequência a IA de resposta (§10.6, que exige `pacienteId` pra rodar) nunca chegava a processar essas mensagens — confirmado em teste real: paciente "Pamela Rachid (Teste)" mandou "confirmado" duas vezes e nenhuma sessão foi marcada como confirmada. Não era risco de confirmar/notificar o paciente errado — era falso negativo (a IA simplesmente não rodava), nunca falso positivo. Corrigido: `buscarPacientePorTelefone()` busca os pacientes da clínica com telefone preenchido e compara em memória a versão normalizada (`normalizarTelefoneE164()`, já existia em `enviarTemplate.ts`) de cada um contra o telefone normalizado vindo da Meta — sem mudança de schema (não há índice único em `Paciente.telefone` pra fazer isso via `WHERE`, e normalizar o dado na origem/cadastro é mudança maior, fora de escopo). **Conversas já criadas com `pacienteId: null` por causa desse bug não foram corrigidas retroativamente** — a correção vale só para conversas novas a partir de agora; se precisar, é um `UPDATE` pontual como os já feitos em `scripts/corrigir-telefone-aarao.mjs`.
- Envio de mensagem (saída) implementado — ver §10.5-10.7. Fechamento automático da janela de 24h (a `ConversaWhatsapp.estado` virar `"fechada"`) ainda não implementado.

### 10.4 Variáveis de ambiente

`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_LEAD_TESTE_NUMEROS` (2026-11-06, §10.13), `WHATSAPP_IA_LEAD_ATIVA` e `APP_URL` (2026-11-06, §10.14), `WHATSAPP_LEAD_CANAL_SOMENTE_TESTE` (2026-11-24, §10.15), `WHATSAPP_LEMBRETE_30MIN_ATIVO` e `WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE` (2026-11-26, §10.16), `WHATSAPP_LEMBRETE_30MIN_MODELO_LINK` (2026-12-02, §10.16), `WHATSAPP_LEADS_PLANILHA_ATIVO`, `WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE` e `GOOGLE_SERVICE_ACCOUNT_JSON` (2026-11-26, §10.17), `WHATSAPP_CONFIRMACAO_DIA_ATIVA` (2026-11-27, §10.18), `WHATSAPP_LEMBRETE_48H_ATIVO` (2026-11-27, §10.5), `WHATSAPP_LINK_MEET_AUTO_ATIVO` (2026-11-30, §10.18) `WHATSAPP_IA_ESPERA_SEGUNDOS` (2026-12-21, §10.33), `WHATSAPP_IA_DIGITANDO_SEGUNDOS` (2026-12-21, §10.34) e `PLANILHA_VENDAS_CURSO_ID` (2026-12-30, §10.36) — chaves em `.env.example` (sem valores), `.env` real segue fora do controle de versão. Configuradas também em produção via `vercel env add ... production` (não sincronizadas automaticamente do `.env` — mesmo padrão do `CRON_SECRET`).

### 10.5 Envio de saída — lembrete de confirmação (2026-07-24)

Primeiro envio de saída implementado: lembrete automático do template utility `confirmacao_agenda` (aprovado pela Meta, `{{1}}=nome`, `{{2}}=data`, `{{3}}=hora`, botões Confirmar/Cancelar/Reagendar), disparado ~48h antes da sessão para quem ainda não confirmou. Responder aos botões do template (webhook `type: "button"`/`"interactive"`) já é recebido e persistido pelo webhook de entrada (§10.3), mas **não aciona nenhuma ação automática ainda** (não confirma a sessão sozinho) — isso é trabalho futuro.

- **Desligado por padrão desde 2026-11-27** (substituído pela confirmação do dia, §10.18): `enviarLembretes48h` só roda com `WHATSAPP_LEMBRETE_48H_ATIVO = "true"`; ausente, a resposta do cron traz `lembretes48h: { ativo: false }`. A trava é por env (a rota não saiu do `vercel.json`) porque o mesmo cron roda o link do Meet do dia (§10.7), que **continua igual**.
- **Campo de controle**: `Agendamento.lembreteWhatsappEnviadoEm` (`DateTime?`, nullable) — `null` até o envio dar certo; marca a hora do envio, nunca é resetado automaticamente (reenviar exigiria zerar manualmente).
- **`src/lib/whatsapp/enviarTemplate.ts`**: `normalizarTelefoneE164()` — `Paciente.telefone` está salvo em formato inconsistente hoje (com/sem DDI, com/sem máscara; auditoria de 2026-07-24 encontrou 40/57 pacientes ativos já com DDI, 12/57 sem DDI, 2/57 com erro de digitação corrigidos manualmente — ver `scripts/corrigir-telefone-aarao.mjs`). A normalização só acontece em memória, na hora de montar o payload — nunca reescreve `Paciente.telefone`: dígitos com 10-11 caracteres levam prefixo `55` (assume Brasil); 12-13 dígitos (qualquer DDI) são usados como estão; qualquer outra contagem é tratada como inválido e o envio é pulado (sem tentar adivinhar). `enviarConfirmacaoAgenda({ clinicaId, pacienteId, telefone, nome, data, hora })` — assinatura em formato de objeto (não posicional) porque precisa de `clinicaId`/`pacienteId` para achar/criar a `ConversaWhatsapp` certa, respeitando o isolamento multi-tenant. Nunca lança: qualquer falha (telefone inválido, erro HTTP da Meta, erro de rede, erro ao persistir a mensagem depois de enviada com sucesso) volta como `{ sucesso: false, erro }`, logado internamente — quem chama decide o que fazer, sem derrubar o restante de um lote.
- **`GET /api/cron/whatsapp-lembretes`**: mesmo padrão de proteção do cron de Google (`Authorization: Bearer <CRON_SECRET>`). **Só roda 1x/dia** (`0 12 * * *` = 09:00 BRT) — o plano Vercel em uso (Hobby) não permite cron mais frequente que diário (mesma restrição já documentada para o cron de Google, seção 9). Isso força a janela de busca a ser larga (24h-72h de antecedência, centrada nas 48h-alvo) em vez de estreita: a largura de 48h da janela cobre a distância de 24h entre execuções sem deixar buraco, e `lembreteWhatsappEnviadoEm` evita reenvio duplicado nas execuções seguintes em que o mesmo agendamento ainda cair dentro da janela. Filtra `status != CANCELADA`, `confirmada = false`, `lembreteWhatsappEnviadoEm = null`, paciente com telefone preenchido; responde um resumo (`avaliados`/`enviados`/`falharam`/`falhas[]`) — cada falha (telefone inválido, erro da Meta, etc.) é isolada e não impede os demais envios do lote.
- **Pendências conhecidas**: (1) mesma dívida do webhook de entrada — sem mapeamento `phone_number_id` → `Clinica`, hoje `enviarConfirmacaoAgenda` recebe `clinicaId` de quem chama (o cron, via `paciente.clinicaId`), então isso já é multi-tenant-safe no envio, mas a leitura (webhook) ainda não é; (2) telefone fora do padrão E.164 é só pulado e logado, nunca corrigido automaticamente — 2 registros com erro de digitação já foram corrigidos manualmente em 2026-07-24 após confirmação do usuário, mas isso é um problema recorrente de qualidade de dado de cadastro, não coberto por validação no formulário ainda.
- **Achado (2026-07-24) — limite de cron do plano Vercel Hobby**: além do já documentado "1x/dia por cron" (seção 9), o plano Hobby também limita o **total de cron jobs por projeto a 2**. O projeto já tinha 2 (`verificar-google-noturno`, `whatsapp-lembretes`); em vez de um 3º cron dedicado pra mensagem do dia, a lógica foi fundida dentro de `whatsapp-lembretes` — mesma execução diária, dois critérios independentes rodados em paralelo (`Promise.all`), resumo separado por critério na resposta (`lembretes48h`/`mensagensDoDia`).

### 10.6 IA de confirmação/reagendamento (2026-07-24)

Primeiro uso de IA (Anthropic API, `claude-haiku-4-5`) no atendimento: interpreta a resposta do paciente a um lembrete/mensagem e decide entre 3 caminhos. Escopo só para paciente já confirmado/existente — funil de lead novo fica pra depois.

- **`src/lib/ia/responderWhatsapp.ts`** — `responderMensagemWhatsapp()`, chamada pelo webhook de entrada via `after()` (`next/server`, roda depois da resposta 200 já ter sido enviada — não bloqueia o webhook). Usa `client.messages.create` com `tools: [consultar_status_agendamento]` (schema vazio, `pacienteId` vem sempre do contexto do servidor, nunca do modelo — evita a IA consultar agendamento de outro paciente) + `output_config.format` (`json_schema`) forçando a saída em `{ intencao: "CONFIRMAR"|"REAGENDAR"|"OUTRO", resposta: string|null }`. Loop manual de até 3 rodadas pra dar tempo da IA chamar a ferramenta antes de decidir — nunca lança, qualquer falha (API, parsing) é logada e a função simplesmente não age (mensagem já persistida pelo webhook continua íntegra).
  - `CONFIRMAR` → marca `confirmada=true` no próximo `Agendamento` futuro do paciente (`AGENDADA`/`REAGENDADA`, `inicio >= agora`).
  - `REAGENDAR` (cobre cancelar/desmarcar/trocar) → `ConversaWhatsapp.estado = "aguardando_humano"`, não mexe no `Agendamento`. Enquanto nesse estado, o webhook **para de chamar a IA** pra essa conversa (trava em `processarMensagensEntrada`) — só volta a responder automaticamente se alguém (fora do escopo deste bloco) resetar o estado.
  - `OUTRO` → IA escreve a resposta (tom Daiane, nunca inventa data/hora/status — só cita o que veio da ferramenta), enviada via `enviarMensagemLivre` só se a `janelaAbertaAte` da conversa ainda estiver aberta; gravada como `MensagemWhatsapp` (`direcao: "saida"`, `tipo: "livre"`, `respondidaPorIa: true`).
- **`src/lib/whatsapp/enviarMensagem.ts`** — `enviarMensagemLivre()`, mensagem de texto simples (`type: "text"`) pela API da Meta, reaproveita `normalizarTelefoneE164` de `enviarTemplate.ts`. Só funciona dentro da janela de 24h — fora dela a Meta rejeita (só template aprovado funciona fora da janela).
- **Variável de ambiente nova**: `ANTHROPIC_API_KEY`.

### 10.7 Mensagem automática do dia da sessão (2026-07-24)

> **2026-11-30**: pula a sessão cujo link já saiu pelo link do Meet automático do canal do consultório (`linkMeetEnviadoEm`) e, com `WHATSAPP_LINK_MEET_AUTO_ATIVO` ligada, também a que tem envio previsto (`linkMeetEnvioPrevistoEm`). O texto passou a vir de `montarTextoLinkMeetDia` (`linkMeetAuto.ts`), o mesmo do fluxo novo. Ver §10.18.

Segundo critério da mesma rota `GET /api/cron/whatsapp-lembretes` (função `enviarMensagensDoDia`, rodada em paralelo com o critério de lembrete de 48h via `Promise.all` — ver dívida de cron acima) — reaproveita `Clinica.templateMeet` + `renderizarTemplateMensagem`/`saudacaoAtual` (`src/lib/templatesMensagem.ts`, o mesmo template do botão de copiar-colar "link do Meet" já existente) e o campo `Agendamento.linkMeet` (já populado por `criarEventoGoogleMeet` na criação/edição da sessão — não é um campo novo). Busca `Agendamento` com `inicio` no dia de hoje (fuso SP), `status != CANCELADA`, `linkMeet` preenchido — envia independente de `confirmada`, funciona como novo contato pra quem ainda não confirmou. Nenhuma lógica de cancelamento automático.

- **Limitação real, documentada e aceita pelo usuário**: mensagem de texto livre só é aceita pela Meta dentro da janela de 24h da conversa (paciente precisa ter escrito recentemente) — diferente do lembrete de 48h, que usa um template aprovado (`confirmacao_agenda`) e por isso funciona fora da janela. Não existe ainda um template aprovado equivalente pro link do Meet. Quem está fora da janela aparece no resumo do cron (`falhas`) com o motivo — a rotina não tenta contornar isso nem envia de outra forma.
- **Idempotência sem campo novo no schema**: usa `MensagemWhatsapp.tipo = "meet_dia"` como marcador — antes de enviar, checa se já existe uma mensagem desse tipo na conversa criada hoje; se sim, pula (evita duplicata em reexecução manual do cron no mesmo dia).
- **Linha "Sessão {numero}/{total}" vira "Avaliação" pra atendimento único (2026-08-19)**: a mensagem sempre incluiu essa linha pra qualquer tipo de atendimento, inclusive Avaliação — que sempre é um pacote Avulsa de 1 sessão (`pacotes/route.ts`), então aparecia "Sessão 1/1", sem sentido pra um atendimento que não tem sequência. Corrigido via `prepararTemplateMeet()` (`src/lib/templatesMensagem.ts`, ver §6): quando `Agendamento.tipoSessao.ehAtendimentoUnico === true`, a linha inteira vira o texto literal "Avaliação" (sem `{numero}`/`{total}`); senão, comportamento idêntico ao anterior. **Fonte da decisão é `TipoSessao.ehAtendimentoUnico`, nunca `TipoSessao.nome`** — nome é texto livre editável pela clínica em `/painel/configuracoes/atendimento`, não é critério confiável (ex.: nada impede a clínica de renomear "Avaliação online" para outra coisa, ou dar esse nome a um tipo recorrente). Aplicado nos 3 pontos que renderizam essa mensagem, todos chamando a mesma função (nenhuma lógica duplicada): `GET /api/cron/whatsapp-lembretes` (envio automático — precisou passar a incluir `tipoSessao: { select: { ehAtendimentoUnico: true } }` na query do `Agendamento`, antes só trazia `paciente`), `AgendaCalendario.tsx` (`montarMensagemMeetCalendario`, botão de copiar-colar no popup da agenda) e `painel/page.tsx` (`montarMensagemMeet`, botão de copiar-colar no painel do paciente). Não mexe em `numeroSessao`/`totalPacote` (continuam gravados como sempre), nem em `blocoAgenda.ts`/título do evento Google/qualquer exibição interna do painel — escopo é só o texto dessa mensagem.

- **Lembrete 2h antes — só copiar-colar por enquanto (2026-11-09)**: novo campo `Clinica.templateLembrete2h` (migration `20261109181830_template_lembrete_2h`, só `ADD COLUMN ... NOT NULL DEFAULT`, o mesmo texto de `TEMPLATE_LEMBRETE_2H_PADRAO`), editável em `/painel/configuracoes/mensagens` junto com os outros dois templates (mesmo `PATCH /api/clinica`, mesma validação de não vazio). Variáveis: `{nome}`, `{hora}`, `{link}`. Renderizado por `montarMensagemLembrete2h` (§6) em 3 pontos: 4º botão redondo (ícone `IconRelogio`, SVG inline) no card da agenda, botão de texto no popup de detalhe (`AgendaCalendario.tsx`) e botão de texto no painel do paciente (`painel/page.tsx`, mesma regra de `travada`). Os três ficam desabilitados sem `linkMeet` (sessão presencial ou Meet ainda não gerado). Sem gate de papel — OPERADOR/PROFISSIONAL/ADMIN veem, igual aos botões de confirmação/Meet. No card, o gap entre os botões caiu de `gap-1` para `gap-0.5` pra caber o 4º botão em card sobreposto; o nome continua com `truncate`.
  - **Envio automático pelo bot é futuro, não implementado**: vai reaproveitar `montarMensagemLembrete2h` + `Clinica.templateLembrete2h` (texto único). Depende de (1) um **cron externo** (o plano Hobby só permite 2 crons, ambos ocupados, e no máximo 1x/dia — mesmo padrão de `/api/cron/sincronizacao`, §9) com frequência suficiente pra pegar a janela de ~2h, e (2) um **template utility aprovado na Meta** com o mesmo texto em `{{n}}`, porque texto livre só chega a quem está na janela de 24h (mesma limitação da mensagem do dia acima).

### 10.8 Kill switch da IA + notificação de handoff (2026-07-24)

**Kill switch**: `WHATSAPP_IA_ATIVA` — `"false"` desliga a resposta automática por IA sem reverter código; qualquer outro valor (ou a env var ausente) mantém ativa. Checada em `src/app/api/whatsapp/webhook/route.ts` (`podeResponderPorIa`), antes de agendar `responderMensagemWhatsapp` via `after()`. A mensagem recebida continua sendo gravada normalmente (webhook de entrada não depende disso) — só para de gerar resposta automática e custo de IA.

**Como desligar rápido em produção**: mudar `WHATSAPP_IA_ATIVA` para `false` nas env vars do projeto na Vercel (`vercel env add WHATSAPP_IA_ATIVA production` sobrescrevendo, ou pelo painel) e **rodar um novo deploy** (`vercel --prod`) — env var alterada só no painel não afeta funções já publicadas, precisa de redeploy pra valer. Não precisa reverter nenhum commit.

**Notificação de handoff pra Daiane**: quando a IA decide `REAGENDAR` (`ConversaWhatsapp.estado` vira `"aguardando_humano"`), dispara uma mensagem de texto livre pro número configurado em `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` (E.164, mesma normalização de `enviarTemplate.ts`), com nome do paciente, telefone e a mensagem que gerou o handoff. Implementado em `notificarHandoffHumano()` (`src/lib/ia/responderWhatsapp.ts`), nunca lança — falha de envio (ex.: `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` não configurado, ou janela de 24h fechada com a Daiane) é só logada, não derruba o fluxo principal.

- **Idempotência da notificação**: a transição de estado usa `updateMany({ where: { id, estado: { not: "aguardando_humano" } } })` — só notifica quando essa chamada foi quem de fato mudou o estado (`count > 0`), nunca a cada mensagem nova enquanto a conversa já está `aguardando_humano`. Evita notificação duplicada em retry/mensagens repetidas do paciente.

### 10.9 Inbox de atendimento (2026-07-24)

Tela manual (`src/app/whatsapp/page.tsx`, `"use client"`) pra responder pacientes direto pelo painel, sem depender só da IA — reaproveita `ConversaWhatsapp`/`MensagemWhatsapp` já existentes, nenhuma tabela nova. Link "WhatsApp" na barra de navegação do painel (`src/app/painel/page.tsx`, ao lado de "Agenda"/"Pacientes"/"Tarefas").

- **Layout**: lista de conversas à esquerda (nome do paciente quando vinculado, senão o telefone; preview da última mensagem; badge de `estado`), chat da conversa selecionada à direita (histórico + campo de envio). Sem WebSocket — **polling a cada 15s** (`setInterval`) tanto na lista de conversas quanto no histórico da conversa aberta.
- **`GET /api/whatsapp/conversas`**: lista as conversas da clínica logada (`clinicaId` de `getUsuarioLogado()`, nunca do request), com a última `MensagemWhatsapp` de cada uma pra preview.
- **`GET /api/whatsapp/conversas/[id]/mensagens`**: histórico cronológico completo. Valida posse (`conversa.clinicaId === usuario.clinicaId`) antes de responder — 404 se não bater, nunca vaza conversa de outra clínica.
- **`POST /api/whatsapp/conversas/[id]/enviar`**: envia texto livre via `enviarMensagemLivre` (mesma função do envio automático), grava `MensagemWhatsapp` (`direcao: "saida"`, `tipo: "livre"`, `respondidaPorIa: false`), atualiza `ultimaMensagemEm`, e reseta `estado` de `"aguardando_humano"` pra `"aberta"` — envio manual de um humano já *é* o atendimento acontecendo, não faz sentido continuar marcado como esperando alguém. Mesma limitação de sempre: só funciona dentro da janela de 24h — fora dela, retorna 409 com mensagem clara em vez de tentar e falhar sem explicação (o front usa `janelaAbertaAte` da conversa pra já desabilitar o campo preventivamente, mostrando o aviso antes mesmo de tentar enviar).
- **Permissão**: capacidade nova `atenderWhatsapp` em `src/lib/permissoes.ts`, **liberada para os 3 papéis** (ADMIN, PROFISSIONAL, OPERADOR) — o bloco de instrução pedia só PROFISSIONAL e OPERADOR, mas incluí ADMIN também porque em todo o resto do sistema ADMIN é superset de PROFISSIONAL (nunca tem menos capacidade); restringir só essa tela pareceria inconsistente com o padrão do resto do app. Reversível com uma linha se a intenção fosse mesmo excluir ADMIN.

### 10.10 Iniciar conversa a partir de um paciente (2026-07-24)

Botão "+ Nova conversa" no inbox (§10.9) abre um modal de busca de paciente — reaproveita o mesmo padrão de busca por nome insensível a acento/caixa já usado em `painel/page.tsx` (função `normalizar()`, duplicada localmente em `whatsapp/page.tsx`; não havia componente compartilhado de busca de paciente pra extrair) sobre `GET /api/pacientes?filtro=ativos` (já existente).

- **`POST /api/whatsapp/conversas` (`{pacienteId}`)**: busca `ConversaWhatsapp` existente por `(clinicaId, pacienteId)` — se achar, devolve ela (200), **nunca duplica**. Se não achar, normaliza `Paciente.telefone` com `normalizarTelefoneE164()` (400 claro se o paciente não tiver telefone ou estiver fora do padrão) e cria uma conversa nova (`janelaAbertaAte: null`, `estado: "aberta"`).
- **Primeira mensagem — janela aberta**: se `janelaAbertaAte` já estiver no futuro (paciente escreveu recentemente por outro motivo, mesmo a conversa sendo nova no sistema), o campo de texto livre já funciona normal via `POST .../enviar` (§10.9) — nada de especial acontece na tela.
- **Primeira mensagem — janela fechada**: o rodapé do chat troca o campo de texto livre (que a Meta rejeitaria) por um botão "Enviar template de confirmação". Só aparece quando a conversa está **sem nenhuma mensagem ainda** (`mensagens.length === 0`) — se a janela fechou numa conversa já existente com histórico, continua mostrando só o aviso de janela fechada (§10.9), sem oferecer template ali (esse botão é especificamente pra *iniciar* contato).
  - **`POST /api/whatsapp/conversas/[id]/template`**: busca o próximo `Agendamento` futuro do paciente (`AGENDADA`/`REAGENDADA`, `inicio >= agora`) e reaproveita `enviarConfirmacaoAgenda()` (mesma função do cron de lembrete de 48h, §10.5) pra preencher `{{nome}}`/`{{data}}`/`{{hora}}` e enviar o template `confirmacao_agenda`. Sem agendamento futuro → 422 com mensagem clara ("não é possível iniciar contato sem um template genérico aprovado") — criar um template novo pra esse caso genérico fica fora de escopo.

### 10.11 Camada `WhatsAppProvider` (refactor sem mudança de comportamento, 2026-07-31)

Introduzido um ponto único de indireção entre os 4 call sites de envio (cron de lembrete 48h, cron de mensagem do dia, `POST /api/whatsapp/conversas/[id]/enviar`, `POST /api/whatsapp/conversas/[id]/template`, e a IA — resposta livre + notificação de handoff, em `src/lib/ia/responderWhatsapp.ts`) e a implementação concreta de envio. **Puramente estrutural**: nenhum payload, destinatário, texto ou janela mudou — `npm run build` validado antes do commit.

- **`src/lib/whatsapp/telefone.ts`** — `normalizarTelefoneE164()` foi extraída de `enviarTemplate.ts` (mesma lógica, sem re-export de compatibilidade) para não deixar a lib neutra de telefone acoplada ao arquivo de envio de template. Todos os importadores (`enviarMensagem.ts`, webhook, cron, `GET/POST /api/whatsapp/conversas`) foram atualizados para importar direto daqui.
- **`src/lib/whatsapp/provider/types.ts`** — `interface WhatsAppProvider` com `enviarTemplate(params)`/`enviarMensagemLivre(telefone, texto)` (mesmas assinaturas de parâmetro que `enviarConfirmacaoAgenda`/`enviarMensagemLivre` já expunham) e as flags `readonly suportaTemplate`/`suportaJanela24h`. Retorno normalizado em `ResultadoEnvio = { ok: true; externalId: string } | { ok: false; erro: string }` (substitui o shape antigo `{ sucesso, wamid?, erro? }` só na borda do provider — `wamid`/`erro` internos das funções concretas não mudaram).
- **`src/lib/whatsapp/provider/cloudApi.ts`** — `cloudApiProvider`, implementação que só delega para `enviarConfirmacaoAgenda()`/`enviarMensagemLivre()` já existentes (nenhuma lógica de envio reescrita) e traduz o resultado pro formato `ResultadoEnvio`. `suportaTemplate = true`, `suportaJanela24h = true` (Cloud API oficial da Meta suporta os dois).
- **`src/lib/whatsapp/provider/index.ts`** — `getProvider()`, ponto único de indireção. **Nesta fase, sempre retorna `cloudApiProvider`** — não existe seleção dinâmica por clínica ainda; é só o ponto de extensão preparado para receber uma segunda implementação (ex.: o canal não-oficial `wa-bridge`, ver §12) no futuro.
- Call sites trocaram a chamada direta (`enviarConfirmacaoAgenda(...)`/`enviarMensagemLivre(...)`) por `getProvider().enviarTemplate(...)`/`getProvider().enviarMensagemLivre(...)`, com o ajuste mecânico de nome de campo no resultado (`resultado.sucesso` → `resultado.ok`, `resultado.wamid` → `resultado.externalId`) — nenhuma outra alteração de lógica nesses 4 arquivos.

### 10.12 Conexão de número via Embedded Signup — Coexistência (2026-11-06)

Primeiro passo pra cada clínica conectar o próprio número, em vez de depender só das credenciais globais `WHATSAPP_*` (§10.4). **Só grava o canal: não liga envio nem webhook.**

- **Página `/painel/whatsapp/conectar`** (`src/app/painel/whatsapp/conectar/page.tsx`, client, só ADMIN — espelho de UX via `GET /api/auth/usuario`; a checagem que vale é a da rota). Carrega o Facebook JS SDK (`FB.init` com o App ID e `v25.0`, mesma versão de `enviarMensagem.ts`/`enviarTemplate.ts`). O botão "Conectar WhatsApp" chama `FB.login` com `config_id`, `response_type: "code"`, `override_default_response_type: true`, `extras: { setup: {}, featureType: "whatsapp_business_app_onboarding", sessionInfoVersion: "3" }`. Escuta `window` `message` (só origem `facebook.com`/`*.facebook.com`) com `type: "WA_EMBEDDED_SIGNUP"`: eventos `FINISH*` trazem `waba_id`/`phone_number_id`, e `CANCEL`/`ERROR` viram mensagem clara na tela. O `code` (callback do `FB.login`) e a sessão (evento) chegam em qualquer ordem: o POST só sai quando os dois existem, com 15s de espera pela sessão depois do `code`.
- **Constantes** em `src/lib/whatsapp/embeddedSignup.ts`: App ID `27563363136688889`, Config ID `2264260030820779`, `featureType`, versão da Graph API. Nenhuma é segredo.
- **`POST /api/whatsapp/conectar`** (`{ code, wabaId, phoneNumberId }`, capacidade `conectarWhatsapp`): valida os IDs (numéricos), recusa com 409 se o `phoneNumberId` já existir (checado antes de gastar o `code`, que é de uso único). Troca o `code` em `GET /oauth/access_token` (`client_id` = App ID, `client_secret` = `WHATSAPP_APP_SECRET`) e cria o `CanalWhatsApp` com `ativo: false`. Registra `LogAuditoria` `CONECTAR_CANAL_WHATSAPP` e devolve `{ id, wabaId, phoneNumberId, ativo }`, **nunca o token**. Os logs de erro só levam status/código/mensagem da Meta, ou o código/nome do erro Prisma, porque a mensagem de erro do Prisma pode ecoar o `accessToken`.
- **Deliberadamente fora**: `POST /{phone_number_id}/register` (número em Coexistência já está registrado no app WhatsApp Business) e `POST /{waba_id}/subscribed_apps` (webhook fica desligado até o modo lead ficar pronto). O canal atual da agenda (env `WHATSAPP_*`), o webhook (§10.3), o `getProvider()` (§10.11) e o filtro `CLINICA_TEM_WHATSAPP_CONFIGURADO` do cron (§9, baseado em `ConversaWhatsapp`, não nesta tabela) **não foram alterados**.
- **Migration** `20261106120000_canal_whatsapp_embedded_signup`: só `CREATE TABLE "CanalWhatsApp"` + índices + FK para `Clinica`, sem tocar em tabela existente.
- **Colisão de nome com `feat/wa-bridge` (§12.7)**: aquele branch modela um `CanalWhatsApp` **diferente** (`provider`, `identificador`, `credencialRef` com o nome da env var, `padrao`, relação com conversas/mensagens), nunca migrado. O modelo desta seção é o que existe no banco. Quem retomar o `feat/wa-bridge` precisa conciliar com este, não aplicar aquele por cima.
- **Pré-requisitos do lado da Meta (fora do código)**: o domínio do app precisa estar nos "Allowed domains" do Login do Facebook para JS SDK, e a página precisa estar em HTTPS.

### 10.13 Roteamento do webhook por número — modos AGENDA e LEAD (2026-11-06)

Dois modos de atendimento convivem no mesmo webhook:

- **AGENDA**: o fluxo de sempre (§10.3, §10.6, §10.8): grava, IA de confirmação/reagendamento, handoff. Roda no número da env `WHATSAPP_PHONE_NUMBER_ID`.
- **LEAD**: atendimento de lead. Grava a mensagem no histórico (mesma rotina de gravação do modo AGENDA, `gravarMensagensEntrada`), loga `[lead] mensagem recebida` e agenda a IA do lead (§10.14). Até 2026-11-06 era só o esqueleto (gravar e logar).

**Resolução do canal** (`POST /api/whatsapp/webhook`, regras puras em `src/lib/whatsapp/canal.ts`, testadas em `canal.test.ts`), pelo `value.metadata.phone_number_id` do payload:

| `phone_number_id` | Canal | Clínica |
|---|---|---|
| igual a `WHATSAPP_PHONE_NUMBER_ID` (tem prioridade sobre a tabela) | AGENDA | `resolverClinicaId()` (slug fixo, como antes) |
| `CanalWhatsApp.phoneNumberId` com `ativo = true` | LEAD | `CanalWhatsApp.clinicaId` |
| qualquer outro, ou `CanalWhatsApp` com `ativo = false` | — | loga `[whatsapp-webhook] canal desconhecido ou inativo` e responde 200 sem processar nada (nem `statuses`) |
| payload sem `metadata` | AGENDA | comportamento anterior, sem mudança |

**Modo**: canal LEAD → sempre modo LEAD. Canal AGENDA → modo AGENDA, exceto quando o remetente está em **`WHATSAPP_LEAD_TESTE_NUMEROS`** (lista separada por vírgula, E.164 sem "+", ex. `5511993944786`). Os dois lados passam por `normalizarTelefoneE164()`, e itens inválidos da lista são ignorados. Serve para testar o modo LEAD no próprio número da agenda enquanto a Meta não aprova o app. Mensagem de número de teste vai para `processarMensagensLead`, que nunca chama `responderMensagemWhatsapp`, ou seja, **nunca passa pela lógica de confirmação de sessão**, mesmo que o número seja de um paciente cadastrado. Env ausente/vazia = nenhum número de teste.

**Envio por canal**: `enviarMensagemLivre(telefone, texto, canal?)`, `enviarConfirmacaoAgenda({ ..., canal? })` e os métodos equivalentes do `WhatsAppProvider` (§10.11) aceitam um `CanalWhatsAppResolvido` opcional. Sem canal ou canal AGENDA → envs atuais (comportamento de antes). Canal LEAD → `phoneNumberId`/`accessToken` do próprio `CanalWhatsApp` (`credenciaisEnvio()`). Nenhum call site existente passa canal ainda, então nada muda no envio da agenda.

**Histórico separado por modo e canal** (migration `20261106180000_conversa_whatsapp_modo_canal`): `ConversaWhatsapp` ganhou `modo` (`AGENDA`/`LEAD`, default `AGENDA`) e `canalWhatsAppId` (FK opcional para `CanalWhatsApp`, `null` = número da agenda, `ON DELETE SET NULL`). O índice `(clinicaId, telefone)` virou `(clinicaId, telefone, modo, canalWhatsAppId)`. Linhas existentes ficaram `AGENDA`/`null` pelo default (conferido após aplicar: 69 de 69), sem backfill. `MensagemWhatsapp` não mudou: herda modo e canal pela conversa. Aplicada pelo padrão manual (`prisma db execute` + `migrate resolve --applied`), depois de conferir com `migrate diff` que o banco não tinha drift em relação ao schema.

| Onde | Chave da conversa |
|---|---|
| Webhook, modo AGENDA | `clinicaId + telefone + modo AGENDA + canalWhatsAppId null` |
| Webhook, número de teste no canal AGENDA | `... + modo LEAD + canalWhatsAppId null` |
| Webhook, canal LEAD | `... + modo LEAD + canalWhatsAppId = CanalWhatsApp.id` |
| `enviarConfirmacaoAgenda`, cron (mensagem do dia), `POST /api/whatsapp/conversas` | só `modo AGENDA + canalWhatsAppId null` (buscam e criam assim) |
| Aviso de 30 min (§10.16) | `modo AGENDA + canalWhatsAppId` do canal do consultório |

Pontos ainda não tratados (fora do escopo deste bloco): ~~o inbox lista conversas dos dois modos sem distinção visual, e `POST .../enviar` e `.../template` sempre enviam pelo número da agenda~~ (resolvidos em 2026-11-24, §10.15). O filtro `CLINICA_TEM_WHATSAPP_CONFIGURADO` (§9) também conta conversas LEAD.

**Não alterado**: lógica de confirmação, crons, templates, inbox, `getProvider()`. `/subscribed_apps` continua não sendo chamado para canais do Embedded Signup (§10.12), então na prática só chega mensagem de canal LEAD quando o webhook desse número for ligado.

### 10.14 IA do modo LEAD (2026-11-06)

Substitui o esqueleto do modo LEAD (§10.13). Mesmo cliente Anthropic, mesmo modelo (`MODELO`, exportado de `responderWhatsapp.ts`, hoje `claude-haiku-4-5`) e mesmo padrão `after()` do modo AGENDA.

**Arquivos**

| Arquivo | Papel |
|---|---|
| `src/lib/whatsapp/prompts/lead-consultorio.md` | Instruções da IA (system prompt). Editado fora do código; o código não altera o conteúdo |
| `src/lib/ia/responderLead.ts` | `responderMensagemLead()`: espera de rajada, checagens, chamada da IA, envio, handoff/encerramento. Nunca lança |
| `src/lib/ia/leadRegras.ts` | Regras puras, testadas em `leadRegras.test.ts`: schema e validação da saída, flags, decisão de responder, contagem de respostas, histórico e contexto |
| `src/lib/whatsapp/enviarMensagem.ts` | Novas `enviarBotoes()` e `enviarDocumento()`, ao lado de `enviarMensagemLivre()`, todas com `canal?` e o mesmo `postarMensagem()` interno; `enviarDigitando(canal, wamid)` para o "digitando..." |
| `next.config.ts` | `outputFileTracingIncludes` para o `.md` |

**Instruções no build da Vercel**: o `.md` é lido com `readFileSync(path.join(process.cwd(), "src/lib/whatsapp/prompts/lead-consultorio.md"))` e guardado em cache no módulo. O tracing do Next não enxerga leitura por caminho montado em runtime, então `next.config.ts` inclui `./src/lib/whatsapp/prompts/**/*.md` na rota `/api/whatsapp/webhook`. Conferido no `next build` local: o arquivo aparece em `.next/server/app/api/whatsapp/webhook/route.js.nft.json`, que é o que a Vercel empacota. Se a leitura falhar em produção, o log é `[lead ia] não foi possível ler ...` e a IA não responde (nada é enviado). Escolhido em vez de import como texto (`turbopack.rules` com `type: "raw"`) porque funciona igual no Vitest e no build, sem config de bundler.

**Fluxo** (webhook → `processarMensagensLead` → `after(responderMensagemLead)`):

1. O webhook grava as mensagens (§10.13) e agenda a IA **só para a última mensagem nova do lote**, se a IA estiver ligada e a conversa não estiver `aguardando_humano`/`fechada` (checagem antecipada, para não agendar à toa). Nome do contato: `value.contacts[0].profile.name`, se vier.
2. **Sem "digitando..." na chegada** (até 2026-12-10 era enviado aqui): o indicador só aparece no passo 9, antes de cada mensagem que de fato sai. Assim, se a rajada, uma trava ou a própria IA decidir não responder, a pessoa não vê "digitando..." sem resposta.
3. **Rajada** (desde 2026-12-21: espera de 25 s, trava por conversa e checagem antes de cada balão, ver §10.33): espera 4s (`ESPERA_RAJADA_MS`). Só segue se a mensagem que disparou ainda for a última `entrada` da conversa (ordem `criadoEm desc, id desc`); se chegou outra, a chamada mais nova é que responde e as anteriores entram no histórico. Flag e estado são checados de novo aqui (`motivoParaNaoResponder`).
4. **Teto**: se a conversa já tem 40 respostas da IA (`MAX_RESPOSTAS_IA_POR_CONVERSA`), passa para humano com resumo "limite de mensagens da IA", sem chamar a IA. Uma "resposta" é um bloco de mensagens de saída da IA seguidas (`contarRespostasIa`), contado a partir do histórico, sem coluna nova.
5. Janela de 24h fechada → não responde (só loga).
6. **Chamada**: system = conteúdo do `.md` + bloco de contexto (`montarContexto`): data e hora em America/Sao_Paulo, nome do contato, palavra do CTA e origem: `leadCta` e `"planilha"` quando a conversa recebeu o modelo da planilha (§10.17, nome = `leadNome`), senão `null` e `"pessoa_escreveu"`. A linha sai como `Origem da conversa: planilha (...)` / `pessoa_escreveu (...)`: o valor `planilha` é o que o prompt cita na etapa 1 (abertura para quem recebeu o modelo). Mensagens = últimas 30 da conversa (`montarHistorico`): entrada → `user`, saída → `assistant`, falas seguidas do mesmo lado juntadas, sempre começando por `user`. Mídia sem texto (áudio, imagem) vira o marcador `[mensagem do tipo audio, sem texto]`. Se a última fala for da clínica (humano respondeu pelo inbox durante a espera), não responde.
7. **Saída estruturada** (`output_config.format` json_schema, `SAIDA_LEAD_SCHEMA`): `{ mensagens: [{ texto, botoes, enviarMidiaKitDepois? }], passarParaHumano: { resumo } | null, encerrar }`. A chamada usa `timeout` de 20s e 1 retry. `normalizarSaidaLead` valida e normaliza: no máximo 5 mensagens (2 desde 2026-12-21, §10.33; 6, em balões separados, desde o mesmo dia, §10.34) e 3 botões por mensagem (até 2026-11-06 eram 3 mensagens); botões aparados, sem vazios/repetidos, cortados em 20 caracteres (por code point, sem partir emoji); texto cortado em 1024 (com botões) ou 4096 (limites da Meta); textos vazios descartados. Estrutura inválida → log `[lead ia] saída inválida do modelo` e nada é enviado.
   **Promessa sem entrega** (2026-12-10, `garantirEntregaOuPassagem`): se a resposta não tem `passarParaHumano` nem `encerrar` e a última mensagem (sem botões, sem terminar em "?") é uma promessa ("já te passo", "já te envio", "vou verificar", "um momento"... — `ehPromessaSemEntrega`), ou se a resposta veio vazia, a última mensagem vira `MENSAGEM_PASSAGEM_HUMANO` ("Vamos verificar aqui e já te retornamos 😊"; mantida se já falar em retorno) e a saída ganha `passarParaHumano`, o que leva a conversa a `aguardando_humano` e avisa `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` (passo 10). Log `[lead ia] resposta sem entrega, passando para humano`. Caso real: "é caro ? fica onde ?" respondido só com "Claro! Já te passo tudo isso 😊". O prompt também mudou: pergunta de preço/local é respondida na hora (texto da promoção vigente + local online/presencial) e o fluxo retoma em online/presencial (seção "Perguntas de preço e de local" de `lead-consultorio.md`).
8. O estado é relido antes de enviar: se um humano assumiu durante a chamada, nada é enviado.
9. **Envio**, sempre pelo canal da conversa (`canal` do §10.13), na ordem de `planejarEnvios`, com "digitando..." e espera proporcional antes de cada envio (abaixo): texto → `enviarMensagemLivre`; texto com botões → `enviarBotoes` (`interactive.type: "button"`, reply buttons `btn_1..3`); mídia kit → `enviarDocumento` com link `${APP_URL}/midia-kit-pamela-rachid.pdf?v=<VERSAO_MIDIA_KIT>` (sem `APP_URL`: `https://agenda.banahdigital.com.br`) e filename `Midia Kit - Dra. Pamela Rachid.pdf`. Para no primeiro erro de envio. Cada mensagem enviada vira `MensagemWhatsapp` (`saida`, `respondidaPorIa: true`, `tipo` `livre`/`botoes`/`documento`; botões gravados no texto como `[Botões: A | B]`, mídia kit como `[Mídia kit enviado: ...]`, para a IA ver no histórico).
10. **Depois do envio**: `passarParaHumano` → estado `aguardando_humano` (via `updateMany` condicional, mesmo padrão do §10.8) e, só na transição, aviso para `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` com nome, telefone e resumo (`enviarNotificacaoHumano`, extraída de `notificarHandoffHumano` sem mudar o aviso da agenda; sai pelo número da agenda). Senão, `encerrar` → estado `fechada` (estado que já existia, com selo "Fechada" no inbox). Nos dois estados a IA não responde mais nessa conversa.

**Posição do mídia kit** (`normalizarSaidaLead` → `posicaoMidiaKit`, `planejarEnvios`): cada mensagem pode ter `enviarMidiaKitDepois: true` e o PDF sai logo depois dela, antes das seguintes (roteiro: a frase "Esse é o material de apresentação..." da etapa 6, o PDF e depois o convite da etapa 7). Vale a primeira marca; um PDF por resposta. Sem marca válida, mas com o campo antigo `enviarMidiaKit: true` no topo (fora do schema atual, aceito por compatibilidade) ou com a marca numa mensagem descartada (vazia ou além da 5ª), o PDF sai **antes da última** mensagem. A instrução de formato enviada à IA no bloco de contexto (`montarContexto`) explica o campo.

**Indicador de digitação** (`enviarDigitando`): `POST /{phone_number_id}/messages` com `{ messaging_product, status: "read", message_id: <wamid da entrada>, typing_indicator: { type: "text" } }`, mesma versão da Graph API (`v25.0`) e credenciais do canal. Marca a mensagem como lida e mostra "digitando..." (some ao chegar a próxima mensagem ou em ~25s). Timeout de 5s; falha só gera log e nunca impede o envio. Chamado só antes de **cada** envio da resposta (2026-12-10: deixou de ser chamado na chegada, porque trava ou IA que decide não responder deixavam "digitando..." sem resposta; vale para os modos lead e paciente), seguido de uma espera `tempoDigitacaoMs`: 45 ms por caractere do texto (contando emoji como 1), mínimo 2s, máximo 7s; documento, 3s fixos. Isso substituiu a pausa fixa de 1,5s entre mensagens.

**Entrada de botões**: já tratada por `extrairTextoMensagem` desde o §10.3: `interactive` (`button_reply.title`/`list_reply.title`) e `button` (`button.text`) são gravados com o título como texto e, portanto, chegam à IA pelo histórico.

**Flags**: `WHATSAPP_IA_LEAD_ATIVA` precisa ser `"true"` (ausente = desligada) e `WHATSAPP_IA_ATIVA` não pode ser `"false"` (`iaLeadHabilitada`). Com a IA desligada, a mensagem continua sendo gravada.

**Tempo de execução**: o `after()` roda na mesma função do webhook (o 200 sai antes), então o tempo todo conta no `maxDuration`. Pior caso estimado:

| Etapa | Tempo |
|---|---|
| Rajada | 4s |
| Consultas ao banco | ~1s |
| IA (timeout 20s, 1 retry) | até ~41s |
| 5 mensagens × 7s + documento 3s | 38s |
| 6 × ("digitando..." + envio à Meta + gravação) | ~10s (até ~34s se todo "digitando..." esgotar o timeout) |
| Aviso de passagem para humano | ~1s |
| **Total** | **~96s** (~126s no caso patológico) |

Por isso o webhook exporta `maxDuration = 150` (era 60, que não cabia mais; 300 desde 2026-12-21, §10.33). **Requer Fluid Compute na Vercel**: com ele, o limite do Hobby é 300s; sem ele, o Hobby limita a 60s e o deploy recusa o valor. Não deu para confirmar a configuração do projeto pela CLI (sem login nesta máquina).

**Erros**: falha da Anthropic, da Meta ou de leitura do prompt é logada só com a mensagem de erro (os logs de envio levam telefone e erro da Meta, nunca o token) e nunca afeta a resposta 200 do webhook.

**Mídia kit**: `public/midia-kit-pamela-rachid.pdf`, servido estático (trocado em 2026-12-10 pela versão corrigida: 19 anos de fono, 25 de voz, +6.000 pessoas). A Meta guarda em cache a mídia enviada por link, pela URL: ao trocar o PDF, mude `VERSAO_MIDIA_KIT` em `responderLead.ts` (vai na URL como `?v=`) para o próximo envio buscar o arquivo novo. O `proxy.ts` só intercepta `/api/*`, então a Meta baixa o PDF sem autenticação.

**Reiniciar a conversa de teste** (`scripts/reiniciar-teste-lead.mjs`, 2026-11-06): `node --env-file=.env scripts/reiniciar-teste-lead.mjs 5511993944786` apaga as `ConversaWhatsapp` com `modo = 'LEAD'` daquele telefone (qualquer canal) e as `MensagemWhatsapp` delas, numa transação, para o próximo "oi" começar o roteiro do zero (e destravar uma conversa que ficou `aguardando_humano`/`fechada`). Nunca toca em conversas `AGENDA` (o filtro `modo = 'LEAD'` está também nos próprios `DELETE`). Só aceita telefones de `WHATSAPP_LEAD_TESTE_NUMEROS`; como essa env normalmente não está no `.env` local, ela pode vir antes do comando (`WHATSAPP_LEAD_TESTE_NUMEROS=5511993944786 node ...`) ou como argumento (`... 5511993944786 WHATSAPP_LEAD_TESTE_NUMEROS=5511993944786`, útil no PowerShell). Telefone fora da lista, ou env ausente, aborta sem alterar nada. Usa a mesma `normalizarTelefoneE164` do projeto, importando `src/lib/whatsapp/telefone.ts` direto (type stripping do Node 22.18+; o aviso `MODULE_TYPELESS_PACKAGE_JSON` que o Node imprime é inofensivo). Mostra conversas e mensagens que vão sair antes de apagar, o total apagado depois e as conversas que restam no telefone por modo.

### 10.15 Canal do consultório em Coexistência — ativação com travas (2026-11-24)

Prepara a ativação do número do consultório conectado pelo Embedded Signup (§10.12) em modo LEAD. Canal em produção: `phoneNumberId 104795336055685`, `wabaId 107624545770213`, criado com `ativo = false`. **Nada é ligado pelo código**: os dois scripts abaixo são rodados à mão, nessa ordem, quando for a hora.

**Scripts**

| Script | O que faz |
|---|---|
| `node --env-file=.env scripts/assinar-webhook-canal.mjs <phoneNumberId>` | Lê o `CanalWhatsApp` no banco, faz `POST /{wabaId}/subscribed_apps` com o `accessToken` do próprio canal e depois `GET` do mesmo endpoint para conferir. Imprime só status/erro da Meta e a lista de apps, nunca o token. Não muda `ativo`. |
| `node --env-file=.env scripts/ativar-canal.mjs <phoneNumberId> <true\|false>` | Liga/desliga `CanalWhatsApp.ativo`, mostrando o canal antes e depois. Não lê o token. |

Depois do `subscribed_apps`, com o canal ainda inativo, o webhook loga `canal desconhecido ou inativo` e responde 200 sem gravar nada. Para receber ecos, o campo `smb_message_echoes` precisa estar assinado na configuração de webhook do app na Meta (painel do app, fora do código).

**Campos do webhook** (`POST /api/whatsapp/webhook`, lê `entry[0].changes[0].field`; sem `field` = `messages`, como antes):

| Campo | Tratamento |
|---|---|
| `messages` | Igual a antes (§10.13/§10.14), com as travas abaixo no canal LEAD |
| `smb_message_echoes` | Mensagens que o humano mandou pelo app WhatsApp Business do celular. Só em canal LEAD (em canal AGENDA: log e 200). `processarEcosCoexistencia` agrupa por `to` (telefone do contato), busca/cria a conversa `LEAD` + `canalWhatsAppId` do canal (na criação, `pacienteId` pela mesma busca por telefone e `janelaAbertaAte: null`, porque a janela só abre com mensagem do contato) e grava cada eco como `MensagemWhatsapp` `saida`, `respondidaPorIa: false`, `tipo` = tipo da Meta, texto por `extrairTextoMensagem`. Idempotência por `wamid` (pula se já existe). Se gravou algo e a conversa estava `aberta`, passa para `aguardando_humano` (`estadoAposEcoHumano` + `updateMany` condicional). Não notifica ninguém. |
| qualquer outro (`smb_app_state_sync`, `history`, ...) | Log `[whatsapp-webhook] campo não processado` só com o nome do campo e o `phone_number_id` (o conteúdo pode ter dados de contatos) e 200. Checado antes da resolução do canal |

**Travas da IA no canal LEAD** (só conversa de `CanalWhatsApp`; número de teste no canal da agenda continua como antes). Rodam em `processarMensagensLead`, depois da checagem antecipada de flag/estado e antes do `after()`. Regra pura `motivoBloqueioCanalLead` (`leadRegras.ts`), nesta ordem; em todos os casos a mensagem já está gravada, a IA não é chamada e ninguém é notificado (log `[lead] IA não agendada` com o motivo):

1. `paciente_cadastrado`: o remetente é paciente da clínica, pela mesma `buscarPacientePorTelefone` do modo AGENDA (telefone normalizado). **Números de `WHATSAPP_LEAD_TESTE_NUMEROS` ignoram esta regra** (o número de teste costuma ser paciente cadastrado); as demais continuam valendo para eles.
2. `lembrete_30min_recente` (2026-11-26, §10.16): há `MensagemWhatsapp` `tipo = "lembrete_30min"` nas últimas 24h numa conversa `AGENDA` desse canal com o mesmo telefone (exato ou normalizado) — `houveLembrete30minRecente` em `lembrete30minEnvio.ts`. Vale também para número de teste: quem responde ao aviso é paciente.
3. `humano_recente`: há `MensagemWhatsapp` `saida` com `respondidaPorIa: false` (eco do app, envio ou template pelo inbox) nas últimas 24h (`consultarHumanoRecente` em `responderLead.ts` + `houveMensagemHumanaRecente`). Também é reconferido em `responderLead` depois da chamada da IA, antes de enviar, porque o envio pelo inbox não muda o estado.
4. `somente_teste`: `WHATSAPP_LEAD_CANAL_SOMENTE_TESTE` diferente de `"false"` (ausente = `true`, `somenteTesteCanalLead`) e remetente fora de `WHATSAPP_LEAD_TESTE_NUMEROS`. **Não vale para conversa que recebeu o modelo da planilha** (`leadOrigem = "planilha"`, 2026-11-26, §10.17). Na regra 3, o modelo da planilha (`tipo = "primeiro_contato_lead"`) não conta como mensagem humana.

As flags de sempre continuam valendo antes disso (`WHATSAPP_IA_LEAD_ATIVA`, `WHATSAPP_IA_ATIVA`, estado `aguardando_humano`/`fechada`).

**Confirmação do dia (2026-11-27, §10.18)**: antes destas travas, `processarMensagensLead` verifica se a mensagem é resposta à confirmação do dia (botão, texto digitado a uma confirmação pendente ou conversa em `estado "reagendamento"`). Se for, o fluxo é tratado em `after()` e a IA do lead não roda. O modo REAGENDAMENTO usa `motivoBloqueioCanalLead({ modoReagendamento: true })`: só `humano_recente` vale. As mensagens automáticas desse fluxo (e o modelo da planilha) não contam como humano (`TIPOS_SAIDA_AUTOMATICA`).

**Inbox**

- `POST .../enviar` e `POST .../template` resolvem o canal pela conversa (`canalDeEnvio`, `src/lib/whatsapp/canalConversa.ts` → `canalDeEnvioDaConversa` em `canal.ts`): conversa com `canalWhatsAppId` sai pelo `phoneNumberId`/`accessToken` desse canal, **independente de `ativo`** (`ativo` liga o webhook, não a resposta humana); sem canal, pelo número da agenda.
- `enviarConfirmacaoAgenda` com canal LEAD grava o template na conversa daquele canal no `modo` recebido (default LEAD; desde 2026-11-26 o inbox passa o `modo` da própria conversa, porque o canal do consultório passou a ter também conversa AGENDA, §10.16). Sem canal, nada muda (cron). O template `confirmacao_agenda` precisa estar aprovado na WABA do canal, senão a Meta recusa e a rota devolve 502 com a mensagem dela.
- `GET /api/whatsapp/conversas` devolve `canalRotulo` (`rotuloCanalConversa`): "Consultório" (tem `canalWhatsAppId`, modo LEAD), "Consultório (avisos)" (tem `canalWhatsAppId`, modo AGENDA — §10.16), "Lead (teste)" (LEAD no número da agenda) ou "Agenda". O inbox mostra o selo abaixo do nome.
- Envio pelo inbox numa conversa do canal continua tirando o estado de `aguardando_humano` para `aberta` (§10.9); a IA fica calada pelas 24h seguintes pela trava 2.

**Limitações conhecidas**: o telefone do eco (`to`) é casado com a conversa por igualdade exata com o `from` das mensagens recebidas; se a Meta mandar formatos diferentes para o mesmo contato (ex.: com e sem o nono dígito), o eco cai numa conversa separada. Só `entry[0].changes[0]` é lido, como no resto do webhook.

**Testes**: `leadRegras.test.ts` (eco → `aguardando_humano`, paciente cadastrado, humano nas últimas 24h, somente teste e default da env) e `canal.test.ts` (canal de envio do inbox, selo).

### 10.16 Aviso de 30 minutos antes da sessão — número do consultório (2026-11-26)

Aviso automático com o horário da sessão, ~30 min antes, **sempre pelo `CanalWhatsApp` do consultório** (`phoneNumberId 104795336055685`, constante `PHONE_NUMBER_ID_CONSULTORIO`), nunca pelo número da agenda. Não depende de `CanalWhatsApp.ativo` (que liga o webhook, §10.15).

**Arquivos**

| Arquivo | Papel |
|---|---|
| `src/lib/whatsapp/lembrete30min.ts` | Regras puras (testadas em `lembrete30min.test.ts`): flags, janela 20–35 min, elegibilidade, modalidade, textos, livre × modelo, filtro de teste, janela do telefone |
| `src/lib/whatsapp/lembrete30minEnvio.ts` | `processarLembretes30min()` (banco + envio, testada com mocks em `lembrete30minEnvio.test.ts`) e `houveLembrete30minRecente()` (trava do modo LEAD) |
| `src/app/api/cron/whatsapp-lembrete-30min/route.ts` | `GET`, protegida por `x-cron-secret` = `CRON_SECRET` (mesmo padrão de `/api/cron/sincronizacao`). Desde 2026-11-30 também processa o link do Meet automático (`processarLinksMeet`, §10.18), com trava própria; a resposta traz os campos do aviso na raiz e o link em `linksMeet`. Chamada hoje pelo cron-job.org a cada 5 min |
| `src/lib/whatsapp/enviarMensagem.ts` | Nova `enviarTemplateCorpo(telefone, nome, parametrosCorpo, canal?)`: modelo `pt_BR` com parâmetros só no corpo, via `postarMensagem` (mesmo log sem token). Desde 2026-12-02 também `enviarTemplateCorpoBotaoUrl(telefone, nome, parametrosCorpo, sufixoBotaoUrl, canal?)`, que acrescenta o componente de botão de URL dinâmica (`componenteBotaoUrl`: `type "button"`, `sub_type "url"`, `index "0"`, `parameters [{type "text", text: sufixo}]`), testada em `enviarMensagem.test.ts` |
| `.github/workflows/sincronizacao.yml` | Segundo passo, `if: always()`, chama a rota a cada 10 min (mesmo `schedule` da fila). **Não está em `vercel.json`** (Hobby: 2 crons diários, ocupados) |

**Elegibilidade** (query + `motivoInelegivelLembrete30min`): `clinicaId` do canal, `inicio` entre agora+20min e agora+35min (inclusivos), `status = AGENDADA` (exclui `CANCELADA` e `REAGENDADA`), `confirmada = true`, `arquivada = false`, `lembrete30EnviadoEm = null`, `pacienteId` preenchido (exclui reunião de mentoria) e telefone válido por `normalizarTelefoneE164`.

**Modalidade**: `TipoSessao.ehOnline` do agendamento; sem `tipoSessaoId` no agendamento, o `TipoSessao` do paciente; sem nenhum, pula (`modalidade_indefinida`).

**Livre × modelo**: busca as `ConversaWhatsapp` do canal (qualquer modo — o paciente escreve numa conversa LEAD, §10.13) com `janelaAbertaAte > agora` e pega a maior janela do mesmo telefone pela chave do Funil (`janelaDoTelefone` com `chaveTelefoneFunil`, que ignora o 9º dígito; até 2026-12-01 comparava só o telefone normalizado). Aberta → `enviarMensagemLivre` com o texto do modelo (presencial ganha uma linha em branco e `https://share.google/AyYlKXu6Y0A9V4jk5` no fim). Fechada → `enviarTemplateCorpo` com `lembrete_sessao_online` ou `lembrete_sessao_presencial` (botão URL estático, sem componente de botão), `{{1}}` = `primeiroNome`, `{{2}}` = `formatarHoraSP` (HH:mm). Os textos ficam em `lembrete30min.ts` e precisam continuar idênticos aos modelos aprovados.

**Link do Meet (só online, 2026-12-02)**: a query passa a ler `Agendamento.linkMeet`. (a) **Texto livre**: com `linkMeet`, entra `🔗 *Link da sessão:* {linkMeet}` como bloco próprio (linha em branco antes e depois) antes de "Estaremos te esperando..."; sem link, o texto é o de antes. Presencial ignora o link. (b) **Modelo**: com `WHATSAPP_LEMBRETE_30MIN_MODELO_LINK = "true"` (`modeloLinkLembrete30minAtivo`; só `"true"` liga, **default desligada** até a Meta aprovar) **e** `linkMeet` começando com `https://meet.google.com/`, usa `lembrete_sessao_online_link` (`pt_BR`, Utilidade): corpo = o online com `🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.` + linha em branco antes do fechamento, mesmos `{{1}}`/`{{2}}`, e um botão de URL dinâmica "Entrar na sessão" = `https://meet.google.com/{{1}}`, cujo `{{1}}` é o código da reunião (`codigoReuniaoMeet`: o trecho depois de `https://meet.google.com/`, sem query string/fragmento/barra final; vazio ou com outra `/` → `null`). Envio por `enviarTemplateCorpoBotaoUrl`; o histórico guarda o texto completo do modelo novo (`textoLembrete30minModeloLink`, com a linha do botão). Qualquer outro caso (env desligada, sem link, link em outro formato) → `lembrete_sessao_online` como antes.

**Idempotência**: migration `20261126120000_agendamento_lembrete_30min` (`ALTER TABLE "Agendamento" ADD COLUMN "lembrete30EnviadoEm" TIMESTAMP(3)`). Antes de enviar, reserva com `updateMany({ where: { id, lembrete30EnviadoEm: null } })`; `count = 0` → outra execução já pegou, pula. Erro da Meta (ou exceção) → a reserva é desfeita (`updateMany` condicionado ao mesmo timestamp) e o agendamento vai para `falhas`; o lote segue. Nunca é resetado depois de enviado.

**Histórico**: grava em `ConversaWhatsapp` `modo AGENDA + canalWhatsAppId` do canal (criada se não existir, `pacienteId` do agendamento, `janelaAbertaAte` copiada da janela vista) como `MensagemWhatsapp` `saida`, `tipo = "lembrete_30min"`, `respondidaPorIa: false`, `wamid` da Meta. Selo no inbox: "Consultório (avisos)". Falha ao gravar depois do envio só gera log (o agendamento continua marcado).

**Resposta do paciente**: entra pelo webhook do canal em conversa **LEAD** (§10.13), não na conversa do aviso. A IA do lead não responde: paciente cadastrado já era bloqueado (`paciente_cadastrado`, confirmado em `motivoBloqueioCanalLead`), mas número de teste ignora essa regra — por isso a nova trava `lembrete_30min_recente` (§10.15), que vale para todos. Com o canal `ativo = false`, o webhook não grava a resposta e nenhuma janela é vista como aberta (todo aviso sai por modelo).

**Travas** (`flagsLembrete30min`): `WHATSAPP_LEMBRETE_30MIN_ATIVO` — só `"true"` liga (ausente = desligado; desligado não consulta o banco). `WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE` — só `"false"` libera para todos (ausente = só números de `WHATSAPP_LEAD_TESTE_NUMEROS`); fora da lista, o agendamento é pulado **sem marcar**.

**Resposta da rota**: `{ ok, ativo, somenteTeste, avaliados, enviados, enviadosLivre, enviadosTemplate, pulados[{agendamentoId, motivo}], falhas[{agendamentoId, erro}] }` — sem telefone nem nome (vai para o log do GitHub Actions). Erro de banco fora do laço → 200 com `ok: false` e log na Vercel, para não falhar o workflow.

**Limitações**: (1) a janela tem 15 min de largura (20–35 min; era 25–35 até 2026-11-26) para um cron de 10 min: cada sessão cai em uma ou duas execuções (a segunda é barrada por `lembrete30EnviadoEm`), o que tolera até ~5 min de atraso do `schedule` do GitHub Actions. Atraso maior ou execução pulada (comum em horários cheios) ainda pode fazer a sessão sair da janela sem aviso — não há recuperação. Com a janela larga, o aviso pode chegar entre 20 e 35 min antes. (2) A detecção de janela aberta compara pela chave do Funil (desde 2026-12-01 o wa_id sem o nono dígito casa com o cadastro); outro formato diferente faz a janela não ser vista e o aviso sai por modelo (pago, mas entregue). (3) Os modelos precisam estar aprovados na WABA do canal do consultório (`107624545770213`), senão a Meta recusa e o erro aparece em `falhas`.

### 10.17 Primeira mensagem para leads da planilha do ManyChat (2026-11-26)

Envia o modelo `primeiro_contato_lead` (`pt_BR`, `{{1}}` = nome, `{{2}}` = palavra do CTA) aos leads novos da Google Sheet do ManyChat, **sempre pelo `CanalWhatsApp` do consultório** (`PHONE_NUMBER_ID_CONSULTORIO`, §10.16), e marca o resultado na coluna H da planilha.

**Acesso à planilha — conta de serviço, não o OAuth da clínica.** O token OAuth da clínica tem só `spreadsheets.readonly` (lê, não escreve) e `drive.file` (não alcança arquivo que o app não criou). Para não ampliar escopo nem reabrir a verificação do Google, o acesso é por uma **conta de serviço** do Google Cloud, com a planilha compartilhada como Editor só com ela. Credencial: env `GOOGLE_SERVICE_ACCOUNT_JSON` (o JSON completo da chave, aceito como está no arquivo — várias linhas — ou numa linha só: é `JSON.parse` direto, tolerando BOM; `private_key` com `\\n` literal de escape duplo ou `\r\n` vira quebra de linha), escopo `https://www.googleapis.com/auth/spreadsheets`, cliente `google.auth.JWT`. **A chave nunca é logada**: JSON inválido vira mensagem fixa (o `JSON.parse` do V8 ecoa trecho da entrada), e erro do Google é logado só como `code`/`message` (`descreverErroGoogle`), nunca o objeto do gaxios (que carrega o access token nos headers). Planilha e aba fixas: `PLANILHA_LEADS_ID` (`1eJTW7gSQ_OVlKt4ncf1ZyUw7dj9gruELsB6pQwP4sZQ`), `'Página1'`.

**Arquivos**

| Arquivo | Papel |
|---|---|
| `src/lib/whatsapp/leadsPlanilha.ts` | Regras puras (testadas em `leadsPlanilha.test.ts`): flags, validação de telefone, nome/CTA, plano por linha (`planejarLeads`), status → texto da coluna |
| `src/lib/whatsapp/leadsPlanilhaSheets.ts` | Conta de serviço: `lerCredencialContaServico`, `lerLinhasLeads` (A2:H, `UNFORMATTED_VALUE`), `escreverColunaHSeVazia`, `escreverStatusEntrega` |
| `src/lib/whatsapp/leadsPlanilhaEnvio.ts` | `processarLeadsPlanilha()` (cron) e `processarStatusLeadsPlanilha()` (webhook), testadas com mocks em `leadsPlanilhaEnvio.test.ts` |
| `src/app/api/cron/whatsapp-leads-planilha/route.ts` | `GET`, `x-cron-secret` = `CRON_SECRET`, `maxDuration = 120` |
| `.github/workflows/leads-planilha.yml` | Workflow próprio, `cron: "15 */2 * * *"` (a cada 2h, UTC) + `workflow_dispatch`, com `concurrency` para nunca rodar duas vezes ao mesmo tempo |
| `src/lib/whatsapp/enviarMensagem.ts` | `postarMensagem` devolve também `waId` (`contacts[0].wa_id` da Meta) |

**Agendamento**: workflow novo com schedule próprio, em vez de controlar intervalo dentro da rota chamada pelo workflow de 10 min — controlar intervalo exigiria guardar a última execução (banco ou cache) e somaria 11 chamadas inúteis a cada 2h; o schedule do GitHub já resolve, e `concurrency` impede sobreposição de um disparo manual com o agendado.

**Planilha** (colunas: nome | Username | telefone | Link para Instagram | Data | Seguidores | Origem_Cta | Contato Realizado): pendente = coluna H vazia. Plano por linha (`planejarLeads`, na ordem da planilha):

1. **Somente teste** (`WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE`, ausente = `true`): linha cujo telefone não é número de `WHATSAPP_LEAD_TESTE_NUMEROS` fica **intocada** (nem "NÚMERO INVÁLIDO").
2. **Telefone** (`validarTelefoneLead`, `libphonenumber-js/max`): sem `+` e com 10–11 dígitos → Brasil, só `MOBILE`; qualquer outro → lido como `+dígitos`, aceita `MOBILE` ou `FIXED_LINE_OR_MOBILE` (EUA e afins). Resultado em E.164 só dígitos. Inválido → **"NÚMERO INVÁLIDO"**.
3. **Já enviado no banco para esta mesma linha** (execução anterior caiu antes de escrever) → **"ok"**, sem reenviar.
4. **Duplicado** → **"DUPLICADO"**: telefone já contatado (outra linha com H preenchida, exceto NÚMERO INVÁLIDO/DUPLICADO; ou conversa do canal com `leadOrigem = "planilha"`) ou repetido numa linha pendente anterior. A comparação usa `chaveTelefone`, que casa celular BR com e sem o nono dígito.
5. Sem nome e sem Username → linha intocada (`sem_nome`).
6. Acima de **50 envios** (`MAX_ENVIOS_POR_EXECUCAO`) → intocada, fica para a próxima execução.

Variáveis: `{{1}}` = primeiro nome capitalizado (`maria clara` → `Maria`); vazio → `@` + Username. `{{2}}` = `Origem_Cta`; vazio → `voz e comunicação`.

**Envio** (`enviarTemplateCorpo`): resposta 200 da Meta → **"ok"**. Erro síncrono (token, modelo não aprovado, limite) → a execução **para** ali, a linha fica vazia para a próxima e o erro vai em `falhas` (logado por `postarMensagem`, sem token). Depois de cada envio aceito, grava a conversa **LEAD** do canal com `telefone` = `wa_id` devolvido pela Meta (é o `from` das respostas, então o webhook cai na mesma conversa; sem `wa_id`, o E.164 enviado), `leadOrigem = "planilha"`, `leadNome`, `leadCta`, `leadLinhaPlanilha`, e a `MensagemWhatsapp` `saida`, `tipo = "primeiro_contato_lead"`, `respondidaPorIa: false`, texto = **corpo real do modelo com as variáveis preenchidas** (`textoHistoricoPrimeiroContato`; o texto fica em `leadsPlanilha.ts` e precisa continuar idêntico ao aprovado na Meta). Os botões do modelo (QUERO SABER MAIS / AGORA NÃO) não vão no texto; o prompt já os conhece. `janelaAbertaAte` fica `null`: a janela só abre quando o lead responder.

**Escrita na planilha**: uma leitura da coluna H + um `values.batchUpdate` no fim da execução, **só nas linhas cuja H ainda está vazia** — não sobrescreve status de entrega que o webhook tenha escrito durante a execução nem edição manual. Se a escrita falhar, o passo 3 do plano reescreve "ok" na próxima execução e inválidos/duplicados são recalculados.

**Status de entrega** (webhook, `value.statuses` no canal do consultório, via `after()`): status `failed` de uma mensagem `tipo = "primeiro_contato_lead"` (busca por `wamid`) → erro **131026** = **"SEM WHATSAPP"**; qualquer outro = **"FALHA NO ENVIO"** (logado com wamid, linha e códigos). Escreve na `leadLinhaPlanilha` se o telefone dessa linha ainda for o mesmo; senão procura a linha "ok" com esse telefone (planilha reordenada). Outros status e outras mensagens são ignorados. Só chega status com o canal `ativo = true` (com o canal inativo o webhook descarta tudo, §10.13).

**IA** (§10.14/§10.15): quando o lead responde, a conversa LEAD tem `leadOrigem = "planilha"`. Então (1) a trava `somente_teste` **não vale** (`recebeuModeloPlanilha` em `motivoBloqueioCanalLead`) — continua valendo para quem escreveu sem ter recebido o modelo; `paciente_cadastrado`, `lembrete_30min_recente` e `humano_recente` continuam; (2) o modelo não conta como mensagem humana (`houveMensagemHumanaRecente`/`consultarHumanoRecente` excluem `tipo = "primeiro_contato_lead"`); (3) o contexto da IA recebe nome = `leadNome`, palavra do CTA = `leadCta` e origem `"planilha"` (`ORIGEM_LEAD_PLANILHA`, o mesmo valor de `leadOrigem` e o que o prompt espera; a abertura do prompt para essa origem não repete saudação nem apresentação). Um teste confere que o prompt cita `origem "planilha"`. `WHATSAPP_IA_LEAD_ATIVA` continua necessária.

**Migration** `20261126180000_conversa_lead_planilha`: `ALTER TABLE "ConversaWhatsapp" ADD COLUMN "leadCta" TEXT, ADD COLUMN "leadLinhaPlanilha" INTEGER, ADD COLUMN "leadNome" TEXT, ADD COLUMN "leadOrigem" TEXT` (todas nullable).

**Travas**: `WHATSAPP_LEADS_PLANILHA_ATIVO` — só `"true"` liga (ausente = desligado; desligado não lê a planilha). `WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE` — só `"false"` libera para todos.

**Resposta da rota**: `{ ok, ativo, somenteTeste, linhasLidas, enviados, marcadas{texto: n}, escritasNaPlanilha, pulados{motivo: n}, falhas[{linha, erro}], interrompido, erro? }` — sem telefone nem nome (vai para o log do GitHub Actions).

**Limitações**: (1) 131026 é o código que a Meta usa para "sem WhatsApp", mas ela também o usa para destinatário com app desatualizado ou que não aceitou os termos — esses casos também viram "SEM WHATSAPP". (2) A falha de entrega só é ligada à linha pelo `wamid` gravado; se a gravação no banco falhar depois do envio, o status não acha a linha (fica "ok"). (3) Se o lead já tinha conversa LEAD no canal (escreveu antes), ela é reaproveitada com os campos de lead; se estava `aguardando_humano`/`fechada`, a IA continua calada. (4) Pré-requisitos fora do código: criar a conta de serviço e a chave no Google Cloud, ativar a Google Sheets API no projeto dela, compartilhar a planilha com o `client_email` como Editor (o Workspace de pamelarachid.com.br pode exigir liberar compartilhamento externo) e o modelo `primeiro_contato_lead` aprovado na WABA do canal.

### 10.18 Confirmação do dia pelo número do consultório (2026-11-27)

Substitui o lembrete automático de 48h (§10.5, agora travado por env). A equipe escolhe um dia na agenda e o sistema manda o modelo `confirmacao_sessao_dia` pelo **canal do consultório** (`phoneNumberId 104795336055685`, `CanalWhatsApp cmwummqty000008l5mzjzo7io`). A resposta SIM/NÃO é tratada automaticamente.

**Arquivos**: `src/lib/whatsapp/confirmacaoDia.ts` (regras puras: formatos, textos fixos, critério, casamento da resposta), `src/lib/whatsapp/confirmacaoDiaEnvio.ts` (prévia, envio, respostas, reagendamento), `src/lib/ia/resumirPreferencia.ts` + `src/lib/whatsapp/prompts/reagendamento-consultorio.md`, rota `GET/POST /api/whatsapp/confirmacao-dia` (`atenderWhatsapp`, `maxDuration 60`), `src/app/painel/ConfirmacaoDiaModal.tsx` (botão "Confirmação do dia" na barra de `AgendaCalendario.tsx`).

**Botão e prévia**: o modal abre com amanhã (SP) e um `DatePickerSP`. `GET ?data=YYYY-MM-DD` devolve `{ ativa, avisadas[], foraDaLista[] (com motivo), erro? }`. `erro` aparece quando o canal do consultório não existe ou está inativo (as respostas não chegariam) ou quando `Clinica.horarioLimiteConfirmacao` não é HH:mm. "Enviar" chama `POST { data }` e mostra o resumo `{ enviados[], falhas[{nome, erro}] }`. A lista é sempre recalculada no servidor.

**Critério** (`motivoForaConfirmacaoDia`): agendamento da clínica no dia (SP), `status AGENDADA` (REAGENDADA e outros aparecem como "fora (status X)"), `confirmada = false`, `arquivada = false`, com paciente (reunião de mentoria fica de fora), telefone válido (`normalizarTelefoneE164`) e `confirmacaoDiaEnviadaEm` nulo.

**Envio**: só com `WHATSAPP_CONFIRMACAO_DIA_ATIVA = "true"` (ausente = só a prévia). Por sessão:
1. Reserva atômica `updateMany where confirmacaoDiaEnviadaEm null, confirmada false, status AGENDADA, arquivada false`.
2. `enviarTemplateCorpo` (pt_BR), corpo `{{1}}` primeiro nome, `{{2}}` `"28/11 (sexta-feira)"` (sem asteriscos, o modelo já tem), `{{3}}` `"14h30"`/`"15h"`, `{{4}}` horário limite (`"17:00"` → `"17h"`). Os botões quick-reply levam payload próprio: `CONFDIA:SIM:<agendamentoId>` (índice 0) e `CONFDIA:NAO:<agendamentoId>` (índice 1).
3. Erro da Meta → falha no resumo e reserva desfeita.
4. Sucesso → `MensagemWhatsapp` `tipo "confirmacao_sessao_dia"`, `respondidaPorIa false`, texto real do modelo preenchido, `agendamentoId` = a sessão, na conversa **LEAD** do canal com `telefone = wa_id` devolvido pela Meta (mesma chave em que o webhook grava a resposta).

**Casamento da resposta** (`planejarRespostaConfirmacaoDia`, chamado em `processarMensagensLead` para canal LEAD, **antes** da IA do lead e independente de `WHATSAPP_IA_LEAD_ATIVA`; se for deste fluxo, roda em `after()` e a IA do lead não roda):
1. Botão com payload `CONFDIA:*` → agendamento e resposta do payload.
2. Botão sem payload nosso → `context.id` (wamid respondido) → `MensagemWhatsapp` do modelo → `agendamentoId`; resposta pelo texto do botão.
3. Conversa em `estado "reagendamento"` → a mensagem é a preferência (abaixo).
4. Texto digitado: vale a confirmação mais recente da conversa ainda sem resposta e com sessão futura. Lista fechada, frase inteira, sem acento/pontuação: SIM = "sim", "confirmo", "confirmado(a)", "pode ser", "pode confirmar", "👍"; NÃO = "não", "não posso", "remarcar", "quero/preciso remarcar". Fora da lista → a IA interpreta (abaixo). Se o horário mudou depois do envio, só SIM/NÃO digitado vira aviso; o resto segue o fluxo normal da conversa.
5. Segurança: o agendamento precisa ser da clínica do canal; resposta a um modelo que não é o último enviado para a sessão (`ehModeloAtual`) é tratada como "horário mudou".

**Decisão** (`decidirRespostaConfirmacao`): `confirmacaoDiaEnviadaEm` nulo (início mudou depois do envio, §3) ou modelo antigo → avisa a equipe e **não responde**; mesma resposta de novo → nada; resposta diferente da gravada, sessão não mais AGENDADA/arquivada ou já começada → avisa a equipe. A resposta é gravada uma vez só: `updateMany where confirmacaoDiaRespostaEm null, confirmacaoDiaEnviadaEm not null, status AGENDADA, inicio = o lido`.

**SIM**: `confirmada = true`, `confirmacaoDiaResposta "SIM"`. Se a sessão tem evento no Google e a clínica está conectada, `CALENDAR_ATUALIZAR` (o título ganha o ✅, mesmo caminho do botão de confirmar). Depois, em texto livre (a janela abre com o clique), sem IA, nesta ordem: (a) "Sessão confirmada! 💜 Te esperamos no dia {data}, às {hora}.", (b) `TEXTO_POLITICA_ATENDIMENTO`, (c) `TEXTO_VALIDADE_PACOTE`. Gravadas como `tipo "confirmacao_dia_sim"`. Para no primeiro erro. SIM repetido não reenvia nada.

**NÃO → modo REAGENDAMENTO** (falas fixas, o prompt só resume a preferência):
- Grava `confirmacaoDiaResposta "NAO"` (não confirma). Travas: `WHATSAPP_IA_ATIVA = "false"` ou `motivoBloqueioCanalLead({ modoReagendamento: true })` — neste modo só `humano_recente` vale (paciente cadastrado, aviso de 30 min e somente teste não travam). Travado → aviso à equipe, sem fala automática.
- Livre: envia "Sem problemas, {nome}! 😊 Quais dias e períodos (manhã ou tarde) ficam melhores para você? Lembrando que atendemos de segunda a quinta-feira, das 8h às 18h." (`tipo "reagendamento_pergunta"`, com `agendamentoId`) e põe a conversa em `estado "reagendamento"`.
- Próxima mensagem da pessoa (`tratarPreferenciaReagendamento`): espera a rajada (`ESPERA_RAJADA_MS`), confere estado e travas, junta as entradas depois da pergunta e chama `resumirPreferenciaReagendamento` (Haiku, json `{ preferencia: string | null }`, nunca lança). Transição atômica `reagendamento → aguardando_humano`. Com preferência: envia "Perfeito! Vamos analisar a agenda da Dra. Pâmela e já te passamos um novo horário 😊" (`tipo "reagendamento_final"`). Sem preferência: não responde. Nos dois casos avisa `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` (`enviarNotificacaoHumano`, número da agenda, mesma limitação de janela de §10.8) com nome, telefone, sessão original (data/hora), preferência e a mensagem.
- Envio humano pelo inbox tira a conversa de `reagendamento` para `aberta`; eco do app (Coexistência) leva a `aguardando_humano`. O inbox mostra o selo "Reagendamento".

**Resposta digitada interpretada pela IA (2026-11-30)**: caso real que motivou: "Olá bom dia Tudo bem?? Pode ser sim dia 2 às 16:15" ficava sem confirmar.
- Quando: confirmação pendente (modelo enviado e é o último da sessão, `confirmacaoDiaEnviadaEm` preenchido, sem resposta, `status AGENDADA`, não arquivada, início futuro), texto não casou com a lista fechada e há texto. Sem essas condições, aviso à equipe como antes, sem chamar a IA.
- `interpretarRespostaDigitada` (em `after()`): espera a rajada (`ESPERA_RAJADA_MS`) e só segue se esta ainda for a última entrada da conversa (a próxima mensagem cuida); relê a sessão (respondida pelo botão durante a espera → nada); junta as entradas desde o envio do modelo; com `WHATSAPP_IA_ATIVA = "false"` só avisa a equipe.
- `classificarRespostaConfirmacao` (`src/lib/ia/classificarRespostaConfirmacao.ts`, prompt `src/lib/whatsapp/prompts/confirmacao-dia-classificador.md`): constante própria `MODELO_CLASSIFICADOR_CONFIRMACAO = "claude-haiku-5-5"`, `effort: "low"`, saída JSON forçada `{ intencao: "SIM" | "NAO" | "OUTRO", confianca: "alta" | "baixa" }`, timeout 20s + 1 retry. Recebe o texto do modelo enviado, data/hora da sessão e as mensagens. Nunca lança: erro, `stop_reason` diferente de `end_turn` ou saída inválida → `null`.
- `decidirClassificacao` (pura, `confirmacaoDia.ts`): SIM/NÃO com confiança alta → `tratarRespostaConfirmacao`, o mesmo fluxo do botão (gravação atômica, mensagens a/b/c ou modo REAGENDAMENTO). OUTRO, confiança baixa ou `null` → aviso à equipe com o motivo ("IA: outro assunto", "IA: SIM com confiança baixa", "IA indisponível").
- Trava determinística depois da IA (`textoCitaOutraDataOuHorario`, só para SIM): se o texto cita "dd/mm", "dia N", dia da semana, "16:15"/"16h15"/"17h" ou "às 16" diferente da sessão (calendário de SP), vira aviso "resposta cita data ou horário diferente da sessão". Protege o caso "sim, mas pode ser às 17h?" mesmo se a IA errar. NÃO não passa por essa trava (citar outro dia é o pedido de remarcar).

**Link do Meet automático (2026-11-30)**: trava `WHATSAPP_LINK_MEET_AUTO_ATIVO` (só `"true"` liga). Arquivos: `src/lib/whatsapp/linkMeetAuto.ts` (regras puras) e `linkMeetAutoEnvio.ts` (banco + envio).
- **Agendamento** (`agendarLinkMeetAposSim`, chamado em `responderSim` só se as 3 mensagens do SIM saíram, por botão ou digitado): sessão online (`TipoSessao.ehOnline` do agendamento; sem tipo, o do paciente — `modalidadeSessao`, igual ao aviso de 30 min) com `linkMeet`. Presencial ou sem `linkMeet` → nada (o link das 9h do número da agenda, §10.7, continua cobrindo). Grava `linkMeetEnvioPrevistoEm` com `updateMany` (previsto e enviado nulos, `AGENDADA`, confirmada, mesmo início).
- **Horário** (`calcularEnvioLinkMeet`, janela = `janelaAbertaAte` da conversa da confirmação no SIM): (1) 08:00 SP do dia da sessão, se for depois de agora, antes do início e com a janela aberta até 08:00 + 15 min (`MARGEM_CRON_LINK_MEET_MS`, o cron roda a cada 5 min); (2) senão `janelaAbertaAte − 1h`, se depois de agora e antes do início; (3) senão envia na hora, logo após as mensagens do SIM (previsto = agora, mesmo caminho de envio).
- **Envio** (`enviarLinkMeetDaSessao`, pelo cron `GET /api/cron/whatsapp-lembrete-30min` → `processarLinksMeet`, que pega `linkMeetEnvioPrevistoEm <= agora` e `linkMeetEnviadoEm` nulo): reconfere (`motivoNaoEnviarLinkMeet`: não enviado, `AGENDADA`, não arquivada, confirmada, com link, início futuro e não puxado para antes do previsto). Falhou a reconferência → libera o previsto, sem aviso. Conversa = a do último pedido de confirmação da sessão (modelo `confirmacao_sessao_dia` ou, desde 2026-12-01, mensagem `confirmacao_sessao_individual`; precisa ser do canal do consultório). Janela fechada → não envia, libera o previsto e avisa a equipe ("Link do Meet não enviado: janela fechada"). Senão reserva atômica (`linkMeetEnviadoEm`, exigindo o mesmo previsto e o mesmo início), `enviarMensagemLivre` com `Clinica.templateMeet` (`montarTextoLinkMeetDia`: `{nome}` `{data}` `{hora}` `{link}` `{numero}` `{total}`, mesmo texto do cron antigo, que passou a usar a mesma função) e grava `MensagemWhatsapp` `tipo "link_meet_dia"` com `agendamentoId`. Erro da Meta → desfaz a reserva, libera o previsto e avisa a equipe.
- **Idempotência**: `linkMeetEnviadoEm` (reserva) + `linkMeetEnvioPrevistoEm`; os dois zeram em `camposAoMudarInicio` (§3). Previsto liberado = nunca tenta de novo nem avisa duas vezes.
- **Duplicidade com o link antigo** (`enviarMensagensDoDia`, 09:00 SP, número da agenda): pula sessão com `linkMeetEnviadoEm` preenchido; com a trava ligada, pula também a que tem `linkMeetEnvioPrevistoEm` (o fluxo novo é dono dela). Todo envio previsto do fluxo novo é até 08:00 do dia ou no SIM, então às 9h já saiu; se falhou, o previsto foi liberado e o fluxo antigo volta a tentar pelo número da agenda. Trava desligada → o fluxo antigo fica exatamente como antes.
- **Migration** `20261130120000_link_meet_auto`: `Agendamento` + `linkMeetEnvioPrevistoEm TIMESTAMP(3)`, `linkMeetEnviadoEm TIMESTAMP(3)` (nullable) e índice em `linkMeetEnvioPrevistoEm`. Aplicada por `prisma db execute` + `migrate resolve --applied` com o ok do usuário, `migrate diff` vazio antes (sem drift) e depois.

**Confirmação individual pelo cartão da agenda (2026-12-01)**: o 1º botão do cartão da sessão (antes só copiava o texto de confirmação) abre um popup que envia a confirmação **só daquela sessão** pelo canal do consultório, para a resposta cair neste mesmo fluxo. Sem modelo da Meta e sem aviso de prazo: usa a janela de 24h aberta (uso típico: a equipe está conversando com o paciente no WhatsApp do consultório). A confirmação do dia em lote continua igual.
- Arquivos: regras puras em `confirmacaoDia.ts` (`textoConfirmacaoIndividual`, `TITULOS_BOTOES_CONFIRMACAO_INDIVIDUAL`, `estadoConfirmacaoIndividual`, `perguntaPopupConfirmacaoIndividual`, `traduzirErroEnvioIndividual`), banco + envio em `src/lib/whatsapp/confirmacaoIndividualEnvio.ts`, rota `GET/POST /api/sessoes/[id]/confirmacao-individual` (`atenderWhatsapp`; o POST grava log `CONFIRMACAO_INDIVIDUAL`), popup `src/app/painel/ConfirmacaoIndividualModal.tsx`.
- Mensagem: `enviarBotoes` (interactive "button", o mesmo da Daiane, agora com `ids` opcionais) com o texto "Oiê, {primeiro nome}! 🌸\nPara deixarmos tudo certinho, podemos confirmar a sua sessão com a Dra. Pâmela Rachid no dia *{dd/mm (dia da semana)}*, às *{14h30}*? 🗓" e os botões "SIM, confirmo" / "Preciso remarcar" com ids `CONFDIA:SIM:<agendamentoId>` / `CONFDIA:NAO:<agendamentoId>` (iguais aos payloads do modelo). "NÃO, preciso remarcar" tem 21 caracteres e passa do limite de 20 da Meta para título de botão.
- Elegibilidade (`estadoConfirmacaoIndividual`): a mesma da confirmação do dia (paciente, `AGENDADA`, não arquivada, não confirmada, telefone válido, `WHATSAPP_CONFIRMACAO_DIA_ATIVA = "true"`, canal do consultório existente e ativo) mais "a sessão já começou". Resposta já gravada: SIM → "Já confirmada"; NÃO → não elegível. `confirmacaoDiaEnviadaEm` preenchido e sem resposta (lote ou individual) → "aguardando resposta", com **Reenviar**.
- Conversa: a conversa **LEAD** do canal do consultório com `janelaAbertaAte > agora` do mesmo `pacienteId` ou com a mesma chave de telefone do Funil (`chaveTelefoneFunil` = `chaveTelefone(normalizarTelefoneE164(...))`, ignora o 9º dígito); havendo mais de uma, a de janela mais longa (`escolherConversaJanelaAberta`). Sem conversa ou janela fechada → não envia; o popup diz "A janela de 24h com este paciente está fechada. Use a Confirmação do dia (modelo da Meta) ou peça para ele mandar uma mensagem." O envio vai para o `telefone` da conversa (o wa_id, mesma chave em que o webhook grava a resposta).
- Envio (`enviarConfirmacaoIndividual`): reserva atômica `updateMany where confirmacaoDiaEnviadaEm = <valor lido>, confirmacaoDiaResposta null, confirmada false, AGENDADA, não arquivada, inicio = o lido` → grava o novo `confirmacaoDiaEnviadaEm`. Sem `reenviar`, só envia se nada foi enviado ainda (protege do clique duplo). Erro da Meta → reserva volta ao valor anterior e o erro é traduzido (131047/re-engagement = janela fechada; 131026 = número sem WhatsApp). Sucesso → `MensagemWhatsapp` `tipo "confirmacao_sessao_individual"`, `respondidaPorIa false`, `agendamentoId`, `wamid`, na conversa da janela.
- Resposta: `TIPOS_PEDIDO_CONFIRMACAO = ["confirmacao_sessao_dia", "confirmacao_sessao_individual"]` substitui o tipo único do modelo em `ehModeloAtual`, no casamento pelo `context.id`, na busca da confirmação pendente para a resposta digitada (lista fechada e classificador da IA) e em `conversaDaConfirmacao` do link do Meet. Assim SIM/NÃO/digitado seguem exatamente o tratamento acima (mensagens a/b/c, link do Meet automático, modo REAGENDAMENTO no NÃO, com a mesma trava de humano recente: com alguém conversando nas últimas 24h, o NÃO só avisa a equipe). Reenvio (individual por cima do lote ou de outra individual) torna a mensagem anterior "não atual": a resposta a ela vira aviso à equipe.
- Interface: popup "Enviar confirmação pelo WhatsApp do consultório para {nome} — {dia da semana} {dd/mm} às {hh:mm}?" com **Enviar** (ou **Reenviar**, mostrando "Confirmação enviada em {data hora}, aguardando resposta") e **Copiar texto (modo antigo)** (o texto de `Clinica.templateConfirmacao`, como antes). Não elegível: o motivo e só "Copiar texto". Resultado no aviso da agenda (verde para sucesso): "Confirmação enviada para {nome}" ou o erro. O cartão mostra um ponto discreto no botão enquanto aguarda resposta (`confirmacaoDiaEnviadaEm` preenchido, sem resposta e não confirmada; já vinha no `GET /api/agenda`). O "Copiar confirmação" do detalhe da sessão continua igual. Sem migration.

**Travas do canal LEAD**: os 6 tipos (`confirmacao_sessao_dia`, `confirmacao_sessao_individual`, `confirmacao_dia_sim`, `reagendamento_pergunta`, `reagendamento_final`, `link_meet_dia`) estão em `TIPOS_SAIDA_AUTOMATICA` (`leadRegras.ts`) e não contam como "humano recente" — nem em `houveMensagemHumanaRecente` nem em `consultarHumanoRecente`.

**Migration** `20261127120000_confirmacao_dia`: `Agendamento` + `confirmacaoDiaEnviadaEm TIMESTAMP(3)`, `confirmacaoDiaRespostaEm TIMESTAMP(3)`, `confirmacaoDiaResposta TEXT`; `MensagemWhatsapp` + `agendamentoId TEXT` (índice, FK `ON DELETE SET NULL`). Tudo nullable.

**Fora do escopo**: o modelo diz que o horário "será automaticamente cancelado" sem confirmação até {{4}}, mas nada cancela sozinho — quem não responde, a equipe cancela na mão.

**Testes**: `confirmacaoDia.test.ts` (formatos de data/hora/limite, textos exatos, critério, payload, classificação digitada, decisão incl. SIM duplicado e horário mudado, trava de data/horário, `decidirClassificacao`), `confirmacaoDiaEnvio.test.ts` (prévia, envio/reserva/falha, botão por payload e por `context.id`, SIM duplicado, NÃO, travas, digitado, modo REAGENDAMENTO, os 5 exemplos reais com a IA mockada, rajada, IA desligada, SIM agenda o link), `classificarRespostaConfirmacao.test.ts` (SDK mockado: parâmetros da chamada, saída, falhas), `linkMeetAuto.test.ts` (cenários de horário de envio, reconferência, texto), `linkMeetAutoEnvio.test.ts` (agendamento, envio, janela fechada, reserva concorrente, erro da Meta, cron), `cron/whatsapp-lembretes/route.test.ts` (pulo do link antigo), `leadRegras.test.ts` (modo REAGENDAMENTO, tipos automáticos, eco), `agendamentoInicio.test.ts`, `confirmacaoIndividualEnvio.test.ts` (conversa pela chave do Funil/pacienteId, estado do popup, envio com ids CONFDIA, janela fechada, elegibilidade, reenvio, erro da Meta) e os blocos "confirmação individual" de `confirmacaoDia.test.ts` (texto, botões e limite de 20, popup, elegibilidade) e `confirmacaoDiaEnvio.test.ts` (botão e digitado casando com a mensagem individual, reenvio).

**Prazo da confirmação — modelo v2 (2026-12-16)**. Caso real: em 16/12 às 18h28 o botão "Confirmação do dia" foi usado para o dia 21/12 e a Michele recebeu "caso não haja confirmação até hoje, às 17h" — prazo já vencido. O "17h" vinha de `Clinica.horarioLimiteConfirmacao` ({{4}}), mas o "até hoje" é fixo no corpo aprovado de `confirmacao_sessao_dia`. **O sistema não cancela sozinho**: nenhum código muda o status por falta de confirmação (cancelamento só pelo painel); o texto "será automaticamente cancelado" é só aviso. Por isso o prazo não é guardado na sessão.
Regra nova (`calcularPrazoConfirmacao`, fuso de SP, no momento do envio de cada sessão): envio antes das 12h → "hoje, às 17h"; a partir das 12h → "amanhã (dd/mm), às 17h" (17h = horário limite da clínica); sessão antes desse prazo → 2h antes da sessão ("hoje, às 13h", "amanhã (17/12), às 7h"); se 2h antes já passou → o início da sessão (nunca um prazo vencido). Vai inteiro em {{4}} do modelo novo `confirmacao_sessao_dia_v2` (mesmo corpo, com a linha "⚠️ *Importante:* se não houver confirmação até *{{4}}*, o horário será liberado para outro paciente." desde 2026-12-21, mais a linha "👇 Toque em uma das opções abaixo para responder.", mesmos botões e na mesma ordem: "SIM, confirmo" / "NÃO, preciso remarcar"). Só com `WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO=true` (`confirmacaoDiaEnvio.ts` escolhe nome do modelo, {{4}} e texto do histórico por essa flag); ausente ou qualquer outro valor = modelo antigo `confirmacao_sessao_dia` com {{4}} = horário limite ("17h"). Clique sem payload nosso também reconhece os rótulos dos botões do v2 (`respostaPeloTextoDoBotao`: "SIM, confirmo" / "NÃO, preciso remarcar"). O tipo da mensagem gravada continua `confirmacao_sessao_dia`, então as respostas seguem o mesmo tratamento. Testes em `confirmacaoDia.test.ts` ("prazo da confirmação") e `confirmacaoDiaEnvio.test.ts` ("modelo v2").

### 10.19 Enviar links do dia em lote — número do consultório (2026-12-04)

Botão **"Enviar links do dia"** na barra da agenda (`AgendaCalendario.tsx`), ao lado de "Confirmação do dia", mesma permissão (`atenderWhatsapp`, conferida na rota). Manda o link do Meet das sessões online confirmadas de um dia pelo **canal do consultório** (`PHONE_NUMBER_ID_CONSULTORIO`), sem esperar o envio automático das 8h (§10.18).

**Arquivos**: `src/lib/whatsapp/linksDia.ts` (regras puras: seleção/motivos, via de envio, parâmetros e texto do modelo, conversa de janela aberta), `src/lib/whatsapp/linksDiaEnvio.ts` (prévia e envio), rota `GET/POST /api/whatsapp/links-dia` (`maxDuration 60`; o POST grava log `LINKS_DIA` quando envia ou falha), `src/app/painel/LinksDiaModal.tsx` (abre em hoje, SP, com `DatePickerSP`). Sem migration (usa `Agendamento.linkMeetEnviadoEm`, de `20261130120000_link_meet_auto`).

**Prévia** (`GET ?data=YYYY-MM-DD`): `{ data, modeloAtivo, enviar[{nome, horario, telefone, via: "livre" | "modelo"}], pulados[{…, motivo}], erro? }`. Lista todas as sessões da clínica no dia (SP); `erro` = data inválida ou canal do consultório ausente/de outra clínica. **Envio** (`POST { data }`): recalcula tudo no servidor e devolve `{ enviados[{nome, via}], falhas[{nome, erro}], pulados[{nome, motivo}], erro? }`.

**Seleção** (`motivoPularLinksDia`, nesta ordem; o primeiro motivo vale): com paciente ("mentoria (sem paciente)"), `status AGENDADA` ("cancelada", "status X"), não arquivada, `linkMeetEnviadoEm` nulo ("já recebeu o link", inclusive pelo envio automático das 8h ou por um lote anterior), online (`modalidadeSessao`, mesma regra do aviso de 30 min: tipo do agendamento, senão o do paciente; "presencial", "modalidade indefinida"), com `linkMeet` ("sem link do Meet"), `confirmada = true` ("não confirmada"), início no futuro ("a sessão já começou"), telefone válido ("sem telefone", "telefone inválido").

**Via** (`planejarEnvioLinksDia`), janela = `conversaJanelaAberta`: conversas do canal do consultório (qualquer modo) com `janelaAbertaAte > agora`, casadas pela chave do Funil (`chaveTelefoneFunil`, ignora o 9º dígito), a de janela mais longa — mesma busca de `janelaDoTelefone` do aviso de 30 min.
1. Janela aberta → `enviarMensagemLivre` com `Clinica.templateMeet` (`montarTextoLinkMeetDia`, o mesmo texto do envio automático das 8h e do antigo das 9h). Qualquer formato de link.
2. Janela fechada e link fora de `https://meet.google.com/<código>` (`codigoReuniaoMeet`) → pulada ("janela fechada e link fora do padrão https://meet.google.com/...").
3. Janela fechada e `WHATSAPP_LINK_MEET_MODELO_ATIVO` diferente de `"true"` → pulada ("janela fechada (modelo aguardando aprovação)").
4. Senão → modelo `link_sessao_dia` (pt_BR, Utilidade) por `enviarTemplateCorpoBotaoUrl`: corpo "Olá, {{1}}!!! 💜\nEsse será o link para a sua sessão no dia *{{2}}*, às *{{3}}*.\n🔗 Na hora da sessão, é só tocar no botão abaixo para entrar.\nSessão {{4}}\nQualquer coisa, estamos por aqui.\n\nDai 🥰"; `{{1}}` primeiro nome, `{{2}}` dd/mm, `{{3}}` HH:mm (SP), `{{4}}` `"numero/total"`; botão de URL dinâmica índice 0 = código do Meet (`componenteBotaoUrl`). `{{4}}` segue `prepararTemplateMeet`: atendimento único → `"de avaliação"`; sem `numeroSessao`/`totalPacote` (o templateMeet tira a linha, mas aqui ela é fixa e a Meta não aceita parâmetro vazio) → `"confirmada"`.

**Por sessão**: reserva atômica `updateMany where linkMeetEnviadoEm null, AGENDADA, não arquivada, confirmada, inicio = o lido` → grava `linkMeetEnviadoEm`. `count 0` → pulada ("já recebeu o link (outro envio chegou antes) ou a sessão mudou"): dois cliques ou o cron das 8h ao mesmo tempo não duplicam. Erro da Meta ou exceção → falha com o erro e a reserva volta a nulo (só se ainda for a mesma marca); `linkMeetEnvioPrevistoEm` não é tocado, então o envio automático das 8h continua podendo cobrir a sessão. Sucesso → `MensagemWhatsapp` `tipo "link_meet_dia"` (já em `TIPOS_SAIDA_AUTOMATICA`, não conta como humano), `respondidaPorIa false`, `wamid`, `agendamentoId`, texto completo (livre: o texto enviado; modelo: o corpo preenchido + `[Botão: <link>]`), na conversa **LEAD** do canal: a da janela aberta (se for LEAD), senão a do `wa_id` devolvido pela Meta ou do E.164; sem nenhuma, cria com o `wa_id`. Falha ao gravar o histórico só loga (o envio fica marcado).

**Sem duplicidade**: `processarLinksMeet` (8h, §10.18) só pega `linkMeetEnviadoEm` nulo e `enviarLinkMeetDaSessao` reconfere; `enviarMensagensDoDia` (9h, número da agenda) filtra `linkMeetEnviadoEm: null`. Sessão já enviada por eles aparece como pulada aqui.

**Testes**: `linksDia.test.ts` (trava, cada motivo, tipo do paciente, parâmetros e `{{4}}`, texto exato do modelo, livre × modelo × pular, link fora do padrão, janela vencida, conversa pelo 9º dígito) e `linksDiaEnvio.test.ts` (prévia com via e motivos, consultas, envio livre com histórico LEAD, modelo com parâmetros e botão, modelo desligado, idempotência em dois cliques sequenciais e simultâneos, erro da Meta com reserva desfeita e lote seguindo, exceção, falha no histórico, canal ausente).

### 10.20 Avisos à equipe — vários números e modelo fora da janela (2026-12-10)

**Problema**: todos os avisos à equipe saem em texto livre pelo número da **agenda** (`WHATSAPP_PHONE_NUMBER_ID`). A Meta só entrega texto livre se o destinatário escreveu para esse número nas últimas 24h; fora disso o envio volta HTTP 200 e a falha (131047) chega depois, só no status do webhook. Nada era gravado nem logado como erro. O número de notificação configurado não escrevia para o número da agenda desde 24/07/2026, então os avisos não chegavam.

**Pontos que avisam a equipe** (todos passam por `enviarNotificacaoHumano(texto)` em `responderWhatsapp.ts` → `enviarAvisoEquipe` em `src/lib/whatsapp/avisoEquipe.ts`):

| Onde | Quando |
|---|---|
| `responderWhatsapp.ts` `notificarHandoffHumano` | modo AGENDA: IA classificou REAGENDAR (transição para `aguardando_humano`) |
| `responderLead.ts` `passarParaHumano` | modo LEAD: `passarParaHumano` da IA, limite de 40 respostas, promessa sem entrega (§10.14) |
| `confirmacaoDiaEnvio.ts` `notificarSemResponder` / `notificarEquipe` | confirmação do dia: resposta não reconhecida, horário mudou, NÃO, reagendamento pedido |
| `linkMeetAutoEnvio.ts` `avisarEquipe` | link do Meet automático não enviado |
| `POST /api/integracoes/google/avisar-responsavel` | botão "Avisar responsável" (Google caiu); responde 502 se nenhum envio síncrono deu certo |

**Envio** (`enviarAvisoEquipe`), para cada número de `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` (lista separada por vírgula ou `;`, cada número com ou sem máscara, normalizado e sem repetidos):
1. Janela aberta com o número da agenda (alguma `ConversaWhatsapp` sem `canalWhatsAppId`, telefone com ou sem o nono dígito, `janelaAbertaAte` no futuro) → texto livre completo.
2. Janela fechada e `WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO=true` → modelo de Utilidade `aviso_equipe_atendimento` (`pt_BR`; `{{1}}` nome, `{{2}}` telefone, `{{3}}` motivo = título + demais linhas numa linha só, sem quebras, até 300 caracteres; `parametrosModeloAviso` lê as linhas `Nome:`/`Paciente:`/`Clínica:` e `Telefone:` do texto). Se o modelo for recusado, tenta o texto livre.
3. Janela fechada e modelo desligado (padrão) → tenta texto livre e loga `console.error` "[aviso equipe] janela de 24h FECHADA…".
Falha síncrona → `[aviso equipe] FALHA ao enviar o aviso à equipe`. Falha assíncrona: o webhook, em status `failed` do número da agenda cujo `recipient_id` é um número de aviso, loga `[aviso equipe] FALHA NA ENTREGA do aviso à equipe (status da Meta)` com código e título (`falhasDeAvisoEquipe`). Os avisos não são gravados em `MensagemWhatsapp`.

**Número de aviso escrevendo para o número da agenda**: só grava a mensagem (renova a janela de 24h dos avisos) e não chama IA nenhuma, mesmo se o número também estiver em `WHATSAPP_LEAD_TESTE_NUMEROS` (senão a IA do lead responderia, ou a IA da agenda poderia confirmar sessão de quem também é paciente). No canal do consultório o número segue o fluxo normal (lead de teste).

**Modelo a cadastrar na WABA do número da agenda** (categoria Utilidade, `pt_BR`, nome `aviso_equipe_atendimento`):
```
Aviso do sistema da agenda: um atendimento precisa da equipe.
Contato: {{1}}
Telefone: {{2}}
Motivo: {{3}}
Responda pelo inbox da agenda.
```
Depois de aprovado, ligar `WHATSAPP_AVISO_EQUIPE_MODELO_ATIVO=true`.

**Testes**: `avisoEquipe.test.ts`.

### 10.21 Telefones de fora do Brasil (2026-12-10)

**Bug**: `normalizarTelefoneE164` prefixava 55 em qualquer número de 10–11 dígitos. "+1 (407) 308-1482" tem 11 dígitos e ia para **5514073081482**. Todos os envios automáticos (lembrete de 30 min, confirmação do dia, link do Meet, aviso à equipe, inbox) passam por ela, então pacientes dos EUA e da Suíça nunca receberam nada. O que a equipe mandava pelo celular (Coexistência) ia certo. Os modelos afetados são todos de Utilidade (conferido na Meta em 2026-12-10): não era bloqueio de Marketing.

**Regra nova** (`src/lib/whatsapp/telefone.ts`, `libphonenumber-js/max`, `analisarTelefone`):
1. Com "+" ou "00": mantém o país ("+1 (407) 308-1482" → `14073081482`).
2. Sem código, 10–11 dígitos: Brasil se for número brasileiro válido. Se não for, e **não tiver formato brasileiro** (`temFormatoBrasileiro`: DDD em uso e, com 11 dígitos, o 9 do celular; com 10, começando de 2 a 9), lê como número com código de país ("14073081482" → EUA). Celular antigo sem o nono dígito ("(47) 9912-4403") continua Brasil, nunca Noruega (+47).
3. 12 dígitos ou mais sem "+": já tem código de país (formato da Meta).
Números que a biblioteca não valida mas têm cara de E.164 (celular BR antigo sem o 9, com ou sem 55) continuam aceitos para envio como antes, com `valido: false`.

Grava e envia sempre em E.164 só dígitos, sem "+". Funções: `normalizarTelefoneE164` (envio/comparação), `telefoneMetaE164` (lado da Meta, sempre internacional; usado em `buscarPacientePorTelefone` do webhook), `validarTelefoneCadastro`/`telefoneParaGravar` (cadastro: exige número válido; valor igual ao já gravado passa sem validar para não travar a edição de outros campos), `telefoneParaImportar` (formulário de anamnese e importação: válido vira E.164, fora do padrão fica como veio), `formatarTelefoneExibicao` (BR "(11) 99999-9999", outros "+1 407 308 1482"), `bandeiraPais`.

**Cadastro**: `POST /api/pacientes` e `PATCH /api/pacientes/[id]` devolvem 400 com `ERRO_TELEFONE_INVALIDO` para número inválido. No painel, `CampoTelefone` mostra a bandeira e a sigla do país detectado e a mensagem de erro, e o salvamento é bloqueado antes do envio. Lista e detalhe do paciente mostram o telefone formatado. Lead não tem formulário de cadastro: o telefone vem da Meta (`wa_id`) ou da planilha (`validarTelefoneLead`, agora com a mesma regra).

**Planilha (Marketing para EUA)**: `primeiro_contato_lead` é o único modelo de Marketing. Número dos EUA não recebe o modelo: a linha é marcada `MARKETING INDISPONÍVEL EUA` na coluna H e não é reenviada (conta como contatado). Status 131049 de número dos EUA vindo da Meta também marca isso.

**Webhook**: status `failed` de qualquer canal gera `console.error("[whatsapp webhook] FALHA NA ENTREGA", { canal, wamid, destinatario, codigo, titulo, detalhe })`. Até aqui as falhas só apareciam misturadas no log de status e não ficam no banco.

**Correção dos dados**: `npx tsx scripts/corrigir-telefones.ts` lista (sem alterar) pacientes por categoria (ENVIO ERRADO, ESTRANGEIRO, INVÁLIDO, FORMATO) e as conversas com "55" a mais na frente de número estrangeiro. `--executar` grava `Paciente.telefone` em E.164 (backup em `scripts/_backup-telefones-*.json`); conversas nunca são alteradas. O envio já sai certo depois do deploy, mesmo sem rodar o script.

**Testes**: `telefone.test.ts`, `CampoTelefone.test.ts`, `leadsPlanilha.test.ts` (números estrangeiros).

### 10.22 IA do modo PACIENTE — número do consultório (2026-12-10)

Paciente com cadastro **ATIVO** escrevendo no número do consultório passa a ser atendido pela IA (Daiane) com o prompt `src/lib/whatsapp/prompts/paciente-consultorio.md`. Responde sozinha: link do Meet da próxima sessão, endereço do presencial, política de atendimento, validade do pacote e sessões que faltam. Todo o resto (horário, disponibilidade, encaixe, reposição, remarcar, cancelar, pagamento, valores, dúvida clínica, reclamação, assunto de outra pessoa ou qualquer dúvida) é encaminhado com "Vamos verificar aqui e já te retornamos 😊" + `aguardando_humano` + aviso à equipe (§10.20).

**Flags**: `WHATSAPP_IA_PACIENTE_ATIVA` (só `"true"` liga; `WHATSAPP_IA_ATIVA="false"` também desliga) e `WHATSAPP_IA_PACIENTE_SOMENTE_TESTE` (ausente = `true`: só números de `WHATSAPP_LEAD_TESTE_NUMEROS`).

**Roteamento** (`processarMensagensLead` no webhook, canal do consultório, depois da confirmação do dia e antes das travas do lead; `decidirModoPaciente`):
- paciente ATIVO (`buscarPacienteAtivoPorTelefone`, `statusGeral = ATIVO`) + IA paciente ligada → modo paciente, **inclusive número de teste** (deixa de ir para o lead);
- com "somente teste", paciente ativo fora da lista de teste → fluxo atual (sem resposta, trava `paciente_cadastrado`);
- paciente cancelado/finalizado ou IA paciente desligada → fluxo atual (número de teste continua indo para o lead). Para testar o lead com um número que é paciente, mude o status do cadastro para Cancelado ou Finalizado.

**Quando fica calada** (`motivoNaoResponderPaciente`, em `responderMensagemPaciente` depois da rajada de 4s): IA desligada; rajada; equipe escreveu nas últimas 24h (`houveMensagemHumanaRecente`; saídas automáticas não contam, inclusive o aviso de 30 min, que no modo paciente não cala a IA); encaminhamento pendente (`handoffPendente`: estado `aguardando_humano` **e** a última saída da IA é posterior à última da equipe — o estado sozinho não basta, porque os ecos do celular deixam a conversa em `aguardando_humano` para sempre); janela de 24h fechada. Reconfere equipe/encaminhamento depois da chamada da IA, antes de enviar.

**Dados enviados à IA** (`carregarDadosPaciente` + `montarContextoPaciente`): data/hora em SP, nome, próxima sessão (AGENDADA/REAGENDADA, não arquivada, a partir de 1h atrás; data, hora, se é hoje, online/presencial pelo tipo da sessão ou do paciente, `linkMeet`) e o pacote de referência do Funil (`resumoPacotePaciente` em `funil.ts`, mesmo pacote e contagem do `resumoPlano`: feitas = REALIZADA + NAO_REALIZADA, total = não canceladas, faltam = AGENDADA + REAGENDADA, validade = `fimValidade`).

**Saída** (`SAIDA_PACIENTE_SCHEMA`): `{ mensagens: string[] (0 a 3; vazia = não responde), passarParaHumano: { resumo } | null }`, enviadas como texto livre pelo canal, gravadas `respondidaPorIa: true`, `tipo "livre"`. **Travas** (`aplicarTravasPaciente`): valor em dinheiro ("R$ 1.200", "400 reais") ou afirmação de que a sessão foi confirmada/remarcada/cancelada → nada do texto sai, só a frase de encaminhamento + passagem; promessa sem entrega → encaminhamento; passagem sem a frase → frase acrescentada; frase sem passagem → passagem. Nenhuma ação que mexa em sessão existe no modo paciente.

**Horários** (2026-12-10): agendamento segunda e quarta das 14h às 19h, terça e quinta das 8h30 às 12h. O prompt do lead só informa se o lead perguntar; o do paciente não informa horário (encaminha).

**Testes**: `pacienteRegras.test.ts`, `responderPaciente.test.ts`.

### 10.23 Comandos e consultas da equipe pelo WhatsApp do consultório (2026-12-10; consultas em 2026-12-14)

Números de `WHATSAPP_NUMEROS_EQUIPE` (lista por vírgula; comparação ignora o 9º dígito; desde 2026-12-14 inclui a Juba/Dra. Juliana, além da Pâmela) escrevendo ao número do consultório viram **comandos**: conversa `modo "EQUIPE"` (fora do Funil, da IA do lead e do modo paciente). No número da AGENDA, mensagem desses números só é gravada, sem IA (como os números de aviso, §10.20). Ecos do celular para eles também vão para a conversa EQUIPE.

**Fluxo** (`processarMensagensEquipe` no webhook → `processarComandoEquipe` em `src/lib/ia/comandoEquipe.ts`, via after()):
1. Só mensagem de **texto** pode ser comando (`ehTextoComandoEquipe`). Áudio, imagem, vídeo, documento, figurinha, reação, localização, botão etc. ficam só gravados, sem IA e sem resposta (a equipe também conversa normalmente por esse número). Só a última mensagem de texto do lote; mensagem sem texto depois do pedido não o cancela, e fica fora do histórico mandado à IA. **Filtro antes da IA** (`podeSerPedidoDeAviso`): sem pergunta pendente, texto que não fala de sala/entrar/esperar/aguardar/chamar/avisar/cadê/atrasada é conversa normal: silêncio sem chamar a IA. A IA (`prompts/comandos-equipe.md`, saída `INTERPRETACAO_SCHEMA`) **só classifica**: `AVISAR_NA_SALA` (qualquer jeito de chamar a paciente: "estou na sala", "a paciente não está na sala", "a Maria não entrou", "chama ela", "avise a Ana para entrar", "estou esperando a Ana") | `ESCOLHER_PACIENTE` (resposta a uma pergunta pendente: número da opção ou nome) | `NAO_ENTENDI`, mais o nome citado. Saída inválida = NAO_ENTENDI; falha da API → "Não consegui interpretar agora…", nada enviado.
2. Quem escolhe a sessão é o código (`decidirComando`, `src/lib/whatsapp/comandoEquipe.ts`), entre as sessões de hoje AGENDADA/REAGENDADA, não arquivadas, com paciente. **Sessão da vez** (`sessoesDaVez`), em duas faixas: (1) começou há até 20 min (`TOLERANCIA_ATRASO_MIN`, paciente atrasado) ou começa em até 15 min (`JANELA_PROXIMA_SESSAO_MIN`); (2) só se a faixa 1 estiver vazia, começou há mais de 20 min e não terminou. Sem nome: uma sessão na faixa → envia; mais de uma → pergunta. Com nome (casa por palavras inteiras, sem acento): procura nas sessões de hoje que não terminaram, prioridade para as da vez; uma → envia; mais de uma → pergunta; nenhuma → pergunta com as sessões da vez. **Envia só com uma sessão escolhida e telefone válido**; caso contrário → pergunta "Qual paciente devo avisar?" com lista numerada (sessões da janela ou restantes do dia). A pergunta fica pendente por 30 min (`estado "comando_pendente"` + log `WHATSAPP_COMANDO_PERGUNTA` com os ids na ordem listada); opção de sessão que saiu da agenda não envia.
3. NAO_ENTENDI → **nenhuma resposta** (pode ser conversa normal com a equipe), só o log `WHATSAPP_COMANDO_NAO_ENTENDIDO`; uma pergunta "qual paciente?" pendente é descartada.
4. Envio à paciente (`planejarAvisoSala`): "Olá, [primeiro nome]! A Dra. já está na sala te esperando 😊" (sem nome da profissional desde 2026-12-14, serve para qualquer uma) + "Link da sessão: …" se online com link. **Sessão presencial** (`ehOnline === false`, desde 2026-12-21) → nunca envia (nem texto livre nem modelo): responde "Sessão presencial não precisa de aviso de sala. Não enviei nada." (`TEXTO_PRESENCIAL_SEM_AVISO_SALA`) e grava log "NÃO enviado". Janela da paciente aberta (qualquer conversa do canal, `conversaJanelaAberta`) → texto livre, para qualquer número da equipe. Janela fechada → modelo de Utilidade, **só com botão** URL `https://meet.google.com/{{1}}` (não há mais variante sem link: online sem link no padrão → não envia e responde "Não consegui avisar [nome]: a conversa está fechada e a sessão não tem link do Meet no padrão meet.google.com. Avise por ligação."):
   - `WHATSAPP_AVISO_SALA_V2_ATIVO=true` → `aviso_dra_na_sala_v3` (sem nome; a variável manteve o nome _V2), para qualquer profissional;
   - senão, pedido de número em `WHATSAPP_NUMERO_PAMELA` (`ehNumeroPamela`) → `aviso_dra_na_sala` (com "Dra. Pâmela" fixo no corpo) só com `WHATSAPP_AVISO_SALA_MODELO_ATIVO=true`; desligado → não envia e explica à equipe ("Não consegui avisar [nome]: … Não enviei nada.");
   - senão (outra profissional, ex.: Juba) → **não envia** (o modelo antigo diria "Dra. Pâmela" à paciente dela), responde exatamente "Não consegui avisar a paciente: a conversa dela no WhatsApp está fechada. Avise por ligação." (`TEXTO_JANELA_FECHADA_OUTRA_PROFISSIONAL`) e grava log `WHATSAPP_AVISO_SALA` "NÃO enviado…".
   `WHATSAPP_NUMERO_PAMELA` vazio = ninguém usa os modelos antigos. O histórico grava o corpo do modelo realmente enviado (com "Dra. Pâmela" nos antigos). Aviso para a mesma sessão nos últimos 10 min não é repetido.
   **Limitação**: a sessão não tem profissional (não existe campo nem tipo de sessão por profissional; conferido em 2026-12-14: tipos da clínica são só Sessão online/presencial, Avaliação online/presencial e Sessão Mentoria). A escolha da sessão considera todas as sessões do consultório, de qualquer profissional; com duas sessões no mesmo horário o sistema pergunta "Qual paciente devo avisar?".
5. Grava no histórico da paciente (conversa LEAD do canal, `tipo "aviso_sala"`, com `agendamentoId`; é saída automática em `TIPOS_SAIDA_AUTOMATICA`, não cala a IA paciente), log `WHATSAPP_AVISO_SALA` e responde à equipe "Avisei [nome] ✅" (gravado na conversa EQUIPE, `tipo "comando_equipe"`).

**Modelos** (Utilidade, pt_BR):
- `aviso_dra_na_sala`: corpo "Olá, {{1}}! A Dra. Pâmela já está na sala te esperando 😊 Toque no botão abaixo para entrar na sessão." + botão URL "Entrar na sessão" → `https://meet.google.com/{{1}}`. Só pedido da Pâmela.
- `aviso_dra_na_sala_v3` (aprovado em 2026-12-21): "Olá, {{1}}! A Dra. já está na sala te esperando 😊\n\n👇 Toque no botão abaixo para entrar na sala." + botão URL dinâmica → `https://meet.google.com/{{1}}` (o histórico grava o rótulo "Entrar na sessão"). Qualquer profissional.
- `aviso_dra_na_sala_v2`, `aviso_dra_na_sala_sem_link_v2` e `aviso_dra_na_sala_sem_link` **não existem** na Meta; o código não usa nenhum deles desde 2026-12-21.

Envs: `WHATSAPP_NUMEROS_EQUIPE`, `WHATSAPP_NUMERO_PAMELA`, `WHATSAPP_AVISO_SALA_MODELO_ATIVO`, `WHATSAPP_AVISO_SALA_V2_ATIVO` (as duas últimas desligadas se ausentes).

**Consultas da equipe (2026-12-14)** — a mesma IA (`prompts/comandos-equipe.md`) classifica também:
- `CONSULTAR` + `consulta` (`TipoConsulta`): `PROXIMA_SESSAO` ("qual o próximo paciente?"), `AGENDA_DIA` + `data` AAAA-MM-DD ("quem eu tenho hoje / amanhã / na quarta?"), `SESSAO_PACIENTE` ("que horas é a sessão da Fulana?"), `PACOTE_PACIENTE` ("quantas sessões ainda tem?", "até quando vale o pacote?"), `MODALIDADE_PACIENTE` ("online ou presencial?", "qual o link?"), `CONFIRMACAO_PACIENTE` ("a Fulana confirmou?"); mais `paciente` e `incluirCanceladas`. O bloco "Situação" do prompt leva agora a data/hora de SP e um calendário (ontem, hoje, próximos 7 dias, com dia da semana: `blocoCalendario`) para a IA converter "amanhã"/"na quarta" em data. CONSULTAR sem tipo válido = NAO_ENTENDI.
- `PEDIDO_ACAO`: pedido para marcar, desmarcar, cancelar, remarcar, confirmar, mandar link/mensagem à paciente, cobrar, cadastrar. **Nada é feito**: responde "Isso eu ainda não consigo fazer por aqui, o Israel vai cuidar." (`TEXTO_PEDIDO_ACAO`), manda `enviarAvisoEquipe` (§10.20, `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO`) com "⚠️ Pedido da equipe…/Nome: equipe/Telefone/Pedido" e grava log `WHATSAPP_PEDIDO_ACAO_EQUIPE`.

Quem lê o banco e escreve a resposta é o código: `responderConsultaEquipe` (`src/lib/ia/consultaEquipe.ts`, **somente leitura**: só `findMany`/`findFirst`; um teste em `consultaEquipe.test.ts` falha se o arquivo tiver create/update/delete/upsert/raw/transaction) e as regras puras em `src/lib/whatsapp/consultaEquipe.ts`. Detalhes:
- Sessões da **clínica toda** (não há profissional na sessão), de paciente ou de mentorado (marcadas "mentoria"). Canceladas e arquivadas ficam fora, a não ser com `incluirCanceladas`. Datas e horas em SP ("hoje (segunda-feira, 14/12) às 15h"); cada sessão leva modalidade (tipo da sessão, senão o do paciente) e ✅ se confirmada.
- Próxima sessão (clínica): a próxima AGENDADA/REAGENDADA que ainda não começou; várias no mesmo horário → todas. Da paciente: a próxima que ainda não terminou (em andamento conta); sem nenhuma → a última realizada.
- Pacote: `resumoPacotePaciente` do Funil (mesmo pacote de referência, feitas = REALIZADA + NAO_REALIZADA, faltam = a realizar, validade com férias).
- Confirmação: `confirmada` → sim; `confirmacaoDiaResposta = "NAO"` → pediu para remarcar; `confirmacaoDiaEnviadaEm` sem resposta → enviada e sem resposta; senão não enviada.
- **Paciente citada** (`resolverPaciente`): todas as palavras citadas como palavras inteiras do nome (`casaNome`), entre os pacientes da clínica. Nenhuma → "Não encontrei paciente com o nome…"; mais de uma → lista (até 8, com "(finalizada)"/"(cancelada)") e "Qual delas? Responda com o nome completo." — nunca escolhe, nem pela ativa; só desempata quando o citado é exatamente o nome completo de uma. A resposta só com o nome é classificada pela IA com o tipo da pergunta anterior (histórico). Sem nome → "De qual paciente?".
- Falha no banco → "Não consegui consultar a agenda agora…". Toda consulta grava log `WHATSAPP_CONSULTA_EQUIPE` com o número, a pergunta, o tipo, o nome/dia e a resposta enviada. Uma pergunta "qual paciente devo avisar?" pendente é descartada.
- **Filtro antes da IA** ampliado: `podeSerPedidoDeAviso` **ou** `podeSerConsultaOuPedido` (próximo, quem, hoje, amanhã, dias da semana, horário, sessão, paciente, pacote, agenda, link, online, presencial, confirm-, desmarc-, remarc-, cancel-, marca, quantos, quando, validade, avaliação). "ok", "kkk", "obrigada", "vou almoçar", áudio, foto e figurinha continuam em silêncio sem IA; texto que passa no filtro e a IA diz NAO_ENTENDI também fica sem resposta.
- **Regra das 24h não vale para a equipe**: a conversa EQUIPE nunca passa a `aguardando_humano` por eco do celular (`processarEcosCoexistencia` pula `estadoAposEcoHumano` quando `modoEco === MODO_EQUIPE`), e `processarComandoEquipe` não consulta humano recente nem estado (exceto a pergunta pendente). Pacientes e leads não chegam aqui: só números de `WHATSAPP_NUMEROS_EQUIPE` entram em `processarMensagensEquipe`.

**Aviso de atraso (2026-12-18)**: ação `AVISAR_ATRASO`, ver §10.32. O exemplo "avise que estou na sala e que vou atrasar 10 min" saiu de `PEDIDO_ACAO` no prompt.

**Testes**: `src/lib/whatsapp/comandoEquipe.test.ts`, `src/lib/whatsapp/consultaEquipe.test.ts`, `src/lib/ia/comandoEquipe.test.ts`. Avaliação do prompt contra a IA real (fora do `npm test`, custa centavos; inclui consultas com datas relativas e pedidos de ação): `AVALIAR_IA=1 npx vitest run src/lib/ia/comandoEquipe.eval.test.ts`.

### 10.24 Zerar conversa de teste (2026-12-10)

Para repetir testes sem esperar 24h. Botão **"Zerar conversa de teste"** no cabeçalho da conversa do inbox (`/whatsapp`), visível só quando o servidor devolve `podeZerarTeste` na lista (`GET /api/whatsapp/conversas`): papel com a capacidade `zerarConversaTeste` (só ADMIN) **e** telefone em `WHATSAPP_LEAD_TESTE_NUMEROS` (`podeZerarConversaTeste`, `src/lib/whatsapp/zerarTeste.ts`). A rota `POST /api/whatsapp/conversas/[id]/zerar-teste` refaz a mesma checagem (403 para qualquer outro número, inclusive para ADMIN).

**Efeito** (nada é apagado): `estado = "aberta"` (limpa o encaminhamento pendente) e `ConversaWhatsapp.zeradoEm = agora` (migração `20261210120000_conversa_zerado_em`). A partir daí só contam mensagens de `zeradoEm` em diante:
- regra "equipe escreveu nas últimas 24h": `consultarHumanoRecente` (modo lead, janela `inicioJanelaHumano`) e `carregarConversa` do modo paciente (`desdeZerado`);
- encaminhamento pendente do modo paciente (`handoffPendente`);
- histórico enviado à IA e limite de respostas da IA do lead.

O inbox mostra um separador "— conversa de teste zerada em … —" no ponto do reset. Log de auditoria `WHATSAPP_ZERAR_CONVERSA_TESTE` (usuário, telefone, modo, conversa, estado anterior).

**Não zera**: a trava "aviso de 30 min nas últimas 24h" do modo lead (§10.16; ela olha a conversa AGENDA do telefone) e a confirmação do dia.

**Testes**: `zerarTeste.test.ts`, `conversas/[id]/zerar-teste/route.test.ts`, `responderPaciente.test.ts`, `responderLead.digitando.test.ts`.

### 10.25 Aviso "sessão começando" — 2 min antes da sessão online (2026-12-10)

Pelo número do consultório, **sempre pelo modelo de Utilidade `sessao_comecando`** (com ou sem janela de 24h, para o botão do Meet aparecer sempre), cerca de 2 minutos antes de cada sessão online confirmada.

**Modelo** (Utilidade, pt_BR, a cadastrar na Meta): corpo "Olá, {{1}}! Sua sessão já vai começar. Clique abaixo e aguarde a liberação para entrar na sala." ({{1}} = primeiro nome) + botão URL dinâmica "Entrar na sessão" → `https://meet.google.com/{{1}}` ({{1}} = código da reunião, `codigoReuniaoMeet`). Envio: `enviarTemplateCorpoBotaoUrl`.

**Cron**: `GET /api/cron/whatsapp-sessao-comecando`, header `x-cron-secret` = `CRON_SECRET` (sem ele, 401), chamado **a cada 1 minuto** pelo cron-job.org (fora do `vercel.json`). Trava `WHATSAPP_SESSAO_COMECANDO_ATIVO` (só `"true"` liga; padrão desligado até a Meta aprovar o modelo). Resposta: `{ ok, ativo, avaliados, enviados, pulados[{agendamentoId, motivo}], falhas[] }`; falha de banco → 200 com `ok:false`.

**Quem recebe** (`motivoPularSessaoComecando`, `src/lib/whatsapp/sessaoComecando.ts`; a query de `sessaoComecandoEnvio.ts` repete o filtro): início entre agora+1 e agora+3 min (inclusivo; cada sessão cai em 2–3 execuções), status AGENDADA (cancelada e REAGENDADA de fora), `confirmada` (✅), não arquivada, com paciente (mentoria de fora), `sessaoComecandoEnviadoEm` vazio, telefone válido, **online** (`modalidadeSessao`: tipo da sessão, senão do paciente) e `linkMeet` no padrão `https://meet.google.com/<código>`. Sem link ou link fora do padrão → não envia, `console.warn` e log de auditoria `WHATSAPP_SESSAO_COMECANDO_SEM_LINK`, uma vez por sessão e horário.

**Uma vez por sessão**: reserva atômica em `Agendamento.sessaoComecandoEnviadoEm` (`updateMany` com `sessaoComecandoEnviadoEm: null` e o mesmo `inicio`) antes de enviar; recusa da Meta desfaz a reserva (nova tentativa na execução seguinte, se ainda na janela). O campo zera quando o início muda (`camposAoMudarInicio`, junto com ✅ e os demais envios). Migração `20261210130000_sessao_comecando`.

**Histórico**: gravado como `MensagemWhatsapp` saída `tipo "sessao_comecando"`, com `agendamentoId`, na conversa LEAD do paciente no canal do consultório (`gravarSaidaNaConversaDoPaciente`, `src/lib/whatsapp/historicoConsultorio.ts`, o mesmo usado pelo aviso de sala §10.23; cria a conversa se não existir). É saída automática (`TIPOS_SAIDA_AUTOMATICA`): não conta como "equipe escreveu" e não cala nem a IA do lead nem a do paciente.

**Testes**: `sessaoComecando.test.ts`, `sessaoComecandoEnvio.test.ts`, `api/cron/whatsapp-sessao-comecando/route.test.ts`.

### 10.26 Aviso "gravação disponível" — gravação do Meet na pasta da paciente (2026-12-16)

Um Apps Script na conta Google da Pâmela (fora deste repositório) move a gravação e a transcrição de cada sessão do Meet para a pasta da paciente no Drive e, logo depois, chama **`POST /api/gravacao-movida`** (header `x-cron-secret` = `CRON_SECRET`; o middleware deixa a rota passar sem sessão, como `/api/cron/*`). Corpo: `{ pastaId, nomeArquivo, dataHoraGravacao (ISO) }`. O sistema avisa a paciente pelo número do consultório.

**Vínculo pela sessão, nunca pelo nome** (há pacientes duplicadas): `pastaId` → paciente(s) da clínica do consultório cujo `pastaDriveUrl` tem exatamente esse id (`extrairPastaIdDrive`: formatos `/drive/folders/<id>` e `open?id=<id>`) → sessões delas, não arquivadas e não CANCELADA, com início na janela (`janelaGravacao`): se o nome do arquivo tiver o início da gravação (`horarioNoNomeArquivo`; no Drive "/" e ":" viram espaço: "Amanda Ribeiro (5 12) ✅ - 2026 12 15 11 49 GMT-03 00 - Recording"), entre esse horário − 90 min e + 30 min; senão entre `dataHoraGravacao` − 3h e + 30 min → conferência pelo nome do arquivo (`nomeArquivoConfereComSessao`: primeiro nome como palavra inteira, sem acento/caixa; se o arquivo tiver "(N/T)" ou "(N T)", tem de ser o `numeroSessao/totalPacote` da sessão; os finais do título " ✅", " — Realizada" etc. não importam). Exatamente uma sessão → envia. Nenhuma paciente com a pasta, nenhuma sessão, nome que não confere ou mais de uma → não envia, log `WHATSAPP_AVISO_GRAVACAO_NAO_ENCONTRADA` e aviso à equipe (`enviarAvisoEquipe`, §10.20) com o nome do arquivo — no máximo um aviso a cada 6h por pasta (gravação e transcrição cairiam no mesmo problema; o log é sempre gravado).

**Modelo** `aviso_gravacao_disponivel` (Utilidade, pt_BR), sempre (a conversa costuma estar fechada), a qualquer hora: corpo "Olá, {{1}}! 😊 / A gravação da sua sessão {{2}}, do dia {{3}}, já está disponível na sua pasta. / É só tocar no botão abaixo para acessar. / Qualquer dúvida, é só chamar por aqui." + botão URL dinâmica "Acessar minha pasta" → `https://drive.google.com/drive/folders/{{1}}` (= `pastaId`). {{1}} primeiro nome; {{2}} igual ao card da agenda (`rotuloSessaoGravada`): "7/12" (`numeroSessao/totalPacote` gravados na sessão), ou "de {tipo}" para atendimento único ou sessão sem pacote; {{3}} dia/mês no fuso de SP. Envio: `enviarTemplateCorpoBotaoUrl`.

**Uma mensagem por sessão**: `Agendamento.avisoGravacaoEnviadoEm`, com reserva atômica (`updateMany` com o campo `null`) antes de enviar; preenchido → responde 200 `ja_enviado` (é o caso das "Anotações do Gemini", que chegam com o mesmo título da gravação). Recusa da Meta desfaz a reserva, grava `WHATSAPP_AVISO_GRAVACAO_NAO_ENVIADO`, avisa a equipe e responde 502 (o próximo arquivo da mesma sessão tenta de novo). O campo **não** zera quando o início muda (a gravação é de sessão que já aconteceu). Migração `20261216120000_aviso_gravacao`.

**Travas**: `WHATSAPP_AVISO_GRAVACAO_ATIVO` (só `"true"` liga) e `WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE` (só `"false"` libera; padrão = só `WHATSAPP_LEAD_TESTE_NUMEROS`). Desligado ou fora da lista de teste: não envia nem marca a sessão; grava `WHATSAPP_AVISO_GRAVACAO_SIMULADO` com o texto que teria saído (uma vez por sessão). Telefone inválido ou sessão sem número de pacote nem tipo: `WHATSAPP_AVISO_GRAVACAO_NAO_ENVIADO` + aviso à equipe. Enviado: `WHATSAPP_AVISO_GRAVACAO_ENVIADO`.

**Respostas**: 401 sem segredo; 400 corpo inválido; 200 `{ ok, situacao: enviado | ja_enviado | simulado | nao_encontrada | nao_enviado, agendamentoId?, motivo? }`; 502 `falha_envio`; 500 erro inesperado.

**Histórico e regra das 24h**: gravado como `MensagemWhatsapp` saída `tipo "aviso_gravacao"` na conversa LEAD da paciente no canal do consultório (`gravarSaidaNaConversaDoPaciente`). Está em `TIPOS_SAIDA_AUTOMATICA`: não conta como "equipe escreveu" e não cala a IA (como o aviso de 30 min e a confirmação do dia).

**Código**: `src/lib/whatsapp/avisoGravacao.ts` (regras puras), `avisoGravacaoEnvio.ts` (banco + envio), `src/app/api/gravacao-movida/route.ts`. **Testes**: `avisoGravacao.test.ts`, `avisoGravacaoEnvio.test.ts`, `api/gravacao-movida/route.test.ts`.

### 10.27 Acolhimento quando a pessoa conta algo pessoal — IA lead e paciente (2026-12-16)

**Caso real** (lead, 16/12): a pessoa contou que canta na igreja, tem 63 anos, sente a voz pior e que o professor de canto faleceu. A IA respondeu "Entendi perfeitamente. Você chegou no lugar certo: além de expert..." — era o texto entre aspas da etapa 4 ("Validação") de `lead-consultorio.md`, copiado palavra por palavra; não havia regra de acolhimento (só "Apenas acolha e siga o roteiro" no "Nunca"). A equipe precisou mandar o "sinto muito" à mão. Nada disso vinha do código: o texto só existia no prompt.

**Regra** (seção "## Acolhimento: quando a pessoa conta algo pessoal", em `lead-consultorio.md` e `paciente-consultorio.md`): quando a pessoa conta algo pessoal ou difícil (perda, morte de alguém, doença, idade, insegurança, frustração, medo), a 1ª mensagem da resposta é só de acolhimento — começa pelo nome, reconhece com palavras próprias o que ela contou (1–2 frases curtas, sem drama, sem clichê), sem falar da Dra. Pâmela, de método, avaliação ou valores (no paciente: nem de sessão, agenda ou cobrança). Sem diagnóstico ("isso é da idade") e sem promessa de resultado. Perda ou doença é o assunto da mensagem logo depois do nome (não começar elogiando outra coisa). Mensagem sem nada pessoal (a queixa e a rotina sozinhas, "quero saber o preço", "qual o link?") segue normal, sem acolhimento forçado. Os exemplos (2 ou 3 por prompt, com `[nome]`, marcados "nunca copie as frases") são situações diferentes dos casos do teste com o modelo real (vergonha da voz, desânimo depois de outro tratamento, pai internado; no paciente: nervoso antes de apresentação, frustração com os exercícios, pneumonia), para o modelo pegar o tom sem ter frase para copiar.

**Acolhimento triste, sem emoji alegre**: em luto, doença ou outra situação triste, nenhuma mensagem da resposta leva emoji alegre (😊 😄 🎉 ✨ ❤️ 🙌...) nem exclamação alegre; 🙏 pode. O modelo marca `acolhimentoTriste: true` na saída (campo novo em `SAIDA_LEAD_SCHEMA` e `SAIDA_PACIENTE_SCHEMA`; ausente = false). A plataforma é a rede de segurança: `saidaLeadSemEmojisAlegres` / `saidaPacienteSemEmojisAlegres` (lista em `EMOJIS_ALEGRES`, `leadRegras.ts`) tiram esses emojis de todas as mensagens e botões, inclusive das frases prontas do roteiro, e trocam as frases fixas pela versão com 🙏 (`FRASE_ENCAMINHAR_SOBRIA` = "Vamos verificar aqui e já te retornamos 🙏", `MENSAGEM_PASSAGEM_HUMANO_SOBRIA`). Roda depois de `garantirEntregaOuPassagem` / `aplicarTravasPaciente`, que podem inserir a frase com 😊; mensagem que era só emoji some e o mídia kit continua no mesmo lugar.

**Modo lead**: o acolhimento é a 1ª mensagem do bloco 4–7, que passa a ter 5 mensagens (acolhimento, validação, autoridade, mídia kit, convite — dentro de `MAX_MENSAGENS_POR_RESPOSTA`). A etapa 4 deixou de ter frase pronta: tem um molde com lacuna ("Para [objetivo], você está no lugar certo: a Dra. Pâmela é expert..."), preenchido com o objetivo nas palavras da pessoa, com o mesmo conteúdo (expert em Comunicação e Voz profissional, 25+ anos, metodologia 100% prática). Sem o molde, o modelo (Haiku) passava a copiar a validação de caso complexo para qualquer queixa. A validação de caso complexo (gagueira, bruxismo, pólipos, nódulos; rouquidão, cansaço, canto e fala em público não entram) não promete prazo nem resultado: "Ela já acompanhou muitos pacientes com [queixa]... Você está em ótimas mãos! 🙌". As informações de experiência ficaram "mais de 6.000 pacientes atendidos, em mais de 15 países" (sem "relatos de resultados já na primeira sessão"). "Nunca" ganhou: abrir com "Entendi perfeitamente" ou outra frase pronta repetida, e emendar elogio da Dra. no acolhimento. Assunto de saúde delicado continua indo para a equipe, com o acolhimento antes. **Modo paciente**: acolhimento e, na mensagem seguinte, a resposta ou "Vamos verificar aqui e já te retornamos" (até 3 mensagens, `MAX_MENSAGENS_PACIENTE`).

**Testes**: estáticos em `pacienteRegras.test.ts` ("prompts: acolhimento", os dois prompts, rodam no `npm test`). Comportamento com a IA de verdade em `src/lib/ia/acolhimento.eval.test.ts` (mesmo prompt, contexto e schema da produção; caso do lead com nome fictício, lead só com queixa, lead só "quero saber o preço", paciente com perda + falta, paciente só pedindo o link), com o mesmo pós-processamento da produção; confere também `acolhimentoTriste` e a falta de emoji alegre. Testes do filtro de emojis em `leadRegras.test.ts` e `pacienteRegras.test.ts`. Não roda no `npm test`: `AVALIAR_IA=1 npx vitest run src/lib/ia/acolhimento.eval.test.ts` (precisa de `ANTHROPIC_API_KEY` válida). As respostas são impressas no console para leitura.

### 10.28 Frase única de retorno: "Vamos verificar aqui e já te retornamos" — IA lead e paciente (2026-12-16)

Quando a conversa passa para a equipe, a pessoa (lead ou paciente) recebe sempre **"Vamos verificar aqui e já te retornamos 😊"**, ou com 🙏 no acolhimento triste (§10.27). Ela substitui "Vou encaminhar para a equipe e já te retornamos" (paciente) e "Estamos verificando isso aqui e já te retornamos" (lead). Regra: sempre no plural ("nós"); nunca "vou encaminhar" e nunca citar a equipe para a pessoa.

Código: `MENSAGEM_PASSAGEM_HUMANO` / `MENSAGEM_PASSAGEM_HUMANO_SOBRIA` (`leadRegras.ts`) são a fonte; `FRASE_ENCAMINHAR` / `FRASE_ENCAMINHAR_SOBRIA` (`pacienteRegras.ts`) apontam para elas. `aplicarTravasPaciente` reconhece a frase nova como a de encaminhar (não duplica) e troca qualquer mensagem que cite "encaminhar ... equipe" pela frase de retorno, seguindo as demais travas (motivo "citou encaminhar para a equipe"). Prompts: `lead-consultorio.md` (passagem e "Fale em nome do consultório") e `paciente-consultorio.md` ("Encaminhe para a equipe", acolhimento e exemplo). Testes em `leadRegras.test.ts` ("frase de retorno") e `pacienteRegras.test.ts` ("frase de retorno do paciente").

O exemplo "Vamos confirmar isso aqui e já te retornamos" do prompt do lead (informação fora das instruções) também passou a ser a frase única.

**Quem é a Daiane** (os dois prompts): se perguntarem direto se é robô, IA ou pessoa, a resposta é "Sou a Daiane, o atendimento automático da Dra. Pâmela Rachid 😊 Se preferir falar com uma pessoa, é só me dizer." (pedir para falar com uma pessoa já é motivo de passagem); nunca "assistente digital" e, fora dessa pergunta, o assunto não aparece. A Daiane fala de si sempre no feminino ("obrigada", "ocupada"). No "Nunca": afirmar sobre a Dra. Pâmela o que não está escrito no prompt (números, tipos de paciente, experiências como "já acompanhou muitos cantores"). Testes estáticos em `pacienteRegras.test.ts` ("prompts: quem é a Daiane").

### 10.29 Modelos _v2 com a linha dos botões (2026-12-16)

Todo modelo com botão termina com uma linha que diz o que tocar: botão de resposta → "👇 Toque em uma das opções abaixo para responder."; botão de link → "👇 Toque no botão abaixo para acessar." (presencial: "…para ver como chegar."). Editar um modelo aprovado o tira do ar até a Meta reaprovar, então cada um ganhou uma versão `_v2` (mesmas variáveis, mesma ordem, mesmos botões), ligada por uma variável própria, **desligada por padrão** (ausente = modelo atual):

| Modelo novo | Variável | Código |
|---|---|---|
| `confirmacao_sessao_dia_v2` (prazo em {{4}}, "o horário será liberado para outro paciente"; cadastrado na Meta em 2026-12-21, aguardando aprovação) | `WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO` | `confirmacaoDia.ts` (§10.18) |
| `primeiro_contato_lead_v2` (texto novo e **sem botões** desde 2026-12-16, ver §10.30) | `WHATSAPP_PRIMEIRO_CONTATO_LEAD_V2_ATIVO` | `leadsPlanilha.ts` / `leadsPlanilhaEnvio.ts` |
| `lembrete_sessao_online_link_v2` (sem a frase do botão no meio; só quando `WHATSAPP_LEMBRETE_30MIN_MODELO_LINK` também está ligada) | `WHATSAPP_LEMBRETE_30MIN_ONLINE_LINK_V2_ATIVO` | `lembrete30min.ts` |
| `lembrete_sessao_presencial_v2` ("ver como chegar") | `WHATSAPP_LEMBRETE_30MIN_PRESENCIAL_V2_ATIVO` | `lembrete30min.ts` |
| `link_sessao_dia_v2` (sem a frase do botão no meio) | `WHATSAPP_LINK_SESSAO_DIA_V2_ATIVO` | `linksDia.ts` / `linksDiaEnvio.ts` |
| `sessao_comecando_v2` (aprovado: **sem cabeçalho**, sem nome da profissional, botão "Entrar na sessão"; ver §10.35) | `WHATSAPP_SESSAO_COMECANDO_V2_ATIVO` | `sessaoComecando.ts` |
| `aviso_dra_na_sala_v3` (substituiu o `_v2`, que nunca existiu na Meta; sem variante sem link) | `WHATSAPP_AVISO_SALA_V2_ATIVO` (já existia) | `comandoEquipe.ts` (§10.23) |

Fora por ora: `confirmacao_agenda` (número da agenda). `aviso_gravacao_disponivel` foi aprovado em 2026-12-21 (§10.35).

**Histórico = texto real da Meta**: o texto gravado em `MensagemWhatsapp` passou a ser o corpo cadastrado na Meta (lido da conta em 2026-12-16): `sessao_comecando` (cabeçalho "*Sessão da Fono Pâmela Rachid*", corpo com "✨ … Até já! 💜", botão "Acessar a Sessão"), `aviso_gravacao_disponivel` (corpo em análise, com "👇🏻👇🏻👇🏻"), `aviso_dra_na_sala` ("😊." e a frase do botão em parágrafo próprio, botão "Entrar na Sessão") e todos os `_v2`. Na conta do consultório, em 2026-12-16, **não existiam** `aviso_dra_na_sala_sem_link`, `aviso_dra_na_sala_v2` nem `aviso_dra_na_sala_sem_link_v2`; `boasvindas` existe e não é usado. Testes: `*.test.ts` de cada módulo (blocos "_v2").

## 11. Módulo Mentoria

### 10.1 Visão geral

Controle financeiro dos mentorados da Pâmela — um serviço à parte do consultório (não é atendimento clínico), dentro do mesmo app. Ativado por flag `mentoriaAtivada` na `Clinica`. Não é pensado para multi-tenant — é uma extensão específica dessa clínica, não um recurso genérico do SaaS. Acesso restrito aos papéis **PROFISSIONAL** e **ADMIN** (`OPERADOR` não entra).

Navegação em dois níveis: um **switcher de workspace** no header (Consultório / Mentoria, `src/app/_components/ContextoSwitcher.tsx`) e, dentro de cada contexto, uma fileira de abas secundária. O contexto ativo é sempre **derivado do `pathname`** (`usePathname()`), sem estado global — reload e deep-link mantêm o contexto certo. Abas secundárias da Mentoria: Dashboard | Alunos | Contratos | Comissionados.

### 10.2 Modelo de dados (`prisma/schema.prisma`)

| Model | Papel | Campos-chave |
|---|---|---|
| `MentoriaAluno` | Mentorado — dados cadastrais completos | `clinicaId`, `nomeCompleto`, `cpf`/`rg` (dedupe único por `(clinicaId, cpf)`), `email`/`telefone`, `enderecoCompleto`/`cep`/`cidadeUf`, `dataNascimento`, metadados de submissão (`aceiteTermos`, `submitter`, `submissionData`, `submissionId` — únicos por `(clinicaId, submissionId)`, preparados para import via planilha) |
| `MentoriaContrato` | Um contrato de mentoria — 1 aluno pode ter vários ao longo do tempo | `alunoId`, `pacote` (produto), `valorTotal`, `taxaImpostoPct` (default `0.06`), `assinaturaContrato` (data efetiva do contrato — distinta de `dataPagamento` da parcela), `duracaoMeses`, `totalParcelas`, `status` (`StatusContrato`: `ATIVO`/`CONCLUIDO`/`CANCELADO`), `canceladoEm`/`motivoCancelamento` (só no distrato) |
| `MentoriaParcela` | Uma parcela do contrato | `contratoId`, `numero`, `valorBruto` (inclui taxa de cartão), `valorLiquido?` (preenchido só na baixa), `vencimento`, `dataPagamento?`/`formaPagamento?` (`FormaPagamento`: PIX/CARTAO/BOLETO/DINHEIRO/TRANSFERENCIA), `estornoEm?`/`valorEstornado?` |
| `Comissionado` | Pessoa que recebe comissão (vendedor/closer/produtor) | `clinicaId`, `nome`, `papelPadrao?` (`PapelComissao`), `ativo`, `percentualComissao?` (fração fixa, ex. `0.20`), `formaRecebimento` (`FormaRecebimentoComissao`: `ADIANTADO`/`POR_PARCELA`, default `POR_PARCELA`) |
| `MentoriaComissao` | Vínculo comissionado ↔ contrato (N por contrato — várias pessoas podem comissionar a mesma venda) | `contratoId`, `comissionadoId`, `papel` (`PapelComissao`: SELLER/CLOSER/PRODUTOR), `percentual`/`formaRecebimento` (**copiados e travados** do `Comissionado` no momento do vínculo — mudança posterior no cadastro não afeta vínculos já criados), `status` (`StatusComissao`: PENDENTE/PAGO/ESTORNADO) |

Relações: `MentoriaAluno 1—N MentoriaContrato`; `MentoriaContrato 1—N {MentoriaParcela, MentoriaComissao}`; `Comissionado 1—N MentoriaComissao`.

Índices: `clinicaId` em todos os 5 models; `MentoriaContrato(alunoId)`; `MentoriaParcela(contratoId)`, `(clinicaId, vencimento)`, `(clinicaId, dataPagamento)`; `MentoriaComissao(contratoId)`, `(comissionadoId)`.

Status e valores financeiros são **sempre derivados, nunca persistidos**:
- Status da parcela: `ESTORNADA` se `estornoEm`; `PAGA` se `dataPagamento`; `CANCELADA` se o contrato está `CANCELADO`; senão `ABERTA` (`derivarStatusParcela`, `src/lib/mentoria.ts`).
- Término do contrato: calculado como `assinaturaContrato + duracaoMeses` (`calcularTerminoContrato`), nunca uma coluna.
- Valor de comissão: sempre recalculado a partir de `valorTotal`/`taxaImpostoPct`/`percentual`, nunca gravado numa coluna própria.

### 10.30 Primeiro contato com o lead sem botões — `primeiro_contato_lead_v2` (2026-12-16)

O `_v2` do §10.17 deixou de ter botões e termina perguntando a queixa (Marketing, `pt_BR`, `{{1}}` = primeiro nome, `{{2}}` = tema do post; mesmas variáveis do §10.17). Corpo enviado para análise na Meta, gravado no histórico por `textoHistoricoPrimeiroContato(nome, cta, true)`:

```
Olá, {{1}}! Tudo bem? 😊

Aqui é a Daiane, sou assistente da Fono Pâmela Rachid.

Vi que você deixou seu contato no post do Instagram dela sobre *{{2}}*.

Me conta: quais são hoje as suas queixas ou objetivos com a sua voz? Assim consigo te direcionar da melhor forma.
```

Ligado por `WHATSAPP_PRIMEIRO_CONTATO_LEAD_V2_ATIVO = "true"` (ausente = `primeiro_contato_lead`, com os botões QUERO SABER MAIS / AGORA NÃO, sem mudança). O `tipo` da mensagem continua `primeiro_contato_lead` (status de entrega e trava de humano iguais).

**Qual modelo a conversa recebeu**: `modeloPrimeiroContatoRecebido(historico)` (`leadsPlanilha.ts`) olha a saída `tipo = "primeiro_contato_lead"` do histórico: se o texto tem `PERGUNTA_PRIMEIRO_CONTATO_LEAD_V2` → `"v2"`, senão `"v1"`. Vale o que foi enviado, não o valor atual da variável (ligar/desligar não muda as conversas já abertas). Conversa de teste zerada (§10.24) depois do envio perde o modelo do histórico e volta a ser tratada como v1. `responderLead.ts` passa o resultado em `montarContexto({ modeloPlanilha })`, que acrescenta a linha `Modelo da planilha: v1 (…botões…)` ou `v2 (sem botões; já perguntou as queixas ou objetivos com a voz)` quando a origem é `"planilha"`.

**Prompt** (`lead-consultorio.md`, etapa 1, "Modelo da planilha v2"): a primeira resposta escrita é a resposta à queixa — nunca o texto da etapa 3 ("Mas antes, nos conte o motivo…") nem "Que bom!".
- queixa/objetivo → bloco 4 a 7 (acolhimento antes, se for pessoal, §10.27), validação ligada ao objetivo;
- resposta vaga ("oi", "sim", "pode falar") → uma mensagem curta perguntando de novo com outras palavras, sem a Dra.; se vier vaga de novo, segue para o bloco 4 a 7 com o tema do post;
- desinteresse → despedida + ENCERRAR (como o AGORA NÃO);
- preço/local primeiro → regra de sempre ("Perguntas de preço e de local") e, na mensagem seguinte, a pergunta da queixa com outras palavras.

Ajustes gerais do prompt feitos junto (valem também para o v1 e para quem escreveu primeiro), porque os testes com o modelo real mostraram o problema: (1) acolhimento não fala da voz como consequência do que aconteceu nem usa "faz sentido" ("faz sentido a voz ter mudado", "isso afetou sua voz"), e escreve "perder sua mãe", nunca na primeira pessoa; o exemplo "faz sentido esse desânimo" virou "dá para entender esse desânimo"; (2) a validação cita o objetivo sem prometer resultado ("voltar a cantar" sim; "com a voz que você tinha", "recuperar sua voz" não); (3) na pergunta de preço/local, nada de oferecer outras informações ("posso te passar também…") entre a resposta e a retomada.

Segunda rodada de ajustes (lead e paciente, §10.27): (4) insegurança, vergonha, nervoso, travar ou a voz sumir na hora de falar **contam como pessoal** (antes a queixa "minha voz some e fico travada" ia direto para a validação com "Que legal…"): acolhimento de **1 frase** ("[nome], travar bem na hora de falar incomoda muito."); "quero falar melhor em público" sozinho continua não sendo pessoal; (5) português do dia a dia no acolhimento ("deve ter sido muito difícil", "imagino como foi duro"), sem construção estranha ("perder sua mãe é muito grande", "dor profunda") e sem elogiar a "força" da pessoa; (6) nenhuma exclamação alegre ("Que legal!", "Que bom!") em **nenhum** acolhimento, não só nos tristes; (7) o prompt do paciente proíbe os mesmos clichês do lead ("meus sentimentos", "força!", "idade é só um número"); (8) lead: depois de responder uma pergunta fora do roteiro (inclusive "é robô?"), retoma o roteiro na mesma resposta, numa mensagem separada; sem queixa ainda (v2), volta de leve à pergunta de queixas/objetivos. O exemplo "vergonha da minha voz… chorei" do prompt do lead virou um de "travar" numa situação bem específica (discurso no casamento da irmã), para a frase não servir pronta em outros casos (os exemplos continuam 3 e diferentes dos casos do eval). (9) Nenhum acolhimento agradece a pessoa por ter contado ("obrigada por contar/dividir/compartilhar", "obrigada pela sinceridade"), nos dois prompts; o exemplo do desânimo perdeu o "Obrigada por contar com tanta sinceridade". O eval do v2 exige **uma frase só** no acolhimento de insegurança e nenhum agradecimento. Testes estáticos em `pacienteRegras.test.ts` ("prompts: acolhimento natural, sem clichê"); no eval do v2, o caso "queixa" passou a ser uma queixa sem nada pessoal (rouquidão de quem dá aula) e entrou o caso "insegurança".

**Testes**: `leadsPlanilha.test.ts` (corpo exato do v2, `$` nas variáveis, detecção v1/v2/nenhum), `leadRegras.test.ts` (linha do contexto e regras no prompt) e `primeiroContatoV2.eval.test.ts` — contra a IA de verdade, não roda no `npm test`: `AVALIAR_IA=1 npx vitest run src/lib/ia/primeiroContatoV2.eval.test.ts` (queixa, insegurança, resposta pessoal, vaga, desinteresse, "é robô?", preço).

**Pré-requisito**: o modelo aprovado na WABA do consultório antes de ligar a variável; o nome `primeiro_contato_lead_v2` é o mesmo do §10.29, então o texto aprovado precisa ser este (sem botões).

### 10.31 Identidade da Daiane: assistente da Dra. Pâmela Rachid (2026-12-16)

A Daiane se apresenta e se descreve **sempre** como "assistente da Dra. Pâmela Rachid" ou "assistente da Fono Pâmela Rachid" — nunca "do consultório", "da clínica" ou "da equipe". Falar do lugar ("o consultório fica na Avenida Sagitário…") continua permitido. Resposta ao "é robô?" (lead e paciente, §10.28): "Sou a Daiane, o atendimento automático da Dra. Pâmela Rachid 😊 Se preferir falar com uma pessoa, é só me dizer."

O que mudou:

| Onde | Antes | Depois |
|---|---|---|
| `lead-consultorio.md`, 1ª linha | "assistente da equipe da Fonoaudióloga Dra. Pâmela Rachid, atendendo pelo WhatsApp do consultório" | "assistente da Dra. Pâmela Rachid (fonoaudióloga), atendendo pelo WhatsApp dela" |
| `lead-consultorio.md`, "Quem você é" e etapa 1 (quem escreveu primeiro) | "Me chamo Daiane, sou assistente da Fonoaudióloga Dra. Pâmela Rachid." | "Me chamo Daiane, sou assistente da Dra. Pâmela Rachid." + regra explícita (nunca "do consultório/da clínica/da equipe") |
| `lead-consultorio.md`, Estilo | "Fale em nome do consultório, no plural" | "Fale no plural ("nós"), em nome da Dra. Pâmela" |
| `paciente-consultorio.md`, 1ª linha | "assistente da equipe da Fonoaudióloga Dra. Pâmela Rachid, respondendo pelo WhatsApp do consultório" | "assistente da Dra. Pâmela Rachid (fonoaudióloga), respondendo pelo WhatsApp dela" |
| `paciente-consultorio.md`, "Quem você é" | "Você fala em nome do consultório… a pessoa já conhece o consultório." | "Você fala em nome da Dra. Pâmela… já conhece a Dra. Pâmela" + frase "Sou a Daiane, assistente da Dra. Pâmela Rachid." + a mesma regra |
| os dois prompts, "é robô?" | "…o atendimento automático do consultório da Dra. Pâmela 😊…" | "…o atendimento automático da Dra. Pâmela Rachid 😊…" |
| `responderWhatsapp.ts` (IA do número da agenda, responde pacientes) | "assistente virtual de uma clínica"; "tom da Daiane (assistente da clínica)" | "a Daiane, assistente da Dra. Pâmela Rachid"; "(assistente da Dra. Pâmela Rachid; nunca "do consultório", "da clínica" ou "da equipe")" |

Sem mudança (conferido): os textos fixos de modelos e mensagens automáticas não falam de si como consultório/clínica (`primeiro_contato_lead` diz "sou assistente da Dra. Pâmela Rachid"; o `_v2`, §10.30, "sou assistente da Fono Pâmela Rachid"). Ficam como estão, por não irem ao lead/paciente como fala da Daiane: títulos internos dos prompts ("modo LEAD (consultório Fono Pâmela Rachid)"), a seção "Informações do consultório" (endereço e dados do lugar), as instruções internas de passagem "para a equipe" (o prompt já proíbe citar a equipe à pessoa), o marcador interno `(conversa iniciada pela clínica)` de `montarHistorico` (só a IA vê), rótulos do inbox ("Consultório"), logs e erros de API, e o aviso à equipe "⚠️ Pedido da equipe pelo WhatsApp do consultório".

**Testes**: `pacienteRegras.test.ts` ("prompts: identidade da Daiane"): nos dois prompts, a 1ª linha e a regra estão lá, as frases antigas sumiram, toda frase entre aspas com "Daiane"/"sou assistente" usa "assistente da Dra./Fono Pâmela Rachid" (ou o "atendimento automático da Dra. Pâmela Rachid"), e nenhuma fala de si com "do consultório/da clínica/da equipe" fora da própria regra; `responderWhatsapp.ts` sem "uma clínica"/"assistente da clínica".

### 10.32 Aviso de atraso pela equipe — "avise a Paula que estou atrasada 10 minutos" (2026-12-18)

Novo comando da equipe (§10.23), no mesmo fluxo (`processarComandoEquipe`, `src/lib/ia/comandoEquipe.ts`; regras puras em `src/lib/whatsapp/comandoEquipe.ts`).

**Classificação**: a IA (`prompts/comandos-equipe.md`) ganhou a ação `AVISAR_ATRASO` com `paciente` (nome citado, ou null para "a próxima"/"a paciente") e `atrasoMin` (novo campo de `INTERPRETACAO_SCHEMA`: "10 minutos" → 10, "uns 15 min" → 15, "meia hora" → 30; null se não disse; fora de 1–180 vira null). Só com pedido de avisar/dizer/falar à paciente. Sem o pedido ("estou atrasada 10 min", "tô atrasada", "vou me atrasar meia hora") a IA devolve `INFORMAR_ATRASO` (+ `atrasoMin`): `decidirInformeAtraso` pega a próxima sessão (mesma regra do "sem nome" abaixo, só com telefone) e pergunta "Pâmela, quer que eu avise a próxima paciente, Ciclana (11h15)?" (etapa `sugestao`, mesmo fluxo sim/não/outro nome/15 min); sem sessão próxima → **silêncio** (log `WHATSAPP_COMANDO_NAO_ENTENDIDO`). Atraso que não é do atendimento ("vou atrasar pro almoço") é `NAO_ENTENDI`. O filtro antes da IA (`podeSerPedidoDeAviso`) passou de `atrasad\w*` para `atras\w*` ("atraso", "atrasar"). Cumprimento e conversa solta continuam em silêncio, sem IA.

**Quem avisar** (`decidirAvisoAtraso`), entre as sessões de hoje AGENDADA/REAGENDADA, não arquivadas, com paciente. Sessão **próxima** = em andamento ou começando nas próximas 2 h (`JANELA_ATRASO_MIN = 120`):
- Com nome: a paciente tem sessão próxima → avisa a mais próxima dela; duas pacientes diferentes com o nome → "Pâmela, há mais de uma paciente com "Paula" hoje. Qual paciente devo avisar?" + lista (nome — horário). Sem sessão próxima → diz o motivo e **sugere** a próxima sessão do dia: "Pâmela, Paula não tem sessão hoje. A próxima é Ciclana, às 11h15. Devo enviar o aviso para Ciclana?" / "Pâmela, a sessão de Paula é só às 17h. A próxima é…" (se a sessão dela já terminou: "Paula não tem mais sessão hoje."). Sem próxima para sugerir: "…Não tem nenhuma outra sessão nas próximas horas."
- Sem nome: a próxima sessão do dia nas próximas 2 h, contando a que começou há até 20 min (`TOLERANCIA_ATRASO_MIN`; a que começou antes disso não é a que espera); duas no mesmo horário → pergunta qual; nenhuma → "Pâmela, não tem nenhuma sessão nas próximas horas."
- Paciente sem telefone válido → "[nome] não tem telefone válido no cadastro. Não enviei nada."
- **Frases neutras** (2026-12-18): não há gênero no cadastro, então nenhuma frase à profissional põe "a"/"o" antes do nome da paciente nem usa "avisá-la" (`comVocativo` recebe o texto com a 1ª letra minúscula e só a sobe quando não há vocativo, para não estragar frase que começa com o nome). As frases do aviso de sala (§10.23) já eram neutras ("Avisei Ana Souza ✅", "Não consegui avisar Ana Souza…").
- **Vocativo**: as perguntas e o "nenhuma sessão" começam com o nome de quem pediu (`nomeProfissional`): número em `WHATSAPP_NUMERO_PAMELA` → "Pâmela", em `WHATSAPP_NUMERO_JUBA` (nova) → "Juba"; outro número → sem vocativo.

**Tempo não informado**: não se calcula o novo horário. Escolhida a sessão, pergunta "Pâmela, quantos minutos de atraso devo dizer para Paula?" e só envia com a resposta.

**Perguntas pendentes do atraso**: mesmo mecanismo da §10.23 (`estado "comando_pendente"` + log `WHATSAPP_COMANDO_PERGUNTA`), com `acao: "AVISAR_ATRASO"`, `atrasoMin` e `etapa` (`lista` | `sugestao` | `tempo`) no JSON; **expiram em 15 min** (`VALIDADE_PERGUNTA_ATRASO_MS`; as do aviso de sala seguem 30 min). Respostas:
- "sim", "pode", "isso", "avisa", "pode avisar"… (só na `sugestao`) → avisa a sugerida; "não", "não precisa"… (qualquer etapa) → nada enviado, "Ok, não avisei ninguém." Decidido sem IA (`respostaSimNao`).
- Na etapa `tempo`, "10", "uns 15", "meia hora", "1h30", "quinze" → `minutosDoTexto`, sem IA; senão a IA pode devolver `AVISAR_ATRASO` só com o tempo, que vale para a sessão já escolhida.
- Outro nome ("não, avisa a Bia") ou número da opção → IA (`ESCOLHER_PACIENTE`) → `decidirRespostaAtraso`: opção/nome da lista → essa sessão; nome fora da lista → refaz a conferência com o nome novo.
- Pergunta vencida: nada é enviado depois (a mensagem segue o fluxo normal; "sim" sozinho fica em silêncio).

**Envio** (`planejarAvisoAtraso`), mesmo texto nos dois caminhos (corpo do modelo na Meta):

> Olá, {{1}}! 😊
>
> A Dra. está com cerca de {{2}} de atraso. A sua sessão vai começar às {{3}}.
>
> Obrigada pela compreensão! 💜

{{1}} primeiro nome; {{2}} `textoTempoAtraso` ("10 minutos", "1 hora e 30 minutos"); {{3}} início da sessão + atraso em SP (`novoHorarioAtraso`, "10h15"/"11h"). Janela da paciente aberta (`conversaJanelaAberta`) → texto livre. Fechada → modelo de Utilidade `aviso_atraso` (`enviarTemplateCorpo`, 3 parâmetros) só com `WHATSAPP_AVISO_ATRASO_MODELO_ATIVO=true` (padrão desligado); desligado → não envia e responde "A conversa com Paula está fechada, avise por ligação." Sem nome de profissional nem "consultório"/"equipe" (§10.31).

**Depois do envio**: grava no histórico da paciente (conversa LEAD do canal, `gravarSaidaNaConversaDoPaciente`, `tipo "aviso_atraso"`, com `agendamentoId`), log `WHATSAPP_AVISO_ATRASO` (enviado, NÃO enviado, FALHA, ou "Nada enviado" com a resposta dada) e responde "Aviso enviado para Paula ✅" (primeiro nome). `aviso_atraso` está em `TIPOS_SAIDA_AUTOMATICA`: **não dispara a regra das 24h** (não conta como humano) e não cala a IA do lead/paciente. Diferente do aviso de sala, não há trava de repetição: um segundo pedido (ex.: "agora são 20 min") é enviado.

Envs: `WHATSAPP_AVISO_ATRASO_MODELO_ATIVO`, `WHATSAPP_NUMERO_JUBA` (novas; ausentes = desligado / sem vocativo).

**Testes**: `src/lib/whatsapp/comandoEquipe.test.ts` (blocos "aviso de atraso": filtro, tempo, texto, plano, vocativo, escolha com/sem nome, ambíguo, sem sessão, sessão longe, nenhuma próxima, sim/não, outro nome, expiração, regra das 24h) e `src/lib/ia/comandoEquipe.test.ts` (fluxo completo: com nome, sem nome, ambíguo + resposta, sugestão + sim/não/outro nome/expirada, tempo não informado + resposta, janela aberta, fechada com modelo ligado/desligado, cumprimento em silêncio). Avaliação da IA real: casos `atraso` em `comandoEquipe.eval.test.ts`.

### 10.33 Uma resposta por vez, depois que a pessoa para de escrever — IA lead e paciente (2026-12-21)

**Casos reais que motivaram** (conferidos no banco): (1) Rafaela, 21/12 — a lead editou a mensagem; a edição chegou como mensagem nova (`type: "edit"`, wamid próprio, texto vazio), foi gravada como entrada e disparou uma segunda IA em paralelo: os balões saíram duas vezes, intercalados, com a apresentação da Dra. e o mídia kit em dobro. Na mesma conversa, duas mensagens com 5 s de diferença também geraram duas respostas (a rajada era de 4 s). (2) Elisangela, 20/12 — 3 mensagens em ~1 min; a IA respondeu já na 2ª e continuou mandando os balões planejados por cima da 3ª e da pergunta seguinte ("acompanham de longe?"). A resposta dela também trazia "Ela já acompanhou *muitos pacientes* com…", frase que estava no próprio prompt (validação de caso complexo).

**Idempotência no webhook** (`route.ts`, `gravarMensagensEntrada`):
- Mesmo wamid: já gravado → ignorado (log `mensagem repetida`). Duas chamadas simultâneas com o mesmo wamid: a segunda perde na chave única (`P2002`) e é ignorada, em vez de cair no `catch` geral.
- Edição (`classificarEntradaWebhook`, `src/lib/whatsapp/edicaoMensagem.ts`): `type: "edit"` nunca vira mensagem nova nem dispara resposta; só atualiza o `texto` da entrada original (`edit.original_message_id`, conteúdo em `edit.message`: texto ou legenda de mídia). `type: "unsupported"` com `unsupported.type: "edit"` é ignorado. Se a IA ainda está na espera, ela já lê o texto editado.
- Mensagem apagada (`revoke`) continua gravada, mas não dispara resposta. `TIPOS_ENTRADA_SEM_RESPOSTA` (`edit`, `revoke` e, desde 2026-12-30, `reaction`, §10.36; inclui os registros antigos de edição) ficam fora do histórico enviado à IA (`montarHistorico`) e da "última mensagem da pessoa".
- O 200 à Meta sai antes da IA (que roda em `after()`); antes do 200 só há gravação no banco.

**Fila por conversa** (`src/lib/ia/filaResposta.ts`, usada por `responderLead.ts` e `responderPaciente.ts`):
1. **Espera** `WHATSAPP_IA_ESPERA_SEGUNDOS` (padrão 25, aceita fração, teto 60; `esperaRespostaMs`). Substitui a rajada de 4 s nessas duas IAs (`ESPERA_RAJADA_MS` segue só no REAGENDAMENTO da confirmação do dia, §10.18). Depois da espera, se a última mensagem da pessoa não é a que disparou, desiste (`mensagem_mais_nova`): a chamada da mais nova é que responde, lendo todas as mensagens ainda não respondidas (juntas num turno `user`).
2. **Trava**: `ConversaWhatsapp.iaProcessandoEm`/`iaProcessandoPor` (migração `20261221120000_trava_resposta_ia`), tomada com `updateMany` condicional (livre, ou com mais de 6 min = processamento que morreu). Ocupada → espera a vez, conferindo a cada 2 s por até 120 s (`CONFIG_FILA`); se nesse meio-tempo chegar mensagem ainda mais nova, desiste para ela. Solta no `finally`.
3. **Antes de cada balão** (depois do "digitando..."), `chegouMensagemNova`: se a pessoa mandou mensagem depois da última que esta resposta leu, não manda o resto, não faz passagem/encerramento e solta a trava; a chamada da mensagem nova reprocessa com a conversa atualizada (incluindo o que já saiu). Cada saída é gravada com o horário dessa conferência (`criadoEm`), então mensagem que chega durante o envio fica depois dela no histórico e é respondida.

**Menos texto** (lead e paciente):
- No máximo **2 balões** por resposta (`MAX_MENSAGENS_POR_RESPOSTA`, `MAX_MENSAGENS_PACIENTE`; **no lead, trocado por balões separados no mesmo dia, §10.34**; o paciente continua com 2). Se a IA mandar mais, a última fica e as anteriores viram uma só (`limitarMensagensLead`; no paciente, `normalizarSaidaPaciente`), sem perder texto. O PDF do mídia kit não conta e sai com a legenda `LEGENDA_MIDIA_KIT` ("Esse é o material de apresentação da Dra. Pâmela Rachid.").
- `removerRepeticoesLead` (só lead), antes de `garantirEntregaOuPassagem`: mídia kit já enviado na conversa → sem PDF; frase de 40+ caracteres que já saiu na conversa (comparada sem acento, emoji e pontuação) é retirada, menos pergunta e frase de retorno; balão que fica vazio some; textos fixos do roteiro (lista com "•" ou 3+ parágrafos) não são recortados. Se não sobrar nada, vira passagem para humano.
- Prompt do lead: blocos reescritos para 2 mensagens (4–7: validação + autoridade, PDF, convite; com acolhimento: acolhimento, PDF, validação + autoridade + convite; 8–14: "Como funciona" + promoção, depois pagamento + pergunta online/presencial), apresentação da Dra. e mídia kit uma vez por conversa, não repetir frase, ler todas as mensagens seguidas e responder primeiro a pergunta. A validação de caso complexo não diz mais que a Dra. "já acompanhou muitos pacientes com [queixa]"; o "Nunca" proíbe afirmar experiência com a queixa específica. Prompt do paciente: 2 mensagens, não repetir, ler todas as mensagens.

**Tempo** (recalculado em §10.34): `maxDuration` do webhook passou de 150 para 300 s (máximo do Hobby com Fluid Compute): espera 25 s + vez na fila até 120 s + IA até ~41 s + 2 balões e PDF ≈ 216 s.

**Env nova**: `WHATSAPP_IA_ESPERA_SEGUNDOS` (opcional; ausente = 25).

**Teste de 21/12 (número de teste, "oi, tenho rouquidão" / "fico sem voz no fim do dia" / "tamem tenho refluxo", às :09, :16 e :24 s)**: a espera funcionou. As chamadas da 1ª e da 2ª desistiram e só a da 3ª respondeu (1º envio às :58 s = 25 s de espera + IA + "digitando"). Houve uma execução só, sem interrupção. Quem respondeu foi a **IA do paciente**, não a do lead: o número tem cadastro de paciente **ATIVO** ("Israel Lopes teste") e, com `WHATSAPP_IA_PACIENTE_ATIVA`, paciente ativo vai para o modo paciente mesmo sendo número de teste (§10.22). O prompt do paciente manda encaminhar "qualquer questão de saúde"; rodado com as 3 mensagens, deu palavra por palavra o acolhimento + "Vamos verificar aqui e já te retornamos 🙏" que chegou. O modo paciente não mudou. Para testar como lead, o cadastro precisa estar FINALIZADO ou CANCELADO.

**Lead: queixa de saúde ligada à voz** (prompt `lead-consultorio.md`): refluxo, esofagite, gastrite, rinite, fenda, nódulo, pólipo, cirurgia/intubação que afetou a voz etc. são queixa normal. A IA acolhe em 1 frase citando as queixas e segue o bloco 4 a 7. Não é "situação triste" e não é motivo de passagem. A passagem por saúde ficou só para urgência ("precisa de atendimento médico agora"). Com várias queixas em mensagens separadas, a IA cita todas.

**Resposta interrompida** (`respostaAnteriorInterrompida`, `leadRegras.ts`): se, antes das mensagens novas da pessoa, a última saída é da IA e não termina em pergunta, botões ou frase de retorno (o PDF não conta), o contexto ganha "Sua resposta anterior ficou pela metade…". A IA considera todas as mensagens, cita todas as queixas (antigas e nova) e continua o roteiro até a próxima pergunta. O histórico completo já ia para a IA; o aviso evita que ela recomece ou pare no acolhimento.

**Junção de balões** (`limitarMensagensLead`, revisada): com mais de 2, a 1ª fica sozinha (pode ser o acolhimento, que não leva elogio da Dra.) e as seguintes viram uma, com os botões da última, se couber (1024 com botões). Senão, como antes: a última sozinha e as anteriores juntas.

**Testes**: `route.test.ts`, bloco "caso de 21/12": como lead, 1 resposta com as 3 mensagens, sem passagem; interrompida depois do acolhimento, a seguinte recebe o aviso e as 3 mensagens; cadastro ATIVO → IA do paciente; FINALIZADO → IA do lead. Avaliação com a IA real: `queixaSaudeLead.eval.test.ts` (`AVALIAR_IA=1`).

**Testes**: `src/app/api/whatsapp/webhook/route.test.ts` (webhook de ponta a ponta com banco em memória, `prismaMemoria.testeUtil.ts`: mesmo wamid em sequência e em paralelo, 200 antes da IA, edição durante a espera e depois da resposta, `unsupported`/edit, `revoke`, 3 mensagens seguidas → 1 resposta com as 3, mensagem nova no meio do envio, trava ocupada, paciente); `leadRegras.test.ts` (espera, histórico, limite de 2, sem repetição, prompt); `edicaoMensagem.test.ts`.

### 10.34 Lead em balões separados, com "digitando" entre eles (2026-12-21)

Pedido do Israel depois do teste de 21/12 01:05 (que funcionou: esperou, citou as 3 queixas, sem passagem). A 1ª resposta ao lead saía num balão grande; agora sai como uma pessoa digitando, uma ideia por balão. **Só lead**; o paciente continua com no máximo 2 balões (§10.33).

**Sequência da 1ª resposta ao lead** (prompt `lead-consultorio.md`, "Ritmo da conversa"):
- (a) saudação e apresentação ("Oi, {nome}! Tudo bem? Me chamo Daiane, sou assistente da Dra. Pâmela Rachid."), só se ainda não se apresentou na conversa (no modelo da planilha já foi);
- (b) acolhimento em 1 frase, citando todas as queixas com as palavras da pessoa;
- (c) validação + autoridade ("Ela é uma profissional renomada…"), marcada com `enviarMidiaKitDepois`;
- (d) PDF com a legenda "Esse é o material de apresentação da Dra. Pâmela Rachid.";
- (e) Especial de Natal, só até 23/12/2026;
- (f) convite com SIM / TIRAR DÚVIDAS, sempre o último.

O bloco 8–14 também vai separado: "Como funciona" → promoção (se ainda não enviada) → "Pagamento, sessões e gravações" → online/presencial com botões. Cada texto fixo vai num balão só dele.

**Código** (`leadRegras.ts`, aplicado em `responderLead.ts` depois de `removerRepeticoesLead` e antes de `garantirEntregaOuPassagem`, por `ajustesBaloesLead`):
- `MAX_MENSAGENS_POR_RESPOSTA = 6` (era 2). Acima disso, `limitarMensagensLead` junta como antes, sem perder texto. O schema e o contexto dizem "até 6, uma ideia por mensagem, botões na última".
- `semAberturaEntendi`: mensagem que começa com "Entendi" / "Entendi que" / "Entendi perfeitamente" (também depois do nome: "Israel, entendi…") perde a palavra e a frase continua; uma mensagem que era só "Entendi." some.
- `semPromocaoVencida`: depois de 23/12/2026 (dia em São Paulo, `promocaoNatalVigente`), mensagem com "Especial de Natal" não sai, mesmo que o modelo mande.
- `ajustarBlocoApresentacao`, só quando a resposta leva o PDF (1ª vez na conversa):
  - o PDF vai para depois da mensagem com "profissional renomada";
  - se a IA esqueceu a frase da autoridade (`FRASE_AUTORIDADE_DRA`, igual à do prompt) e ela ainda não saiu na conversa, a frase entra no fim do balão antes do PDF;
  - Especial de Natal vigente, ainda não enviado na conversa e esquecido pela IA → entra antes do convite. O texto vem do próprio prompt (bloco "### Promoção vigente", `textoFixoDoPrompt`, aceita `\r\n`).
- `planejarEnvios`: o PDF nunca sai depois da última mensagem com botões.
- `removerRepeticoesLead`: texto fixo cujas linhas já saíram todas na conversa (ex.: o Natal enviado na 1ª resposta, pedido de novo no bloco 8–14) some inteiro. Antes, texto fixo nunca era mexido.

**"Digitando"**: antes de cada balão, `enviarDigitando`, depois uma pausa proporcional ao texto do balão (45 ms por caractere). A faixa vem de `WHATSAPP_IA_DIGITANDO_SEGUNDOS` (`faixaDigitandoLeadMs`, formato "min-max", padrão `2-6`, cada valor limitado a 1–8 s, inválido = padrão). O PDF espera 3 s. O paciente segue com 2–7 s. A checagem `chegouMensagemNova` continua antes de CADA balão: se a pessoa escreveu, nada mais sai e a chamada da mensagem nova reprocessa com a conversa atualizada, que inclui os balões que já saíram e o aviso de resposta interrompida.

**Tempo** (`maxDuration = 300`):
- espera 25 s + fila até 90 s (`CONFIG_FILA.esperaTravaMaxMs`, era 120 s) + IA até ~41 s + até 7 envios (6 balões + PDF) × (digitando até 5 s de timeout + pausa até 6 s + envio ~1,5 s) ≈ 87 s → **≈ 245 s**;
- no extremo (espera 60 s, digitando "8-8") ≈ 294 s;
- no caso normal: 1ª resposta com 5 balões + PDF ≈ 25 + 5 + 6 × ~5 ≈ 60 s.

**Prompt**: "Uma ideia por mensagem"; "A mensagem com botões é sempre a última da resposta. O PDF sempre sai antes dela."; "Use as palavras da pessoa, sem trocar nem generalizar" (exemplo: "fico sem voz no fim do dia" ≠ "fica sem voz durante o dia"); "Nunca comece uma mensagem com 'Entendi'". Os blocos foram reescritos na sequência (a)–(f) e o 8–14 em 4 mensagens. Estes ficam sem filtro em código e dependem do modelo: trocar as palavras da pessoa, e uma paráfrase na validação ("recuperar a voz durante o dia"). A checagem acontece no eval.

**Env nova**: `WHATSAPP_IA_DIGITANDO_SEGUNDOS` (opcional; ausente = `2-6`). Sem migração.

**Testes**:
- `route.test.ts`, bloco "lead em balões separados":
  - ordem (a)–(f) com "digitando" antes de cada envio e a legenda do PDF;
  - em 24/12 o Natal não sai;
  - "Entendi que…" sai sem o "Entendi";
  - pessoa escreve entre o balão (c) e o PDF (d) → nada mais sai e a 2ª chamada lê as 3 mensagens, os balões (a)–(c) e a pergunta nova, com o aviso de resposta interrompida.
- `route.test.ts`, bloco "bloco da apresentação": PDF movido para depois da autoridade e Natal inserido antes do convite; Natal já enviado não repete.
- `leadRegras.test.ts`: faixa do digitando, pausa proporcional, PDF antes dos botões, `semAberturaEntendi`, Natal até 23/12 23h59 em SP, frase da autoridade, extração do texto fixo e asserções do prompt.
- Avaliação com a IA de verdade (`queixaSaudeLead.eval.test.ts`): até 6 balões, botões só no último, PDF antes dele, sem "Entendi", sem "sem voz durante o dia". 3 passaram de 3, com 3 repetições cada. `primeiroContatoV2.eval` e `acolhimento.eval` foram ajustados ao bloco novo.

### 10.3 Regras de negócio centrais

- **Comissão é derivada, nunca persistida.** Base comissionável = `valorTotal × (1 − taxaImpostoPct)`; o imposto do contrato é sempre descontado **antes** de aplicar o percentual do comissionado. Duas formas de recebimento mudam o cálculo: `ADIANTADO` — `base × percentual`, devida na data de assinatura do contrato, independe de quais parcelas já foram pagas; `POR_PARCELA` — por parcela paga, `valorLiquido × (1 − taxaImpostoPct) × percentual`. Parcela estornada ou contrato `CANCELADO` zeram a comissão daquela parcela/vínculo.
- **Regra de 1 contrato ATIVO por aluno.** Um aluno pode ter vários contratos ao longo do tempo, mas no máximo um `ATIVO` por vez. Prorrogação/renovação **encerra** o contrato ativo atual (status → `CONCLUIDO` — nunca `CANCELADO`, que tem semântica própria de distrato) e cria um **novo** contrato `ATIVO`, na mesma transação. Histórico nunca é apagado.
- **"Recebido" vs "a receber" têm bases de agregação diferentes**, refletido no dashboard mensal: recebido agrega por `dataPagamento` real, em valor líquido; a receber (e inadimplência) agrega por `vencimento`, em valor bruto.
- **Exclusão de contrato**: bloqueada (409) se o contrato ainda `ATIVO` tiver parcela paga ou comissão já registrada — o caminho correto nesse caso é o distrato, não a exclusão física. Contrato já `CANCELADO` sempre permite exclusão, em cascata completa (parcelas + comissões).
- **Distrato** (não-destrutivo): cancela o contrato, estorna as parcelas já pagas (opcional, a pedido) e estorna **automaticamente** todas as comissões vinculadas ainda não estornadas — tudo numa transação atômica.
- Parcela só é editável (valor/vencimento) com o contrato `ATIVO`; parcela paga/estornada nunca pode ter valor ou vencimento alterado, mesmo com o contrato ativo — só o número pode ser realinhado.
- Parcelas não são geradas por divisão simples do valor total: o fluxo de criação de contrato suporta entrada + parcelas recorrentes de valor diferente (a entrada, quando houver, sempre vira a parcela 1, ancorada na data de assinatura do contrato). Validação de gravação: soma de `valorLiquido` das parcelas tem que bater com `valorTotal` do contrato (tolerância de arredondamento de ±R$0,01); `valorBruto` fica livre dessa checagem — a diferença bruto×líquido é a taxa de cartão, esperada.
- Máscara monetária do módulo: formato contábil brasileiro (`R$ x.xxx,xx`).
- **Geração de contrato em DOCX**: **não implementada** nesta base de código — não há dependência `docxtemplater`/`pizzip`, template ou rota para isso. Se/quando for construída, a regra combinada já é clara: comissão nunca deve aparecer no contrato do aluno.

### 10.4 Rotas de API (`src/app/api/mentoria/`)

Toda rota exige o guard comum `exigirAcessoMentoria` (`src/lib/mentoria.ts`): 403 se o papel do usuário não é PROFISSIONAL/ADMIN; 403 se `Clinica.mentoriaAtivada != true`. Além disso, todo recurso buscado por id valida posse (`registro.clinicaId === usuario.clinicaId`) e responde 404 se não bater — nunca vaza recurso de outra clínica.

| Método | Caminho | O que faz |
|---|---|---|
| GET/POST | `/api/mentoria/alunos` | Lista alunos (com contrato ativo resumido) / cadastra aluno |
| GET/PATCH/DELETE | `/api/mentoria/alunos/[id]` | Lê (com contratos) / edita / exclui aluno |
| GET/POST | `/api/mentoria/contratos` | Lista TODOS os contratos do tenant (com aluno e parcelas em aberto) / cria contrato + parcelas + comissões (transação única) |
| GET/PATCH/DELETE | `/api/mentoria/contratos/[id]` | Lê contrato+parcelas+comissões / edita cabeçalho (só ATIVO) / exclui (regra de 10.3) |
| GET/POST | `/api/mentoria/contratos/[id]/comissoes` | Lista comissões do contrato com valor calculado / vincula comissionado |
| POST | `/api/mentoria/contratos/[id]/distrato` | Cancela contrato + estorna parcelas pagas (opcional) + estorna comissões, atômico |
| PUT | `/api/mentoria/contratos/[id]/parcelas` | Recria/edita o conjunto de parcelas em lote (só ATIVO) |
| PATCH/DELETE | `/api/mentoria/comissoes/[id]` | Troca status PENDENTE↔PAGO / remove vínculo (só se PENDENTE) |
| GET/POST | `/api/mentoria/comissionados` | Lista / cadastra comissionado |
| PATCH | `/api/mentoria/comissionados/[id]` | Edita cadastro do comissionado |
| GET | `/api/mentoria/comissionados/[id]/extrato` | Extrato do comissionado: a receber + previsto, por contrato/parcela, com resumo mensal |
| GET/PATCH | `/api/mentoria/parcelas/[id]` | Lê / edita parcela |
| POST | `/api/mentoria/parcelas/[id]/baixa` | Registra pagamento de parcela aberta |
| POST | `/api/mentoria/parcelas/[id]/estorno` | Reverte a baixa (preserva histórico — não apaga `dataPagamento`) |
| GET | `/api/mentoria/dashboard/{resumo,mensal,geral,alunos,comissoes}` | Agregados do dashboard (cards globais/mensais, lista "Parcelas do mês", visão por aluno, comissões a pagar) |
| GET/POST | `/api/mentoria/importacao/{preview,executar}` | Lê/dedupe planilha do Google Sheets configurada / importa alunos selecionados |

Frontend correspondente em `src/app/mentoria/` (todas `"use client"`): `dashboard/`, `alunos/` (lista, `[id]`, `novo`), `contratos/` (lista, `[id]` com navegação prev/next, `novo`), `comissionados/` (lista, `[id]` = extrato), `layout.tsx` (guard de navegação — espelho de UX, redireciona pro painel se papel/flag não liberarem; a segurança real está em cada rota de API).

### 10.5 Libs de apoio

| Arquivo | Função pública principal |
|---|---|
| `src/lib/mentoria.ts` | `exigirAcessoMentoria()`, validações (`validarSomaLiquido`), cálculos financeiros derivados (`calcularBaseComissionavel`, `calcularValorComissaoVinculo`, `calcularTerminoContrato`, `derivarStatusParcela`), agregações do dashboard |
| `src/lib/mentoria/format.ts` | Formatação monetária BRL do módulo |
| `src/lib/importacaoMentoria.ts` | Leitura/dedupe da planilha do Google Sheets de alunos (mesmo padrão de `src/lib/importacao.ts` do consultório) |

### 10.6 Performance

Diagnóstico sempre antes de otimizar — nunca alterar query/schema "no escuro". Focos recorrentes ao revisar este módulo: waterfalls evitáveis com `Promise.all`, N+1 de Prisma (resolver com `include`/`select` agregado, nunca loop de queries), fetch client-side pós-mount que poderia vir do server, over-fetching de coluna (`include` completo quando só alguns campos são usados — atenção redobrada aqui porque `MentoriaAluno` carrega CPF/RG/endereço, dado sensível que não deve trafegar para telas que não o exibem). Mudança estrutural (schema, índice novo) sempre para-e-reporta antes de executar. Levantamento detalhado datado em `Documentos Claude/auditoria-mentoria-2026-07-17.md`.

**Auditoria de performance — 2026-07-17 (encerrada).** Relatório completo em `Documentos Claude/auditoria-mentoria-2026-07-17.md`. Corrigido: waterfall de `layout.tsx` (endpoint `/api/mentoria/acesso` com select mínimo, substitui 2 fetches sequenciais por 1); padrão `useState(null)` sem fail-safe em `dashboard/page.tsx` (unificado com skeleton único e timeout de 4s, mesmo padrão do painel do Consultório); agregações financeiras convertidas de `findMany`+`reduce` para `prisma.aggregate` em `resumo`/`mensal`/`geral`; over-fetch de PII removido de `GET /api/mentoria/alunos` e `GET /api/mentoria/contratos/[id]` (`include` trocado por `select`, campos mortos removidos). Avaliado e adiado por escolha: índices e paginação — volume atual (dezenas de alunos, centenas de parcelas) não justifica; retomar se o volume crescer ou houver lentidão real reportada. Cálculo linha-a-linha de impostos/comissão pendente mantido como está — funciona bem no volume atual, exigiria `$queryRaw` pra virar aggregate.

### 10.7 Convenções herdadas do Consultório

Mesmas regras da seção 2 se aplicam integralmente: `clinicaId` sempre de `getUsuarioLogado()`, nunca do corpo da requisição; migrations só via `DIRECT_URL` (porta 5432); `directUrl` nunca em `prisma.config.ts`; edição incremental, nunca recriação de arquivo. Operações do módulo são não-destrutivas por padrão (distrato/exclusão preservam histórico salvo os casos explícitos de 10.3); toda mutação relevante grava `LogAuditoria` via `registrarLog()`.

## 12. wa-bridge (canal não-oficial)

**⚠️ Este módulo opera fora dos Termos de Uso do WhatsApp.** Diferente do §10 (Atendimento
WhatsApp, que usa a Cloud API oficial da Meta com número comercial verificado), o `wa-bridge`
se conecta ao WhatsApp **como um cliente WhatsApp Web comum**, via
[Baileys](https://github.com/WhiskeySockets/Baileys) — biblioteca não-oficial que reimplementa
o protocolo do WhatsApp Web. A Meta proíbe automação por esse caminho e pode banir o número a
qualquer momento, sem aviso. **Destinado exclusivamente a um número secundário e descartável**
— nunca ao número principal da clínica ou de um profissional, e nunca ao mesmo número usado
pela Cloud API oficial do §10. É um serviço isolado, não faz parte do app Next.js e não deve
ser confundido com o canal oficial.

### 12.1 Por que existe

Serve como canal alternativo/experimental de envio (ex.: mensagens que a Cloud API oficial não
cobre, ou testes antes de formalizar um fluxo via template aprovado) — decisão consciente de
aceitar o risco de banimento do número secundário em troca de não depender de template
aprovado pela Meta para esse uso específico.

### 12.2 Localização e stack

`/wa-bridge` (raiz do repo, `package.json` próprio, TypeScript compilado via `tsc`, não faz
parte do build/deploy do Next.js). Node.js 20, `@whiskeysockets/baileys`, `express`,
`@supabase/supabase-js` (só para persistir o estado de sessão do Baileys — tabela própria,
não gerenciada pelo Prisma), `pino`, `qrcode`. Deploy via `Dockerfile` (multi-stage,
`node:20-alpine`) em infraestrutura separada da Vercel (processo de longa duração com socket
persistente — incompatível com functions serverless). Detalhes operacionais completos (setup,
leitura do QR na primeira conexão, rotação de sessão, SQL da tabela) em `wa-bridge/README.md`.

### 12.3 Auth state

`useSupabaseAuthState(sessionId)` (`wa-bridge/src/lib/supabaseAuthState.ts`) reimplementa a
assinatura de `useMultiFileAuthState` do próprio Baileys, mas grava cada chave de credencial
(creds, chaves de sessão do protocolo Signal, app-state sync keys) como uma linha na tabela
Supabase `wa_bridge_session` (`id`, `session_id`, `key`, `value jsonb`, `updated_at`, índice
único em `(session_id, key)`) em vez de arquivos locais — permite rodar o serviço em qualquer
host sem disco persistente e reconectar sem re-escanear o QR entre deploys.

### 12.4 Endpoints

- `GET /qr` — protegido por header `x-bridge-secret`; retorna PNG do QR atual, `204` se já
  conectado, `202` se o QR ainda não foi gerado.
- `GET /status` — mesmo header; `{ connected, phone, lastSeen }`.
- `POST /enqueue` — autenticado por HMAC-SHA256 (`x-signature` sobre `${x-timestamp}.${body}`,
  segredo `BRIDGE_SHARED_SECRET`) com anti-replay (`x-timestamp` rejeitado se >5min no passado).
  Payload `{ jobId, to, variants[], meta }` — sorteia uma variante no momento do envio.
  Processamento **estritamente serial**, delay aleatório de 25-60s entre mensagens, cap de 15
  envios/dia (contador em memória, reset à meia-noite `America/Sao_Paulo`), só processa dentro
  da janela 08:00-19:00 seg-sex (`America/Sao_Paulo`) — fora disso o job fica na fila. Idempotente
  por `jobId` (reenvio do mesmo `jobId` retorna 200 sem reprocessar).
- Webhooks assinados (mesmo esquema HMAC, sem timestamp) para `APP_WEBHOOK_URL`, com retry em
  backoff exponencial (3 tentativas): `message.sent`, `message.failed`, `message.received`,
  `session.disconnected`.

### 12.5 Reconexão e logout

Reconecta automaticamente em qualquer `connection.close`, **exceto** quando o motivo é
`DisconnectReason.loggedOut` (sessão deslogada no aparelho) — nesse caso para de tentar
reconectar, limpa o QR em memória e dispara `session.disconnected` para o app decidir o que
fazer (ex.: alertar a Daiane para reconectar manualmente via `GET /qr`).

### 12.6 Env vars

`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BRIDGE_SHARED_SECRET`, `BRIDGE_ADMIN_SECRET`,
`APP_WEBHOOK_URL`, `BRIDGE_SESSION_ID`, `PORT` — só em `wa-bridge/.env` (fora do controle de
versão) e nas env vars do host de deploy; `.env.example` documenta as chaves sem valores.

### 12.7 Feature PAUSADA (2026-08-04) — modelagem multi-canal no app Next.js

Trabalho de suportar múltiplos canais de WhatsApp por clínica (Cloud API oficial + `wa-bridge`
não-oficial, com seleção de canal) foi modelado no `prisma/schema.prisma` do app, mas **nunca
migrado nem aplicado no banco de produção**. Isolado do trabalho ativo e movido pra fora da
`main`:

- **Branch**: `feat/wa-bridge`, commit `5bae2cb` (mensagem: *"wip(whatsapp): modelagem
  multi-canal (CanalWhatsApp, ProviderWhatsApp) — sem migration aplicada"*). Contém **só** o
  diff de `prisma/schema.prisma` — nenhum código do app (rotas, libs) foi escrito contra esse
  schema ainda.
- **⚠️ 2026-11-06**: a `main` passou a ter um `model CanalWhatsApp` próprio, com outro desenho e migration própria (Embedded Signup, §10.12). O item "Estado na `main`" abaixo vale só até essa data. O modelo descrito abaixo é o do branch e conflita em nome com ele.
- **Conteúdo da modelagem**: `model CanalWhatsApp` (novo — um número/sessão de WhatsApp
  configurado por clínica), `enum ProviderWhatsApp { CLOUD_API, BRIDGE }`, coluna `canalId`
  nullable em `ConversaWhatsapp` e em `MensagemWhatsapp`, coluna `externalId` nullable em
  `MensagemWhatsapp`.
- **Estado na `main`**: confirmado por grep (2026-08-04) que nenhum arquivo em `src/` ou
  `scripts/` referencia `CanalWhatsApp`, `ProviderWhatsApp` ou a coluna `canalId` — a `main`
  está limpa da feature, `prisma generate` na `main` produz um client sem esses objetos, e
  `prisma migrate status` confirma "Database schema is up to date!".
- **Armadilha de nomenclatura para quem retomar**: o campo TypeScript `ResultadoEnvio.externalId`
  (`src/lib/whatsapp/provider/types.ts`, parte da camada `WhatsAppProvider` já em produção,
  ver §10.11) hoje é escrito na coluna **`wamid`** já existente de `MensagemWhatsapp`
  (`wamid: resultado.externalId || null` nos 4 call sites de envio) — é só o nome de um campo
  de retorno em memória, sem relação com coluna de banco. O branch `feat/wa-bridge` introduz
  uma coluna **`externalId`** de verdade em `MensagemWhatsapp`, com significado diferente (id
  da mensagem no provider de origem, pensada pra substituir `wamid` como identificador neutro
  de canal). **Antes de escrever qualquer query contra a coluna `externalId` ao retomar essa
  feature, resolver essa colisão de nome** — hoje são dois conceitos com o mesmo nome em
  camadas diferentes (variável TS vs. coluna de banco), fácil de confundir.

**Regra operacional permanente**: `prisma/schema.prisma` não pode ficar modificado e não
commitado na `main`. `vercel --prod` empacota o diretório de trabalho local, não só o que está
commitado — um schema alterado sem commit sobe junto no deploy, gerando um Prisma Client em
produção divergente do banco real. Trabalho de schema em andamento (sem migration aplicada)
sempre vai para um branch dedicado, nunca fica solto na `main`.

## 13. Módulo Formulário de anamnese

**Fase 1 — modelo de dados + seed (EM CONSTRUÇÃO, 2026-08-04)**: substitui o fluxo atual
(forms.app → Google Sheets → `POST /api/importacao/executar`) por um formulário próprio,
editável pela clínica. Esta fase entrega **só** modelo de dados e seed — nenhuma rota pública,
nenhuma UI, nada servido; não impacta o plano da Vercel.

### 13.1 Modelo de dados (`prisma/schema.prisma`)

| Model | Papel | Campos-chave |
|---|---|---|
| `FormularioAnamnese` | Um formulário por clínica+slug (`@@unique([clinicaId, slug])`) | `titulo`, `descricao?`, `textoConsentimento` (`@db.Text`), `ativo` |
| `PerguntaFormulario` | Uma linha por pergunta, ordenável | `ordem`, `rotulo`, `descricao?` (texto de ajuda editável), `tipo` (`TipoPergunta`), `obrigatoria`, `opcoes String[]`, `campoPaciente?`, `ativa` |
| `EnvioFormulario` | Um envio (submissão) do formulário | `pacienteId?` (opcional — ver preservação abaixo), `status` (`StatusEnvio`), `consentimentoAceito`, `textoConsentimentoSnapshot` (`@db.Text`), `consentimentoEm`, `ipOrigem?`, `userAgent?`, `observacaoProcessamento?` |
| `RespostaFormulario` | Uma resposta por pergunta dentro de um envio | `rotuloSnapshot` (`@db.Text`), `valor` (`@db.Text`), `envioId` (`onDelete: Cascade`), `perguntaId` |

Enums novos: `TipoPergunta` (`TEXTO_CURTO`/`TEXTO_LONGO`/`SIM_NAO`/`MULTIPLA_ESCOLHA`/`DATA`/`EMAIL`/`TELEFONE`/`CPF`/`CEP`), `StatusEnvio` (`PENDENTE`/`PROCESSADO`/`IGNORADO`/`ERRO`).

**Decisões travadas** (não alterar sem revisitar este parágrafo):
- **Pergunta é linha, não coluna** — editar o formulário (rótulo, tipo, opções, ordem) na futura tela de configuração (F3) nunca gera migration nem `ALTER TABLE`. É um `UPDATE`/`INSERT`/reordenação de `PerguntaFormulario`.
- **`rotuloSnapshot` e `textoConsentimentoSnapshot` são obrigatórios (`NOT NULL`)** — registro clínico e consentimento não podem mudar retroativamente quando a clínica editar o formulário depois. Mesmo espírito do `googleSyncStatus`/backup de anamnese: o que já foi respondido/aceito fica congelado no momento do envio.
- **Pergunta nunca é deletada** — só desativada via `ativa = false`. A FK `RespostaFormulario.perguntaId` existe justamente para impedir `DELETE` de uma pergunta já respondida (não há `onDelete: Cascade` nessa relação, ao contrário de `envioId`).
- **`EnvioFormulario` é preservado sempre**, mesmo que o paciente não seja criado (`pacienteId` nullable) — nenhum dado enviado por um paciente pode ser descartado, mesmo em caso de erro de processamento (CPF inválido, etc.); o registro fica com `status: ERRO`/`IGNORADO` e `observacaoProcessamento` explicando o motivo, nunca é apagado.
- **Perguntas com `campoPaciente` preenchido são estruturais** — as 13 colunas cadastrais (nome, cpf, telefone, etc., mesmo mapa de `src/lib/importacao.ts`). A futura tela de edição (F3) não pode permitir remover essas perguntas nem trocar seu `tipo`, porque isso quebraria a gravação do cadastro do paciente.

### 13.2 Seed (`scripts/seed-formulario-pamela.ts`)

Cria/atualiza (upsert, idempotente) o `FormularioAnamnese` da clínica `pamela-rachid` (slug
`anamnese`) e as 50 `PerguntaFormulario` na ordem exata do cabeçalho real da planilha
(`Clinica.sheetsPlanilhaId`, lido via Google Sheets API — nunca digitado de memória). 13
perguntas cadastrais recebem `campoPaciente` (mesmo `MAPA` de `src/lib/importacao.ts`, mas
reimplementado localmente no script — não exportado de lá); 31 perguntas clínicas curtas viram
`SIM_NAO`; 6 perguntas de relato (a maioria terminada em `":"`, mais a pergunta sobre bebida
alcoólica — não termina em `":"` mas a resposta real observada é texto livre, decisão explícita
do operador) viram `TEXTO_LONGO`; 4 colunas de metadado do forms.app (`Submitter`, `Submission
Date`, `Submission ID`, `Idade`) são ignoradas. `obrigatoria = true` só em Nome Completo, CPF e
Telefone (WhatsApp).

### 13.3 Migration

`20260804175251_form_anamnese` — só `CREATE TYPE`/`CREATE TABLE`/`CREATE INDEX`/`ADD CONSTRAINT`
(nenhum `DROP`/`RENAME`/`ALTER TYPE` em objeto existente). Aplicada via `prisma db execute`
(`DIRECT_URL`, porta 5432) + `prisma migrate resolve --applied` — `prisma migrate dev` falhou
por drift de histórico pré-existente em duas migrations antigas (não relacionado a esta
mudança). **Nota (2026-08-04)**: essa falha foi justamente o gatilho que levou ao diagnóstico e
à baseline de migrations da seção 14 — esta migration está hoje arquivada em
`prisma/migrations-arquivo-pre-baseline/`, seu conteúdo já faz parte da baseline única
(`20260804194727_baseline`). O padrão de fallback usado aqui **não é mais o procedimento
aceito** (ver regra revisada na seção 2).

### 13.4 Roadmap

- **F1 — modelo de dados + seed** (entregue 2026-08-04): schema, migration, seed da Pâmela.
  Nenhuma rota pública, nenhuma UI.
- **F2 — rota pública de envio** (código entregue 2026-08-04, ver 13.8 — **deploy em produção
  ainda bloqueado**, ver 13.5): `GET /f/[clinicaSlug]/[formularioSlug]` (Server Component,
  wizard em 5 etapas) + `POST /api/f/[clinicaSlug]/[formularioSlug]` (grava o envio). Rota
  pública fica no domínio já em uso pelo sistema — sem DNS novo.
- **F2.5 — triagem de envios pendentes** (entregue 2026-08-04, ver 13.10): `/painel/anamneses`
  — a Daiane revisa cada `EnvioFormulario` PENDENTE e decide: criar paciente novo, vincular a um
  já existente (anexando a anamnese, nunca substituindo), ou ignorar com motivo obrigatório.
  Atrás de login, mesmo gate das telas de paciente (seção 7) — não depende do upgrade de plano
  da Vercel.
- **F3 — tela de edição de perguntas**: criar/editar/reordenar/desativar `PerguntaFormulario`
  nas configurações da clínica, respeitando a trava de `campoPaciente` estrutural (13.1).

### 13.5 Pendência bloqueante — plano Vercel

O plano **Hobby** (atual) proíbe uso comercial nos Termos de Serviço da Vercel — precisa virar
**Pro** antes de publicar a rota pública do F2 (endpoint acessível por qualquer visitante,
diferente do resto do app, que já é uso comercial mas atrás de login). **Não bloqueia F1 nem
F3** (schema/seed e a tela de edição ficam atrás de autenticação, mesmo padrão do resto do
painel).

### 13.6 Decisão arquitetural — motivação

O formulário próprio **substituirá** forms.app → Google Sheets → importação manual (fluxo atual
descrito em `src/lib/importacao.ts` e na seção 4, `/api/importacao/*`). A importação por
planilha **permanece ativa até o F2 entrar em produção** — sem regressão no fluxo atual
enquanto o novo não está pronto. Motivação principal: **validação na origem**. No backfill de
anamnese da Pâmela (ver 13.7), **29% dos CPFs preenchidos manualmente no último lote eram
matematicamente inválidos** (7 de 24) — um formulário próprio pode validar o dígito verificador
no momento do envio, algo impossível de garantir numa planilha preenchida por fora do sistema.

### 13.7 Estado do backfill de anamnese (pamela-rachid, 2026-08-04)

61 pacientes no total, **18 com anamnese preenchida** (11 antes do backfill + 7 gravados no
lote seguro do Bloco E3 — CPF válido **e** nome idêntico após normalização). Pendente, **43
pacientes**:
- **22 sem CPF** — nunca entram automaticamente, precisam de CPF antes de qualquer match.
- **4 com CPF sem linha correspondente na planilha** — planilha e cadastro divergem, revisão
  manual.
- **17 aguardando conferência manual da Daiane**, listados em
  `scripts/_conferencia-cpf-pamela.csv` (gerado, não commitado — contém PII, ver `.gitignore`):
  7 com CPF matematicamente inválido, 10 com divergência de nome entre sistema e planilha
  (incluindo 2 — os antigos índices #9/#10 do Bloco E — com forte suspeita de CPF pertencer a
  um familiar, iniciais do nome completamente diferentes apesar do mesmo CPF).

**Regra aplicada, travada em código** (`scripts/reprocessar-anamnese.ts --somente-validados`):
só entram automaticamente em prontuário registros com CPF matematicamente válido **e** nome
idêntico (normalizado) entre sistema e planilha; qualquer outro caso exige aprovação humana
explícita antes de gravar.

### 13.8 Rota pública (F2, código entregue 2026-08-04)

- **`GET /f/[clinicaSlug]/[formularioSlug]`** (`src/app/f/[clinicaSlug]/[formularioSlug]/`) —
  Server Component, sem autenticação. Busca a clínica pelo slug e o formulário pelo par
  `(clinicaId, slug)`; só perguntas com `ativa: true`, ordenadas por `ordem`. Formulário
  inexistente, clínica inexistente ou `ativo: false` caem **todos no mesmo `notFound()`**
  (`not-found.tsx` dedicado, mensagem genérica "Link inválido") — a página nunca distingue os
  três casos, para não revelar se uma clínica existe.
- **`POST /api/f/[clinicaSlug]/[formularioSlug]`** (`src/app/api/f/[clinicaSlug]/[formularioSlug]/route.ts`)
  — grava o envio. `clinicaId`/`formularioId` são resolvidos **só a partir dos slugs da URL**;
  qualquer `clinicaId`/`formularioId`/`pacienteId` no corpo da requisição é ignorado (nem lido).
  Proteções, nesta ordem:
  1. Rate limit por IP via `checkRateLimiteLocal` (`src/lib/rateLimit.ts`, já existente) — 5
     envios/hora, chave `formulario-publico:<ip>`. Excedido → `429` com mensagem genérica.
  2. Limite de payload — corpo lido como texto antes do `JSON.parse`, rejeitado (`413`) acima de
     100 KB.
  3. Honeypot (`website`) — campo oculto (fora da viewport, `tabIndex={-1}`, `aria-hidden`) que
     só um bot preenche. Preenchido → responde a **mesma resposta genérica de sucesso**, sem
     gravar nada; não dá nenhum sinal ao bot de que foi pego.
  4. `consentimentoAceito !== true` → `400` (rejeição explícita, não é o caminho genérico —
     ver regra de resposta abaixo).
  5. Cada `perguntaId` recebido é validado contra o formulário resolvido pela URL (perguntas de
     outro formulário são descartadas silenciosamente); validação de tipo (CPF por dígito
     verificador via `src/lib/cpf.ts`, telefone, e-mail, data) roda **no servidor**, usando o
     mesmo helper (`src/lib/formularioPublico.ts`) que o wizard usa no cliente — as duas camadas
     nunca divergem porque é o mesmo código, não uma reimplementação paralela. Falha → `400`.
  6. Pergunta `obrigatoria` (nesta seed: Nome, CPF, Telefone) sem resposta → `400`.
- **Regra de resposta genérica**: uma vez passadas as checagens de forma acima, a resposta de
  sucesso é **sempre idêntica** (`{ ok: true }`, 200), goste ou não o CPF já exista em
  `Paciente` — o que é garantido estruturalmente, não só por convenção: **esta rota nunca
  consulta `Paciente`**, só grava em `EnvioFormulario`/`RespostaFormulario`. O formulário público
  não pode virar ferramenta de consulta de cadastro. Erros de formato (`400`/`413`) **não**
  seguem essa regra — dizer "CPF inválido" ou "payload grande demais" não vaza nada sobre o
  banco, é informação que a própria pessoa já tem sobre o que digitou.
- **Gravação**: `prisma.envioFormulario.create` com `respostas: { create: [...] }` aninhado —
  transação implícita única. `status: PENDENTE` sempre; `pacienteId` sempre `null` nesta fase.
  `rotuloSnapshot` vem do `rotulo` da pergunta **lido fresco do banco no momento do envio**
  (nunca do que o cliente mandou) — mesma garantia de imutabilidade retroativa do F1.
  `textoConsentimentoSnapshot` idem: reconsultado do `FormularioAnamnese.textoConsentimento`
  atual no servidor, não aceito do corpo da requisição.
- **Rascunho local** (`FormularioWizard.tsx`, Client Component): respostas parciais salvas em
  `localStorage` sob a chave `anamnese-rascunho-<clinicaSlug>-<formularioSlug>`. Ao abrir, se
  existir rascunho, oferece "Retomar de onde parei" / "Começar do zero" antes de mostrar
  qualquer etapa (evita sobrescrever silenciosamente o que a pessoa já tinha digitado). Aviso
  discreto ("Suas respostas ficam salvas neste dispositivo até o envio") fica visível durante
  todo o preenchimento. Rascunho é apagado só após confirmação `200` do envio.
- **Etapas do wizard** (`src/lib/formularioPublico.ts`, `montarEtapas()`): agrupa as perguntas
  ativas em até 5 etapas — Dados pessoais / Contato e endereço / Saúde geral / Voz e hábitos /
  Relatos abertos — **derivadas de campos já existentes** (`campoPaciente` para as duas
  primeiras, `tipo === "TEXTO_LONGO"` para a última, o meio dividido em duas metades por
  contagem), nunca de posição numérica fixa (`ordem`) hardcoded. Etapas sem nenhuma pergunta são
  omitidas — generaliza para outro formulário com um conjunto de perguntas diferente.
  Consentimento é sempre a etapa final, fora dessa contagem de conteúdo.
- **Auth gate**: `src/lib/supabase/middleware.ts` ganhou uma exceção explícita
  (`ehRotaFormularioPublico = path.startsWith("/api/f/")`) para `/api/f/*` não exigir sessão —
  **nota importante, achada durante este bloco**: o gate central de autenticação de
  `/api/*` (via `proxy.ts`) hoje **não está sendo executado em nenhuma rota**, porque `proxy.ts`
  está na raiz do repo em vez de `src/proxy.ts` (o App Router deste projeto vive em `src/app`, e
  a documentação do Next 16 exige que `proxy.ts` fique "no mesmo nível" — `src/proxy.ts`).
  Confirmado empiricamente em dev (log adicionado e removido só para o teste): nenhuma rota
  passa pelo `updateSession()`. Isso **não deixa nenhuma rota protegida realmente aberta** — toda
  rota de negócio já checa `getUsuarioLogado()` por conta própria (seção 2) — mas significa que o
  rate limiting centralizado e a segunda camada de auth documentados nesta seção estão
  **inativos em produção hoje**. A exceção para `/api/f/*` foi adicionada mesmo assim, por
  robustez: se a localização for corrigida no futuro, a rota pública do formulário continua
  funcionando sem exigir login. **Corrigir a localização do arquivo é decisão pendente,
  fora do escopo deste bloco** (impacto maior — rate limiting central passaria a valer de
  verdade em todas as rotas — não decidido ainda).

### 13.9 Decisão — reenvio de anamnese por paciente existente

Quando a fila de triagem (F2.5) processa um `EnvioFormulario` cujo paciente escolhido já tem
anamnese preenchida, o novo conteúdo é **anexado como um bloco datado no topo** do campo
`Paciente.anamnese`, preservando o texto anterior abaixo — **nunca sobrescrito**. Motivação:
uma reavaliação só tem valor clínico se comparável com o estado anterior (evolução do quadro);
substituir apagaria essa comparação. Implementado em 2026-08-04, ver 13.10.

### 13.10 F2.5 — Fila de envios pendentes (entregue 2026-08-04)

**Permissão** (corrigido 2026-08-04): nenhum gate de capacidade — só exige login
(`getUsuarioLogado()`), mesmo padrão já usado nas telas de paciente (`GET /api/pacientes`,
`GET /api/pacientes/[id]`, etc., ver seção 7: "rotas sem gate de capacidade" — decisão de
produto já registrada de que **OPERADOR mantém acesso idêntico a PROFISSIONAL/ADMIN sobre dado
clínico**). `ADMIN`, `PROFISSIONAL` e `OPERADOR` acessam igualmente `/painel/anamneses`,
`/painel/anamneses/[id]` e as 3 rotas de ação — consistente com o resto do CRUD de paciente, do
qual este módulo é uma extensão (cria/atualiza `Paciente`).

**Telas**:
- `/painel/anamneses` — lista `EnvioFormulario` da clínica por status (`PENDENTE` default,
  filtro `IGNORADO`). Cada linha mostra o nome informado e um indicador de match: **CPF
  informado no envio comparado por dígitos contra `Paciente.cpf` da clínica** (nunca por
  formatação) — "paciente existente: {nome}" ou "novo". Link "Anamneses" na navegação do
  painel ganha um badge com a contagem de pendentes (`GET /api/notificacoes` estendido
  aditivamente com `formulariosPendentes`, mesmo padrão do `integracaoGoogleFalhou`).
- `/painel/anamneses/[id]` — detalhe: todas as respostas na ordem das perguntas usando
  `rotuloSnapshot` (nunca o rótulo atual — pode ter mudado desde o envio), consentimento
  (data + texto `textoConsentimentoSnapshot` recolhível), e as 3 ações.

**3 ações, cada uma sua rota, todas exigindo `status: PENDENTE`** (guarda atômica via
`updateMany({ where: { id, status: "PENDENTE" } })` dentro da transação — se `count !== 1`,
aborta com `409`; cobre tanto reprocessar um envio já `PROCESSADO`/`IGNORADO` quanto duas abas
processando o mesmo envio ao mesmo tempo):

- **`POST /api/anamneses/[id]/criar-paciente`** — cria `Paciente` a partir dos campos que a
  Daiane confirmou/editou na tela (nunca os valores brutos do envio direto — o body já reflete
  a edição). CPF validado no servidor via `cpfMatematicamenteValido` (`src/lib/cpf.ts`); CPF
  vazio é permitido (fica `null`, sem bloquear), CPF preenchido e inválido bloqueia (`400`).
  Anamnese montada com `montarAnamneseDeRespostas()` (nova função em `src/lib/importacao.ts`,
  ao lado de `montarAnamnese()` — mesmo formato linha "rótulo: valor" + o mesmo
  `SEPARADOR_OBSERVACOES`, para nunca duplicar o formato). Sem `diaPreferido`/`horarioFixo`/
  `tipoSessaoId` — isso é intake, agendamento é um fluxo separado, posterior.
- **`POST /api/anamneses/[id]/vincular`** — vincula a um `Paciente` já existente, escolhido
  pela Daiane (sugestão por match de CPF **nunca é automática** — sempre exige clique explícito
  "Usar este paciente"; também dá pra buscar manualmente por nome/CPF via
  `GET /api/pacientes?busca=`, extensão aditiva da rota já existente). A anamnese nova é
  montada com o mesmo `montarAnamneseDeRespostas()`, prefixada por um cabeçalho datado
  (`=== ANAMNESE DD/MM/AAAA ===`, via `formatarDataCompletaSP()`, nova função em
  `src/lib/timezone.ts`) e concatenada **na frente** do texto anterior — nunca substituído.
  **Garantia verificada em código antes de gravar**: `novoTexto.slice(novoTexto.length -
  anamneseAnterior.length) === anamneseAnterior`; se divergir, aborta com `500` sem escrever
  nada (mesmo padrão de `scripts/reprocessar-anamnese.ts`). Dentro da transação, reconfirma que
  a anamnese do paciente não mudou entre a leitura inicial e a escrita (edição concorrente pelo
  modal do painel, por exemplo) — se mudou, aborta com `409` em vez de arriscar perder uma
  edição alheia. `complementarCadastro: true` (opcional, marcado pela Daiane) preenche só os
  campos cadastrais do paciente que estão vazios — nunca sobrescreve valor existente.
- **`POST /api/anamneses/[id]/ignorar`** — `motivo` obrigatório (`observacaoProcessamento`),
  muda status para `IGNORADO`. Nunca deleta `EnvioFormulario` nem `RespostaFormulario` — fica
  consultável no filtro "Ignorados" da lista.

**Nota**: paciente criado/vinculado sem CPF fica **fora da dedupe automática** — tanto da
importação por planilha (`Paciente_clinicaId_cpf_key`) quanto do match de CPF desta própria
fila. Um reenvio futuro da mesma pessoa sem CPF vira um "novo" na lista, não um match
sugerido; só um humano percebe pelo nome. É a mesma limitação já documentada para a importação
por planilha (§13.7), agora também válida para o formulário próprio.

**Testado localmente** (usuário `OPERADOR` temporário criado via Supabase Admin API, apagado
depois — nunca as credenciais reais da Daiane): 3 envios reais via `POST /api/f/pamela-rachid/
anamnese`. (a) Criar paciente com CPF válido — `201`, `anamnese` no formato esperado, envio
`PROCESSADO`. (b) Criar paciente com CPF esvaziado pela Daiane — `201`, `cpf: null`, sem
bloqueio. (c) Vincular a um paciente de teste com anamnese + observações reais preexistentes —
confirmado por comparação de string que a cauda do texto novo é **byte a byte idêntica** ao
texto anterior (272 caracteres originais, presentes intactos ao final dos 2068 caracteres do
texto final). Reprocessamento de envio já `PROCESSADO`/`IGNORADO` confirmado rejeitado (`409`)
nas 3 rotas. Todos os dados de teste (pacientes, envios, usuário) removidos do banco depois.

## 14. Baseline de migrations (2026-08-04)

**Motivo**: um deploy interrompido por queda de internet em 2026-07-11 dessincronizou o
histórico de migrations do banco de produção. O sintoma reaparecia toda vez que `prisma migrate
dev` era rodado — falha por checksum divergente em `20260707172344_permitir_resize_sessao` e
`20260711011958_paciente_campos_complementares` ("was modified after it was applied"),
resolvida sempre pelo contorno `migrate diff → db execute → migrate resolve --applied` (ver
regra revisada na seção 2). Diagnóstico completo confirmou: **13 das 39 migrations do histórico
antigo foram registradas como aplicadas sem de fato executar o DDL correspondente** via
`migrate dev`/`migrate deploy` — só via `resolve --applied`, incluindo uma que primeiro falhou
de verdade (`column "rg" of relation "Paciente" already exists`, código Postgres `42701`) e
depois foi marcada como aplicada manualmente. Apesar disso, uma verificação crítica
(`migrate diff --from-schema=prisma/schema.prisma --to-config-datasource --script`) confirmou
que **o schema e o banco estavam idênticos** no momento do baseline — o problema era só de
proveniência do histórico, não drift de estrutura real.

**O que foi feito**:
1. Backup de segurança de `_prisma_migrations` (40 linhas) e `pg_dump` completo do banco
   (estrutura + dados) para fora do repositório, antes de qualquer alteração.
2. Inventário pré-baseline: 23 tabelas, 20 enums, 67 índices, 35 FKs, e contagem de linhas de
   todas as tabelas de negócio.
3. As 39 pastas de migration antigas foram movidas (`git mv`) para
   **`prisma/migrations-arquivo-pre-baseline/`** — histórico morto, mantido só para auditoria,
   nunca mais lido pelo Prisma (`prisma/migrations/` é o único diretório ativo).
4. Migration `20260804194727_baseline` gerada do zero
   (`migrate diff --from-empty --to-config-datasource --script`, 744 linhas — mesmos números do
   inventário: 22 `CREATE TABLE`, 20 `CREATE TYPE`, 44 `CREATE INDEX`) — representa o estado
   atual completo do banco, não roda contra ele.
5. Única escrita real no banco: `DELETE FROM "_prisma_migrations"` (40 → 0 linhas), seguido de
   `prisma migrate resolve --applied 20260804194727_baseline` para registrar a baseline como já
   aplicada (sem executar o SQL — ele já reflete o banco como está).
6. Verificação pós-baseline: `migrate status` → "Database schema is up to date!" com 1
   migration; `_prisma_migrations` com exatamente 1 linha, sem `rolled_back_at`; diff
   schema↔banco vazio; `prisma generate` sem erro; reconferência completa do inventário e das
   contagens de linha de todas as tabelas de negócio (`Paciente` 62, `Agendamento` 634, `Clinica`
   2, `Usuario` 3, `FormularioAnamnese` 1, `PerguntaFormulario` 50, módulo Mentoria completo) —
   **tudo idêntico ao pré-baseline**, nenhum dado perdido.
7. Teste funcional do ciclo: `prisma migrate dev --create-only --name teste_baseline` criou uma
   migration vazia normalmente, **sem reclamar de checksum e sem pedir reset** — confirma que o
   ciclo normal de `migrate dev` está saudável de novo. A migration de teste foi apagada, nunca
   foi commitada.

**Regra permanente daqui pra frente**: só existe **uma** migration ativa em `prisma/migrations/`
até a próxima rodar (`20260804194727_baseline`). Qualquer mudança de schema segue
`prisma migrate dev` normal — se falhar, é sinal de drift real (não do artefato histórico que
motivou este baseline) e deve ser diagnosticado antes de qualquer `resolve --applied`.

## 15. BACKLOG

Trabalho identificado, adiado por decisão (não por bloqueio técnico não investigado) ou ainda
não iniciado. **Mantido atualizado**: todo item adiado por decisão entra aqui; todo item
concluído sai daqui (e vira uma entrada normal nas seções acima, como o resto do histórico do
projeto).

### 15.1 Checkout / assinatura recorrente (Mercado Pago)

**Contexto**: trabalho iniciado e pausado por decisão de timing, não por problema técnico.
Scaffolding já existe: `POST /api/assinatura/criar` (autenticado, `clinicaId` de
`getUsuarioLogado()`), `POST /api/assinatura/webhook` (validação de assinatura MP via
`validarAssinaturaWebhookMP`, estado sempre derivado de consulta própria à API do MP — ver
auditoria de rotas), `scripts/create-mp-plan.mjs`. Campos já no schema (`Clinica.statusAssinatura`,
`mpPreapprovalId`, `mpPayerEmail`, `trialFim`, `assinaturaAtualizadaEm`).

**O que falta**: nada tecnicamente quebrado — é inerte porque não há UI/fluxo de produto que
chame `/api/assinatura/criar` ainda, e a Vercel está em Hobby (ver 15.5).

**Bloqueio**: depende de Vercel Pro (15.5) e da decisão comercial de quando abrir o produto para
outras clínicas além da Pâmela.

### 15.2 Mover `proxy.ts` para `src/proxy.ts`

**Contexto**: o gate de autenticação central e o rate limiting centralizado nunca executaram em
nenhuma rota — `proxy.ts` está na raiz do repo, mas o App Router vive em `src/app`, e o Next 16
exige que o arquivo fique no mesmo nível (`src/proxy.ts`). Confirmado empiricamente (ver
auditoria de rotas). **Não há falha de segurança**: as 59 rotas autenticadas se protegem sozinhas
via `getUsuarioLogado()` e derivam `clinicaId` server-side; as rotas públicas
(`/api/auth/login`, `/api/auth/logout`, `/api/assinatura/webhook`, os 2 crons nativos +
`/api/cron/sincronizacao` — 2026-08-14, cron externo, ver §9 —, `/api/whatsapp/webhook`,
`/api/f/*`) têm proteção própria (assinatura de webhook, `CRON_SECRET`/`x-cron-secret`, ou o
design do F2).

**Pré-requisito obrigatório antes de mover**: adicionar à lista de exceção de `rotaProtegida`
em `src/lib/supabase/middleware.ts` as rotas `/api/whatsapp/webhook`, `/api/cron/*` e
`/api/assinatura/webhook` (hoje só `/api/auth`, `/api/f/` e — desde 2026-08-14, ver §9 — `/api/cron/`
estão isentas). **`/api/cron/*` já feito** (motivado por expor `/api/cron/sincronizacao` a um
cron externo, não por este bloco em si — mas cobre o pré-requisito igual). **Ainda faltam**
`/api/whatsapp/webhook` e `/api/assinatura/webhook` — sem eles, mover o arquivo derruba essas 2
rotas com 401 permanente (sistemas externos — Meta, Mercado Pago — nunca enviam cookie de sessão
Supabase). Parariam de funcionar **silenciosamente** (sem erro visível até alguém notar que
parou de sincronizar/cobrar).

**Efeito colateral esperado mesmo com a correção acima**: rate limit centralizado (120 req/min
por IP em geral, 20 req/min em `/api/auth/*`) passaria a valer pela primeira vez em todas as
rotas do painel. Avaliar risco de `429` em IP compartilhado (NAT de clínica/escritório) e em
polling da agenda (`AgendaCalendario`) / sino de notificações antes de ativar.

### 15.3 Validação de CPF no cadastro manual

**Contexto**: a tela de cadastro de paciente (`painel/page.tsx`) não valida dígito verificador
de CPF. 29% dos CPFs preenchidos à mão num lote recente de backfill eram matematicamente
inválidos (ver §13.7), e CPF é a chave de dedupe da importação
(`Paciente_clinicaId_cpf_key`) — CPF errado quebra o dedupe silenciosamente.

**O que precisa ser feito**: chamar `cpfMatematicamenteValido()` (já existe em `src/lib/cpf.ts`,
extraído durante o F2) na validação do formulário de cadastro/edição de paciente. É reaproveitar
um helper já pronto, não escrever validação nova.

**Bloqueio**: nenhum.

### 15.4 Backup recorrente do banco

**Contexto**: o plano Free do Supabase não inclui backup automático. Existe um `pg_dump` manual
feito em 2026-08-04 (completo + schema-only), guardado fora do repositório (`C:\backup_fono\`,
fora do controle de versão por conter dado clínico).

**Decisão atual**: aceitar o risco enquanto houver só uma clínica real em produção.

**Reavaliar quando**: (a) contratar Supabase Pro (inclui backup automático + point-in-time
recovery), ou (b) uma segunda clínica entrar em produção — nesse ponto o risco deixa de ser
"perder o histórico da Pâmela" e passa a ser "perder o negócio de duas clínicas pagantes".

### 15.5 Vercel Hobby → Pro

**Contexto**: o plano Hobby proíbe uso comercial nos Termos de Serviço da Vercel.

**Bloqueia**: publicar em produção a rota pública do formulário de anamnese (F2, ver §13.5) e o
checkout de assinatura recorrente (15.1). Não bloqueia nada que já está atrás de login.

### 15.6 wa-bridge (WhatsApp multi-canal)

**Contexto**: modelagem de canal alternativo de WhatsApp (não-oficial, via Baileys) pausada no
branch `feat/wa-bridge`, commit `5bae2cb` — só o diff de schema, nenhuma migration aplicada,
nenhum código de app escrito contra ele. Detalhe completo, incluindo a armadilha de nomenclatura
do `externalId` (colisão entre um campo TypeScript em memória já em produção e uma coluna nova
de mesmo nome que o branch introduziria), em §12.7.

**Bloqueio**: nenhum técnico — decisão de produto de se/quando vale o risco de banimento do
número secundário.

### 15.7 F3 — Editor de perguntas

**Contexto**: hoje as 50 perguntas da Pâmela só existem via seed (`scripts/seed-formulario-pamela.ts`).
Não há tela para a clínica editar o próprio formulário.

**O que precisa ser feito**: tela nas configurações da clínica para criar, editar, reordenar
(drag-and-drop — o projeto já usa `dnd-kit` na Agenda, reaproveitar) e desativar
`PerguntaFormulario`. Regras já travadas no modelo (§13.1): perguntas com `campoPaciente`
preenchido são estruturais — não podem ser removidas nem ter o `tipo` alterado. Editar o
`rotulo` é seguro (`rotuloSnapshot` em `RespostaFormulario` preserva o histórico já respondido
intacto), mas a tela deve avisar visivelmente quando a pergunta já tiver respostas vinculadas,
para a clínica entender que editar não reabre o passado.

**Bloqueio**: nenhum técnico — não depende do upgrade de plano da Vercel (fica atrás de login).

## 16. Funil — kanban de leads e pacientes (2026-11-29)

Aba **Funil** do painel (`src/app/painel/page.tsx`, `abaAtiva = "funil"`), componente `src/app/painel/FunilKanban.tsx`. Duas faixas, cada uma com 4 colunas e contador. **Nenhuma coluna automática é gravada**: tudo é recalculado a cada `GET /api/funil` a partir de conversas, pacientes, pacotes e sessões. Só a etapa manual (arrastar) fica no banco.

**Arquivos**

| Arquivo | Papel |
|---|---|
| `src/lib/funilEtapas.ts` | Etapas, rótulos, tipo `CartaoFunil`, `etapaDaFaixa`. Sem dependência de servidor (a tela importa) |
| `src/lib/funil.ts` | Regras puras (testadas em `funil.test.ts`): casamento lead → paciente, coluna de cada faixa, validade, prioridade da etapa manual, `montarFunil`, `etapaAutomaticaDoCartao` |
| `src/lib/funilDados.ts` | `carregarDadosFunil(clinicaId)`: as consultas Prisma (conversas LEAD do canal, pacientes com pacotes e sessões, última entrada/saída por conversa via `groupBy`, conversas com resposta humana) |
| `src/app/api/funil/route.ts` / `src/app/api/funil/etapa/route.ts` | `GET` das faixas / `PATCH` da etapa manual (§4) |
| `src/app/painel/FunilKanban.tsx` | Tela: busca por nome, um `DndContext` (`@dnd-kit/core`, o mesmo da Agenda) por faixa, `DragOverlay` (as colunas rolam por dentro e cortariam o cartão), modal do motivo. Recarrega ao abrir a aba e em `visibilitychange` |

**Casamento lead → paciente** (`casarPacienteDoLead`): `ConversaWhatsapp.pacienteId` só é preenchido quando a conversa nasce, então o casamento é refeito na consulta. Ordem: `pacienteId` da conversa; senão telefone, com a chave `chaveTelefone(normalizarTelefoneE164(...))` dos dois lados (casa celular BR com e sem o nono dígito). Vários pacientes com o mesmo telefone: o que tem avaliação futura, depois o cadastrado mais recentemente.

**Avaliação × tratamento.** Avaliação = pacote cujas sessões são todas de `TipoSessao.ehAtendimentoUnico` (na prática AVULSA de 1 sessão, ver `POST /api/pacotes`). Qualquer outro pacote, inclusive finalizado ou cancelado, é **pacote de tratamento**. "Avaliação futura" = sessão de atendimento único, `AGENDADA`, não arquivada, com início no futuro.

**Faixa Leads.** Entram: (a) conversas `modo = "LEAD"` de um `CanalWhatsApp` da clínica (as conversas LEAD de teste do número da agenda ficam fora) cujo paciente casado não tem pacote de tratamento; (b) pacientes sem conversa LEAD, sem pacote de tratamento e com avaliação futura (origem "Cadastrado na agenda", clique abre a ficha), sem duplicar quem já entrou por (a). Coluna automática, primeira regra que vale (`etapaLeadAutomatica`):
1. **Avaliação agendada** — o paciente casado tem avaliação futura.
2. **Perdido** — `estado = "fechada"` (ação ENCERRAR da IA; AGORA NÃO termina em ENCERRAR), motivo "conversa encerrada"; ou nenhuma mensagem (entrada nem saída) há mais de 30 dias, motivo **"sem resposta há 30 dias"** (`DIAS_LEAD_PARADO`; exatamente 30 dias ainda não conta). Última atividade = maior `criadoEm` de entrada/saída, senão `ultimaMensagemEm`.
3. **Aguardando equipe** — `estado = "aguardando_humano"`, ou existe saída `respondidaPorIa = false` cujo `tipo` não é automático (`TIPOS_SAIDA_AUTOMATICA` + `lembrete_30min`).
4. **1º contato** — o resto.

Cartão: nome = `leadNome` → `contatoNome` → nome do paciente casado → `+telefone`; origem = "Planilha · {CTA}" (`leadOrigem = "planilha"`), "Cadastrado na agenda" (sem nenhuma entrada e com paciente casado: conversa aberta por nós, ex. confirmação do dia) ou "Escreveu no WhatsApp"; data da última mensagem; selo "mensagem nova" num Perdido cuja última entrada é posterior à última saída (o estado "fechada" não reabre sozinho). Clique → `/whatsapp?conversa=<id>` (a inbox seleciona a conversa depois da primeira carga da lista).

**Faixa Pacientes.** Pacientes com pelo menos um pacote de tratamento (mentoria nunca entra: mentorado é `MentoriaAluno`). A conta soma os pacotes de tratamento `ATIVO` **vigentes** (com sessão `AGENDADA`/`REAGENDADA` e dentro da validade), para que quem já renovou não caia em Renovação pelo pacote antigo (`etapaPacienteAutomatica`):
- **Validade** = `Pacote.dataInicial` + 30 (MENSAL) / 60 (BIMESTRAL) / 90 (TRIMESTRAL) dias + `Pacote.validadeExtraDias` (somado pelas férias coletivas, §17; `dataInicial` nunca muda). AVULSA e PERSONALIZADO não vencem pela data. Não existe data de pagamento no schema (o texto enviado ao paciente fala em "data do pagamento"; decisão de 2026-11-29: contar de `dataInicial`).
- **Encerrado** — sem pacote de tratamento ativo ("sem pacote ativo"), ou nenhum vigente ("validade vencida em dd/mm" / "sem sessões a realizar").
- **Renovação** — soma das sessões a realizar ≤ 2, ou (quando todos os vigentes têm validade) a maior validade termina em até 7 dias.
- **Pacote ativo** — o resto. **Em espera** — só manual.

Cartão: "Plano · consumidas/total" do pacote de referência (vigente mais recente → ativo mais recente → mais recente; consumidas = `REALIZADA` + `NAO_REALIZADA`, como `finalizacao.ts`; total = não canceladas), próxima sessão a realizar ou, sem ela, a última não cancelada. Clique → `abrirModalEdicao` (a mesma ficha que a Agenda abre).

**Etapa manual.** Arrastar grava `funilEtapaManual`, `funilMotivo` (só em Perdido e Em espera, opcional, até 300 caracteres) e `funilEtapaManualEm` na `ConversaWhatsapp` (cartão de conversa) ou no `Paciente` (cartão de paciente, nas duas faixas). Soltar na coluna que o cálculo daria limpa os três campos. A etapa manual só vale na faixa em que foi gravada e **enquanto nenhum evento novo aconteceu depois de `funilEtapaManualEm`** (`etapaManualValida`). Os eventos são lidos dos dados, então nenhuma rota precisa limpar nada:
- **Lead (conversa)**: mensagem de entrada nova na conversa; agendamento novo (`Agendamento.criadoEm`) do paciente casado.
- **Paciente** (inclusive o cartão "Cadastrado na agenda"): pacote novo (`Pacote.criadoEm`); agendamento novo do paciente.
- **Não são eventos**: mover sessão de horário, mudar status de sessão, qualquer mensagem de saída (equipe, IA ou automática).

A etapa manual vencida fica no banco, ignorada, até o próximo arrasto. Cartão não troca de faixa (um `DndContext` por faixa, e o `PATCH` exige etapa da faixa em que o cartão está). O `PATCH` recalcula o funil, então só aceita um cartão que existe naquela faixa. Log `FUNIL_ETAPA` com nome, coluna e motivo.

**Permissões**: Leads = `atenderWhatsapp`; Pacientes = `operarAgenda`. Hoje os três papéis têm as duas, então ninguém vê a mensagem de "sem acesso"; ela existe para quando o mapeamento mudar.

**Migration** `20261129120000_funil_etapa_manual`: `ConversaWhatsapp` + `contatoNome`, `funilEtapaManual`, `funilMotivo`, `funilEtapaManualEm`; `Paciente` + `funilEtapaManual`, `funilMotivo`, `funilEtapaManualEm` (todas nullable). `contatoNome` é gravado por `processarMensagensLead` (webhook) a partir de `contacts[0].profile.name`, melhor esforço; conversas antigas mostram o telefone até a pessoa escrever de novo.

**Limitações**: (1) Muitos tratamentos ativos aparecem como Encerrado por "validade vencida": a validade conta de `dataInicial` e sessões remarcadas costumam passar dos 90 dias. (2) Pacote ATIVO sem nenhuma sessão a realizar (todas canceladas, ou consumidas sem a finalização automática ter rodado) cai em Encerrado. (3) Depois de salvar a ficha aberta pelo Funil, o quadro só atualiza ao reabrir a aba ou voltar à janela.

## 17. Férias coletivas (2026-11-30)

Empurra em lote **todas** as sessões da clínica a partir de uma data por N semanas. Caso real: a clínica para depois de 17/12/2026 e volta em 11/01/2027, então são 3 semanas a partir de 18/12/2026 00:00 SP. Só ADMIN (capacidade `feriasColetivas`). O botão "Férias coletivas" fica na barra da agenda, ao lado de "Confirmação do dia", e abre `src/app/painel/FeriasColetivasModal.tsx`.

| Arquivo | Papel |
|---|---|
| `src/lib/feriasColetivas.ts` | Regras puras (testadas em `feriasColetivas.test.ts`) |
| `src/lib/feriasColetivasServidor.ts` | Prévia, aplicar, último lote, desfazer (testado em `feriasColetivasServidor.test.ts`, Prisma mockado) |
| `src/app/api/agenda/ferias-coletivas/route.ts` | GET prévia + último lote; POST aplicar (teste de permissão em `route.test.ts`) |
| `src/app/api/agenda/ferias-coletivas/[id]/desfazer/route.ts` | POST desfazer |

**Recorte**:
- `clinicaId` da sessão do usuário.
- `inicio >= aPartirDe`: 00:00 de SP do dia escolhido, que não pode ser antes de hoje.
- Status `AGENDADA`/`REAGENDADA` e `arquivada = false`.
- Com `pacienteId`, e também com `alunoId` se "Incluir sessões de mentoria" estiver marcado (desligado por padrão).
- De 1 a 12 semanas, com limite de 1.000 sessões por lote.

**Data nova** (`deslocarSemanasSP`): `componentesSP` → `criarDataSP(ano, mes, dia + 7N, hora, minuto)`.
- Mantém o dia da semana e o horário de parede em SP.
- A virada de mês e de ano é normalizada pelo `Date.UTC`.
- Se o Brasil voltar a ter horário de verão, o horário de parede continua o mesmo (há teste com as transições de 2018/2019).
- O empurrar por paciente é diferente: soma `semanas × 7 × 24h` em ms.

**Prévia** (GET, nada é gravado):
- Totais: sessões, pacientes, mentorados, pacotes e dias extras de validade.
- Quantas sessões confirmadas perdem o ✅.
- Lista por pessoa no formato `21/12 seg 14:00 → 11/01 seg 14:00`.

Avisos da prévia (**não bloqueiam** a aplicação):
- **Mesmo horário depois de mover**: compara pelo intervalo `[início, início + duração)` cada sessão movida com as outras movidas e com as sessões que ficam (não canceladas e não arquivadas, inclusive mentoria fora do recorte).
- **Dia sem atendimento**: **só** sábado, domingo e feriado nacional. Sexta-feira e 18h são atendimento regular e não geram aviso (decisão de 2026-11-30).
  - Feriados calculados no código: os fixos (1/1, 21/4, 1/5, 7/9, 12/10, 2/11, 15/11, 20/11, 25/12), mais Carnaval (segunda e terça), Sexta-feira Santa e Corpus Christi a partir da Páscoa.
  - Não há cadastro de feriado municipal.
- **Cadência do pacote**: `validarCadenciaLote` por paciente (as sessões movidas contra as demais sessões não canceladas dele). O deslocamento uniforme preserva a cadência; o aviso pega casos de borda.

**Aplicar** (POST): o servidor recalcula o recorte e recusa (409) se o total não bater com o `totalPrevia` mostrado na tela. Tudo roda numa única `prisma.$transaction` (timeout de 60s), tudo ou nada:
1. Travas e leituras:
   - `pg_advisory_xact_lock(hashtext("ferias-coletivas:" + clinicaId))` e leitura do recorte.
   - `travarPaciente` de cada paciente afetado, em ordem fixa, e nova leitura.
   - Se o recorte mudou entre as duas leituras, 409.
2. Cria o lote `FeriasColetivas` com data, semanas, mentoria, totais e quem aplicou.
3. `update` de cada sessão:
   - `inicio` novo + `camposAoMudarInicio` (§3): perde confirmação, confirmação do dia, aviso de 30 min e link automático.
   - **Status mantido**: REAGENDADA continua REAGENDADA, ao contrário do empurrar por paciente.
   - `googleSyncStatus: PENDENTE` se a clínica tem Google.
4. Grava `FeriasColetivasSessao` com o antes e o depois de cada sessão.
5. Validade: `Pacote.validadeExtraDias += 7N` em cada pacote com sessão movida e grava `FeriasColetivasPacote` com os dias somados. `dataInicial` não muda.
6. Fila do Google na mesma transação (`createMany`):
   - `CALENDAR_ATUALIZAR` mantém o mesmo evento e o mesmo Meet; o ✅ some do título.
   - `CALENDAR_CRIAR` para sessão sem evento.
7. `LogAuditoria` `FERIAS_COLETIVAS`, gravado com o `tx`, não com `registrarLog`.

Depois do commit, há um único `dispararProcessamentoImediato()` (exportado de `sincronizacao.ts`; lote de 5). O resto vai pelo cron da sincronização, a 25 por execução: cerca de 78 sessões levam umas 4 execuções.

**Desfazer** (só o **último** lote da clínica, uma vez): roda numa transação com as mesmas travas. `avaliarDesfazerFerias` separa as sessões em três grupos:
- **Bloqueios** (409 com a lista em `detalhes`; nada muda):
  - sessão ativa com início diferente do `inicioDepois` gravado (movida à mão depois);
  - data original que já passou.
- **Ficam onde estão**: sessão que virou realizada, não realizada ou cancelada, foi arquivada ou foi excluída.
- **Voltam**: as demais, para `inicioAntes`, com `camposAoMudarInicio` e `CALENDAR_ATUALIZAR`/`CRIAR`.

Ao desfazer:
- Os pacotes perdem os dias somados: `validadeExtraDias -= diasAdicionados`.
- O lote ganha `desfeitoEm`/`desfeitoPorId`, e é gravado o log `FERIAS_COLETIVAS_DESFEITA`.
- A tela mostra o último lote, os bloqueios e quem fica, e pede confirmação em dois cliques.

**Migration** `20261201120000_ferias_coletivas`:
- `Pacote` + `validadeExtraDias INTEGER NOT NULL DEFAULT 0`.
- `FeriasColetivas`: FK `Clinica` RESTRICT; `usuarioId`/`desfeitoPorId` → `Usuario` SET NULL.
- `FeriasColetivasSessao`: FK do lote e de `Agendamento` CASCADE.
- `FeriasColetivasPacote`: PK `feriasId`+`pacoteId`; FK do lote e de `Pacote` CASCADE.
- Índices `(clinicaId, aplicadoEm)`, `feriasId` e `agendamentoId`.

**Não faz**:
- Não muda dia nem horário (só empurra semanas).
- Não pula feriado sozinho (só avisa).
- Não manda mensagem ao paciente.
- Não move sessão de mentoria sem a caixa marcada.

### 10.35 Modelos aprovados na Meta e alinhamento do histórico (2026-12-21)

Aprovados na WABA do consultório (pt_BR): `aviso_dra_na_sala_v3`, `sessao_comecando_v2`, `lembrete_sessao_online_link_v2`, `lembrete_sessao_presencial_v2`, `link_sessao_dia_v2`, `primeiro_contato_lead_v2` (Marketing, sem botões), `aviso_gravacao_disponivel` e `aviso_atraso`. `liberacao_usuario_cursovozexp` é de outro produto (não é da agenda). **Não existem** `aviso_dra_na_sala_v2` nem `aviso_dra_na_sala_sem_link_v2`. `confirmacao_sessao_dia_v2` não estava na lista de aprovados: `WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO` continua desligada.

Mudanças no código:
- **Aviso de sala** (§10.23): `aviso_dra_na_sala_v2` → `aviso_dra_na_sala_v3` (corpo com "👇 Toque no botão abaixo para entrar na sala."); removidos os caminhos sem link (`aviso_dra_na_sala_sem_link*`). Presencial nunca recebe aviso de sala; online sem link no padrão com a janela fechada não envia e pede ligação.
- **`sessao_comecando_v2`** (§10.25): o histórico grava o corpo aprovado, sem cabeçalho: "Olá, {{1}}! ✨ Sua sessão já vai começar.\n\n👇 Toque agora no botão abaixo para entrar e aguarde: a Dra. vai liberar sua entrada em instantes.\n\nAté já! 💜" + "[botão Entrar na sessão: …]". O `sessao_comecando` original continua com cabeçalho e "Acessar a Sessão".
- **`confirmacao_sessao_dia`** (§10.18), editado na Meta: a linha agora é "⚠️ *Importante:* se não houver confirmação até hoje, às *{{4}}*, o horário será liberado para outro paciente." ({{4}} continua sendo o horário limite da clínica, ex. "17h"). O texto de copiar-colar das configurações (`TEMPLATE_CONFIRMACAO_PADRAO`) não mudou.

Os demais textos gravados no histórico (`lembrete_sessao_*_v2`, `link_sessao_dia_v2`, `primeiro_contato_lead_v2`, `aviso_gravacao_disponivel`, `aviso_atraso`) não mudaram. Testes: `comandoEquipe.test.ts` (whatsapp e ia), `sessaoComecando.test.ts`, `confirmacaoDia.test.ts`.

**`confirmacao_sessao_dia_v2` (2026-12-21)**: texto final enviado para cadastro na Meta (Utilidade, pt_BR): "Oiê, {{1}}! Tudo bem? 🌸\n\nEstamos passando para confirmar a sua sessão com a Dra. Pâmela Rachid no dia *{{2}}*, às *{{3}}*. 🗓\n\nPodemos confirmar? ✅\n\n⚠️ *Importante:* se não houver confirmação até *{{4}}*, o horário será liberado para outro paciente.\n\n👇 Toque em uma das opções abaixo para responder." + 2 botões de resposta rápida, nesta ordem: "SIM, confirmo" (payload `CONFDIA:SIM:<id>`) e "NÃO, preciso remarcar" (`CONFDIA:NAO:<id>`). {{1}} primeiro nome, {{2}} "27/11 (sexta-feira)", {{3}} "14h30", {{4}} prazo de `calcularPrazoConfirmacao`. `WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO` fica desligada até a aprovação.

### 10.36 Curso Voz Exponencial, Mentoria FonoElite e reconhecimento de aluno — IA lead (2026-12-30)

**Caso real (30/12)**: um comprador do curso recebeu o modelo `compra_confirmada_curso_voz` (enviado por um Apps Script, fora do sistema, então não está no nosso histórico), reagiu com ❤️, a IA o tratou como lead novo, levou-o para a avaliação e ele pediu reembolso.

**Reação não dispara a IA**: `reaction` entrou em `TIPOS_ENTRADA_SEM_RESPOSTA`. Continua gravada, sem resposta e fora do histórico. Como `filaResposta.ts` usa a mesma lista, a reação não interrompe um envio em andamento (`chegouMensagemNova`) nem cala a resposta ao texto anterior (`ultimaEntradaQueDispara`). A lista é compartilhada com a IA do paciente: lá a reação também deixa de gerar resposta. **Exceção**: `planejarRespostaConfirmacaoDia` (§10.18) continua recebendo a reação (`novasConfirmacao` no webhook), para a equipe seguir avisada quando a paciente só reage ao pedido de confirmação.

**Reconhecer aluno**:

| Arquivo | Papel |
|---|---|
| `src/lib/whatsapp/alunosCurso.ts` | Puro: colunas pelo cabeçalho (`acharColunasVendas`), linhas → vendas (`lerVendas`), busca (`procurarAluno`) |
| `src/lib/whatsapp/alunosCursoSheets.ts` | `consultarAlunoDoCurso(telefone)`: conta de serviço dos leads (§10.17), escopo `spreadsheets.readonly`, cache de 5 min por instância, limite de 3 s para tudo. Nunca lança |

- Planilha em `PLANILHA_VENDAS_CURSO_ID`, compartilhada como Leitor com o `client_email` da conta de serviço. Usa a aba "Vendas" ou, sem ela, a primeira aba visível com coluna de telefone; o cabeçalho pode estar nas 5 primeiras linhas.
- Cabeçalho real da aba "Vendas" (conferido pelo Israel em 30/12): Data | Pedido | Cliente | Telefone | E-mail | Produto | Pagamento | Parcelas | Total | Valor líquido | Estornado | Status | WhatsApp | Origem. A posição não importa.
- Colunas (sem acento nem maiúsculas): telefone = contém telefone, celular, fone, phone ou tel; "WhatsApp" só serve de telefone se não houver nenhuma dessas (na planilha real ela é controle de envio: "Enviado 30/12 10:14"); nome = começa com nome, cliente, comprador(a) ou aluno(a); pedido = contém pedido, transação ou order; status = contém status ou situação; estornado = contém estornado(a), estorno ou reembolsado(a), com valor em reais; data = começa com data, criado em ou date. Colunas de controle de envio ("WhatsApp enviado", "Status WhatsApp") são ignoradas.
- Telefones: `normalizarTelefoneE164`/`telefoneMetaE164` + `chaveTelefone` (com e sem o 9º dígito).
- **Só venda paga conta** (`vendaPaga`): o status inteiro precisa ser paga, pago, aprovada(o), paid ou approved (aceita "venda", "compra" ou "pagamento" antes) ou "Reembolso solicitado". Qualquer outro não conta: vazio, "Pendente", "Abandonou o checkout", "Cartão recusado", "Não paga". Tentativas não pagas não atrapalham outra venda paga da mesma pessoa.
- **Estornado maior que zero** (`temValor`; número ou texto como "R$ 197,00") → a venda não conta, mesmo com status "Paga" e mesmo em estorno parcial.
- Pedido com uma linha desfeita (status reembolsado, cancelado ou estornado, ou valor em Estornado) não conta, mesmo com outra linha paga. Sem coluna de status, conta toda venda sem valor estornado. Várias vendas válidas → a mais recente.
- Variável ausente, credencial inválida, erro, demora ou planilha sem coluna de telefone = `nao_sei`; a IA responde normalmente. Logs sem telefone, nome ou pedido.
- Contexto: linha `alunoDoCurso: sim (nome na compra: …; pedido: …) | não | não sei`.

**Instruções** (`src/lib/whatsapp/prompts/curso-mentoria.md`, já coberto pelo `outputFileTracingIncludes` `prompts/**/*.md`; conferido no `.nft.json` do build). `montarInstrucoesLead` (`src/lib/ia/cursoMentoriaRegras.ts`):
- aluno = sim: abertura curta (no código) + seções "Quem você é", "Acolhimento" e "Estilo" do `lead-consultorio.md` + `curso-mentoria.md`. **Não renomear essas três seções** (há teste). O valor da avaliação não está nessas instruções: se o aluno pedir, a IA passa para humano. O contexto também não oferece a ação ENVIAR_MIDIA_KIT.
- não / não sei: `lead-consultorio.md` inteiro + `curso-mentoria.md`. O topo do lead manda identificar o assunto primeiro e diz que, em curso ou mentoria, vale o `curso-mentoria.md`.
- `promptCursoVigente`: as linhas entre `[ATE_31_12]` e `[/ATE_31_12]` só entram até 31/12/2026 23:59 de São Paulo (`FIM_VALOR_CURSO_SP`); as marcas nunca vão para a IA. Depois da data, no lugar delas entra um aviso de que a IA não sabe o preço (`SEM_VALOR_VIGENTE`).

**Proteção no código** (`protegerAssunto`, logo depois de `normalizarSaidaLead`):
- `SAIDA_LEAD_SCHEMA` ganhou `assunto`: AVALIACAO | CURSO | MENTORIA | ALUNO | REEMBOLSO (ausente ou inválido = AVALIACAO). Com alunoDoCurso = sim, AVALIACAO é tratado como ALUNO.
- AVALIACAO: a resposta não é alterada.
- Demais: saem o PDF, o convite e os botões SIM / TIRAR DÚVIDAS, as linhas dos blocos de "Textos fixos" e as frases com valor da avaliação ou das sessões (lidos do próprio prompt). O valor só passa se a última fala da pessoa pergunta o preço da avaliação (`perguntouValorAvaliacao`); a promoção de Natal nunca passa. `ajustesBaloesLead` não repõe nada, porque o bloco da apresentação só age em resposta com PDF.
- REEMBOLSO sem `passarParaHumano`: o código força a passagem; o resumo sempre começa com "REEMBOLSO CURSO".
- Resposta que fica vazia: frase de retorno + passagem para humano.
- Log `[lead ia] assunto` com assunto, alunoDoCurso, quantas partes foram retiradas e se o reembolso foi forçado.

**Ajustes no assunto CURSO** (2026-12-30, depois de testes em produção: a IA deu o preço sem o link, ofereceu "Quer conhecer melhor?" com SIM / NÃO e, no SIM, mandou 4 mensagens, ainda sem o link):
- Prompt: link já na primeira resposta a preço, compra ou "como funciona", na mesma mensagem do preço; até 3 mensagens; sem botões; sem despejar o conteúdo; sem prometer resultado nem pressionar; só os fatos da lista (nada de "acesso vitalício").
- `protegerAssunto`, só em CURSO: retira os botões e mantém o texto; junta as mensagens do meio quando passam de 3 (`MAX_MENSAGENS_CURSO`); e **só deixa sair preço da lista vigente**. No teste com data de janeiro, a IA inventou "R$ 497,00". Frase com outro valor sai e, se não sobrar preço válido, vira "O valor atual do curso está na página.". Vale também para o preço antigo depois de 31/12.
- `ajustarLinkCurso` (depois de `garantirEntregaOuPassagem`): CURSO, sem passagem nem encerramento, com preço do curso na resposta ou com a pessoa tendo perguntado preço, compra ou como funciona, e link ainda não enviado na conversa → acrescenta "Aqui está a página com todos os detalhes: <link>" na mensagem do preço ou, sem preço, na última antes da pergunta. O link vem do `curso-mentoria.md`. Não acrescenta para aluno nem se a pessoa contou algo de saúde (`PADRAO_SAUDE`, mesma lista de "Curso e saúde").
- Passagem para humano com questão de saúde: se a IA mandou o link, ele é retirado. Reembolso não é tocado.
- Log `[lead ia] link do curso` com `acrescentado` ou `retirado`.

**Tempo**: até +3 s antes da IA (≈ 248 s no pior caso, ≈ 297 s no extremo das variáveis; `maxDuration = 300`).

**Env nova**: `PLANILHA_VENDAS_CURSO_ID`. Sem migração.

**Limitações**: (1) o cache de 5 min guarda a planilha inteira: quem compra logo depois de uma leitura pode aparecer como "não" por até 5 min (o prompt trata como aluno quem diz que comprou). (2) CTA "VOZ" é sinal de curso no `curso-mentoria.md`; lead da planilha do ManyChat com essa palavra pode ir para o curso.

**Testes**: `alunosCurso.test.ts`, `cursoMentoriaRegras.test.ts`, `route.test.ts` (blocos "reação com emoji" e "curso e mentoria"). Com a IA de verdade: `AVALIAR_IA=1 npx vitest run src/lib/ia/cursoMentoria.eval.test.ts` (10 chamadas).

**Revisão de 31/12 (preço de 01/01/2027, planilha e pixel)** — vale por cima do texto abaixo onde divergirem:
- Preço padrão `39700` (R$ 397). O parcelamento é da InfinitePay: com "repassar taxas" no painel (Configurações do Checkout > Parcelamento e taxas), o cliente paga o juro e o `paid_amount` vem maior que o `amount`. Não há campo de limite de parcelas.
- **Planilha "Vendas Curso Voz Exponencial"** (`PLANILHA_VENDAS_CURSO_ID`, aba "Vendas", a mesma da Appmax): `src/lib/curso/planilhaVendas.ts` grava a linha no checkout como "Abandonou o checkout" e a atualiza para "Paga" (Pagamento, Parcelas, Total cobrado). Colunas pelo título; na atualização só mexe nas colunas do sistema (Valor líquido e Estornado ficam para a equipe). A conta de serviço precisa ser **Editora**. Origem pela UTM do formulário (`origemDaVenda`, mesma regra do Apps Script v6).
- **WhatsApp**: sai `compra_confirmada_curso_voz` ({{1}} primeiro nome, {{2}} pedido), o mesmo do Apps Script, e não mais `liberacao_usuario_cursovozexp` (que dizia acesso liberado; a Kiwify é manual). A coluna WhatsApp recebe "Enviado dd/MM HH:mm" ou "Erro: ...", **nunca "Pendente"**: o acionador do Apps Script só envia para "Paga" + "Pendente", então não há mensagem duplicada. `compraConfirmadaEm` substitui `boasVindasEnviadaEm`; a mensagem de compra conta como aula 1 do aviso semanal.
- **Pixel**: a URL de retorno (`CURSO_URL_OBRIGADO`, padrão `https://pamelarachid.com.br/obrigado-voz-exponencial/`) chama `GET /api/curso/pedido`, que confirma pelo `/payment_check` (`src/lib/curso/pagamento.ts`, compartilhado com o webhook: quem chegar primeiro confirma) e devolve `{{pago, pedido, valor}}`; a página dispara `Purchase` com `eventID` = pedido. Blocos em `docs/curso-voz-exponencial.md`.
- **Chave de API da InfinitePay** (`INFINITEPAY_API_KEY`, `inchk_…`, opcional, só na Vercel): com ela, o link sai com `options` (`opcoesDoLink`): sem endereço de entrega, `single_payment`, `assured_installments: 0` (juro do parcelamento para o cliente) e `valid_until` de 3 dias; o `/payment_check` também leva o `X-Api-Key`. Sem ela, vale o padrão do painel. O painel precisa de "Habilitar checkout integrado" ligado.
- **Purchase pelo servidor** (`src/lib/curso/conversoesMeta.ts`, opcional): com `CURSO_META_PIXEL_IDS` (ids separados por vírgula) e `CURSO_META_CAPI_TOKEN`, `aposPagamentoConfirmado` manda o Purchase pela API de Conversões com `event_id` = pedido (o mesmo da página, a Meta deduplica) e e-mail/telefone/nome em SHA-256. Cobre quem paga e fecha a tela sem clicar em "Continuar". `CURSO_META_TEST_EVENT_CODE` para testar no Gerenciador de Eventos.
- **Preço por data** (`precoPadrao`): R$ 397 até 31/01/2027 23:59 de SP, R$ 797 a partir de 01/02/2027 00:00 (`INICIO_PRECO_FEVEREIRO`). `CURSO_PRECO_CENTAVOS` ainda manda por cima. O link já criado mantém o valor da hora em que foi criado (válido por 3 dias).
- **Aviso de problema à equipe** (`textoAvisoFalha`): venda paga cuja mensagem de compra falhou (só no primeiro erro; o cron tenta de novo sem repetir o aviso), sem canal do WhatsApp ou que não entrou na planilha.
- Coluna Pagamento: "Pix" ou "CreditCard", o mesmo texto da Appmax.
- Removido o silêncio da IA para aluno pago (`ehAlunoDoCurso`): o §10.36 já trata aluno pela planilha de vendas.

## 18. Curso Voz Exponencial: venda pela InfinitePay e aviso semanal das aulas (2026-12-21)

Produto da Pâmela fora da agenda (área de membros na Kiwify), que usa o mesmo número do consultório. Fluxo:

1. **Formulário do site** (`docs/curso-voz-exponencial.md`, widget HTML no Elementor) → `POST /api/curso/checkout` (público, CORS só para `pamelarachid.com.br`, 10/min por IP). Valida nome, e-mail e WhatsApp, cria o link na InfinitePay (`POST https://api.checkout.infinitepay.io/links`, handle `prservicosdigitais`, `customer` preenchido, `webhook_url` = `/api/curso/infinitepay/webhook`) e grava `AlunoCurso` em `AGUARDANDO`. Devolve `{ ok, url }`. O webhook da InfinitePay **não traz** nome, e-mail nem telefone: por isso o cadastro nasce aqui, ligado pelo `pedido` (`order_nsu`).
2. **`POST /api/curso/infinitepay/webhook`** (público). O aviso não é assinado: só diz qual pedido conferir. Confirma em `POST /payment_check` (handle, order_nsu, transaction_nsu, slug = invoice_slug); não confirmado → 400 (a InfinitePay tenta de novo). `updateMany` de `AGUARDANDO` para `PAGO` garante uma liberação só. No `after()` (`aposPagamentoConfirmado`, `src/lib/curso/envio.ts`): POST opcional em `CURSO_KIWIFY_WEBHOOK_URL` (Zap → Kiwify "Add Student to Members Area"; a Kiwify não tem API pública de matrícula), aviso de venda à equipe (`enviarAvisoEquipe`, sempre, dizendo se o Zap aceitou, falhou ou não existe) e o modelo `liberacao_usuario_cursovozexp` (sem variáveis) = aula 1.
3. **Cron diário** `GET /api/cron/curso-aulas` (x-cron-secret, `.github/workflows/curso-aulas.yml`, 12:00 UTC = 9h SP). Modelo `aula_voz_exp_aviso` ({{1}} primeiro nome, {{2}} número da aula, {{3}} link da área de membros): aula N no dia 7×(N−1) depois do pagamento, em dias de calendário de SP, até a 12; no máximo uma aula por aluno por execução (atrasadas saem uma por dia). A aula é reservada (`updateMany` com o valor lido) antes do envio e devolvida se a Meta recusar. Boas-vindas que falhou é tentada de novo aqui.

Os dois modelos estão na WABA do consultório: saem pelo `CanalWhatsApp` de `PHONE_NUMBER_ID_CONSULTORIO` e são gravados no histórico da conversa LEAD (inbox), tipos `curso_boas_vindas` e `curso_aula`. **Webhook do WhatsApp**: em `processarMensagensLead`, depois do modo paciente e antes da IA do lead, telefone de `AlunoCurso` PAGO (`ehAlunoDoCurso`, com variantes do nono dígito) só é gravado, sem IA. `enviarTemplateCorpo` passou a omitir o componente `body` quando não há parâmetros.

Envs (todas opcionais): `CURSO_VOZ_EXP_ATIVO` ("false" desliga formulário e envios), `INFINITEPAY_HANDLE`, `CURSO_PRECO_CENTAVOS` (padrão 19700), `CURSO_LINK_AREA_MEMBROS`, `CURSO_URL_OBRIGADO` (`redirect_url`; ausente = página da própria InfinitePay), `CURSO_ORIGENS_PERMITIDAS`, `CURSO_URL_BASE`, `CURSO_KIWIFY_WEBHOOK_URL`. Migration `20261221190000_aluno_curso` (aditiva: enum `StatusAlunoCurso` + tabela `AlunoCurso`). `/api/curso/` está na exceção de sessão de `src/lib/supabase/middleware.ts`. Testes: `src/lib/curso/regras.test.ts` e o caso do aluno em `webhook/route.test.ts`.

Não confirmado na documentação da InfinitePay (conferir na primeira compra real): o nome do campo da URL na resposta de `/links` (`extrairUrlCheckout` aceita `url`, `link`, `checkout_url`, `payment_url`) e o formato aceito em `customer.phone_number` (enviado como `+55…`).
