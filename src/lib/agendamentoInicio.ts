// Regra de negócio (ARCHITECTURE.md §5 / §10.18): sessão que muda de
// data/horário perde a confirmação. Usada por TODO ponto que altera
// Agendamento.inicio, no mesmo update:
//   - sessoes/[id] PATCH (mover "esta" e "esta e as futuras", inclui arrastar na agenda)
//   - pacientes/[id]/empurrar
//   - pacientes/[id]/adiar (trazer)
//   - férias coletivas: aplicar e desfazer (src/lib/feriasColetivasServidor.ts, §17)
// Só quando o início realmente muda: mudar duração, tipo, status ou outro
// campo não mexe na confirmação. O título do evento no Google perde o ✅
// porque esses pontos já enfileiram CALENDAR_ATUALIZAR e o worker relê
// `confirmada` (sincronizacao.ts:construirTitulo).

export interface CamposPerdaConfirmacao {
  confirmada: false;
  confirmacaoDiaEnviadaEm: null;
  confirmacaoDiaRespostaEm: null;
  confirmacaoDiaResposta: null;
  lembrete30EnviadoEm: null;
  linkMeetEnvioPrevistoEm: null;
  linkMeetEnviadoEm: null;
}

export function inicioMudou(inicioAntigo: Date, inicioNovo: Date): boolean {
  return inicioAntigo.getTime() !== inicioNovo.getTime();
}

// Campos a espalhar no `data` do update. {} quando o início não mudou.
export function camposAoMudarInicio(
  inicioAntigo: Date,
  inicioNovo: Date
): CamposPerdaConfirmacao | Record<string, never> {
  if (!inicioMudou(inicioAntigo, inicioNovo)) return {};
  return {
    confirmada: false,
    confirmacaoDiaEnviadaEm: null,
    confirmacaoDiaRespostaEm: null,
    confirmacaoDiaResposta: null,
    lembrete30EnviadoEm: null,
    linkMeetEnvioPrevistoEm: null,
    linkMeetEnviadoEm: null,
  };
}
