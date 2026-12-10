import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

// Telefone em E.164 só com dígitos, sem "+" (ex.: 5511999999999, 14073081482):
// é como gravamos, como a Meta manda no "from"/"wa_id" e como enviamos no "to".
// ARCHITECTURE.md §10.21.
//
// Regras (analisarTelefone):
// 1. Com "+" (ou "00") na frente: o número traz o código do país e ele é
//    mantido ("+1 (407) 308-1482" → 14073081482).
// 2. Sem código, 10 ou 11 dígitos: Brasil ("11 99999-9999" → 5511999999999).
//    Se não tiver nem formato brasileiro (DDD + número) e for válido com código
//    de país (ex.: "14073081482", EUA), mantém o país.
// 3. 12 dígitos ou mais sem "+": já vem com código de país (formato da Meta).
// Até 2026-12-10 a regra 2 prefixava 55 em qualquer número de 10-11 dígitos,
// inclusive "+1 (407) 308-1482" → 5514073081482 (envio para número errado).
//
// Compatibilidade: números com cara de E.164 que a biblioteca não valida
// (ex.: celular BR antigo sem o nono dígito, com 55) continuam aceitos por
// normalizarTelefoneE164, como antes, marcados com valido=false. O cadastro
// exige valido=true (validarTelefoneCadastro).

export interface TelefoneAnalisado {
  e164: string; // só dígitos, sem "+"
  pais: CountryCode | null; // ISO 3166 (BR, US...), null se desconhecido
  valido: boolean; // número válido segundo a libphonenumber
}

function analisarInternacional(digitos: string): TelefoneAnalisado | null {
  const n = parsePhoneNumberFromString(`+${digitos}`);
  if (!n?.isValid()) return null;
  return { e164: n.number.slice(1), pais: n.country ?? null, valido: true };
}

// DDDs brasileiros em uso.
const DDDS_BR = new Set(
  "11 12 13 14 15 16 17 18 19 21 22 24 27 28 31 32 33 34 35 37 38 41 42 43 44 45 46 47 48 49 51 53 54 55 61 62 63 64 65 66 67 68 69 71 73 74 75 77 79 81 82 83 84 85 86 87 88 89 91 92 93 94 95 96 97 98 99".split(" ")
);

// 10-11 dígitos com formato de número brasileiro sem DDI: DDD válido e, com
// 11 dígitos, o 9 do celular; com 10, fixo ou celular antigo (sem o nono
// dígito, começando de 2 a 9). Esses nunca são lidos como de outro país
// (ex.: "(47) 9912-4403" é Joinville, não Noruega +47).
export function temFormatoBrasileiro(digitos: string): boolean {
  if (!DDDS_BR.has(digitos.slice(0, 2))) return false;
  if (digitos.length === 11) return digitos[2] === "9";
  return digitos.length === 10 && digitos[2] >= "2";
}

export function analisarTelefone(bruto: string | null | undefined): TelefoneAnalisado | null {
  const texto = String(bruto ?? "").trim();
  let digitos = texto.replace(/\D/g, "");
  if (!digitos) return null;

  const explicito = texto.startsWith("+") || texto.startsWith("00");
  if (explicito) {
    if (texto.startsWith("00")) digitos = digitos.slice(2);
    const intl = analisarInternacional(digitos);
    if (intl) return intl;
    // Legado: E.164 com cara de válido que a biblioteca recusa.
    if (digitos.length < 12 || digitos.length > 13) return null;
    return { e164: digitos, pais: digitos.startsWith("55") ? "BR" : null, valido: false };
  }

  // "0" de discagem nacional na frente (ex.: 011 99999-9999).
  if (digitos.startsWith("0")) digitos = digitos.replace(/^0+/, "");

  if (digitos.length === 10 || digitos.length === 11) {
    const br = parsePhoneNumberFromString(digitos, "BR");
    if (br?.isValid()) return { e164: br.number.slice(1), pais: "BR", valido: true };
    // Fora do formato brasileiro, pode ser número com código de país sem o
    // "+" (ex.: 14073081482, EUA).
    const intl = temFormatoBrasileiro(digitos) ? null : analisarInternacional(digitos);
    if (intl) return intl;
    return { e164: `55${digitos}`, pais: "BR", valido: false }; // legado
  }

  const intl = analisarInternacional(digitos);
  if (intl) return intl;
  if (digitos.length === 12 || digitos.length === 13) {
    return { e164: digitos, pais: digitos.startsWith("55") ? "BR" : null, valido: false }; // legado
  }
  return null;
}

// Para envio e comparação: E.164 só dígitos, ou null se não dá para enviar.
export function normalizarTelefoneE164(telefoneBruto: string): string | null {
  return analisarTelefone(telefoneBruto)?.e164 ?? null;
}

export const ERRO_TELEFONE_INVALIDO =
  'Telefone inválido. Para números do Brasil, use DDD + número (ex.: 11 99999-9999). Para outros países, comece com "+" e o código do país (ex.: +1 407 308-1482).';

// Cadastro/edição: vazio é permitido (telefone é opcional); preenchido precisa
// ser válido. Devolve o valor a gravar (E.164 sem "+").
export function validarTelefoneCadastro(
  bruto: string | null | undefined
): { ok: true; e164: string | null; pais: CountryCode | null } | { ok: false; erro: string } {
  if (!String(bruto ?? "").trim()) return { ok: true, e164: null, pais: null };
  const a = analisarTelefone(bruto);
  if (!a?.valido) return { ok: false, erro: ERRO_TELEFONE_INVALIDO };
  return { ok: true, e164: a.e164, pais: a.pais };
}

// Valor a gravar no cadastro: E.164 sem "+", ou null se vazio. `atual` é o
// valor já gravado: se o recebido for igual a ele (ou à sua exibição), passa
// sem validar (válido vira E.164; fora do padrão fica como está), para não travar a edição de outros campos de
// cadastros antigos fora do padrão.
export function telefoneParaGravar(
  recebido: unknown,
  atual?: string | null
): { ok: true; valor: string | null } | { ok: false; erro: string } {
  const texto = recebido === null || recebido === undefined ? "" : String(recebido).trim();
  if (atual && (texto === atual.trim() || texto === formatarTelefoneExibicao(atual))) {
    const a = analisarTelefone(atual);
    return { ok: true, valor: a?.valido ? a.e164 : atual };
  }
  const v = validarTelefoneCadastro(texto);
  return v.ok ? { ok: true, valor: v.e164 } : v;
}

// Importações (planilha, formulário de anamnese): número válido vira E.164;
// fora do padrão fica como veio (não bloqueia a importação, o script de
// correção e a edição do cadastro tratam depois). Vazio → null.
export function telefoneParaImportar(bruto: string | null | undefined): string | null {
  const texto = String(bruto ?? "").trim();
  if (!texto) return null;
  const a = analisarTelefone(texto);
  return a?.valido ? a.e164 : texto;
}

// Exibição: Brasil no formato nacional "(11) 99999-9999"; outros países no
// internacional "+1 407 308 1482". Inválido/legado: como está gravado.
export function formatarTelefoneExibicao(armazenado: string | null | undefined): string {
  const texto = String(armazenado ?? "").trim();
  const a = analisarTelefone(texto);
  if (!a?.valido) return texto;
  const n = parsePhoneNumberFromString(`+${a.e164}`)!;
  return a.pais === "BR" ? n.formatNational() : n.formatInternational();
}

// Bandeira (emoji) do país, a partir do ISO 3166.
export function bandeiraPais(pais: string | null | undefined): string {
  if (!pais || !/^[A-Z]{2}$/.test(pais)) return "";
  return String.fromCodePoint(...[...pais].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

// Telefone vindo da Meta ("from", "wa_id", "recipient_id"): sempre com código
// de país, só dígitos. Lido como internacional; se a biblioteca não validar,
// usa os dígitos como vieram (a Meta é a fonte da verdade).
export function telefoneMetaE164(telefoneMeta: string): string | null {
  const digitos = String(telefoneMeta ?? "").replace(/\D/g, "");
  if (!digitos) return null;
  return analisarInternacional(digitos)?.e164 ?? digitos;
}

// País do número E.164 (só dígitos), ou null.
export function paisDoTelefone(e164: string | null | undefined): CountryCode | null {
  const a = analisarTelefone(e164 ? `+${String(e164).replace(/\D/g, "")}` : "");
  return a?.valido ? a.pais : null;
}
