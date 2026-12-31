import { extrairUrlCheckout } from "@/lib/curso/regras";

// Checkout integrado da InfinitePay (https://www.infinitepay.io/checkout-documentacao).
// Sem API Key: a conta é identificada pela InfiniteTag (handle, sem o "$").
const BASE = "https://api.checkout.infinitepay.io";
const TIMEOUT_MS = 10_000;

export interface CriarLinkParams {
  handle: string;
  pedido: string;
  descricao: string;
  precoCentavos: number;
  webhookUrl: string;
  redirectUrl: string | null;
  cliente: { nome: string; email: string; telefone: string };
  // Chave de API (inchk_…, INFINITEPAY_API_KEY). Opcional: sem ela o link sai
  // sem as opções abaixo e o padrão da InfinitePay vale.
  apiKey?: string | null;
}

// Opções que só valem com chave de API: curso digital (sem endereço), link de
// um pagamento só, válido por 3 dias, taxas do parcelamento repassadas ao
// cliente em todas as parcelas.
export function opcoesDoLink(agora: Date): Record<string, unknown> {
  return {
    require_delivery_address: false,
    single_payment: true,
    assured_installments: 0,
    valid_until: new Date(agora.getTime() + 3 * 86_400_000).toISOString(),
  };
}

// Cria o link de pagamento. Nunca lança.
export async function criarLinkInfinitePay(
  p: CriarLinkParams
): Promise<{ ok: true; url: string } | { ok: false; erro: string }> {
  const corpo: Record<string, unknown> = {
    handle: p.handle,
    order_nsu: p.pedido,
    items: [{ description: p.descricao, price: p.precoCentavos, quantity: 1 }],
    webhook_url: p.webhookUrl,
    customer: { name: p.cliente.nome, email: p.cliente.email, phone_number: `+${p.cliente.telefone}` },
  };
  if (p.redirectUrl) corpo.redirect_url = p.redirectUrl;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (p.apiKey) {
    headers["X-Api-Key"] = p.apiKey;
    corpo.options = opcoesDoLink(new Date());
  }

  try {
    const resp = await fetch(`${BASE}/links`, {
      method: "POST",
      headers,
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const texto = await resp.text();
    let json: unknown = null;
    try {
      json = JSON.parse(texto);
    } catch {
      // resposta não JSON: cai no erro abaixo
    }
    const url = resp.ok ? extrairUrlCheckout(json) : null;
    if (!url) {
      console.error("[curso infinitepay] falha ao criar link", { status: resp.status, corpo: texto.slice(0, 500) });
      return { ok: false, erro: `HTTP ${resp.status}` };
    }
    return { ok: true, url };
  } catch (erro) {
    console.error("[curso infinitepay] erro de rede ao criar link", String((erro as Error)?.message ?? erro));
    return { ok: false, erro: "erro de rede" };
  }
}

export interface ResultadoConsulta {
  pago: boolean;
  valorPagoCentavos: number | null;
  parcelas: number | null;
  formaPagamento: string | null;
}

// Confere o pagamento na InfinitePay: o webhook não é assinado, então nada é
// liberado só com base nele. Nunca lança; erro = não confirmado.
export async function consultarPagamentoInfinitePay(p: {
  handle: string;
  pedido: string;
  transacaoNsu: string;
  slug: string;
  apiKey?: string | null;
}): Promise<ResultadoConsulta> {
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (p.apiKey) headers["X-Api-Key"] = p.apiKey;
    const resp = await fetch(`${BASE}/payment_check`, {
      method: "POST",
      headers,
      body: JSON.stringify({ handle: p.handle, order_nsu: p.pedido, transaction_nsu: p.transacaoNsu, slug: p.slug }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = (await resp.json().catch(() => null)) as Record<string, unknown> | null;
    const pago = resp.ok && json?.success === true && json?.paid === true;
    const valor = typeof json?.paid_amount === "number" ? json.paid_amount : null;
    const parcelas = typeof json?.installments === "number" ? json.installments : null;
    const formaPagamento = typeof json?.capture_method === "string" ? json.capture_method : null;
    if (!pago) console.error("[curso infinitepay] pagamento não confirmado", { pedido: p.pedido, status: resp.status, json });
    return { pago, valorPagoCentavos: valor, parcelas, formaPagamento };
  } catch (erro) {
    console.error("[curso infinitepay] erro de rede no payment_check", { pedido: p.pedido, erro: String(erro) });
    return { pago: false, valorPagoCentavos: null, parcelas: null, formaPagamento: null };
  }
}
