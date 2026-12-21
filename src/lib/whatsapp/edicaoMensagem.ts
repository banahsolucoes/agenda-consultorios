// Edição de mensagem pelo contato (2026-12-21, ARCHITECTURE.md §10.33). Na
// Coexistência a Meta manda a edição como uma mensagem nova (`type: "edit"`,
// wamid próprio) com `edit.original_message_id` e o conteúdo novo em
// `edit.message` (texto ou legenda de mídia). Quando não consegue entregar a
// edição, manda `type: "unsupported"` com `unsupported.type: "edit"`, sem
// conteúdo. Em nenhum dos casos a IA responde de novo: a edição no máximo
// atualiza o texto gravado da mensagem original. Puro, sem Prisma.

// Campos lidos de messages[] do webhook (o resto é ignorado).
export interface MensagemMeta {
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  edit?: { original_message_id?: string; message?: MensagemMeta };
  unsupported?: { type?: string };
  [campo: string]: unknown;
}

export type EntradaWebhook =
  | { tipo: "edicao"; wamidOriginal: string | null; textoNovo: string }
  | { tipo: "edicao_sem_conteudo" }
  | { tipo: "mensagem" };

// Texto de uma mensagem do webhook (mesma regra de sempre do webhook, mais a
// legenda de mídia, que pode ser o conteúdo editado).
export function textoDaMensagem(mensagem: MensagemMeta | undefined): string {
  switch (mensagem?.type) {
    case "text":
      return mensagem.text?.body ?? "";
    case "button":
      return mensagem.button?.text ?? "";
    case "interactive":
      return mensagem.interactive?.button_reply?.title ?? mensagem.interactive?.list_reply?.title ?? "";
    default:
      return "";
  }
}

function legendaDaMidia(mensagem: MensagemMeta | undefined): string {
  const tipo = mensagem?.type;
  const midia = tipo ? (mensagem?.[tipo] as { caption?: unknown } | undefined) : undefined;
  return typeof midia?.caption === "string" ? midia.caption : "";
}

export function classificarEntradaWebhook(mensagem: MensagemMeta): EntradaWebhook {
  if (mensagem?.type === "edit") {
    const editada = mensagem.edit?.message;
    return {
      tipo: "edicao",
      wamidOriginal: mensagem.edit?.original_message_id ?? null,
      textoNovo: (textoDaMensagem(editada) || legendaDaMidia(editada)).trim(),
    };
  }
  if (mensagem?.type === "unsupported" && mensagem.unsupported?.type === "edit") return { tipo: "edicao_sem_conteudo" };
  return { tipo: "mensagem" };
}
