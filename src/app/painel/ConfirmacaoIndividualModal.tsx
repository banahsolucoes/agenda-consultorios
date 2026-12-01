"use client";

import { useEffect, useState } from "react";

// Confirmação individual (ARCHITECTURE.md §10.18), 1º botão do cartão da
// agenda: envia a confirmação só desta sessão pelo WhatsApp do consultório
// (janela de 24h aberta), ou copia o texto como antes.

type Estado =
  | { estado: "elegivel" }
  | { estado: "aguardando"; enviadaEm: string }
  | { estado: "confirmada" }
  | { estado: "inelegivel"; motivo: string };

interface RespostaEstado {
  pergunta: string;
  estado: Estado;
  janelaAberta: boolean;
  avisoJanela: string | null;
}

function formatarEnviadaEm(iso: string): string {
  const d = new Date(iso);
  const data = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "America/Sao_Paulo" });
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  return `${data} às ${hora}`;
}

export default function ConfirmacaoIndividualModal({
  agendamentoId,
  podeCopiar,
  onCopiar,
  onFechar,
  onResultado,
}: {
  agendamentoId: string;
  podeCopiar: boolean;
  onCopiar: () => Promise<boolean>;
  onFechar: () => void;
  // Toast com o resultado; "enviado" também recarrega a agenda.
  onResultado: (mensagem: string, tipo: "enviado" | "copiado" | "erro") => void;
}) {
  const [dados, setDados] = useState<RespostaEstado | null>(null);
  const [erroCarga, setErroCarga] = useState("");
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/sessoes/${agendamentoId}/confirmacao-individual`, { signal: controller.signal })
      .then(async (res) => {
        const corpo = await res.json().catch(() => null);
        if (!res.ok || !corpo) {
          setErroCarga(corpo?.erro ?? "não foi possível carregar a sessão");
          return;
        }
        setDados(corpo);
      })
      .catch((e) => {
        if (e?.name !== "AbortError") setErroCarga("não foi possível carregar a sessão");
      });
    return () => controller.abort();
  }, [agendamentoId]);

  async function enviar(reenviar: boolean) {
    setEnviando(true);
    try {
      const res = await fetch(`/api/sessoes/${agendamentoId}/confirmacao-individual`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reenviar }),
      });
      const corpo = await res.json().catch(() => null);
      if (corpo?.ok) onResultado(`Confirmação enviada para ${corpo.nome}`, "enviado");
      else onResultado(corpo?.erro ?? "Não foi possível enviar a confirmação.", "erro");
    } catch {
      onResultado("Não foi possível enviar a confirmação.", "erro");
    } finally {
      setEnviando(false);
    }
  }

  async function copiar() {
    if (await onCopiar()) onResultado("Texto de confirmação copiado", "copiado");
    else onResultado("Não foi possível copiar o texto.", "erro");
  }

  const estado = dados?.estado;
  const podeEnviar = Boolean(dados?.janelaAberta) && (estado?.estado === "elegivel" || estado?.estado === "aguardando");

  return (
    <div
      className="fixed inset-x-0 bottom-0 top-16 z-50 flex items-center justify-center bg-black/60 px-4"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-lg">
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 className="font-serif text-lg font-semibold text-fg">Confirmação da sessão</h2>
          <button onClick={onFechar} className="text-muted hover:text-fg" aria-label="Fechar">
            ✕
          </button>
        </div>

        <div className="space-y-3 text-sm">
          {!dados && !erroCarga && <p className="text-muted">Carregando...</p>}
          {erroCarga && <p className="rounded-lg bg-red/10 px-3 py-2 text-red">{erroCarga}</p>}
          {dados && estado && (
            <>
              {estado.estado === "confirmada" ? (
                <p className="rounded-lg bg-green/10 px-3 py-2 text-green">Já confirmada</p>
              ) : estado.estado === "inelegivel" ? (
                <p className="rounded-lg bg-gold/10 px-3 py-2 text-gold">Não dá para enviar: {estado.motivo}.</p>
              ) : (
                <>
                  <p className="text-fg">{dados.pergunta}</p>
                  {estado.estado === "aguardando" && (
                    <p className="rounded-lg bg-gold/10 px-3 py-2 text-gold">
                      Confirmação enviada em {formatarEnviadaEm(estado.enviadaEm)}, aguardando resposta. Ao reenviar, a
                      resposta à mensagem anterior deixa de valer.
                    </p>
                  )}
                  {dados.avisoJanela && (
                    <p className="rounded-lg bg-red/10 px-3 py-2 text-red">{dados.avisoJanela}</p>
                  )}
                </>
              )}
            </>
          )}
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button onClick={onFechar} className="rounded-lg px-4 py-2 text-sm font-medium text-muted hover:bg-bg">
            Cancelar
          </button>
          <button
            onClick={copiar}
            disabled={!podeCopiar}
            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-fg hover:bg-bg disabled:cursor-not-allowed disabled:opacity-50"
          >
            Copiar texto (modo antigo)
          </button>
          {podeEnviar && (
            <button
              onClick={() => enviar(estado?.estado === "aguardando")}
              disabled={enviando}
              className="rounded-lg bg-gold px-4 py-2 text-sm font-medium text-bg hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {enviando ? "Enviando..." : estado?.estado === "aguardando" ? "Reenviar" : "Enviar"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
