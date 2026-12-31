# Agenda para Consultórios — Especificação Técnica

> Documento vivo. Baseado no protótipo validado da Dra. Pâmela Rachid (HTML + Google Apps Script + Notion + Google Calendar). O protótipo é a **fonte da verdade das regras de negócio**: tudo aqui foi testado em produção real.

---

## 1. Visão do produto

SaaS multi-tenant de agendamento para clínicas de saúde (começando por fonoaudiologia). Cada clínica gerencia pacientes, pacotes de sessões, geração automática de agenda recorrente, e confirmação de sessões — com espelhamento opcional no Google Calendar.

O protótipo atende **uma** clínica (Pâmela). O SaaS atende **muitas**, isoladas entre si.

---

## 2. Por que reconstruir (lições do protótipo)

Cada dor do protótipo vira um requisito de arquitetura:

| Dor no protótipo | Causa | Requisito no SaaS |
|---|---|---|
| Sessões sumindo em operações | `query` do Notion parava em 100 registros | Banco SQL real, sem limite de paginação |
| Ações não executavam | Cache do WP Rocket servia resposta velha | Backend próprio, controle total de cache |
| Notion e Calendar discordando | Três sistemas guardando a mesma info | **Fonte única da verdade** (o banco) |
| Token exposto no código | Segredo em texto plano no Apps Script | Variáveis de ambiente / secrets |
| Editar no Calendar quebrava o painel | Sincronização só ia num sentido | Regra clara de origem; Calendar como espelho |
| Lentidão | API do Notion + proxy WordPress | Postgres indexado, uma stack só |

---

## 3. Stack proposta (tudo com plano gratuito para começar)

| Camada | Tecnologia | Hospedagem grátis |
|---|---|---|
| Frontend + Backend | Next.js (full-stack) **ou** NestJS + Next.js | Vercel |
| Banco de dados | PostgreSQL + Prisma (ORM) | Supabase ou Neon |
| Autenticação | NextAuth / Supabase Auth | incluído |
| Armazenamento (futuro) | Cloudflare R2 | free tier |
| Integração agenda | Google Calendar API | grátis |
| CI/CD | GitHub Actions | grátis |

**Observação honesta sobre custo:** os planos gratuitos aguentam a Pâmela e as primeiras clínicas. Ao escalar (dezenas de clínicas pagantes), surgem custos — mas nesse ponto há receita para cobri-los. "Grátis para começar" é real; "grátis para sempre" não.

**Nota de arquitetura:** o protótipo NestJS + Next.js + Postgres + Prisma que já foi iniciado é a base. Não se começa do zero.

---

## 4. Modelo de dados (tabelas)

Nomes de domínio em português (decisão do projeto); termos de framework em inglês.

### Clinica (tenant)
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| nome | text | |
| slug | text (único) | subdomínio/URL |
| criadoEm | timestamp | |

### Usuario
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | isolamento multi-tenant |
| nome | text | |
| email | text (único) | login |
| senhaHash | text | nunca em texto plano |
| papel | enum | PROFISSIONAL, OPERADOR, ADMIN |

*(A "Daiane" é um Usuario com papel OPERADOR; a "Pâmela" é PROFISSIONAL.)*

### Paciente
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | |
| nome | text | busca normalizada (sem acento/caixa) |
| telefone | text | |
| email | text | opcional |
| diaPreferido | enum | SEGUNDA..QUINTA (configurável por clínica) |
| horarioFixo | time | ex: 15:00 |
| tipoSessao | enum | ONLINE, PRESENCIAL, AVAL_ONLINE, AVAL_PRESENCIAL |
| statusGeral | enum | ATIVO, CANCELADO, FINALIZADO |
| criadoEm | timestamp | |

**Cores por tipo de sessão:** cada tipo tem uma cor (usada no calendário visual), configurável por clínica. Hoje no protótipo: verde, roxo, amarelo e uma quarta (valores exatos a definir). Guardar numa tabela/enum `TipoSessao { codigo, rotulo, cor }`.

**Auditoria de PII/over-fetch — 2026-07-18 (encerrada)**. Relatório completo em `Documentos Claude/auditoria-pii-pacientes-2026-07-18.md`. Corrigido: `GET /api/pacientes` enxugado para `{ id, nome, telefone, statusGeral }` — exigiu refactor de `painel/page.tsx` (`abrirModalEdicao`, `abrirPainelPaciente`, `abrirAnamnese`, `recarregarPacienteSelecionado`, `abrirNotificacaoPaciente`) para buscar `GET /api/pacientes/[id]` sob demanda em vez de reaproveitar o objeto da listagem, já que anamnese/CPF/RG eram lidos diretamente dele. `GET /api/importacao/preview` enxugado para `{ nome, cpf, status }` por linha. `GET /api/pacientes/[id]` com `select` explícito, `clinicaId` removido da resposta, `finalizadoEm` removido por não ser usado no front. Decisão de produto registrada separadamente: OPERADOR mantém acesso idêntico a PROFISSIONAL/ADMIN sobre dado clínico. Pendente, fora de escopo: achado 3 (rotas de escrita buscando `Paciente` inteiro só para checar `clinicaId`/nome em log) — over-fetch de banco que nunca vaza ao cliente, baixa prioridade.

**Conteúdo da anamnese importada — 2026-08-04**: o texto gravado em `Paciente.anamnese` na importação (`src/lib/importacao.ts`) agora começa com os 13 campos cadastrais da planilha (`Nome Completo`, `Data de Nascimento`, `Estado Civil`, `Nacionalidade`, `Seu Instagram`, `E-mail`, `Endereço Completo`, `CEP`, `Profissão`, `Telefone (WhatsApp)`, `Seu RG`, `Seu CPF`, `Quem indicou?`), na ordem em que aparecem na planilha — antes esses campos só viravam coluna própria do `Paciente`, nunca apareciam no texto que a profissional lê. Em seguida vêm as perguntas de saúde/anamnese propriamente ditas, também na ordem da planilha, e por fim o separador `--- OBSERVAÇÕES ---` (inalterado — continua sendo onde a clínica escreve manualmente depois). Metadados de submissão do forms.app (`Submitter`, `Submission Date`, `Submission ID`, `Idade`, e qualquer coluna futura que comece com "submission") nunca entram no texto. Escopo da mudança de 2026-08-04 foi só a montagem do texto — a gravação em `POST /api/importacao/executar` persistia só `nome`/`telefone`/`email`/`cpf`/`logradouro`/`cep`/`quemIndicou` como campo próprio do `Paciente`.

**Persistência dos campos cadastrais em coluna própria — 2026-08-06**: `rg`/`dataNascimento`/`estadoCivil`/`nacionalidade`/`profissao`/`instagram` passaram a ser gravados também nas colunas próprias do `Paciente` na importação (em adição ao texto da anamnese, que continua idêntico) — antes só existiam dentro do texto, nunca em coluna, o que fazia o modal de edição abrir esses campos vazios mesmo quando o dado existia (achado investigando o caso da Thaís Siqueira). Célula vazia/ausente na planilha grava `null`, nunca `""` (contrato de três estados, reaproveitado do `PATCH /api/pacientes/[id]`). `dataNascimento` é gravado sem parse (`Paciente.dataNascimento` é `String?`, formato brasileiro `DD/MM/AAAA` esperado mas não convertido — mesmo padrão do cadastro manual); fora desse formato, grava do mesmo jeito e avisa no log da importação. Sem backfill dos pacientes já importados antes desta correção. Detalhe técnico completo em `ARCHITECTURE.md` §9.

**Pasta do Drive na importação — 2026-12-23**: cada paciente novo criado pela importação da planilha ganha a pasta no Google Drive, com o nome completo, dentro da pasta-mãe da clínica, e o link fica salvo no cadastro (antes, só o cadastro manual fazia isso). Paciente que já existia não ganha pasta nem tem o link alterado. Se a pasta falhar, a importação continua e o resultado mostra "Paciente importado. A pasta do Drive ainda não foi criada: [nome]. O sistema vai tentar de novo sozinho, não crie a pasta na mão." O pedido entra na mesma fila automática do cadastro manual, com o mesmo limite de tentativas, e nunca há dois pedidos abertos para o mesmo paciente. Se alguém colar um link no cadastro antes da nova tentativa, o sistema não cria pasta e encerra o pedido. Se todas as tentativas falharem, a falha aparece no contador de Configurações → Integrações, com o botão "Tentar de novo". Só no caso raro de o pedido não conseguir entrar na fila a tela pede para criar a pasta à mão. Em importações grandes, as pastas que não couberem no tempo da tela (cerca de 40 segundos) são criadas em seguida pela fila automática, e a tela informa quantas. Pacientes importados antes desta data não recebem pasta retroativamente. A importação de alunos da Mentoria não mudou.

**Reprocessamento retroativo da anamnese — 2026-08-04, CONCLUÍDO**: a lógica de montagem do texto virou função exportada `montarAnamnese()` (refactor puro, sem mudança de comportamento — validado por comparação byte-a-byte contra a planilha real). `scripts/reprocessar-anamnese.ts` reaplica essa montagem retroativamente nos pacientes já importados antes da mudança acima, casando planilha↔paciente **somente por CPF**. Duas fases (`--fase=vazios|preenchidos`), sempre em dry-run por padrão (`--executar` obrigatório pra gravar, com backup automático antes de qualquer escrita). Nunca toca paciente sem CPF, CPF sem linha correspondente na planilha, ou CPF com mais de uma linha (repreenchimento — resolução manual). Na fase `preenchidos`, preserva byte a byte tudo a partir de `"--- OBSERVAÇÕES ---"` (com verificação em código antes de cada gravação); registro sem essa marca (formato antigo) não é tocado.

Execução real autorizada e concluída contra `pamela-rachid`: fase `vazios` gravou **4** pacientes, fase `preenchidos` (rodada em seguida, mesma sessão) gravou **8** — os 4 originalmente preenchidos mais os 4 que a fase `vazios` acabara de preencher (esses também bateram nos critérios de `preenchidos` na leitura fresca do banco, reprocessamento em cascata, verificado depois como um `UPDATE` sem efeito: texto idêntico antes/depois). Verificado byte a byte nos 8 que o bloco a partir de `--- OBSERVAÇÕES ---` não mudou — nenhuma observação clínica foi alterada ou perdida. Depois disso o script recebeu um ajuste (`semMudanca`) que torna essa sobreposição impossível numa reexecução: um registro só é elegível na fase `preenchidos` se houver de fato algo a mudar; dry-run pós-ajuste confirmou 0 elegíveis nas duas fases.

**Blindagem de PII em código, regra permanente**: toda saída de amostra/diff que um script de manutenção imprime deve passar por uma função `redigir()` definida em código (rótulos cadastrais conhecidos + regex de segurança pra CPF/telefone/e-mail em qualquer posição do texto) — nunca depender de instrução do operador pra lembrar de redigir. Motivado por um incidente real: uma execução anterior deste mesmo script imprimiu PII real sem redigir, por instrução pontual, não por bug de código. Detalhe técnico completo em `ARCHITECTURE.md` §9.

**Duplicidade na importação — 2026-08-04, decisão tomada**: diagnóstico (`scripts/_diagnostico-cpf-vazio.mjs`, read-only) mostrou que dos 61 pacientes da Pâmela, 49 estão sem CPF; comparando nome normalizado contra a planilha, **14 batem** por nome (candidatos reais a duplicata numa reimportação) e **35 não batem** (provavelmente cadastros anteriores ao forms.app, nunca tiveram CPF). A exposição real ao risco é só os 14, não os 49. **Decisão**: em vez de criar uma regra nova de complemento/anexação de anamnese (over-engineering pro tamanho real do problema), o caminho é **backfill de CPF** nesses 14 a partir do match por nome (com revisão manual antes de gravar) — depois disso, o dedupe por CPF que já existe passa a cobrir esses pacientes normalmente, sem precisar de lógica nova. Backfill em si ainda não executado, pendente de autorização.

### Pacote
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| pacienteId | uuid (FK) | |
| tipo | enum | AVULSA, MENSAL, BIMESTRAL, TRIMESTRAL, PERSONALIZADO |
| totalSessoes | int | Avulsa=1, Mensal=4, Bimestral=8, Trimestral=12, Personalizado=livre |
| dataInicial | date | dia e horário da 1ª sessão (= "slot 1" da semana) |
| status | enum | ATIVO, CANCELADO, FINALIZADO |
| frequenciaSemanal | int | 1 (padrão) ou 2 sessões por semana — 2026-11-16, ver §5.11 |
| diaSemana2 | enum DiaSemana, opcional | 2º dia da semana ("slot 2") — só com frequência 2 |
| horario2 | text HH:MM, opcional | horário do slot 2 — só com frequência 2 |
| validadeExtraDias | int, padrão 0 | dias somados à validade (férias coletivas, §11.13) — 2026-11-30 |

### Agendamento (Sessão)
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | próprio desde 2026-08-05 (antes só derivado via `paciente.clinicaId`); obrigatório |
| pacoteId | uuid (FK), opcional | vazio numa reunião avulsa de mentorado |
| pacienteId | uuid (FK), opcional | desnormalizado p/ consulta rápida; vazio numa reunião avulsa de mentorado |
| alunoId | uuid (FK), opcional | `MentoriaAluno` — reunião avulsa de mentorado (2026-08-05) |
| numeroSessao | int, opcional | 1..N — só sessão de paciente numera |
| totalPacote | int, opcional | só sessão de paciente |
| inicio | timestamp | fonte da verdade do horário |
| duracaoMin | int | default 45 |
| status | enum | AGENDADA, REAGENDADA, REALIZADA, NAO_REALIZADA, CANCELADA |
| googleEventId | text | vínculo com o Calendar |
| googleCalendarId | text | qual calendário |
| linkMeet | text | |

**Rótulo exibido/título do evento (2026-07-30):** não é um campo persistido — é calculado por `formatarTituloAgendamento()` (`src/lib/blocoAgenda.ts`), ponto único de formatação. Regra: se `tipoSessao.ehAtendimentoUnico === true` (tipo de atendimento único, configurável por clínica — ex.: "Avaliação online"/"Avaliação presencial") e o tipo tem `nome` resolvido, o rótulo é `{paciente} - {nome do tipo}`, sem numeração. Caso contrário (sessão normal, ou tipo de atendimento único sem nome resolvido), mantém `{paciente} (numeroSessao/totalPacote)`. Não existe enum fixo de "avaliação" no schema — o critério é o booleano `TipoSessao.ehAtendimentoUnico`, não o texto do nome.

**Reunião avulsa de mentorado (2026-08-05):** quando `alunoId` está preenchido (e `pacienteId`/`pacoteId` vazios), o rótulo é fixo — `formatarTituloMentorado()` → `"FonoElite (Pâmela & {nomeMentorado})"` — sem numeração. Criada via `POST /api/agendamentos/mentoria`, a partir do mesmo botão "Novo agendamento" da grade (`AgendaCalendario.tsx`) usado para criar sessão de paciente — o operador escolhe Paciente ou Mentorado no primeiro passo do modal. Mesma engine de sincronização com o Google (Meet sempre gerado); sem lembrete automático de WhatsApp para mentorado nesta entrega. **Calendário Google sempre o de mentoria (2026-08-06)**, nunca o calendário clínico — `CALENDAR_MENTORIA_ID` (`src/lib/google.ts`), valor fixo hoje (dívida datada: vira campo por-clínica quando houver 2ª clínica). Detalhe técnico completo em `ARCHITECTURE.md` §9.

### LogAuditoria
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | |
| usuarioId | uuid (FK) | quem fez |
| acao | text | Criação, Empurrar, Adiar, Editar, Status... |
| detalhe | text | |
| criadoEm | timestamp | |

---

## 5. Regras de negócio (validadas no protótipo)

### 5.1 Pacotes
- **Fixos:** Avulsa (1), Mensal (4), Bimestral (8), Trimestral (12).
- **Personalizado:** número livre de sessões.
- Ao cadastrar, o sistema gera N sessões **semanais** a partir da data e do horário informados para a 1ª sessão (1x por semana: uma por semana, mesmo dia e horário).
- **2x por semana (2026-11-16):** as sessões alternam entre o dia/horário da 1ª sessão e um 2º dia/horário, semana a semana. Regras completas em §5.11.

### 5.2 Status da sessão
`AGENDADA → REAGENDADA → REALIZADA / NAO_REALIZADA / CANCELADA`
- **STATUS_CONSUMIDOS** = REALIZADA, NAO_REALIZADA. Sessões consumidas nunca são movidas por operações em lote.

### 5.3 Empurrar (mover para frente)
- Move apenas sessões com **início ≥ agora** (passadas nunca se movem — regra por **data**, não por status).
- Parâmetro: **quantas semanas** (0 a 10).
  - Pré-visualização (2026-12-16, só exibição): no modal aberto pela Agenda, ao lado do "+" aparece o intervalo segunda a sexta da semana de destino (segunda da semana mostrada na agenda + semanas × 7), atualizado a cada clique: "semana atual · 21/12 a 25/12" com 0, "28/12 a 01/01" com 1 ou mais, e o ano no fim quando a semana de destino é de outro ano ("04/01 a 08/01/2027").
- Opcional: **mudar dia da semana e horário** (Sim/Não).
  - Sim → reposiciona no novo dia/horário e atualiza `diaPreferido`/`horarioFixo` do paciente.
  - Semanas=0 + Sim → só muda dia/horário, sem avançar semana.
  - Semanas=0 + Não → nada.
- **Validação tudo-ou-nada:** se qualquer sessão cairia antes de hoje, **bloqueia toda a operação** (nada é movido).
- **Cadência semanal (2026-11-16):** nenhuma sessão movida pode violar a frequência do atendimento (§5.11) — nem contra as sessões que ficam, nem entre as próprias sessões movidas. Paciente com atendimento 2x por semana **não pode** trocar dia/horário pelo Empurrar (só empurrar semanas).

### 5.4 Adiar (mover para trás)
- Seleciona-se uma **sessão de corte**; ela e **todas as seguintes** (por número) voltam 7 dias.
- Sessões anteriores ao corte não são tocadas.
- Duplicação de datas é aceitável (repõe-se depois).
- **Atualização 2026-11-16:** "Trazer" mexe só nas sessões do **mesmo atendimento** da sessão de corte (não mistura atendimentos de uma renovação) e passa a respeitar a cadência semanal (§5.11) para todas as sessões movidas.

### 5.5 Editar sessão pontual
- Novo dia + novo horário para **uma** sessão.
- **Trava:** o novo dia deve cair na **mesma semana** (segunda a domingo) da sessão original — evita duas sessões na mesma semana ou invasão de outra.
- **Atualização 2026-11-16:** a trava passou a ser a cadência semanal do §5.11 (1x: nenhuma outra sessão do paciente na semana; 2x: até duas, com intervalo mínimo).
- Horário dentro da agenda (08:00–19:30).
- Validação no backend (não confiar só no front).

### 5.6 Finalização automática + lembrete de renovação
- Quando todas as sessões de um pacote estão consumidas (nenhuma pendente), o paciente vira **FINALIZADO** automaticamente.
- Ao finalizar, o sistema **gera um lembrete no sino** (área de pendências do painel) para o operador **ofertar renovação** ao cliente. O lembrete some quando o operador o resolve (renovou ou dispensou).

### 5.7 Cancelamento / Reset
- Cancelar paciente: remove sessões futuras e marca CANCELADO.

### 5.8 Confirmação e link do Meet (mensagens copiar-colar)
- Botão **copiar** a mensagem pronta (assinada "Daiane") para o operador colar no WhatsApp. Sem abrir instância, sem link automático.
- **Mensagem de confirmação** (véspera): texto padrão parametrizável por clínica (nome do assistente, horário-limite).
  - **Formato da data (2026-11-05)**: o `{data}` sai em negrito do WhatsApp com o dia da semana por extenso, no calendário de São Paulo — ex.: "Passando para confirmar sua sessão no dia *06/11 (sexta-feira)* às 10:00hr." Vale só para essa mensagem de cópia manual; o texto do Meet e o lembrete automático pelo template da Meta continuam com "06/11". Detalhe técnico em `ARCHITECTURE.md` §6 (`formatarDataConfirmacao`).
- **Mensagem com link do Meet** (dia da sessão): botão que copia um texto **contendo o link do Meet** da sessão, para o operador enviar ao cliente. Desde 2026-07-21, o texto inclui o horário da sessão (`{hora}`), ex.: "Segue o link da sua sessão de hoje às 14:30h."
- **Linha de contador de sessão (2026-08-19)**: o texto do Meet inclui uma linha "Sessão {numero}/{total}" — exceto quando o tipo de atendimento é de **atendimento único** (`TipoSessao.ehAtendimentoUnico`, ex.: Avaliação), caso em que a linha vira só "Avaliação", sem número (avaliação é sempre única, não tem sentido mostrar "1/1"). A decisão nunca é pelo nome do tipo (texto livre, editável pela clínica) — só pela flag `ehAtendimentoUnico`. Detalhe técnico em `ARCHITECTURE.md` §10.7.
- **Lembrete 2h antes (2026-11-09)**: botão "Copiar lembrete 2h" (ícone de relógio no card da agenda; botão de texto no popup e no painel do paciente) que copia um lembrete curto com o horário (`{hora}`), o link do Meet (`{link}`) e um checklist (lugar silencioso, internet, fone, água). O texto é configurável por clínica em Configurações → Mensagens ("Lembrete 2h antes"). Fica desabilitado quando a sessão não tem link do Meet (presencial ou link ainda não gerado). **O envio automático desse lembrete pelo bot do WhatsApp é futuro**: vai usar o mesmo texto, mas depende de um cron externo (o plano atual da Vercel não roda cron de hora em hora) e de um template utility aprovado na Meta (texto livre só chega a quem escreveu nas últimas 24h). Detalhe técnico em `ARCHITECTURE.md` §10.7.
- *(Envio automático de mensagens — WhatsApp oficial/conversas — fica para a v2, ver seção 11.)*

### 5.9 Notificações (sino)
- Sessões em status REAGENDADA aparecem como pendências, sinalizando que precisam de ajuste.

### 5.10 Busca de paciente
- Insensível a maiúsculas/minúsculas **e acentos** (normalização NFD).

### 5.11 Frequência semanal e trava de cadência (2026-11-16)

**O que é.** Cada atendimento (pacote) tem uma frequência: **1x por semana** (padrão — tudo que existia antes ficou assim) ou **2x por semana**. A frequência **não muda o total de sessões**: um atendimento de 12 sessões 2x por semana dura 6 semanas.

**Semana** = segunda 00:00 a domingo 23:59, no horário de São Paulo.

**A trava (vale para criar, mover, empurrar, trazer e reativar sessão):**
1. Conta todas as sessões **não canceladas do paciente** naquela semana — de **todos** os atendimentos dele, não só do atendimento da sessão.
2. O limite é a frequência do atendimento da sessão que está sendo criada ou movida.
3. **1x por semana:** se já existe qualquer outra sessão do paciente na semana, bloqueia (igual a antes).
4. **2x por semana:** no máximo 2 sessões na semana; **nunca duas no mesmo dia**; e entre as duas precisa haver **pelo menos 2 dias de calendário** de diferença — terça e quinta pode, segunda e terça não pode. Não existe regra entre semanas diferentes: domingo e a segunda seguinte pode.
5. Sessão cancelada não conta. Reativar uma sessão cancelada faz ela voltar a contar, então a reativação também passa pela trava.

**Criar atendimento 2x por semana.**
- Informa-se o dia/horário da 1ª sessão (slot 1) e um 2º dia + 2º horário (slot 2).
- O 2º dia precisa estar **na mesma semana** do 1º e **pelo menos 2 dias depois** dele (ex.: 1ª na terça → 2º na quinta, sexta, sábado ou domingo). Se não, o sistema recusa.
- As sessões alternam: slot 1, slot 2, slot 1 da semana seguinte, slot 2… Total ímpar: a última semana fica só com a sessão do slot 1.
- Avulsa / atendimento único (ex.: avaliação) não aceita 2x.
- Ao criar qualquer atendimento (1x ou 2x), cada data gerada é conferida contra as sessões que o paciente já tem. Se alguma violar a trava, nada é criado e o sistema lista as datas em conflito.

**Mover sessões de um atendimento 2x.**
- **Editar / arrastar só esta sessão:** pode ir para qualquer data e horário do expediente, desde que respeite a trava.
- **"Esta e as futuras":** todas as sessões seguintes andam **o mesmo tanto** que a sessão arrastada (ex.: arrastou de terça para quarta → todas andam 1 dia), mantendo os dois dias da semana. No atendimento 1x continua como antes (todas realinhadas para o novo dia/horário, uma por semana).
- **Empurrar:** continua em **semanas** (cada semana empurrada leva as duas sessões da semana juntas). A opção "mudar dia da semana e horário" fica indisponível para paciente com atendimento 2x ativo — ela jogaria as duas sessões da semana no mesmo dia. Para trocar os dias, edite as sessões.
- **Trazer:** continua voltando 7 dias, só no atendimento da sessão escolhida, e mantém os dois dias.

**Exceção do administrador.**
- Quando a trava bloqueia, um usuário **ADMIN** vê a opção **"Forçar mesmo assim"** e precisa escrever um **motivo** (mínimo 10 caracteres). PROFISSIONAL e OPERADOR só veem a mensagem do bloqueio.
- A exceção vale **só para aquela operação** (não libera a semana para operações futuras).
- Toda exceção fica no log de auditoria (ação `EXCECAO_CADENCIA`) com o motivo, o paciente, as sessões e as datas. O registro do log e a mudança acontecem juntos: se o log não puder ser gravado, a mudança também não é feita.

**Concorrência.** Duas pessoas mexendo na agenda do mesmo paciente ao mesmo tempo não conseguem furar a trava: as operações do mesmo paciente são processadas uma de cada vez.

**Não mudou.** Reunião de mentorado continua como era (sem atendimento/pacote, trava de 1 por semana só ao mover). Lembretes e mensagens de WhatsApp não foram alterados.

---

## 6. Visão de calendário no painel (substitui o Google Calendar para a operação)

Decisão de arquitetura definida: a operadora (Daiane) trabalha **dentro do painel**, numa visão de calendário visual, e **não mais no Google Calendar**. Isso resolve de raiz o problema de sincronização — ela edita direto na fonte única (o banco).

- **Visão de calendário** (dia/semana) mostrando as sessões como blocos, coloridos por **tipo de sessão** (ver §4).
- **Arrastar** uma sessão move seu horário/dia — gravando direto no banco, respeitando as travas de negócio (agenda 08:00–19:30; regras de mesma semana quando aplicável). Desde 2026-07-24, o grid fica esmaecido e trancado (sem clique) do momento do drop até a mutação terminar de verdade — inclusive durante o tempo em que o modal "esta ou esta e as futuras" está aberto — pra evitar arrastar uma segunda sessão enquanto a primeira ainda está sendo salva.
- É **somente a agenda visual** — o link do Meet é tratado à parte (botão de copiar mensagem), não embutido no calendário.
- Quando o dia de hoje está entre os dias exibidos (visão semana ou dia), uma linha fina e esmaecida atravessa **todas as colunas visíveis** indicando o horário atual (atualizada a cada 60s), só como referência visual — sem label, sem interferir no drag-and-drop. Se a visão exibida não inclui hoje (ex.: semana seg-sex num sábado), a linha não aparece.
- O Google Calendar continua recebendo o **espelho** (escrita a partir do banco), para quem quiser ver no Google. Mas a **edição oficial** passa a ser no painel. O espelho vale para **qualquer tipo de sessão** (presencial ou online) quando a clínica está conectada — até 2026-07-21 havia um bug em que sessão presencial nunca era espelhada (só online gerava evento), corrigido nessa data. Cada `Agendamento` grava um `googleSyncStatus` (sincronizado/falhou/não aplicável) para dar visibilidade de quando o espelho realmente aconteceu. Desde 2026-07-23, mover sessões via "Trazer" (`/adiar`) e "Empurrar" também atualiza o evento no Google (ou cria, se a sessão nunca teve um) e grava esse status — antes, a sincronização já acontecia mas uma falha silenciosa podia deixar o evento com a data antiga sem nenhum registro do ocorrido.
- **Calendário por tipo de atendimento (2026-07-23)**: cada `TipoSessao` pode ter seu próprio calendário do Google (`googleCalendarId`) — antes disso, presencial e online sempre caíam no mesmo calendário único da clínica (`Clinica.googleCalendarId`, sempre `"primary"`, nunca configurável por nenhuma tela), mesmo depois do conserto de 2026-07-21 garantir que o evento fosse criado. Quando o tipo tem calendário configurado, ele é usado; senão cai no calendário único da clínica, como antes.
- **Alerta de conexão perdida + checagem noturna (2026-07-24)**: um incidente real de token do Google revogado/expirado (`invalid_grant`) motivou dois mecanismos novos, complementares ao que já existia. Primeiro, a saúde real da conexão (`Clinica.googleTokenValido`) passa a ser detectada de verdade — antes, `googleConectado` só refletia se alguém clicou em conectar/desconectar, nunca se o token realmente ainda funcionava. Quando cai, um **banner persistente** aparece no painel, visível em qualquer aba, não só um aviso que some em 4 segundos. Segundo, uma **checagem noturna automática** (uma vez por dia, de madrugada) compara o banco contra o Google de verdade e sinaliza (sem corrigir sozinha) sessões futuras cujo evento sumiu ou está com horário diferente do que o painel mostra — o mesmo tipo de problema que já apareceu manualmente nos casos do Jadir/Maura/Fábio, agora detectado sem precisar de auditoria manual.
- **Fila de sincronização com retry automático (2026-08-14)**: até então, se a chamada ao Google falhasse na hora (rede instável, quota, escopo insuficiente — qualquer coisa além de token revogado), a tentativa se perdia — sem repetir sozinha, sem sinal pra ninguém além de um log técnico. Agora, criar/mover/cancelar sessão e criar a pasta do paciente no Drive gravam o dado no banco normalmente e **enfileiram** a parte do Google numa fila própria; um processo automático (a cada 10 minutos) tenta de novo sozinho, com espera crescente entre tentativas (1min, 5min, 30min, 2h, 6h) até 5 vezes — se ainda assim não conseguir, o item fica marcado como falha permanente e a operadora vê um contador em Configurações → Integrações, com um botão "Tentar de novo". O banner de alerta no painel passa a acender também quando essa fila teve uma falha recente (não só quando o token cai de vez). Cancelar uma sessão passou a também cancelar, na mesma operação, qualquer tentativa de criação/atualização daquela mesma sessão que ainda estivesse esperando na fila — sem isso, uma sessão cancelada podia "ressuscitar" no Google minutos depois, porque uma tentativa antiga da fila ainda não tinha rodado. **Compartilhar pasta + enviar e-mail de boas-vindas continua imediato (não entra nessa fila)**: é uma ação que a operadora faz olhando a tela, decidindo o texto na hora — se falhar, ela vê e decide se tenta de novo ali mesmo; enfileirar isso arriscaria mandar o e-mail duas vezes sem ela saber. O acesso do sistema ao Google Drive continua restrito só às pastas que o próprio sistema cria (nunca o Drive inteiro da clínica) — a fila de retry não muda isso.
- **Aviso de reconexão em qualquer tela (2026-08-14)**: quando a conexão com o Google cai, um aviso passa a aparecer na hora, em qualquer página do sistema (não só quem entra em Configurações percebe). Quem administra a integração (ADMIN/PROFISSIONAL) vê um botão "Conectar agora" que reabre a autorização do Google numa janela separada, sem perder a tela em que estava — ao terminar, a janela fecha sozinha e o aviso some se resolveu. Quem não administra a integração (OPERADOR) não vê esse botão — em vez disso, um botão "Avisar responsável" manda uma mensagem de WhatsApp pra quem cuida da conta (mesmo número que já recebe avisos de "atendimento humano necessário" hoje). O aviso não trava a tela — dá pra fechar e continuar trabalhando — mas volta a aparecer na próxima página enquanto a conexão continuar caída. Continua valendo a regra de sempre: só quem administra pode reconectar, e reconectar vincula a conta Google de quem clicou — a clínica depende de uma conta específica (hoje, `contato@pamelarachid.com.br`) ficar conectada.

**Consequência boa:** como a edição volta a ter uma única porta (o painel → banco), não há mais necessidade de sincronização bidirecional. A checagem noturna de 2026-07-24 **não é** o job de sincronização bidirecional do protótipo antigo que este parágrafo descartava — ela só lê e reporta, nunca escreve data/hora de volta no banco a partir do Google; o banco continua sendo a única fonte da verdade.

*(O envio de mensagens e a integração de anamnese/forms externos ficam para a v2 — ver §11.)*

**Ajuste de layout — 2026-07-18**: o container do painel (`header`/`main` de `painel/page.tsx`) passou de `max-w-5xl` (1024px) para `max-w-[1600px]` e, após ajuste fino no mesmo dia (o valor de 1600px ficou largo demais, sem margem lateral visível em desktop), foi reduzido para `max-w-[1360px]` — valor final. O grid de dias da visão Semana (Flexbox, não CSS Grid) acompanhou o espaço extra: `minWidth` do container de colunas subiu de 880 para 1100, e a largura mínima de cada coluna (`DiaColuna`) subiu de 120px para 150px (esses dois valores não precisaram mudar no ajuste fino — o teste visual em 1360px mostrou colunas confortáveis, sem espremer). Abaixo de ~1100px de largura útil, a Agenda passa a rolar horizontalmente dentro do próprio card (`overflow-auto`, inalterado) em vez de comprimir as colunas.

---

## 7. Endpoints / casos de uso (mapa)

| Caso de uso | Método | Origem no protótipo |
|---|---|---|
| Cadastrar paciente + gerar sessões | POST /pacientes | `cadastrar` / `gerarSessoes` |
| Listar pacientes (busca) | GET /pacientes?q= | `clientes` |
| Sessões de um paciente | GET /pacientes/:id/sessoes | `sessoesCliente` |
| Agenda do dia | GET /agenda?data= | `agenda` |
| Empurrar sessões | POST /pacientes/:id/empurrar | `empurrarCliente` |
| Adiar sessões | POST /pacientes/:id/adiar | `adiantarCliente` |
| Editar sessão pontual | PATCH /sessoes/:id | `editarSessao` |
| Marcar status | PATCH /sessoes/:id/status | `marcarStatusSessao` |
| Cancelar paciente | POST /pacientes/:id/cancelar | `cancelarCliente` |

Todo endpoint é **isolado por clínica** (o tenant vem do usuário autenticado, nunca do parâmetro).

---

## 8. Segurança e LGPD

- Senhas em hash (bcrypt/argon2).
- Segredos em variáveis de ambiente, nunca no código.
- Isolamento multi-tenant validado em toda query (clinicaId do usuário logado).
- Dados de pacientes são sensíveis: consentimento, direito de exclusão, logs de acesso.
- Backup automático do Postgres (Supabase/Neon já oferecem).

---

## 9. Cronograma até o go-live

**Premissas honestas:** desenvolvedor iniciante em evolução, trabalhando em tempo parcial, com a stack já parcialmente iniciada. As estimativas são em **semanas de calendário** (não de trabalho contínuo) e assumem ~8–12h/semana. Ranges refletem a incerteza real.

| Fase | Entrega | Estimativa |
|---|---|---|
| **0 — Fundação** | Scaffold, banco conectado, Prisma schema, migrations, seed, auth multi-tenant básica | 1–2 semanas *(parte já feita)* |
| **1 — Núcleo** | CRUD paciente, pacotes, geração automática de sessões semanais | 2–3 semanas |
| **2 — Operações** | Empurrar (com semanas + mudança dia/hora + tudo-ou-nada), adiar, editar pontual, status, finalização automática | 3–4 semanas |
| **3 — Google Calendar** | Criação/atualização de eventos, múltiplos calendários, decisão de sincronização | 2–3 semanas |
| **4 — Painel (UI) + Calendário visual** | Porta do HTML para React/Next: busca, agenda do dia, sessões do paciente, modais, botão copiar mensagem (confirmação **e link do Meet**), sino com lembrete de renovação. **+ Visão de calendário arrastável** (dia/semana, cores por tipo) que substitui o Google Calendar para a operação | 5–7 semanas |
| **5 — Multi-tenant + LGPD** | Isolamento por clínica revisado, cadastro de clínica, papéis, auditoria | 2 semanas |
| **6 — Migração Pâmela + testes** | Importar dados reais, rodar em paralelo, validar contra o protótipo, corrigir | 2–3 semanas |
| **7 — Go-live Pâmela** | Pâmela usando o SaaS como cliente #1 em produção | marco |
| **8 — Beta outras clínicas** | Onboarding de 2–3 clínicas piloto, ajustes de produto | contínuo |

### Resumo temporal

- **MVP utilizável (Pâmela) : ~17 a 24 semanas** (≈ 4,5 a 6 meses em tempo parcial).
- O aumento em relação à estimativa inicial vem do **calendário visual arrastável** (Fase 4), que é o único item "pesado" que entrou no MVP — e vale a pena, porque elimina a sincronização.
- **Go-live real (Fase 7):** fim desse período, após rodar em paralelo com o sistema atual.
- **O sistema atual continua no ar** durante toda a construção — zero risco para a operação da Pâmela.

### Marcos de validação (não pular)

1. Fim da Fase 2 → as regras de negócio batem 1:1 com o protótipo (mesmo teste, mesmo resultado).
2. Fim da Fase 4 → um humano consegue operar o dia inteiro só pelo painel novo.
3. Fase 6 → duas semanas rodando em paralelo sem divergência antes de desligar o antigo.

---

## 10. Princípio que guia tudo

> Uma fonte da verdade (o banco). O painel é como se edita — inclusive o calendário visual. O Google Calendar espelha. Nunca três sistemas discordando.

Foi a ausência disso que gerou quase todas as dores do protótipo. O SaaS nasce com isso resolvido.

---

## 11. Roadmap pós-MVP (v2 e além)

Registrado para não se perder. Nada disso entra no MVP — mas o modelo de dados e a arquitetura já nascem preparados para receber.

| Recurso | O que é | Depende de |
|---|---|---|
| **Envio automático de mensagens** | Disparar confirmação/link do Meet sozinho (não copiar-colar) | WhatsApp API oficial (pago) ou e-mail; fluxo de conversação — **recepção já iniciada, ver §11.1** |
| **Integração forms.app** | Puxar cadastro do paciente do formulário externo | Webhook/API do forms.app (a validar; plano B: importação CSV) |
| **Formulário de anamnese próprio** | Substitui forms.app → Sheets → importação manual por um formulário do sistema, com validação na origem (ex.: dígito verificador de CPF) | **Fase 1 (modelo de dados + seed) EM CONSTRUÇÃO — ver §13** |
| **App/visão mobile dedicada** | Operação pelo celular | — |
| **White-label** | Cada clínica escolhe cores, logo, fundo, tema — o sistema veste a marca do cliente | Campos de tema na Clínica (já previstos abaixo) + camada de theming no front |
| **Relatórios e financeiro** | Faturamento por pacote, taxa de comparecimento, etc. | — |

**Sequência sugerida da v2:** (1) módulo de anamnese — maior valor percebido pela profissional; (2) formulário de cadastro próprio; (3) envio automático de mensagens; (4) integrações externas.

### 11.1 Atendimento WhatsApp — recepção (implementado)

Conta Meta Business "atendimentobanah" configurada, número de produção verificado, template utility `confirmacao_agenda` submetido. Implementado até aqui: só a **recepção** — webhook que recebe mensagens do WhatsApp Cloud API e grava no banco (`ConversaWhatsapp`/`MensagemWhatsapp`, ver `ARCHITECTURE.md` §10). Envio automático de mensagem e resposta por IA continuam como trabalho futuro, não fazem parte deste recorte.

- **Modelo de dados**: `ConversaWhatsapp` (uma por `clinicaId`+`telefone`, com `janelaAbertaAte` — a janela de 24h da Meta em que a clínica pode responder livremente sem template) e `MensagemWhatsapp` (uma por mensagem, `wamid` único garante idempotência em retry do webhook).
- **Fluxo**: `GET /api/whatsapp/webhook` responde à verificação da Meta; `POST /api/whatsapp/webhook` valida a assinatura HMAC do corpo antes de processar, grava mensagens de entrada (`messages`), só loga status de entrega (`statuses`), e sempre responde 200 rápido (erro interno é logado, nunca propagado pra Meta re-tentar).
- **Limite atual**: como o produto hoje atende só uma clínica de verdade, o webhook associa toda mensagem à primeira `Clinica` do banco — falta o mapeamento `phone_number_id` → `Clinica` para suportar múltiplas clínicas com WhatsApp conectado.

### 11.2 Atendimento WhatsApp — lembrete de confirmação (implementado)

Primeiro envio automático de saída: lembrete do template aprovado `confirmacao_agenda` (nome, data, hora, botões Confirmar/Cancelar/Reagendar), disparado ~48h antes da sessão para agendamentos ainda não confirmados (`Agendamento.confirmada = false`). Detalhe técnico completo em `ARCHITECTURE.md` §10.5.

- Roda 1x/dia (limite do plano Vercel atual) às 09:00 BRT, buscando sessões entre 24h e 72h de antecedência — cobre a marca de 48h mesmo só rodando uma vez ao dia.
- `Agendamento.lembreteWhatsappEnviadoEm` marca o envio, evitando duplicata.
- Responder aos botões do template (Confirmar/Cancelar/Reagendar) já chega no webhook de entrada, mas ainda **não confirma a sessão automaticamente** — fica para uma etapa futura ligar a resposta do botão à ação real no `Agendamento`.
- Telefone do paciente segue sem validação no cadastro; o envio normaliza em memória (assume Brasil quando faltam os 2 dígitos do DDI) e pula, sem travar o lote, quem estiver fora do formato esperado.

### 11.3 Atendimento WhatsApp — IA de confirmação/reagendamento + mensagem do dia (implementado)

Escopo: só paciente já confirmado/existente — funil de lead novo (venda) fica para depois. Detalhe técnico completo em `ARCHITECTURE.md` §10.6-10.7.

- **IA (Claude Haiku)** interpreta a resposta do paciente a um lembrete: confirma a sessão sozinha quando o paciente confirma; se o paciente pede para reagendar/cancelar, não decide sozinha — só sinaliza que precisa de atendimento humano (a Daiane/Pâmela reagenda manualmente pelo sistema, como já faz hoje); qualquer outra dúvida (endereço, horário etc.) a IA responde no tom da Daiane, sempre baseada em dados reais do agendamento, nunca inventados.
- **Mensagem automática do dia**: reaproveita o mesmo texto de copiar-colar do link do Meet que já existia (configurável por clínica), agora enviado automaticamente pra quem tem sessão no dia. Limitação real: só funciona pra quem tem conversa "aberta" no WhatsApp (mensagem recente) — sem um template aprovado específico pra isso, não dá pra alcançar quem não escreveu recentemente; ficou registrado como pendência.

**Refactor 2026-07-31 (sem mudança de comportamento)**: os pontos de envio (cron 48h, cron do dia, inbox, IA/handoff) passaram a chamar uma interface `WhatsAppProvider` via `getProvider()` (`src/lib/whatsapp/provider/`) em vez das funções concretas diretamente — preparação para permitir mais de uma implementação de canal no futuro (ver §11.4). Nesta fase `getProvider()` sempre retorna a implementação Cloud API; nenhum comportamento observável mudou. Detalhe técnico em `ARCHITECTURE.md` §10.11.

### 11.4 wa-bridge — canal não-oficial (serviço isolado)

**⚠️ Canal fora dos Termos de Uso do WhatsApp — destinado a número secundário e descartável,
nunca ao número principal da clínica nem ao mesmo número da Cloud API oficial do §11.1-11.3.**
Serviço à parte (`/wa-bridge`, fora do app Next.js, deploy próprio) que se conecta ao WhatsApp
como um cliente WhatsApp Web comum via [Baileys](https://github.com/WhiskeySockets/Baileys) —
biblioteca não-oficial, sem aprovação da Meta. Detalhe técnico completo em `ARCHITECTURE.md`
§12; instruções de operação (subir o serviço, ler o QR na primeira conexão, rotacionar sessão)
em `wa-bridge/README.md`.

- **Por quê**: canal alternativo/experimental para casos que a Cloud API oficial não cobre,
  aceitando conscientemente o risco de banimento do número secundário em troca de não depender
  de template aprovado pela Meta.
- **Fila de envio**: estritamente serial, delay aleatório de 25-60s entre mensagens, cap de 15
  envios/dia, só processa dentro do expediente (08:00-19:00, seg-sex, `America/Sao_Paulo`) —
  desenhado para reduzir o risco de o número ser sinalizado como spam.
- **Persistência da sessão**: tabela própria no Supabase (`wa_bridge_session`, SQL documentado
  no README — **não é uma migration do Prisma**, o schema do app não é tocado por esse serviço).
- **Reconexão**: automática, exceto quando a sessão é deslogada no aparelho — nesse caso o
  serviço para e avisa o app via webhook (`session.disconnected`) para reconexão manual.

**Modelagem multi-canal — PAUSADA (2026-08-04)**: existe um trabalho modelado (não implementado, não migrado) pra suportar múltiplos canais de WhatsApp por clínica — Cloud API oficial e `wa-bridge` selecionáveis por clínica, com uma tabela `CanalWhatsApp` nova. Isolado em branch (`feat/wa-bridge`, commit `5bae2cb`) e removido da `main` — a `main` não tem nenhum código nem coluna de banco dessa feature hoje. Detalhe técnico completo (conteúdo da modelagem, armadilha de nomenclatura pra quem retomar) em `ARCHITECTURE.md` §12.7.

**Atualização 2026-11-06**: a `main` ganhou uma tabela `CanalWhatsApp` própria e mais simples, a do §11.5. Ela não é a do branch `feat/wa-bridge`: as duas têm o mesmo nome e desenhos diferentes, e precisam ser conciliadas antes de retomar o branch.

### 11.5 Conectar número pela própria clínica — Embedded Signup, Coexistência (2026-11-06)

O ADMIN da clínica abre **`/painel/whatsapp/conectar`** e clica em "Conectar WhatsApp". Abre-se a janela oficial da Meta (Embedded Signup), onde ele escolhe a conta e o número do WhatsApp Business. No modo **Coexistência**, o número continua funcionando no aplicativo WhatsApp Business do celular. Ao terminar, a tela mostra o `phone_number_id` conectado. Se a pessoa cancelar ou a Meta devolver erro, a tela explica o que aconteceu e nada é gravado.

- **Quem pode**: só ADMIN (capacidade nova `conectarWhatsapp`). PROFISSIONAL e OPERADOR veem "sem permissão".
- **O que é gravado**: um registro novo em `CanalWhatsApp` para a clínica do usuário logado, com a conta (`waba_id`), o número (`phone_number_id`) e o token de acesso devolvido pela Meta (guardado no banco, nunca exibido nem logado). A rota que faz isso é `POST /api/whatsapp/conectar`.
- **O canal novo entra desligado**: inativo e **sem webhook**. O sistema não chama `/subscribed_apps` (não recebe mensagens desse número) nem `/register` (desnecessário em Coexistência). Nenhum envio automático usa esse número ainda. O webhook vai ser ligado quando o modo lead estiver pronto.
- **Nada muda no número atual da agenda**: lembretes, mensagem do dia, inbox e IA continuam no número de sempre (credenciais globais) e no webhook de sempre.
- Um mesmo número não pode ser conectado duas vezes: a segunda tentativa recebe "este número já está conectado".

Detalhe técnico em `ARCHITECTURE.md` §10.12.

### 11.6 Roteamento por número — modos AGENDA e LEAD (2026-11-06)

O webhook do WhatsApp agora olha **qual número recebeu a mensagem** antes de decidir o que fazer:

- **Número da agenda** (o de sempre, das credenciais globais): **modo AGENDA**, o atendimento que já existia (confirmação de sessão, IA, handoff para a Daiane).
- **Número conectado pela clínica** (§11.5) e **ativo**: **modo LEAD**, atendimento de leads da clínica dona do número.
- **Número desconhecido, ou conectado mas inativo**: a mensagem é ignorada (só fica um registro no log).

**Modo LEAD**: a mensagem é gravada no histórico e respondida pela IA do lead (§11.7).

**Números de teste**: enquanto a Meta não aprova o app, o modo LEAD pode ser testado no próprio número da agenda. Os telefones listados na variável `WHATSAPP_LEAD_TESTE_NUMEROS` (separados por vírgula, com DDI e sem "+", ex. `5511993944786`) são tratados em modo LEAD mesmo escrevendo para o número da agenda. Mensagem de número de teste **nunca** confirma sessão nem aciona a IA da agenda. Os demais remetentes seguem no modo AGENDA normalmente.

**Envio**: as funções de envio aceitam escolher o número de saída (o da agenda ou o de um canal conectado). Nada que já existe mudou de número.

**Histórico separado**: cada conversa guarda o modo (AGENDA ou LEAD) e o número por onde entrou. O mesmo telefone falando com a agenda e com o modo LEAD fica em duas conversas diferentes. Lembretes, mensagem do dia e "Nova conversa" do inbox usam sempre a conversa AGENDA do número da agenda. As conversas que já existiam viraram AGENDA.

**Pendências**: ~~o inbox mostra as conversas LEAD junto com as da agenda, sem distinção, e responder uma conversa LEAD pelo inbox ainda sai pelo número da agenda~~ (resolvido em 2026-11-24, §11.8).

Detalhe técnico em `ARCHITECTURE.md` §10.13.

### 11.7 IA do modo LEAD (2026-11-06)

No modo LEAD, a Daiane virtual (assistente virtual da Dra. Pâmela) conversa com o lead pelo WhatsApp seguindo o roteiro do arquivo **`src/lib/whatsapp/prompts/lead-consultorio.md`**: apresentação, queixa, autoridade, mídia kit, como funciona a avaliação, valores, formas de pagamento, modalidade (online/presencial) e período (manhã/tarde). Para mudar o roteiro, os valores ou as promoções, basta editar esse arquivo e fazer deploy, sem mexer no código.

- **O que a IA pode fazer em cada resposta**: até 5 mensagens curtas, cada uma com até 3 botões de resposta rápida (até 20 caracteres); enviar o mídia kit (PDF `public/midia-kit-pamela-rachid.pdf`, que chega como "Midia Kit - Dra. Pamela Rachid.pdf"), no ponto da conversa que a IA escolher (logo depois da frase de apresentação do material e antes do convite para a avaliação); passar para a equipe humana com um resumo; encerrar a conversa. As mensagens chegam em ordem e saem pelo mesmo número em que o lead escreveu.
- **Ritmo de pessoa digitando**: assim que o lead escreve, a mensagem dele aparece como lida e o WhatsApp mostra "digitando...". Antes de cada mensagem da resposta o "digitando..." aparece de novo, por um tempo proporcional ao tamanho do texto (de 2 a 7 segundos; 3 segundos antes do PDF). O ritmo da conversa (o que vai junto numa resposta só, sempre terminando numa pergunta) está na seção "Ritmo da conversa" do arquivo de instruções.
- **O que a IA sabe a cada mensagem**: data e hora de São Paulo, nome do contato no WhatsApp, as últimas 30 mensagens da conversa, a palavra do CTA do Instagram (ainda vazia, virá da planilha) e como a conversa começou (por enquanto, sempre "a pessoa escreveu").
- **Passagem para a equipe**: a conversa fica "Aguardando humano" no inbox, a IA para de responder nela e o número de `WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO` recebe um aviso com nome, telefone e resumo do lead.
- **Encerramento**: quando o lead não quer seguir, a IA se despede e a conversa fica "Fechada"; a IA não responde mais nela.
- **Proteções**: `WHATSAPP_IA_LEAD_ATIVA` precisa ser `true` (desligada se ausente), e `WHATSAPP_IA_ATIVA=false` também desliga. Se o lead mandar várias mensagens seguidas, a IA espera cerca de 4 segundos e responde tudo de uma vez. No máximo 40 respostas da IA por conversa; depois disso a conversa passa para a equipe com o resumo "limite de mensagens da IA". Resposta da IA fora do formato não é enviada. Erros da IA ou da Meta ficam só no log.
- **Variáveis novas**: `WHATSAPP_IA_LEAD_ATIVA` e `APP_URL` (endereço público do sistema, usado no link do mídia kit; se ausente, `https://agenda.banahdigital.com.br`).

Detalhe técnico em `ARCHITECTURE.md` §10.14.

### 11.8 Número do consultório em Coexistência — ativação com travas (2026-11-24)

O número do consultório foi conectado pelo Embedded Signup (§11.5) e continua funcionando no app WhatsApp Business do celular. Este bloco prepara o modo LEAD nesse número com travas para a IA não atrapalhar o atendimento humano. **Nada liga sozinho**: o webhook do número e o canal são ligados à mão, por dois scripts (`scripts/assinar-webhook-canal.mjs` e `scripts/ativar-canal.mjs`).

- **Mensagens enviadas pelo celular**: o que a equipe manda pelo app do celular aparece no histórico da conversa no inbox, como mensagem da clínica (não da IA). Se a IA estava atendendo essa conversa, ela para e a conversa fica "Aguardando humano", sem aviso para ninguém. Outros avisos da Meta exclusivos da Coexistência (sincronização de contatos, histórico antigo) são ignorados.
- **Quando a IA não responde no número do consultório** (a mensagem é sempre gravada; ninguém é avisado):
  - quem escreve é paciente cadastrado da clínica (mesmo critério de telefone do modo agenda), exceto os números de teste de `WHATSAPP_LEAD_TESTE_NUMEROS`, que podem ser pacientes e mesmo assim recebem resposta da IA;
  - alguém da equipe mandou mensagem nessa conversa (pelo celular ou pelo inbox) nas últimas 24 horas;
  - modo "somente teste" ligado (`WHATSAPP_LEAD_CANAL_SOMENTE_TESTE`, ligado se ausente): a IA só responde aos números de `WHATSAPP_LEAD_TESTE_NUMEROS`;
  - o número recebeu o aviso de 30 minutos antes da sessão (§11.9) nas últimas 24 horas — vale também para os números de teste.
- **Inbox**: responder uma conversa do número do consultório sai pelo próprio número do consultório. Cada conversa tem um selo: "Agenda", "Consultório", "Consultório (avisos)" (§11.9) ou "Lead (teste)".

Detalhe técnico em `ARCHITECTURE.md` §10.15.

### 11.9 Aviso de 30 minutos antes da sessão, pelo número do consultório (2026-11-26)

Cerca de 30 minutos antes de cada sessão, o paciente recebe pelo **número do consultório** (nunca pelo número da agenda) um lembrete com o horário: na sessão online, um checklist (lugar silencioso, internet, fone, água, estar a postos 5 minutos antes); na presencial, o endereço e o pedido de chegar 15 minutos antes por causa do estacionamento e da portaria.

- **Quem recebe**: sessões que começam entre 20 e 35 minutos a partir da verificação (fuso de São Paulo), **confirmadas**, com status "Agendada" (canceladas e reagendadas ficam de fora), não arquivadas, de paciente com telefone válido. Reuniões de mentoria não recebem.
- **Online ou presencial**: pelo tipo de atendimento da sessão (o campo "online" do tipo, configurado em Configurações → Atendimento); se a sessão não tiver tipo, vale o tipo do paciente. Sem tipo nenhum, o aviso não sai.
- **Um aviso por sessão**: o envio fica registrado na própria sessão e nunca se repete. Se a Meta recusar o envio, a sessão não fica marcada (e não haverá nova tentativa depois que ela sair da janela de 20–35 minutos). Como a verificação roda a cada 10 minutos, o aviso chega entre 20 e 35 minutos antes da sessão.
- **Grátis quando possível**: se o paciente escreveu para o número do consultório nas últimas 24 horas, o aviso vai como mensagem comum (sem custo), com o mesmo texto do modelo — no presencial, com o link do endereço no fim. Senão, vai pelo modelo aprovado na Meta (`lembrete_sessao_online` ou `lembrete_sessao_presencial`, este com botão de endereço).
- **Histórico**: o aviso enviado aparece no inbox numa conversa com o selo "Consultório (avisos)". Se o paciente responder, a resposta aparece na conversa "Consultório" daquele número e a IA de leads não responde (paciente cadastrado, ou aviso recebido nas últimas 24 horas).
- **Frequência**: verificação a cada 10 minutos, pelo mesmo agendador do GitHub que já roda a fila de sincronização com o Google.
- **Travas**: `WHATSAPP_LEMBRETE_30MIN_ATIVO` (desligado se ausente) e `WHATSAPP_LEMBRETE_30MIN_SOMENTE_TESTE` (ligado se ausente: só os números de `WHATSAPP_LEAD_TESTE_NUMEROS` recebem).

Detalhe técnico em `ARCHITECTURE.md` §10.16.

### 11.10 Primeira mensagem para leads da planilha do ManyChat (2026-11-26)

A cada 2 horas, o sistema lê a planilha de leads do ManyChat e manda a primeira mensagem (modelo aprovado `primeiro_contato_lead`) pelo **número do consultório** a quem ainda não foi contatado, anotando o resultado na coluna "Contato Realizado".

- **Quem recebe**: linhas com "Contato Realizado" vazio. As demais são ignoradas.
- **Telefone**: sem código de país e com 10 ou 11 dígitos, vale como número brasileiro e precisa ser celular; com código de país (55 ou outro), precisa ser celular válido daquele país. Fora disso, a linha recebe **"NÚMERO INVÁLIDO"** e nada é enviado.
- **Duplicados**: cada telefone recebe a mensagem no máximo uma vez. Se o número se repete em outra linha pendente ou já foi contatado antes, a linha repetida recebe **"DUPLICADO"**.
- **Personalização**: o primeiro nome (com inicial maiúscula) ou, sem nome, "@" + usuário do Instagram; e a palavra do CTA comentada, ou "voz e comunicação" se não houver.
- **Resultado na planilha**: **"ok"** quando a Meta aceita o envio. Se depois a Meta avisar que o número não tem WhatsApp, a linha passa a **"SEM WHATSAPP"**; outras falhas de entrega, **"FALHA NO ENVIO"**.
- **Limite**: no máximo 50 envios por rodada; o restante fica para as próximas.
- **Quando o lead responde**: a IA de leads atende normalmente, já sabendo o nome usado, a palavra do CTA e que a conversa começou pelo modelo da planilha (pula a saudação e a apresentação). Isso vale mesmo com o número do consultório em "somente teste" para a IA; continuam valendo as regras de paciente cadastrado e de atendimento humano nas últimas 24 horas.
- **Acesso à planilha**: por uma conta de serviço do Google com acesso só a esta planilha — a conexão Google da clínica não muda e ninguém precisa reconectar.
- **Travas**: `WHATSAPP_LEADS_PLANILHA_ATIVO` (desligado se ausente) e `WHATSAPP_LEADS_PLANILHA_SOMENTE_TESTE` (ligado se ausente: só os números de `WHATSAPP_LEAD_TESTE_NUMEROS` recebem, e as outras linhas pendentes ficam intocadas).

Detalhe técnico em `ARCHITECTURE.md` §10.17.

### 11.11 Confirmação do dia pelo número do consultório (2026-11-27)

Na agenda, o botão **"Confirmação do dia"** abre uma janela em que a equipe escolhe a data (calendário de São Paulo; abre em amanhã). Antes de enviar, aparece a prévia: quem vai receber (nome, horário, telefone) e quem fica de fora, com o motivo (já confirmada, sem telefone, cancelada, arquivada, já recebeu confirmação, status diferente de "Agendada", reunião de mentoria). Ao clicar "Enviar", cada paciente recebe pelo **número do consultório** o modelo aprovado `confirmacao_sessao_dia`, com botões SIM / NÃO, e a tela mostra quantas foram enviadas e as falhas com o motivo. Cada sessão recebe a confirmação uma vez só. Desde 2026-12-21 o modelo diz: "⚠️ Importante: se não houver confirmação até hoje, às 17h, o horário será liberado para outro paciente." (o horário vem das configurações da clínica). **Versão nova `confirmacao_sessao_dia_v2`** (cadastrada na Meta em 2026-12-21, ligada só com `WHATSAPP_CONFIRMACAO_DIA_V2_ATIVO=true`; desligada = modelo atual): o prazo é calculado na hora do envio — enviado de manhã, "hoje, às 17h"; à tarde, "amanhã (dd/mm), às 17h"; se a sessão for antes disso, 2 horas antes dela — e a frase fica "⚠️ Importante: se não houver confirmação até {prazo}, o horário será liberado para outro paciente.", seguida de "👇 Toque em uma das opções abaixo para responder." e dos botões "SIM, confirmo" / "NÃO, preciso remarcar".

- **SIM**: a sessão fica confirmada na agenda (e o ✅ aparece no Google) e o paciente recebe, nesta ordem: a confirmação com data e hora, a Política de Atendimento e o aviso de validade do pacote. Clicar SIM de novo não reenvia nada.
- **NÃO**: a sessão não é confirmada. A Daiane responde "Sem problemas, {nome}! 😊 Quais dias e períodos (manhã ou tarde) ficam melhores para você? …". Quando a pessoa responde, ela manda "Perfeito! Vamos analisar a agenda da Dra. Pâmela e já te passamos um novo horário 😊" e a conversa passa para a equipe, com aviso no WhatsApp de notificação (nome, sessão original e a preferência informada). Se a resposta não trouxer preferência, a Daiane não responde e a equipe recebe o aviso do mesmo jeito.
- **Resposta digitada**: "sim", "confirmo", "pode ser", 👍 valem como SIM; "não", "não posso", "remarcar" valem como NÃO. Desde 2026-11-30, o que não estiver nessa lista é lido pela IA (Claude Haiku): se ela entender com segurança que a pessoa confirmou ("Olá bom dia, tudo bem? Pode ser sim dia 2 às 16:15", "confirmadíssimo, obrigada!"), segue o mesmo caminho do botão SIM; se entender que a pessoa não pode ou quer trocar ("não vou conseguir, posso trocar pra quinta?"), segue o caminho do NÃO. Perguntas, confirmação com outra data ou outro horário ("sim, mas pode ser às 17h?"), resposta incerta ou IA fora do ar vão para a equipe, sem resposta automática. O sistema espera a pessoa terminar de mandar as mensagens antes de ler, e uma conferência fixa barra confirmação que cite data ou horário diferente da sessão.
- **Link do Meet automático (2026-11-30)**: quando uma sessão online com link do Meet é confirmada por esse fluxo (botão ou digitado), o link sai pelo número do consultório, na mesma conversa, com o texto de "Mensagem do link do Meet" das configurações. Horário: às 8h do dia da sessão, se a conversa ainda aceitar mensagem livre nesse horário; senão, 1 hora antes de a conversa deixar de aceitar; se nenhum desses couber antes da sessão, logo depois das mensagens do SIM. Antes de mandar, o sistema confere se a sessão continua agendada, confirmada e no mesmo horário; se a conversa já não aceitar mensagem livre, não manda e avisa a equipe ("link do Meet não enviado: janela fechada"). Sessão presencial ou ainda sem link não recebe nada por aqui. Quem recebe o link por esse caminho não recebe de novo o link das 9h pelo número da agenda. Trava: `WHATSAPP_LINK_MEET_AUTO_ATIVO` (desligada se ausente: tudo como antes).
- **Sessão que mudou de data/horário perde a confirmação**: ao mover, editar, empurrar ou trazer uma sessão, ela volta a "não confirmada" (o ✅ sai do Google) e pode receber de novo a confirmação do dia, o aviso de 30 minutos, o link do Meet automático e o aviso "sessão começando" no horário novo. Mudar só a duração, o tipo ou o status não mexe na confirmação. Se o paciente responder a uma confirmação antiga depois da mudança, nada é confirmado: a equipe é avisada e o paciente não recebe resposta automática.
- **Cancelamento automático**: não existe. O modelo avisa que o horário será cancelado sem confirmação até o horário limite, mas quem não responde a equipe cancela na mão.
- **Lembrete automático de 48h** (modelo `confirmacao_agenda`, número da agenda): desligado por padrão (`WHATSAPP_LEMBRETE_48H_ATIVO`). O link do Meet do dia das 9h (número da agenda) continua, exceto para quem já recebeu ou vai receber o link automático acima.
- **Confirmação de uma sessão só, pelo cartão (2026-12-01)**: o 1º botão do cartão da sessão na agenda abre a pergunta "Enviar confirmação pelo WhatsApp do consultório para {nome} — {dia da semana} {dd/mm} às {hh:mm}?". "Enviar" manda, pelo número do consultório, "Oiê, {primeiro nome}! 🌸 Para deixarmos tudo certinho, podemos confirmar a sua sessão com a Dra. Pâmela Rachid no dia *{data}*, às *{hora}*? 🗓" com os botões "SIM, confirmo" e "Preciso remarcar". A resposta (botão ou digitada) segue exatamente o fluxo acima: SIM confirma e manda as mensagens e o link do Meet; NÃO pede os dias e períodos, mas, se alguém da equipe falou com o paciente nas últimas 24h, só avisa a equipe. Só funciona com a conversa aberta (o paciente escreveu nas últimas 24h); senão aparece "A janela de 24h com este paciente está fechada. Use a Confirmação do dia (modelo da Meta) ou peça para ele mandar uma mensagem." Vale a mesma regra de quem pode receber da confirmação do dia, e sessão que já começou não recebe. Se a confirmação já foi enviada (pelo cartão ou pelo lote) e o paciente não respondeu, o cartão mostra um ponto no botão e a janela mostra "Confirmação enviada em {data hora}, aguardando resposta", com "Reenviar" (a resposta à mensagem anterior deixa de valer). Sessão já confirmada mostra "Já confirmada". "Copiar texto (modo antigo)" continua copiando o texto de confirmação como antes. O resultado aparece no aviso da agenda ("Confirmação enviada para {nome}" ou o erro).
- **Trava**: `WHATSAPP_CONFIRMACAO_DIA_ATIVA` (desligada se ausente: a prévia funciona, o envio não, nem o do cartão). As respostas a modelos já enviados continuam sendo tratadas.

Detalhe técnico em `ARCHITECTURE.md` §10.18 e §3 (regra do início).

### 11.12 Funil — kanban de leads e pacientes (2026-11-29)

Aba **Funil** no painel, ao lado de Agenda e WhatsApp: duas faixas de 4 colunas, com contador por coluna e busca por nome. As colunas são calculadas a partir dos dados a cada abertura (e quando a janela volta a ficar visível); a equipe pode arrastar um cartão para outra coluna da mesma faixa.

**Leads**: quem falou com o número do consultório e ainda não virou paciente (paciente = tem pacote de tratamento; a avaliação não conta), mais quem tem avaliação marcada direto na agenda sem conversa ("Cadastrado na agenda").
- **1º contato**: ainda não passou para a equipe.
- **Aguardando equipe**: a Daiane passou para a equipe ou alguém da equipe respondeu.
- **Avaliação agendada**: o telefone é de um paciente com avaliação futura marcada.
- **Perdido**: arrastado à mão, conversa encerrada pela IA (inclui AGORA NÃO) ou sem nenhuma mensagem há mais de 30 dias ("sem resposta há 30 dias").

Cartão: nome, origem (Planilha · CTA / Escreveu no WhatsApp / Cadastrado na agenda), data da última mensagem. Clique abre a conversa na inbox (ou a ficha, no "Cadastrado na agenda").

**Pacientes**: quem tem pacote de tratamento (mentoria fica de fora).
- **Pacote ativo**: tem sessões a realizar dentro da validade.
- **Renovação**: 2 ou menos sessões restantes ou validade terminando em até 7 dias.
- **Em espera**: só à mão.
- **Encerrado**: pacote finalizado/cancelado ou validade vencida, sem pacote ativo novo.

Validade contada da data da primeira sessão do pacote: mensal 30 dias, bimestral 60, trimestral 90, mais os dias somados pelas férias coletivas (§11.13); avulsa e personalizado só pelo número de sessões. Cartão: nome, "Trimestral · 5/12", próxima sessão (ou a última). Clique abre a ficha.

**Arrastar**: grava uma etapa manual, que vale mais que o cálculo até acontecer algo novo: no lead, uma mensagem nova da pessoa ou um agendamento novo; no paciente, um pacote novo ou um agendamento novo. Aí o cálculo volta a valer. Mover sessão de horário, mudar status ou mandar mensagem não conta. Em Perdido e Em espera aparece um campo de motivo (pode ficar vazio). Soltar na coluna que o cálculo já daria desfaz a etapa manual. O cartão movido à mão mostra o selo "manual".

Permissão: leads com a mesma da inbox do WhatsApp; pacientes para quem opera a agenda. Detalhe técnico em `ARCHITECTURE.md` §16.

### 11.13 Férias coletivas (2026-11-30)

Botão **Férias coletivas** na barra da agenda, ao lado de "Confirmação do dia". Só o administrador vê e usa.

**O que faz**: empurra **todas** as sessões agendadas da clínica, a partir de uma data, em N semanas. Cada sessão mantém o dia da semana e o horário.
- Exemplo: a clínica para depois de 17/12/2026 e volta em 11/01/2027. A partir de 18/12/2026, empurrar 3 semanas: a sessão de seg 21/12 14:00 vai para seg 11/01 14:00.

**Campos**:
- "A partir de" (hoje ou depois).
- "Empurrar quantas semanas" (1 a 12).
- "Incluir sessões de mentoria" (desligado por padrão; só aparece na clínica com mentoria).

**Ver prévia** (nada é gravado):
- Totais de sessões, pacientes e pacotes.
- Quantas sessões confirmadas perdem o ✅.
- A lista por paciente ("21/12 seg 14:00 → 11/01 seg 14:00").
- Avisos que não impedem aplicar:
  - **mesmo horário** de outra sessão depois de mover;
  - **dia sem atendimento**, que é só sábado, domingo e feriado nacional (sexta e 18h são atendimento normal e não geram aviso);
  - **cadência** do pacote.

**Aplicar**: tem confirmação em dois cliques. Move só sessões agendadas ou reagendadas, não arquivadas (realizadas e canceladas ficam). Tudo de uma vez: se algo falhar, nada é movido. Se a agenda mudou depois da prévia, o sistema pede para ver a prévia de novo.

Cada sessão movida:
- mantém o status;
- perde a confirmação, como qualquer sessão que muda de horário (§5.8);
- tem o Google Agenda atualizado em segundo plano, com o mesmo evento e o mesmo link do Meet.

Os pacotes das sessões movidas ganham N × 7 dias de validade no Funil (§11.12); a data inicial do pacote não muda. Fica registrado no log de auditoria.

**Desfazer**: só o último lote aplicado, uma vez. Cada sessão do lote tem um destino:
- **Bloqueia, com a lista**: sessão do lote que foi movida à mão depois, ou sessão cuja data original já passou.
- **Fica onde está**: sessão que foi realizada, cancelada ou arquivada.
- **Volta à data original**: as demais (perdem a confirmação de novo).

Os pacotes perdem os dias de validade que tinham ganhado.

Detalhe técnico em `ARCHITECTURE.md` §17.

### 11.14 Enviar links do dia em lote (2026-12-04)

Botão **"Enviar links do dia"** na barra da agenda, ao lado de "Confirmação do dia" (mesma permissão). A equipe escolhe a data (abre em hoje) e vê a prévia: quem vai receber, e por qual caminho (texto livre ou modelo da Meta), e quem fica de fora com o motivo. "Enviar" manda e mostra o resumo: enviados, falhas com o motivo e pulados com o motivo.

- **Quem recebe**: sessões do dia, agendadas, confirmadas, não arquivadas, **online** (mesma regra do aviso de 30 minutos), com link do Meet, com paciente e telefone válido, que ainda não começaram e que ainda não receberam o link.
- **Quem fica de fora (com motivo)**: já recebeu o link (inclusive pelo envio automático das 8h), presencial, sem link, não confirmada, cancelada, arquivada, já começou, sem telefone, reunião de mentoria.
- **Como sai** (número do consultório): se o paciente escreveu nas últimas 24h, vai o mesmo texto de "Mensagem do link do Meet" das configurações (igual ao envio automático). Se não, vai o modelo da Meta `link_sessao_dia`: "Olá, {primeiro nome}!!! 💜 Esse será o link para a sua sessão no dia *dd/mm*, às *HH:mm*. 🔗 Na hora da sessão, é só tocar no botão abaixo para entrar. Sessão {n/total} …", com o botão que abre o Meet. Em avaliação, a linha fica "Sessão de avaliação"; sem número de pacote, "Sessão confirmada".
- **Enquanto a Meta não aprova o modelo** (`WHATSAPP_LINK_MEET_MODELO_ATIVO` desligada, padrão): quem está sem conversa aberta aparece como "pulado: janela fechada (modelo aguardando aprovação)". Link que não é `https://meet.google.com/...` com a conversa fechada também é pulado (o botão do modelo só abre o Meet).
- **Uma vez só**: cada sessão recebe o link uma vez, mesmo com dois cliques. Quem recebeu por aqui não recebe de novo às 8h (consultório) nem às 9h (número da agenda). Se a Meta recusar, a sessão aparece em falhas e continua podendo receber depois. A mensagem fica no histórico da conversa do consultório.

Detalhe técnico em `ARCHITECTURE.md` §10.19.

### 11.15 Aviso "sessão começando", 2 minutos antes da sessão online (2026-12-10)

Cerca de 2 minutos antes de cada sessão **online confirmada**, o paciente recebe pelo **número do consultório** uma mensagem curta com o botão para entrar na sala: "Olá, {primeiro nome}! Sua sessão já vai começar. Clique abaixo e aguarde a liberação para entrar na sala." + botão **"Entrar na sessão"**, que abre o Google Meet da sessão.

- **Quem recebe**: sessões online, confirmadas (✅), com status "Agendada" (canceladas e reagendadas ficam de fora), não arquivadas, de paciente com telefone válido. Reuniões de mentoria e sessões presenciais não recebem.
- **Sempre pelo modelo da Meta** `sessao_comecando` (Utilidade), mesmo que o paciente tenha escrito nas últimas 24 horas: só o modelo garante o botão.
- **Sem link ou link que não é `https://meet.google.com/...`**: o aviso não sai, e o caso fica registrado no log de auditoria (uma vez por sessão).
- **Uma vez por sessão**: o envio fica marcado na sessão. Se a sessão mudar de data/horário, a marca sai junto com a confirmação (e ela só volta a receber se for confirmada de novo). Se a Meta recusar, a próxima verificação tenta de novo enquanto a sessão ainda estiver a 1–3 minutos de começar.
- **Frequência**: verificação a cada 1 minuto pelo cron-job.org, pegando sessões que começam entre 1 e 3 minutos depois.
- **Histórico**: a mensagem aparece na conversa "Consultório" do paciente no inbox. É envio automático: não conta como "equipe escreveu" e não impede a IA de responder.
- **Trava**: `WHATSAPP_SESSAO_COMECANDO_ATIVO` (desligada se ausente) — só ligar depois que a Meta aprovar o modelo.
- **Versão nova `sessao_comecando_v2`** (aprovada em 2026-12-21; `WHATSAPP_SESSAO_COMECANDO_V2_ATIVO=true`): sem cabeçalho e sem nome da profissional: "Olá, {primeiro nome}! ✨ Sua sessão já vai começar. / 👇 Toque agora no botão abaixo para entrar e aguarde: a Dra. vai liberar sua entrada em instantes. / Até já! 💜" + botão **"Entrar na sessão"**.

Detalhe técnico em `ARCHITECTURE.md` §10.25.

### 11.16 Comando "avise a paciente que estou na sala" e perguntas da equipe, pelo WhatsApp do consultório (2026-12-10; Juba e perguntas em 2026-12-14)

As fonoaudiólogas (Pâmela e, desde 2026-12-14, Juba/Dra. Juliana) escrevem para o número do consultório pedindo para chamar a paciente ("estou na sala", "a Ana não entrou", "chama ela"). O sistema escolhe a sessão da vez e manda à paciente "Olá, {primeiro nome}! A Dra. já está na sala te esperando 😊" (com o link do Meet, se online), e responde a quem pediu "Avisei {nome} ✅". Na dúvida entre sessões, pergunta "Qual paciente devo avisar?". Áudio, foto e conversa normal ficam sem resposta.

- **Quem pode**: os números de `WHATSAPP_NUMEROS_EQUIPE` (lista por vírgula). Todas têm os mesmos poderes.
- **Sessões consideradas**: todas as sessões de hoje do consultório, de qualquer profissional (o sistema não sabe de quem é cada sessão). Se as duas tiverem sessão no mesmo horário, ele pergunta qual paciente, ou basta citar o nome da paciente no pedido.
- **Sessão presencial** (desde 2026-12-21): não tem aviso de sala. O sistema não manda nada à paciente e responde "Sessão presencial não precisa de aviso de sala. Não enviei nada."
- **Conversa da paciente aberta** (ela escreveu nas últimas 24h): sai o texto livre, para qualquer profissional.
- **Conversa fechada**: só por modelo da Meta, sempre com o botão do Meet. Sessão online sem link `https://meet.google.com/...`: não envia e responde "Não consegui avisar {nome}: a conversa está fechada e a sessão não tem link do Meet no padrão meet.google.com. Avise por ligação."
  - Com o modelo `aviso_dra_na_sala_v3` ligado (`WHATSAPP_AVISO_SALA_V2_ATIVO=true`), qualquer profissional; o texto não tem nome: "Olá, {primeiro nome}! A Dra. já está na sala te esperando 😊 / 👇 Toque no botão abaixo para entrar na sala." + botão.
  - Enquanto estiver desligado: pedido da Pâmela (número em `WHATSAPP_NUMERO_PAMELA`) usa o modelo antigo `aviso_dra_na_sala`, que diz "Dra. Pâmela", só se `WHATSAPP_AVISO_SALA_MODELO_ATIVO=true`; pedido de outra profissional não envia nada e responde "Não consegui avisar a paciente: a conversa dela no WhatsApp está fechada. Avise por ligação." (fica no log de auditoria).
- **Não repete**: a mesma sessão não recebe o aviso duas vezes em 10 minutos.

**Perguntas sobre a agenda (2026-12-14)**: pelo mesmo número, a equipe pode perguntar e a IA responde em uma mensagem curta, com nome, dia e horário de São Paulo:
- "qual o próximo paciente e qual horário?" → a próxima sessão da clínica;
- "quem eu tenho hoje / amanhã / na quarta?" → a lista do dia, com horário, nome, online/presencial e ✅ se confirmada;
- "que horas é a sessão da Fulana?" → a próxima sessão dela (ou a última, se não tiver nenhuma agendada);
- "quantas sessões a Fulana ainda tem?" / "até quando vale o pacote dela?" → feitas, faltam e validade (o mesmo pacote que aparece no Funil);
- "a sessão da Fulana é online ou presencial?" / "qual o link da Fulana?" → a modalidade e o link do Meet da próxima sessão;
- "a Fulana confirmou?" → confirmou, pediu para remarcar, recebeu a confirmação e não respondeu, ou ainda não recebeu.

Regras:
- **Só leitura**: a IA não cria, altera, confirma, remarca nem cancela nada. Se pedirem ("cancela a Ana", "remarca a Bia pra quinta", "manda o link pra Fulana"), ela responde "Isso eu ainda não consigo fazer por aqui, o Israel vai cuidar." e manda um aviso para o WhatsApp de notificação (`WHATSAPP_TELEFONE_NOTIFICACAO_HUMANO`).
- **Só para a equipe**: só os números de `WHATSAPP_NUMEROS_EQUIPE`. Pacientes e leads seguem no fluxo de sempre, sem acesso a isso.
- **Clínica toda**: considera as sessões de todas as profissionais (inclusive mentorias). Canceladas e arquivadas só aparecem se a pergunta pedir ("e as canceladas?").
- **Nome**: se não achar a paciente, diz que não encontrou; se houver mais de uma com o nome parecido, lista e pergunta "Qual delas? Responda com o nome completo." — nunca escolhe sozinha.
- **Conversa solta fica em silêncio**: áudio, foto, figurinha, "ok", "kkk", agradecimento e conversa pessoal não recebem resposta.
- **Mensagem pelo celular não cala**: a regra "alguém da equipe escreveu pelo celular, a IA para por 24h" não vale para conversas com números da equipe.
- **Registro**: toda pergunta e a resposta enviada ficam no log de auditoria, assim como os pedidos recusados.

Detalhe técnico em `ARCHITECTURE.md` §10.23.

---

### 11.17 Aviso "gravação disponível" pelo WhatsApp do consultório (2026-12-16)

Quando a gravação (ou a transcrição) da sessão do Meet é movida para a pasta da paciente no Drive, a paciente recebe pelo **número do consultório**: "Olá, {primeiro nome}! 😊 A gravação da sua sessão 7/12, do dia 15/12, já está disponível na sua pasta. É só tocar no botão abaixo para acessar. Qualquer dúvida, é só chamar por aqui." + botão **"Acessar minha pasta"**, que abre a pasta dela no Drive. Em sessão avulsa o número vira o tipo ("sua sessão de Avaliação").

- **Quem dispara**: o Apps Script da conta Google da Pâmela, logo depois de mover o arquivo, chama o sistema com o id da pasta, o nome do arquivo e a data/hora da gravação.
- **Como acha a sessão**: pela pasta (paciente com aquela pasta cadastrada) e pelo horário (o início da gravação escrito no nome do arquivo; se não der para ler, a data/hora mandada pelo Apps Script), conferindo o nome e o número do arquivo. Nunca só pelo nome. Se não achar ou houver mais de uma possível, não envia, registra no log e avisa a equipe com o nome do arquivo.
- **Uma mensagem por sessão**, mesmo chegando gravação e transcrição separadas.
- **Sempre pelo modelo da Meta** `aviso_gravacao_disponivel`, a qualquer hora.
- **Não cala a IA**: é aviso automático, como os lembretes.
- **Travas**: `WHATSAPP_AVISO_GRAVACAO_ATIVO` (desligada se ausente: só registra no log o que teria enviado) e `WHATSAPP_AVISO_GRAVACAO_SOMENTE_TESTE` (ligada se ausente: só os números de teste recebem).
- **Requisito de cadastro**: a paciente precisa ter o link da pasta do Drive no cadastro; sem ele, a equipe é avisada a cada gravação.

Detalhe técnico em `ARCHITECTURE.md` §10.26.

### 11.18 Curso Voz Exponencial, Mentoria FonoElite e alunos do curso, na IA do lead (2026-12-30)

A IA do WhatsApp do consultório identifica primeiro o assunto: avaliação individual, curso Voz Exponencial ou mentoria FonoElite. O roteiro da avaliação não mudou para quem quer avaliação.

- **Reação com emoji** (❤️, 👍) fica gravada e a IA não responde. Exceção: a reação ao pedido de confirmação do dia continua avisando a equipe.
- **Quem já comprou o curso**: a IA procura o telefone na planilha "Vendas Curso Voz Exponencial" (só leitura). Se achar, ajuda com o acesso e não oferece avaliação. Só conta a venda com status "Paga" (ou "Aprovada") e com a coluna Estornado zerada; "Cartão recusado", "Abandonou o checkout", "Pendente" e status vazio não contam. Quem teve o cartão recusado e depois pagou é aluno. Quem só pediu o reembolso ("Reembolso solicitado") ainda é tratado como aluno. A coluna "WhatsApp" da planilha é controle de envio e não é usada como telefone. Se a planilha falhar, a IA responde normalmente, sem saber se é aluno.
- **Reembolso ou cancelamento do curso**: a IA acolhe, não insiste e passa na hora para a equipe, com o resumo começando em "REEMBOLSO CURSO".
- **Quem pergunta do curso**: a IA explica e manda o link da página. O valor (R$ 197 à vista ou 12x de R$ 18,78) só é informado até 31/12/2026; depois, a IA diz que o valor atual está na página. O link vai já na primeira resposta sobre preço, compra ou funcionamento, junto do preço; se a IA esquecer, o sistema acrescenta. São no máximo 3 mensagens, sem botões. Preço que não esteja nas instruções não sai, mesmo que a IA o escreva.
- **Curso e saúde** (cirurgia, traqueostomia, nódulo, dor, perda de voz): a IA acolhe, não vende e passa para a equipe, sem o link da página.
- **Mentoria**: só para fonoaudiólogas; a IA não informa valor, faz as perguntas iniciais e passa para a equipe com "MENTORIA" no resumo.
- **Garantia do sistema**: nesses assuntos, o sistema retira da resposta o mídia kit, o convite para a avaliação e os textos prontos dela, mesmo que a IA os mande. O valor da avaliação só sai se a pessoa perguntar.
- **Onde editar**: `src/lib/whatsapp/prompts/curso-mentoria.md`.
- **Variável nova**: `PLANILHA_VENDAS_CURSO_ID` (ID da planilha, compartilhada como Leitor com a conta de serviço dos leads).

Detalhe técnico em `ARCHITECTURE.md` §10.36.

## 12. Módulo Mentoria

### 12.1 Visão geral

Módulo de controle financeiro das mentorias da Pâmela — um serviço à parte do consultório (não é atendimento clínico, é o negócio de mentoria dela). Exclusivo da clínica `pamela-rachid`, ligado/desligado por uma flag (`mentoriaAtivada`) na `Clinica`. Não é pensado para ser multi-clínica — é uma extensão específica para essa clínica, não um recurso genérico do SaaS.

Acesso restrito aos papéis **PROFISSIONAL** e **ADMIN** (papel OPERADOR não entra). Toda rota do módulo exige os dois pré-requisitos: papel liberado **e** `mentoriaAtivada = true` na clínica do usuário logado.

### 12.2 Modelo de dados

#### MentoriaAluno
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | |
| nomeCompleto, cpf, rg | text | |
| estadoCivil, profissao, nacionalidade | text | opcionais |
| enderecoCompleto, cep, cidadeUf | text | |
| dataNascimento | date | |
| contato (telefone/e-mail) | text | |
| aceiteTermos, aceiteTermosTexto | boolean / text | |
| submitter, submissionData, submissionId | text / timestamp | metadados de submissão — preparação para integração futura via planilha (mesmo padrão do forms.app usado no consultório) |

Dedupe por `(clinicaId, cpf)` e por `(clinicaId, submissionId)`.

#### MentoriaContrato
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| alunoId | uuid (FK) | um aluno pode ter vários contratos |
| pacote | text | |
| valorTotal | decimal | |
| taxaImpostoPct | decimal | default 0.06 |
| assinaturaContrato | date | |
| totalParcelas | int | |
| status | enum `StatusContrato` | ATIVO, CONCLUIDO, CANCELADO |
| canceladoEm, motivoCancelamento | timestamp / text | preenchidos só no distrato |

#### MentoriaParcela
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| contratoId | uuid (FK) | |
| numero | int | |
| valorBruto, valorLiquido | decimal | líquido = bruto menos taxa de cartão, informado na baixa |
| vencimento | date | |
| dataPagamento, formaPagamento | timestamp / enum `FormaPagamento` | preenchidos na baixa |
| estornoEm, valorEstornado | timestamp / decimal | preenchidos no estorno |

Status **derivado** (nunca uma coluna): ESTORNADA / PAGA / CANCELADA / ABERTA, nessa ordem de prioridade.

#### Comissionado
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| clinicaId | uuid (FK) | |
| nome, contato | text | |
| percentualComissao | decimal | fração fixa da pessoa (ex.: 0.20 = 20%) — vale para todos os contratos dela |
| formaRecebimento | enum `FormaRecebimentoComissao` | ADIANTADO, POR_PARCELA — default POR_PARCELA |
| ativo | boolean | |

#### MentoriaComissao
| Campo | Tipo | Notas |
|---|---|---|
| id | uuid (PK) | |
| contratoId, comissionadoId | uuid (FK) | vínculo comissionado ↔ contrato |
| papel | enum `PapelComissao` | SELLER, CLOSER, PRODUTOR |
| percentual, formaRecebimento | decimal / enum | **copiados e travados** do `Comissionado` no momento do vínculo — mudanças posteriores no cadastro do comissionado não afetam vínculos já criados |
| status | enum `StatusComissao` | PENDENTE, PAGO, ESTORNADO |

### 12.3 Regras de negócio

- `clinicaId` sempre vem de `getUsuarioLogado()` — nunca do corpo da requisição.
- Status e valores financeiros são **derivados**, não persistidos: o status da parcela vem de `dataPagamento`/`estornoEm`/status do contrato; o valor de comissão é sempre recalculado, nunca gravado numa coluna.
- **Base comissionável** = `valorTotal * (1 - taxaImpostoPct)`. O imposto do contrato é **sempre** descontado **antes** de aplicar o percentual do comissionado — vale tanto para a comissão sobre o contrato inteiro quanto para a comissão por parcela.
- **Comissão ADIANTADO:** `base * percentual`, devida na data de assinatura do contrato, independe de quais parcelas já foram pagas.
- **Comissão POR_PARCELA:** por parcela paga, `valorLiquido * (1 - taxaImpostoPct) * percentual`. Parcela estornada ou contrato cancelado zera a comissão daquela parcela.
- Percentual e forma de recebimento do comissionado são atributos fixos da pessoa, copiados e travados em cada vínculo — contratos antigos não mudam se o cadastro do comissionado for editado depois.
- Operações são não-destrutivas: o **distrato** cancela o contrato, estorna as parcelas já pagas e estorna automaticamente todas as comissões vinculadas, tudo numa transação atômica. A **exclusão** de contrato só é permitida quando ele já está CANCELADO (cascata completa) ou quando está ATIVO mas sem nenhum pagamento/comissão registrada.
- Máscara monetária padrão do módulo: formato contábil brasileiro (`R$ x.xxx,xx`), negativos entre parênteses em vez de sinal de menos.

### 12.4 O que já foi construído

- Cadastro de aluno, contrato e grid de parcelas editável, com a entrada (quando houver) sempre virando a parcela 1, ancorada na data de assinatura do contrato.
- Edição e exclusão de contrato (com as travas de 12.3).
- Baixa e estorno de parcela, inclusive baixa direto na lista "Parcelas do mês" do dashboard, sem precisar abrir o contrato.
- Distrato (cancelamento com reversão em cascata).
- Dashboard: cards globais (contratos ativos, total a receber da carteira), cards mensais (recebido líquido, a receber, inadimplência, comissões a pagar, impostos no mês, líquido Pâmela), lista "Parcelas do mês", visão por aluno, comissões a pagar por comissionado.
- Cadastro de comissionado com percentual fixo e forma de recebimento.
- Extrato do comissionado: o que já tem a receber (por contrato ou por parcela paga) e o que está previsto (parcelas ainda em aberto), com resumo por mês.
- Comissão gerada por parcela exibida tanto no grid de parcelas do contrato quanto na lista "Parcelas do mês" do dashboard.

### 12.5 Pendências conhecidas

- Integração de importação de aluno via planilha (mesmo padrão usado hoje com o forms.app no consultório) ainda não implementada — os campos de metadados de submissão em `MentoriaAluno` já estão preparados para receber isso.
- Ajustes finos no cadastro de comissionados seguem em andamento.

**Auditoria de performance — 2026-07-17 (encerrada).** Relatório completo em `Documentos Claude/auditoria-mentoria-2026-07-17.md`. Corrigido: waterfall de `layout.tsx` (endpoint `/api/mentoria/acesso` com select mínimo, substitui 2 fetches sequenciais por 1); padrão `useState(null)` sem fail-safe em `dashboard/page.tsx` (unificado com skeleton único e timeout de 4s, mesmo padrão do painel do Consultório); agregações financeiras convertidas de `findMany`+`reduce` para `prisma.aggregate` em `resumo`/`mensal`/`geral`; over-fetch de PII removido de `GET /api/mentoria/alunos` e `GET /api/mentoria/contratos/[id]` (`include` trocado por `select`, campos mortos removidos). Avaliado e adiado por escolha: índices e paginação — volume atual (dezenas de alunos, centenas de parcelas) não justifica; retomar se o volume crescer ou houver lentidão real reportada. Cálculo linha-a-linha de impostos/comissão pendente mantido como está — funciona bem no volume atual, exigiria `$queryRaw` pra virar aggregate.

---

## 13. Módulo Formulário de anamnese

### 13.1 Visão geral

Substitui o fluxo atual (forms.app → Google Sheets → importação manual pelo painel) por um
formulário de anamnese próprio, editável pela clínica, com validação na origem. Motivação
principal: o backfill retroativo de anamnese da Pâmela encontrou **29% dos CPFs preenchidos
manualmente no último lote matematicamente inválidos** (7 de 24) — uma planilha externa não
tem como impedir isso; um formulário do sistema pode validar o dígito verificador no momento
do envio.

A importação por planilha **continua ativa** até a rota pública (Fase 2) entrar em produção —
nenhuma regressão no fluxo hoje em uso enquanto o novo caminho não está pronto.

**Fase 1 (esta entrega, EM CONSTRUÇÃO) é só modelo de dados + seed** — sem rota pública, sem
UI, nada servido; não afeta o plano da Vercel. Detalhe técnico completo (schema, migration,
seed) em `ARCHITECTURE.md` §13.

### 13.2 Decisões de modelo (por que o formulário é editável sem migration)

- **Pergunta é uma linha de tabela, não uma coluna** — a clínica pode reordenar, editar rótulo,
  trocar tipo ou desativar uma pergunta (Fase 3) sem nenhum `ALTER TABLE`. Isso é o que torna o
  formulário "próprio da clínica" sem custo de deploy a cada mudança.
- **Nada que já foi respondido muda retroativamente.** Cada envio grava uma cópia congelada do
  rótulo de cada pergunta (`rotuloSnapshot`) e do texto de consentimento aceito
  (`textoConsentimentoSnapshot`) — editar o formulário depois não altera o que já virou
  prontuário ou termo aceito.
- **Pergunta nunca é apagada**, só desativada — preserva a integridade de respostas já
  vinculadas a ela.
- **Todo envio é preservado**, mesmo quando o paciente não chega a ser criado (erro de
  processamento, CPF inválido etc.) — nenhum dado que um paciente enviou pode ser descartado.
- **Perguntas cadastrais (nome, CPF, telefone etc.) são protegidas**: a tela de edição (Fase 3)
  nunca vai poder removê-las nem trocar seu tipo, porque elas alimentam direto o cadastro do
  paciente.

### 13.3 Roadmap em 3 fases

1. **F1 — Modelo de dados + seed** (esta entrega): schema (`FormularioAnamnese`,
   `PerguntaFormulario`, `EnvioFormulario`, `RespostaFormulario`) + seed das 50 perguntas reais
   da Pâmela, lidas direto da planilha configurada.
2. **F2 — Rota pública de envio** (código entregue 2026-08-04): wizard mobile-first em até 5
   etapas (dados pessoais, contato e endereço, saúde geral, voz e hábitos, relatos abertos) +
   consentimento, com validação em tempo real (CPF por dígito verificador, telefone, e-mail,
   data) e rascunho salvo no dispositivo. Rota de envio protegida por rate limit, honeypot,
   limite de payload e resposta sempre genérica (nunca revela se um CPF já existe no banco —
   a rota nem consulta `Paciente`). `clinicaId` só vem do slug da URL. Fica no domínio já em uso
   pelo sistema — sem DNS novo. **Deploy em produção bloqueado até o plano da Vercel virar Pro**
   (ver §13.4) — o código está pronto e testado localmente, mas não publicado.
3. **F2.5 — Triagem de envios pendentes** (entregue 2026-08-04): `/painel/anamneses`, acessível
   a ADMIN, PROFISSIONAL e OPERADOR (mesmo padrão das telas de paciente — a Daiane, OPERADOR,
   processa a fila). Todo envio vira `EnvioFormulario.status =
   PENDENTE` — a Daiane decide, por envio: criar paciente novo, vincular a um já existente
   (aplicando a regra de reenvio do §13.6: anamnese nova **anexada** por cima da anterior, nunca
   substituída) ou ignorar com motivo obrigatório. Paciente sem CPF fica fora da dedupe
   automática — um reenvio futuro da mesma pessoa aparece como "novo", não como match sugerido.
4. **F3 — Tela de edição**: criar, editar, reordenar e desativar perguntas nas configurações
   da clínica, respeitando a trava de perguntas cadastrais estruturais (§13.2).

### 13.4 Pendência bloqueante — plano Vercel

O plano atual (Hobby) proíbe uso comercial nos termos de serviço da Vercel. A rota pública da
Fase 2 é acessível por qualquer visitante (diferente do resto do sistema, que já é uso
comercial mas atrás de login) — precisa do upgrade para o plano **Pro** antes de publicar. Não
bloqueia F1 (já em produção nesta entrega) nem F3 (tela atrás de login, mesmo padrão do resto
do painel).

### 13.5 Dívida técnica relacionada

A tela de cadastro de paciente hoje não valida dígito verificador de CPF. Como o CPF é a chave
de dedupe da importação (`Paciente_clinicaId_cpf_key`), um CPF inválido digitado à mão quebra o
dedupe silenciosamente — o sistema não detecta, só descobre depois (foi assim que os 29%
inválidos do backfill apareceram). Resolvida na origem quando a Fase 2 entrar em produção
(validação no envio do formulário); o cadastro manual continua sem essa validação até então.

### 13.6 Decisão — reenvio de anamnese por paciente existente

Quando a Daiane vincula um envio a um paciente que já tem anamnese preenchida (triagem, F2.5),
o conteúdo novo é **anexado como bloco datado no topo** (`=== ANAMNESE DD/MM/AAAA ===`),
preservando o texto anterior abaixo — nunca sobrescrito, verificado byte a byte em código antes
de gravar. Uma reavaliação só tem valor clínico se for possível comparar com o estado anterior
(evolução do quadro); substituir apagaria essa comparação. Implementado em 2026-08-04, detalhe
técnico completo em `ARCHITECTURE.md` §13.10.

### 13.7 Estado do backfill de anamnese (pamela-rachid, 2026-08-04)

61 pacientes, 18 com anamnese preenchida. Pendente: 17 aguardando conferência manual da Daiane
(7 CPF inválido, 10 divergência de nome — 2 com forte suspeita de CPF de familiar), 22 sem CPF,
4 com CPF ausente da planilha. Detalhe completo em `ARCHITECTURE.md` §13.7.

---

## 14. Baseline de migrations (2026-08-04)

Nota operacional, não de produto: o histórico de migrations do Prisma foi consolidado numa
baseline única em 2026-08-04, depois de um diagnóstico confirmar que 13 das 39 migrations
antigas haviam sido registradas como aplicadas sem de fato rodar o DDL correspondente (raiz: um
deploy interrompido por queda de internet em 2026-07-11). O schema e o banco estavam idênticos
no momento da baseline — não houve perda ou divergência de dado real, só limpeza de
proveniência do histórico. As 39 migrations antigas ficam arquivadas (não deletadas) em
`prisma/migrations-arquivo-pre-baseline/`, só para auditoria. Daqui pra frente, qualquer
mudança de schema segue `prisma migrate dev` normalmente; uma falha exige diagnóstico da causa
raiz, não mais o contorno usado até aqui. Detalhe técnico completo em `ARCHITECTURE.md` §14.

## 15. Backlog

Lista de trabalho adiado por decisão (Mercado Pago, upgrade de plano Vercel, wa-bridge,
localização do `proxy.ts`) ou ainda não iniciado (validação de CPF no cadastro manual, backup
recorrente, F3 — editor de perguntas), com contexto, o que falta e o bloqueio de cada item.
Mantida atualizada — item adiado entra, item concluído sai (F2.5 — fila de envios pendentes
saiu em 2026-08-04, entregue). Detalhe completo em `ARCHITECTURE.md` §15.

---

## 16. Onboarding de clínica nova por convite (2026-09-17)

Resposta ao achado 1/2/9/10 de `docs/auditorias/auditoria-onboarding.md` (cadastro público
sem convite, sem transação, e clínica nova sem `TipoSessao`). `POST /api/auth/signup` (caminho
sem `clinicaId`, criação de clínica nova) agora exige um convite de uso único.

**Model `ConviteClinica`**: `token` (único, 32 bytes aleatórios em hex, gerado com
`crypto.randomBytes`), `email` (o convite só vale para esse e-mail, comparação
case-insensitive), `nomeClinicaSugerido` opcional, `expiraEm`, `usadoEm`/`clinicaCriadaId`
(gravados só quando o convite é de fato consumido).

**Fluxo**: alguém da equipe roda `node scripts/gerar-convite.mjs --email=... [--clinica="..."]`
(tem `--dry-run`), que cria a linha e imprime `{APP_URL}/cadastro?convite={token}` (válido por
14 dias). A mentoreada abre o link e envia `POST /api/auth/signup` com
`{ email, senha, nome, clinicaNome, convite }`. A rota: (1) rate limit por IP; (2) valida o
convite (existe, não expirou, não foi usado, e-mail bate) — qualquer falha responde só
"Convite inválido ou expirado", sem detalhar o motivo; (3) cria a conta no Supabase Auth; (4)
numa única transação Prisma, cria `Clinica` + `Usuario` (ADMIN) + inicializa a clínica (§16.1) +
marca o convite como usado (`updateMany` condicional em `usadoEm: null`, fecha a corrida entre
duas requisições com o mesmo token). Se qualquer parte da transação falhar, a conta criada no
Supabase Auth é removida (`admin.auth.admin.deleteUser`) — nunca fica clínica órfã nem usuário
Supabase órfão. O caminho com `clinicaId` (ADMIN convidando colega para a própria clínica,
`painel/configuracoes/seguranca`) não muda — continua sem convite, pois já exige sessão ADMIN
válida.

**Atualização 2026-09-17 (tela pública)**: `src/app/cadastro/page.tsx` construída — lê
`?convite=`, valida via `GET /api/auth/convite/validar` (mesma resposta minimalista, sem
revelar o motivo de uma falha), mostra o formulário (e-mail travado, nome da clínica editável,
senha + confirmação com mínimo de 8 caracteres, checkbox obrigatório de aceite de Termos/
Privacidade) e envia para `POST /api/auth/signup`. `/termos` e `/privacidade` foram construídas
no bloco seguinte (§16.3) — os links da tela já apontam pras páginas reais.

### 16.1 Inicialização de clínica nova

`src/lib/clinica/inicializar.ts` (`inicializarClinica`, chamada dentro da mesma transação do
signup) cria o mínimo para a clínica funcionar: 1 `TipoSessao` padrão ("Sessão individual",
50min) — sem isso, `POST /api/pacientes` rejeita qualquer cadastro (campo obrigatório). Também é
nesse momento que `emailBoasVindasAssunto`/`emailBoasVindasCorpo` são gravados com o **nome da
clínica nova**, não o `@default` do schema (que continua assinado "Fono Pâmela Rachid" — esse
default nunca foi alterado, e a clínica `pamela-rachid` também não). `HorarioTrabalho` fica de
fora do mínimo: o código já trata ausência de expediente configurado como grade padrão
08:00–19:30 (`sessoes/[id]/route.ts`), não bloqueia operação.

### 16.2 Módulo Mentoria continua exclusivo da `pamela-rachid`

`mentoriaAtivada` nasce `false` em toda clínica nova (default do schema, não tocado pelo
signup). Não existe — e continua não existindo — nenhuma rota ou tela onde um ADMIN ligue essa
flag sozinho; a única forma é update direto no banco pela equipe técnica. Ver §12.1.

### 16.3 Páginas legais e WhatsApp automático só para clínica com canal configurado (2026-09-17)

`src/app/termos/page.tsx` e `src/app/privacidade/page.tsx` — páginas públicas em pt-BR,
mesmo visual do restante do sistema, com os dados de contato da Banah Digital
(`contato@banahdigital.com.br`) e do sistema (`agenda.banahdigital.com.br`). Cobrem o exigido
pelo consentimento OAuth do Google e pelo checkbox de `/cadastro`: dados coletados (clínica,
equipe, e dados de pacientes incluindo dados de saúde), finalidade, base legal LGPD, papéis
(clínica = controladora dos dados do paciente, Banah Digital = operadora), escopos do Google
usados (Calendar/Drive/Meet) com o compromisso de uso restrito à própria clínica e nunca para
treinar IA, subprocessadores (Supabase, Vercel, Google, Meta/WhatsApp Cloud API, Mercado
Pago), armazenamento,
retenção, direitos do titular, cookies e pedido de exclusão / descrição do serviço, acesso só
por convite, responsabilidades da clínica, ausência de garantia de disponibilidade contínua,
limitação de responsabilidade, gratuidade com encerramento mediante aviso prévio, suspensão por
uso indevido, foro em São Paulo/SP. **Ambas trazem aviso de que o texto é um modelo inicial,
não revisado por advogado** — recomenda-se validação jurídica antes de uso definitivo. Linkadas
no rodapé de `/login` e `/cadastro`.

**Filtro de WhatsApp por clínica** (pendência do bloco de onboarding anterior): o cron
`GET /api/cron/whatsapp-lembretes` (lembrete de confirmação ~48h antes e link do Meet do dia) e
a rota `POST /api/integracoes/google/avisar-responsavel` passaram a só disparar mensagem
automática para clínicas que já têm pelo menos uma `ConversaWhatsapp` gravada — sinal usado
porque hoje não existe (e este bloco não criou) nenhuma coluna de "canal WhatsApp configurado"
por clínica; a integração inteira depende de credenciais globais (um único número Meta Cloud
API para o sistema todo). Confirmado que só a clínica `pamela-rachid` tem `ConversaWhatsapp`
hoje, então o comportamento dela não muda. Webhook, wa-bridge, provider, templates e o
respondedor por IA não foram alterados. Detalhe técnico completo em `ARCHITECTURE.md` §9.
