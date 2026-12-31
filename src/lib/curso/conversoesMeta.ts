import { createHash } from "node:crypto";
const META_API_VERSION = "v25.0";

// Evento Purchase pelo servidor (API de Conversões da Meta), ARCHITECTURE.md
// §18. Cobre quem paga e fecha a tela sem clicar em "Continuar" (aí a página de
// obrigado não abre). Mesmo event_id (o pedido) da página: a Meta descarta o
// repetido. Opcional: só roda com CURSO_META_PIXEL_IDS (ids separados por
// vírgula) e CURSO_META_CAPI_TOKEN (token gerado no Gerenciador de Eventos).
// Nunca lança; nunca logar o token nem dados do aluno.

type Env = Record<string, string | undefined>;

const sha256 = (t: string) => createHash("sha256").update(t).digest("hex");

export interface CompraMeta {
  pedido: string;
  email: string;
  telefone: string; // E.164 sem "+"
  nome: string;
  valorCentavos: number;
  pagoEm: Date;
}

export function corpoEventoCompra(c: CompraMeta, testCode?: string): Record<string, unknown> {
  const [primeiro, ...resto] = c.nome.trim().toLowerCase().split(/\s+/);
  const user_data: Record<string, unknown> = {
    em: [sha256(c.email.trim().toLowerCase())],
    ph: [sha256(c.telefone.replace(/\D/g, ""))],
    country: [sha256("br")],
  };
  if (primeiro) user_data.fn = [sha256(primeiro)];
  if (resto.length) user_data.ln = [sha256(resto[resto.length - 1])];
  return {
    data: [
      {
        event_name: "Purchase",
        event_time: Math.floor(c.pagoEm.getTime() / 1000),
        event_id: c.pedido,
        action_source: "website",
        event_source_url: "https://pamelarachid.com.br/obrigado-voz-exponencial/",
        user_data,
        custom_data: { currency: "BRL", value: c.valorCentavos / 100, content_name: "Curso Voz Exponencial", order_id: c.pedido },
      },
    ],
    ...(testCode ? { test_event_code: testCode } : {}),
  };
}

export async function enviarCompraParaMeta(c: CompraMeta, env: Env = process.env): Promise<void> {
  const token = env.CURSO_META_CAPI_TOKEN?.trim();
  const pixels = (env.CURSO_META_PIXEL_IDS ?? "").split(",").map((p) => p.trim()).filter((p) => /^\d+$/.test(p));
  if (!token || pixels.length === 0) return;
  const corpo = JSON.stringify(corpoEventoCompra(c, env.CURSO_META_TEST_EVENT_CODE?.trim() || undefined));
  for (const pixel of pixels) {
    try {
      const r = await fetch(`https://graph.facebook.com/${META_API_VERSION}/${pixel}/events?access_token=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: corpo,
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) console.error("[curso meta] Purchase recusado", { pixel, status: r.status, corpo: (await r.text()).slice(0, 300) });
    } catch (erro) {
      console.error("[curso meta] falha ao enviar Purchase", { pixel, erro: String((erro as Error)?.message ?? erro) });
    }
  }
}
