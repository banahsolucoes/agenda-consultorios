"use client";

import { useCallback, useEffect, useState } from "react";
import DatePickerSP from "./DatePickerSP";

// Férias coletivas (ARCHITECTURE.md §17) — só ADMIN. "A partir de" +
// "Empurrar quantas semanas" (+ mentoria) → Ver prévia (nada é gravado) →
// Aplicar (confirmação em dois cliques) → resumo. Embaixo, o último lote
// aplicado, com Desfazer quando ainda é seguro.

interface LinhaPrevia {
  agendamentoId: string;
  de: string;
  para: string;
  status: string;
  confirmada: boolean;
  avisos: string[];
}

interface Previa {
  totalSessoes: number;
  totalPacientes: number;
  totalMentorados: number;
  totalPacotes: number;
  confirmadasPerdem: number;
  diasExtraValidade: number;
  pessoas: { chave: string; nome: string; tipo: "PACIENTE" | "MENTORADO"; linhas: LinhaPrevia[] }[];
  avisos: { sobreposicao: string[]; diaSemAtendimento: string[]; cadencia: string[] };
}

interface UltimoLote {
  id: string;
  aPartirDe: string;
  semanas: number;
  incluiuMentoria: boolean;
  totalSessoes: number;
  totalPacientes: number;
  aplicadoEm: string;
  aplicadoPor: string | null;
  desfeitoEm: string | null;
  desfeitoPor: string | null;
  avaliacao: { voltam: number; ficam: { nome: string; motivo: string }[]; bloqueios: string[] } | null;
}

const SEMANAS_OPCOES = Array.from({ length: 12 }, (_, i) => i + 1);

function dataHora(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

function dataCurta(iso: string) {
  return new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
}

function ListaAvisos({ titulo, itens }: { titulo: string; itens: string[] }) {
  if (itens.length === 0) return null;
  return (
    <section>
      <h4 className="mb-1 font-medium text-gold">
        {titulo} ({itens.length})
      </h4>
      <ul className="list-disc space-y-0.5 pl-5 text-fg">
        {itens.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </section>
  );
}

export default function FeriasColetivasModal({
  mentoriaAtivada,
  onFechar,
  onAlterado,
}: {
  mentoriaAtivada: boolean;
  onFechar: () => void;
  onAlterado: () => void;
}) {
  const [aPartirDe, setAPartirDe] = useState("");
  const [semanas, setSemanas] = useState(1);
  const [incluirMentoria, setIncluirMentoria] = useState(false);

  const [previa, setPrevia] = useState<Previa | null>(null);
  // Parâmetros a que a prévia se refere — mudou algum campo, a prévia
  // fica velha e o Aplicar some até ver de novo.
  const [chavePrevia, setChavePrevia] = useState("");
  const [ultimoLote, setUltimoLote] = useState<UltimoLote | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [confirmandoDesfazer, setConfirmandoDesfazer] = useState(false);
  const [executando, setExecutando] = useState(false);
  const [erro, setErro] = useState("");
  const [detalhesErro, setDetalhesErro] = useState<string[]>([]);
  const [sucesso, setSucesso] = useState("");

  const chaveAtual = `${aPartirDe}|${semanas}|${incluirMentoria}`;
  const previaAtual = previa && chavePrevia === chaveAtual ? previa : null;

  // Sem o último lote a tela segue funcionando (falha silenciosa).
  const buscarUltimoLote = useCallback(
    (signal?: AbortSignal) =>
      fetch("/api/agenda/ferias-coletivas", { signal })
        .then(async (res) => {
          const corpo = await res.json().catch(() => null);
          if (res.ok) setUltimoLote(corpo?.ultimoLote ?? null);
        })
        .catch(() => {}),
    []
  );
  const carregarUltimoLote = useCallback(() => buscarUltimoLote(), [buscarUltimoLote]);

  useEffect(() => {
    const controller = new AbortController();
    buscarUltimoLote(controller.signal);
    return () => controller.abort();
  }, [buscarUltimoLote]);

  function limparMensagens() {
    setErro("");
    setDetalhesErro([]);
    setSucesso("");
    setConfirmando(false);
    setConfirmandoDesfazer(false);
  }

  async function verPrevia() {
    limparMensagens();
    if (!aPartirDe) {
      setErro("Escolha a data \"A partir de\".");
      return;
    }
    setCarregando(true);
    try {
      const qs = new URLSearchParams({ aPartirDe, semanas: String(semanas), mentoria: incluirMentoria ? "1" : "0" });
      const res = await fetch(`/api/agenda/ferias-coletivas?${qs}`);
      const corpo = await res.json().catch(() => null);
      if (corpo?.ultimoLote !== undefined) setUltimoLote(corpo.ultimoLote);
      if (!res.ok) {
        setPrevia(null);
        setErro(corpo?.erro ?? "Não foi possível carregar a prévia.");
        return;
      }
      setPrevia(corpo.previa);
      setChavePrevia(chaveAtual);
    } catch {
      setErro("Não foi possível carregar a prévia.");
    } finally {
      setCarregando(false);
    }
  }

  async function aplicar() {
    if (!previaAtual) return;
    setExecutando(true);
    setErro("");
    setDetalhesErro([]);
    try {
      const res = await fetch("/api/agenda/ferias-coletivas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aPartirDe, semanas, incluirMentoria, totalPrevia: previaAtual.totalSessoes }),
      });
      const corpo = await res.json().catch(() => null);
      if (!res.ok) {
        setErro(corpo?.erro ?? "Não foi possível aplicar as férias.");
        setDetalhesErro(corpo?.detalhes ?? []);
        return;
      }
      setSucesso(
        `Férias aplicadas: ${corpo.totalSessoes} sessões de ${corpo.totalPacientes} pacientes empurradas ${corpo.semanas} semana(s); ` +
          `${corpo.totalPacotes} pacotes com a validade estendida. O Google Agenda é atualizado em segundo plano.`
      );
      setPrevia(null);
      setChavePrevia("");
      onAlterado();
      await carregarUltimoLote();
    } catch {
      setErro("Não foi possível aplicar as férias.");
    } finally {
      setExecutando(false);
      setConfirmando(false);
    }
  }

  async function desfazer() {
    if (!ultimoLote) return;
    setExecutando(true);
    setErro("");
    setDetalhesErro([]);
    setSucesso("");
    try {
      const res = await fetch(`/api/agenda/ferias-coletivas/${ultimoLote.id}/desfazer`, { method: "POST" });
      const corpo = await res.json().catch(() => null);
      if (!res.ok) {
        setErro(corpo?.erro ?? "Não foi possível desfazer.");
        setDetalhesErro(corpo?.detalhes ?? []);
        return;
      }
      setSucesso(
        `Férias desfeitas: ${corpo.voltaram} sessões voltaram à data original` +
          `${corpo.ficaram ? ` (${corpo.ficaram} ficaram onde estavam)` : ""}.`
      );
      setPrevia(null);
      setChavePrevia("");
      onAlterado();
      await carregarUltimoLote();
    } catch {
      setErro("Não foi possível desfazer.");
    } finally {
      setExecutando(false);
      setConfirmandoDesfazer(false);
    }
  }

  const totalAvisos = previaAtual
    ? previaAtual.avisos.sobreposicao.length + previaAtual.avisos.diaSemAtendimento.length + previaAtual.avisos.cadencia.length
    : 0;
  const podeDesfazer = Boolean(ultimoLote && !ultimoLote.desfeitoEm && ultimoLote.avaliacao && ultimoLote.avaliacao.bloqueios.length === 0);

  return (
    <div className="fixed inset-x-0 bottom-0 top-16 z-50 flex items-center justify-center bg-black/60 px-4">
      <div className="flex max-h-full w-full max-w-2xl flex-col rounded-xl border border-border bg-surface p-6 shadow-lg">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <h2 className="font-serif text-lg font-semibold text-fg">Férias coletivas</h2>
            <p className="text-sm text-muted">
              Empurra todas as sessões agendadas a partir da data, mantendo dia da semana e horário.
            </p>
          </div>
          <button onClick={onFechar} className="text-muted hover:text-fg" aria-label="Fechar">
            ✕
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-sm font-medium text-fg">A partir de</label>
            <DatePickerSP
              value={aPartirDe}
              onChange={(v) => {
                setAPartirDe(v);
                limparMensagens();
              }}
            />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-fg">Empurrar quantas semanas</label>
            <select
              value={semanas}
              onChange={(e) => {
                setSemanas(Number(e.target.value));
                limparMensagens();
              }}
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-sm text-fg"
            >
              {SEMANAS_OPCOES.map((n) => (
                <option key={n} value={n}>
                  {n} {n === 1 ? "semana" : "semanas"}
                </option>
              ))}
            </select>
          </div>
        </div>
        {mentoriaAtivada && (
          <label className="mt-3 flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={incluirMentoria}
              onChange={(e) => {
                setIncluirMentoria(e.target.checked);
                limparMensagens();
              }}
            />
            Incluir sessões de mentoria
          </label>
        )}

        <div className="mt-3">
          <button
            onClick={verPrevia}
            disabled={carregando || executando}
            className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-fg hover:bg-bg disabled:opacity-50"
          >
            {carregando ? "Carregando prévia..." : "Ver prévia"}
          </button>
        </div>

        <div className="mt-4 min-h-0 flex-1 space-y-4 overflow-y-auto text-sm">
          {erro && (
            <div className="rounded-lg bg-red/10 px-3 py-2 text-red">
              <p>{erro}</p>
              {detalhesErro.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {detalhesErro.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {sucesso && <p className="rounded-lg bg-green/10 px-3 py-2 text-green">{sucesso}</p>}

          {previaAtual && (
            <div className="space-y-4">
              <section className="rounded-lg border border-border px-3 py-2">
                <p className="font-medium text-fg">
                  {previaAtual.totalSessoes} sessões · {previaAtual.totalPacientes} pacientes
                  {previaAtual.totalMentorados > 0 ? ` · ${previaAtual.totalMentorados} mentorados` : ""}
                </p>
                <p className="text-muted">
                  {previaAtual.totalPacotes} pacotes ganham +{previaAtual.diasExtraValidade} dias de validade no Funil.
                </p>
                <p className={previaAtual.confirmadasPerdem > 0 ? "text-gold" : "text-muted"}>
                  {previaAtual.confirmadasPerdem === 0
                    ? "Nenhuma sessão confirmada perde o ✅."
                    : `${previaAtual.confirmadasPerdem} sessões confirmadas perdem o ✅.`}
                </p>
              </section>

              {totalAvisos > 0 && (
                <div className="space-y-3 rounded-lg border border-gold/40 bg-gold/5 px-3 py-2">
                  <p className="text-muted">Avisos (não impedem aplicar):</p>
                  <ListaAvisos titulo="Mesmo horário depois de mover" itens={previaAtual.avisos.sobreposicao} />
                  <ListaAvisos titulo="Dia sem atendimento (sábado, domingo, feriado)" itens={previaAtual.avisos.diaSemAtendimento} />
                  <ListaAvisos titulo="Cadência do pacote" itens={previaAtual.avisos.cadencia} />
                </div>
              )}

              {previaAtual.totalSessoes === 0 ? (
                <p className="text-muted">Nenhuma sessão agendada a partir dessa data.</p>
              ) : (
                <section className="space-y-3">
                  {previaAtual.pessoas.map((p) => (
                    <div key={p.chave}>
                      <h4 className="font-medium text-fg">
                        {p.nome}
                        {p.tipo === "MENTORADO" ? <span className="text-muted"> (mentoria)</span> : null}
                        <span className="text-muted"> · {p.linhas.length}</span>
                      </h4>
                      <ul className="mt-0.5 space-y-0.5 pl-3">
                        {p.linhas.map((l) => (
                          <li key={l.agendamentoId} className="text-fg">
                            <span className="font-mono text-xs">
                              {l.de} → {l.para}
                            </span>
                            {l.confirmada && <span className="text-gold"> · perde o ✅</span>}
                            {l.status === "REAGENDADA" && <span className="text-muted"> · reagendada</span>}
                            {l.avisos.length > 0 && <span className="text-gold"> · ⚠ {l.avisos.join("; ")}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
          {previa && !previaAtual && <p className="text-muted">Os campos mudaram — veja a prévia de novo.</p>}

          {ultimoLote && (
            <section className="rounded-lg border border-border px-3 py-2">
              <h3 className="mb-1 font-medium text-fg">Último lote aplicado</h3>
              <p className="text-fg">
                A partir de {dataCurta(ultimoLote.aPartirDe)}, {ultimoLote.semanas}{" "}
                {ultimoLote.semanas === 1 ? "semana" : "semanas"}: {ultimoLote.totalSessoes} sessões de{" "}
                {ultimoLote.totalPacientes} pacientes{ultimoLote.incluiuMentoria ? " (com mentoria)" : ""}.
              </p>
              <p className="text-muted">
                Aplicado em {dataHora(ultimoLote.aplicadoEm)}
                {ultimoLote.aplicadoPor ? ` por ${ultimoLote.aplicadoPor}` : ""}.
              </p>
              {ultimoLote.desfeitoEm ? (
                <p className="text-muted">
                  Desfeito em {dataHora(ultimoLote.desfeitoEm)}
                  {ultimoLote.desfeitoPor ? ` por ${ultimoLote.desfeitoPor}` : ""}.
                </p>
              ) : (
                ultimoLote.avaliacao && (
                  <div className="mt-2 space-y-2">
                    {ultimoLote.avaliacao.bloqueios.length > 0 && (
                      <div className="text-red">
                        <p>Não dá para desfazer — sessões alteradas depois das férias:</p>
                        <ul className="list-disc pl-5">
                          {ultimoLote.avaliacao.bloqueios.map((b, i) => (
                            <li key={i}>{b}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {ultimoLote.avaliacao.ficam.length > 0 && (
                      <div className="text-muted">
                        <p>Ficam onde estão ao desfazer:</p>
                        <ul className="list-disc pl-5">
                          {ultimoLote.avaliacao.ficam.map((f, i) => (
                            <li key={i}>
                              {f.nome}: {f.motivo}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {podeDesfazer &&
                      (confirmandoDesfazer ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-fg">
                            Voltar {ultimoLote.avaliacao.voltam} sessões para a data original?
                          </span>
                          <button
                            onClick={desfazer}
                            disabled={executando}
                            className="rounded-lg bg-red px-3 py-1.5 text-sm font-medium text-bg hover:brightness-110 disabled:opacity-50"
                          >
                            {executando ? "Desfazendo..." : "Confirmar desfazer"}
                          </button>
                          <button
                            onClick={() => setConfirmandoDesfazer(false)}
                            className="rounded-lg px-3 py-1.5 text-sm text-muted hover:bg-bg"
                          >
                            Não
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            limparMensagens();
                            setConfirmandoDesfazer(true);
                          }}
                          disabled={executando}
                          className="rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-fg hover:bg-bg disabled:opacity-50"
                        >
                          Desfazer
                        </button>
                      ))}
                  </div>
                )
              )}
            </section>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {confirmando && previaAtual && (
            <span className="text-sm text-fg">
              Mover {previaAtual.totalSessoes} sessões {semanas} {semanas === 1 ? "semana" : "semanas"} para frente?
            </span>
          )}
          <button
            onClick={() => (confirmando ? setConfirmando(false) : onFechar())}
            className="rounded-lg px-4 py-2 text-sm font-medium text-muted hover:bg-bg"
          >
            {confirmando ? "Não" : "Fechar"}
          </button>
          <button
            onClick={() => (confirmando ? aplicar() : setConfirmando(true))}
            disabled={!previaAtual || previaAtual.totalSessoes === 0 || executando}
            className="rounded-lg bg-gold px-4 py-2 text-sm font-medium text-bg hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {executando && confirmando
              ? "Aplicando..."
              : confirmando
                ? "Confirmar e aplicar"
                : `Aplicar férias${previaAtual?.totalSessoes ? ` (${previaAtual.totalSessoes})` : ""}`}
          </button>
        </div>
      </div>
    </div>
  );
}
