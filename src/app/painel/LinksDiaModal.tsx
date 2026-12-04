"use client";

import { useEffect, useState } from "react";
import DatePickerSP from "./DatePickerSP";

// Enviar links do dia pelo WhatsApp do consultório (ARCHITECTURE.md §10.19):
// escolhe a data → prévia (quem recebe, por texto livre ou modelo, e quem
// fica de fora com o motivo) → Enviar → resumo (enviados / falhas / pulados).

interface Linha {
  agendamentoId: string;
  nome: string;
  horario: string;
  telefone: string | null;
}

interface Previa {
  data: string;
  modeloAtivo: boolean;
  enviar: (Linha & { via: "livre" | "modelo" })[];
  pulados: (Linha & { motivo: string })[];
  erro?: string;
}

interface Resumo {
  enviados: { agendamentoId: string; nome: string; via: "livre" | "modelo" }[];
  falhas: { agendamentoId: string; nome: string; erro: string }[];
  pulados: { agendamentoId: string; nome: string; motivo: string }[];
  erro?: string;
}

const ROTULO_VIA = { livre: "texto livre", modelo: "modelo da Meta" } as const;

export default function LinksDiaModal({
  dataInicial,
  onFechar,
  onEnviado,
}: {
  dataInicial: string; // "YYYY-MM-DD"
  onFechar: () => void;
  onEnviado: () => void;
}) {
  const [data, setData] = useState(dataInicial);
  const [previa, setPrevia] = useState<Previa | null>(null);
  const [erroPrevia, setErroPrevia] = useState<{ data: string; erro: string } | null>(null);
  const [erro, setErro] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [resumo, setResumo] = useState<Resumo | null>(null);

  const carregando = Boolean(data) && previa?.data !== data && erroPrevia?.data !== data;

  function trocarData(nova: string) {
    setData(nova);
    setErro("");
    setResumo(null);
  }

  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    fetch(`/api/whatsapp/links-dia?data=${encodeURIComponent(data)}`, { signal: controller.signal })
      .then(async (res) => {
        const corpo = await res.json().catch(() => null);
        if (!res.ok) {
          setErroPrevia({ data, erro: corpo?.erro ?? "não foi possível carregar a prévia" });
          return;
        }
        setPrevia({ ...corpo, data });
      })
      .catch((e) => {
        if (e?.name !== "AbortError") setErroPrevia({ data, erro: "não foi possível carregar a prévia" });
      });
    return () => controller.abort();
  }, [data]);

  async function enviar() {
    setEnviando(true);
    setErro("");
    try {
      const res = await fetch("/api/whatsapp/links-dia", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data }),
      });
      const corpo = await res.json().catch(() => null);
      if (!res.ok) {
        setErro(corpo?.erro ?? "não foi possível enviar");
        return;
      }
      setResumo(corpo);
      onEnviado();
    } catch {
      setErro("não foi possível enviar");
    } finally {
      setEnviando(false);
    }
  }

  const previaAtual = previa?.data === data ? previa : null;
  const podeEnviar = Boolean(previaAtual && !previaAtual.erro && previaAtual.enviar.length > 0 && !resumo && !carregando);

  return (
    <div className="fixed inset-x-0 bottom-0 top-16 z-50 flex items-center justify-center bg-black/60 px-4">
      <div className="flex max-h-full w-full max-w-lg flex-col rounded-xl border border-border bg-surface p-6 shadow-lg">
        <div className="mb-4 flex items-start justify-between">
          <h2 className="font-serif text-lg font-semibold text-fg">Enviar links do dia</h2>
          <button onClick={onFechar} className="text-muted hover:text-fg" aria-label="Fechar">
            ✕
          </button>
        </div>

        <label className="mb-1 block text-sm font-medium text-fg">Data das sessões</label>
        <DatePickerSP value={data} onChange={trocarData} />

        <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
          {carregando && <p className="text-sm text-muted">Carregando prévia...</p>}
          {erro && <p className="rounded-lg bg-red/10 px-3 py-2 text-sm text-red">{erro}</p>}
          {!carregando && erroPrevia?.data === data && (
            <p className="rounded-lg bg-red/10 px-3 py-2 text-sm text-red">{erroPrevia.erro}</p>
          )}

          {resumo ? (
            <div className="space-y-3 text-sm">
              {resumo.erro && <p className="rounded-lg bg-red/10 px-3 py-2 text-red">{resumo.erro}</p>}
              <p className="font-medium text-fg">
                Enviados: {resumo.enviados.length} · Falhas: {resumo.falhas.length} · Pulados: {resumo.pulados.length}
              </p>
              {resumo.enviados.length > 0 && (
                <ul className="space-y-1 text-fg">
                  {resumo.enviados.map((e) => (
                    <li key={e.agendamentoId}>
                      ✓ {e.nome} <span className="text-muted">({ROTULO_VIA[e.via]})</span>
                    </li>
                  ))}
                </ul>
              )}
              {resumo.falhas.length > 0 && (
                <ul className="space-y-1 text-red">
                  {resumo.falhas.map((f) => (
                    <li key={f.agendamentoId}>
                      ✗ {f.nome}: {f.erro}
                    </li>
                  ))}
                </ul>
              )}
              {resumo.pulados.length > 0 && (
                <ul className="space-y-1 text-muted">
                  {resumo.pulados.map((p) => (
                    <li key={p.agendamentoId}>
                      – {p.nome}: {p.motivo}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            previaAtual &&
            !carregando && (
              <div className="space-y-4 text-sm">
                {previaAtual.erro && <p className="rounded-lg bg-red/10 px-3 py-2 text-red">{previaAtual.erro}</p>}
                {!previaAtual.modeloAtivo && (
                  <p className="rounded-lg bg-gold/10 px-3 py-2 text-gold">
                    Modelo da Meta desligado (WHATSAPP_LINK_MEET_MODELO_ATIVO): só recebe quem está com a janela de 24h aberta.
                  </p>
                )}
                <section>
                  <h3 className="mb-1 font-medium text-fg">Vão receber ({previaAtual.enviar.length})</h3>
                  {previaAtual.enviar.length === 0 ? (
                    <p className="text-muted">Nenhum link para enviar neste dia.</p>
                  ) : (
                    <ul className="divide-y divide-border rounded-lg border border-border">
                      {previaAtual.enviar.map((l) => (
                        <li key={l.agendamentoId} className="flex flex-wrap justify-between gap-x-3 px-3 py-1.5">
                          <span className="text-fg">
                            {l.horario} · {l.nome}
                          </span>
                          <span className="text-muted">{ROTULO_VIA[l.via]}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
                {previaAtual.pulados.length > 0 && (
                  <section>
                    <h3 className="mb-1 font-medium text-fg">Pulados ({previaAtual.pulados.length})</h3>
                    <ul className="divide-y divide-border rounded-lg border border-border">
                      {previaAtual.pulados.map((l) => (
                        <li key={l.agendamentoId} className="flex flex-wrap justify-between gap-x-3 px-3 py-1.5">
                          <span className="text-fg">
                            {l.horario} · {l.nome}
                          </span>
                          <span className="text-muted">{l.motivo}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
              </div>
            )
          )}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onFechar} className="rounded-lg px-4 py-2 text-sm font-medium text-muted hover:bg-bg">
            {resumo ? "Fechar" : "Cancelar"}
          </button>
          {!resumo && (
            <button
              onClick={enviar}
              disabled={!podeEnviar || enviando}
              className="rounded-lg bg-gold px-4 py-2 text-sm font-medium text-bg hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {enviando ? "Enviando..." : `Enviar${previaAtual?.enviar.length ? ` (${previaAtual.enviar.length})` : ""}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
