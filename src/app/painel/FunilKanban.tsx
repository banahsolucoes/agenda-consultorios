"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { TIMEZONE } from "@/lib/timezone";
import {
  ETAPAS_COM_MOTIVO,
  ETAPAS_LEAD,
  ETAPAS_PACIENTE,
  MAX_CARACTERES_MOTIVO,
  ROTULO_ETAPA,
  type CartaoFunil,
  type EtapaFunil,
  type FaixaFunil,
} from "@/lib/funilEtapas";

// Funil (ARCHITECTURE.md §16): duas faixas (Leads e Pacientes) de 4 colunas.
// As colunas vêm calculadas de GET /api/funil; arrastar grava a etapa manual
// (PATCH /api/funil/etapa), que vale até um evento novo.

interface RespostaFunil {
  leads: CartaoFunil[] | null;
  pacientes: CartaoFunil[] | null;
  erroLeads: string | null;
  erroPacientes: string | null;
}

interface MovimentoPendente {
  cartao: CartaoFunil;
  etapa: EtapaFunil;
}

// Mesmo critério de busca da lista de pacientes do painel.
function normalizar(texto: string) {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function formatarData(iso: string) {
  return new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: TIMEZONE,
  });
}

export default function FunilKanban({ onAbrirPaciente }: { onAbrirPaciente: (pacienteId: string) => void }) {
  const router = useRouter();
  const [dados, setDados] = useState<RespostaFunil | null>(null);
  const [erro, setErro] = useState("");
  const [busca, setBusca] = useState("");
  const [pendente, setPendente] = useState<MovimentoPendente | null>(null);
  const [motivo, setMotivo] = useState("");
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(() => {
    return fetch("/api/funil")
      .then(async (res) => {
        const corpo = await res.json().catch(() => null);
        if (!res.ok) {
          setErro(corpo?.erro ?? "não foi possível carregar o funil");
          return;
        }
        setErro("");
        setDados(corpo);
      })
      .catch(() => setErro("não foi possível carregar o funil"));
  }, []);

  // Carrega ao abrir a aba e de novo sempre que a janela volta a ficar visível.
  useEffect(() => {
    carregar();
    function aoVoltar() {
      if (document.visibilityState === "visible") carregar();
    }
    document.addEventListener("visibilitychange", aoVoltar);
    return () => document.removeEventListener("visibilitychange", aoVoltar);
  }, [carregar]);

  async function mover(cartao: CartaoFunil, etapa: EtapaFunil, motivoTexto: string) {
    setSalvando(true);
    // Otimista: o cartão já aparece na coluna nova; o recarregamento confirma.
    setDados((d) => {
      if (!d) return d;
      const trocar = (lista: CartaoFunil[] | null) =>
        lista?.map((c) => (c.chave === cartao.chave ? { ...c, etapa, manual: true, motivo: motivoTexto || null } : c)) ?? null;
      return cartao.faixa === "leads" ? { ...d, leads: trocar(d.leads) } : { ...d, pacientes: trocar(d.pacientes) };
    });
    try {
      const res = await fetch("/api/funil/etapa", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ alvo: cartao.alvo, id: cartao.id, faixa: cartao.faixa, etapa, motivo: motivoTexto }),
      });
      if (!res.ok) {
        const corpo = await res.json().catch(() => null);
        setErro(corpo?.erro ?? "não foi possível mover o cartão");
      }
    } catch {
      setErro("não foi possível mover o cartão");
    } finally {
      await carregar();
      setSalvando(false);
    }
  }

  function aoSoltar(cartao: CartaoFunil, etapa: EtapaFunil) {
    if (etapa === cartao.etapa) return;
    if (ETAPAS_COM_MOTIVO.has(etapa)) {
      setMotivo("");
      setPendente({ cartao, etapa });
      return;
    }
    mover(cartao, etapa, "");
  }

  function abrir(cartao: CartaoFunil) {
    if (cartao.conversaId) router.push(`/whatsapp?conversa=${encodeURIComponent(cartao.conversaId)}`);
    else if (cartao.pacienteId) onAbrirPaciente(cartao.pacienteId);
  }

  const filtrar = useMemo(() => {
    const termo = normalizar(busca.trim());
    return (lista: CartaoFunil[] | null) => (lista && termo ? lista.filter((c) => normalizar(c.nome).includes(termo)) : lista);
  }, [busca]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-4 flex shrink-0 items-center gap-3">
        <input
          type="text"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar por nome..."
          className="w-full max-w-sm rounded-lg border border-border bg-surface px-3 py-2 text-fg outline-none placeholder:text-muted focus:border-gold focus:ring-2 focus:ring-gold/20"
        />
        {salvando && <span className="text-sm text-muted">Salvando...</span>}
      </div>

      {erro && <p className="mb-3 shrink-0 rounded-lg bg-red/10 px-3 py-2 text-sm text-red">{erro}</p>}

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pb-2">
        {!dados && !erro && <p className="text-sm text-muted">Carregando funil...</p>}
        {dados && (
          <>
            <Faixa
              titulo="Leads"
              faixa="leads"
              etapas={ETAPAS_LEAD}
              cartoes={filtrar(dados.leads)}
              semPermissao={dados.erroLeads}
              onSoltar={aoSoltar}
              onAbrir={abrir}
            />
            <Faixa
              titulo="Pacientes"
              faixa="pacientes"
              etapas={ETAPAS_PACIENTE}
              cartoes={filtrar(dados.pacientes)}
              semPermissao={dados.erroPacientes}
              onSoltar={aoSoltar}
              onAbrir={abrir}
            />
          </>
        )}
      </div>

      {pendente && (
        <div className="fixed inset-x-0 bottom-0 top-16 z-50 flex items-center justify-center bg-black/60 px-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const mov = pendente;
              setPendente(null);
              mover(mov.cartao, mov.etapa, motivo.trim());
            }}
            className="w-full max-w-md rounded-xl border border-border bg-surface p-6 shadow-lg"
          >
            <h2 className="mb-1 font-serif text-lg font-semibold text-fg">Mover para {ROTULO_ETAPA[pendente.etapa]}</h2>
            <p className="mb-4 text-sm text-muted">{pendente.cartao.nome}</p>
            <label className="mb-1 block text-sm font-medium text-fg">Motivo (opcional)</label>
            <input
              autoFocus
              value={motivo}
              maxLength={MAX_CARACTERES_MOTIVO}
              onChange={(e) => setMotivo(e.target.value)}
              placeholder="Ex.: achou caro, viajando..."
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-fg outline-none placeholder:text-muted focus:border-gold focus:ring-2 focus:ring-gold/20"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendente(null)}
                className="rounded-lg px-4 py-2 text-sm font-medium text-muted hover:bg-bg"
              >
                Cancelar
              </button>
              <button type="submit" className="rounded-lg bg-gold px-4 py-2 text-sm font-medium text-bg hover:brightness-110">
                Mover
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function Faixa({
  titulo,
  faixa,
  etapas,
  cartoes,
  semPermissao,
  onSoltar,
  onAbrir,
}: {
  titulo: string;
  faixa: FaixaFunil;
  etapas: readonly EtapaFunil[];
  cartoes: CartaoFunil[] | null;
  semPermissao: string | null;
  onSoltar: (cartao: CartaoFunil, etapa: EtapaFunil) => void;
  onAbrir: (cartao: CartaoFunil) => void;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  // Um DndContext por faixa: não dá para soltar um cartão na outra faixa.
  // arrastouRef evita que o clique do fim do arrasto abra o cartão.
  const arrastouRef = useRef(false);
  // Cópia do cartão desenhada por cima de tudo enquanto arrasta (as colunas
  // rolam por dentro e cortariam o cartão original).
  const [ativo, setAtivo] = useState<CartaoFunil | null>(null);

  function aoTerminar(evento: DragEndEvent) {
    setAtivo(null);
    setTimeout(() => {
      arrastouRef.current = false;
    }, 0);
    const cartao = cartoes?.find((c) => c.chave === evento.active.id);
    const destino = evento.over?.id;
    if (!cartao || typeof destino !== "string") return;
    const etapa = destino.slice(faixa.length + 1) as EtapaFunil;
    if (etapas.includes(etapa)) onSoltar(cartao, etapa);
  }

  return (
    <section>
      <h2 className="mb-2 font-serif text-lg font-semibold text-fg">{titulo}</h2>
      {semPermissao ? (
        <p className="rounded-lg border border-border bg-surface px-4 py-3 text-sm text-muted">{semPermissao}</p>
      ) : (
        <div className="overflow-x-auto">
          <DndContext
            sensors={sensors}
            onDragStart={(evento) => {
              arrastouRef.current = true;
              setAtivo(cartoes?.find((c) => c.chave === evento.active.id) ?? null);
            }}
            onDragEnd={aoTerminar}
            onDragCancel={() => {
              arrastouRef.current = false;
              setAtivo(null);
            }}
          >
            <div className="grid min-w-[900px] grid-cols-4 gap-3">
              {etapas.map((etapa) => (
                <Coluna
                  key={etapa}
                  faixa={faixa}
                  etapa={etapa}
                  cartoes={(cartoes ?? []).filter((c) => c.etapa === etapa)}
                  onAbrir={(c) => {
                    if (!arrastouRef.current) onAbrir(c);
                  }}
                />
              ))}
            </div>
            <DragOverlay>{ativo ? <ConteudoCartao cartao={ativo} arrastando /> : null}</DragOverlay>
          </DndContext>
        </div>
      )}
    </section>
  );
}

function Coluna({
  faixa,
  etapa,
  cartoes,
  onAbrir,
}: {
  faixa: FaixaFunil;
  etapa: EtapaFunil;
  cartoes: CartaoFunil[];
  onAbrir: (cartao: CartaoFunil) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${faixa}:${etapa}` });
  return (
    <div
      ref={setNodeRef}
      className={`flex max-h-[440px] flex-col rounded-xl border bg-surface ${isOver ? "border-gold" : "border-border"}`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2">
        <p className="text-sm font-semibold text-fg">{ROTULO_ETAPA[etapa]}</p>
        <span className="rounded-full bg-bg px-2 py-0.5 text-xs font-medium text-muted">{cartoes.length}</span>
      </div>
      <div className="min-h-[80px] flex-1 space-y-2 overflow-y-auto p-2">
        {cartoes.length === 0 && <p className="px-1 py-2 text-xs text-muted">Nenhum cartão</p>}
        {cartoes.map((c) => (
          <Cartao key={c.chave} cartao={c} onAbrir={onAbrir} />
        ))}
      </div>
    </div>
  );
}

function Cartao({ cartao, onAbrir }: { cartao: CartaoFunil; onAbrir: (cartao: CartaoFunil) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: cartao.chave });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={() => onAbrir(cartao)}
      className={isDragging ? "opacity-30" : ""}
    >
      <ConteudoCartao cartao={cartao} />
    </div>
  );
}

function ConteudoCartao({ cartao, arrastando = false }: { cartao: CartaoFunil; arrastando?: boolean }) {
  return (
    <div
      className={`rounded-lg border bg-bg px-3 py-2 text-left ${
        arrastando ? "cursor-grabbing border-gold shadow-lg" : "cursor-grab border-border hover:border-gold/60"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="truncate text-sm font-medium text-fg">{cartao.nome}</p>
        <div className="flex shrink-0 gap-1">
          {cartao.mensagemNova && (
            <span className="rounded bg-green/10 px-1.5 py-0.5 text-[10px] font-medium text-green">mensagem nova</span>
          )}
          {cartao.manual && (
            <span className="rounded bg-gold/10 px-1.5 py-0.5 text-[10px] font-medium text-gold" title="Movido à mão">
              manual
            </span>
          )}
        </div>
      </div>
      <p className="truncate text-xs text-muted">{cartao.subtitulo}</p>
      {cartao.data && (
        <p className="text-xs text-muted">
          {cartao.rotuloData}: {formatarData(cartao.data)}
        </p>
      )}
      {cartao.motivo && <p className="mt-1 truncate text-xs italic text-muted">{cartao.motivo}</p>}
    </div>
  );
}
