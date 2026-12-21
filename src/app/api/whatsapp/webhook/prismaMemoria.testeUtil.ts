/* eslint-disable @typescript-eslint/no-explicit-any -- payloads da Meta e Prisma falso nos testes */
// Banco em memória para os testes do webhook (route.test.ts): só o pedaço do
// Prisma que o webhook e as IAs lead/paciente usam. Filtros suportados:
// igualdade, null, { not, in, notIn, gt, gte, lt, lte } e OR. Chave única
// em MensagemWhatsapp.wamid (erro P2002, como o Prisma).

type Linha = Record<string, any>;

function casa(valor: any, cond: any): boolean {
  if (cond === null || typeof cond !== "object" || cond instanceof Date) {
    if (cond instanceof Date) return valor instanceof Date && valor.getTime() === cond.getTime();
    return (valor ?? null) === cond;
  }
  if ("not" in cond && casa(valor, cond.not)) return false;
  if ("in" in cond && !cond.in.includes(valor)) return false;
  if ("notIn" in cond && cond.notIn.includes(valor)) return false;
  const t = (v: any) => (v instanceof Date ? v.getTime() : v);
  if ("gt" in cond && !(valor != null && t(valor) > t(cond.gt))) return false;
  if ("gte" in cond && !(valor != null && t(valor) >= t(cond.gte))) return false;
  if ("lt" in cond && !(valor != null && t(valor) < t(cond.lt))) return false;
  if ("lte" in cond && !(valor != null && t(valor) <= t(cond.lte))) return false;
  return true;
}

function filtra(linha: Linha, where: any = {}): boolean {
  return Object.entries(where).every(([campo, cond]) => {
    if (campo === "OR") return (cond as any[]).some((w) => filtra(linha, w));
    if (campo === "AND") return (cond as any[]).every((w) => filtra(linha, w));
    return casa(linha[campo], cond);
  });
}

function ordena(linhas: Linha[], orderBy: any): Linha[] {
  const regras: [string, "asc" | "desc"][] = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).map(
    (o: any) => Object.entries(o)[0] as [string, "asc" | "desc"]
  );
  const t = (v: any) => (v instanceof Date ? v.getTime() : v);
  return [...linhas].sort((a, b) => {
    for (const [campo, dir] of regras) {
      if (t(a[campo]) < t(b[campo])) return dir === "asc" ? -1 : 1;
      if (t(a[campo]) > t(b[campo])) return dir === "asc" ? 1 : -1;
    }
    return 0;
  });
}

function tabela(nome: string, opcoes: { unicos?: string[]; padrao?: () => Linha } = {}) {
  const linhas: Linha[] = [];
  let seq = 0;
  const copia = (l: Linha | undefined) => (l ? { ...l } : null);
  return {
    linhas,
    async findUnique({ where }: any) {
      return copia(linhas.find((l) => filtra(l, where)));
    },
    async findFirst({ where, orderBy }: any = {}) {
      return copia(ordena(linhas.filter((l) => filtra(l, where)), orderBy)[0]);
    },
    async findMany({ where, orderBy, take }: any = {}) {
      const r = ordena(linhas.filter((l) => filtra(l, where)), orderBy).map((l) => ({ ...l }));
      return take ? r.slice(0, take) : r;
    },
    async create({ data }: any) {
      for (const campo of opcoes.unicos ?? []) {
        if (data[campo] != null && linhas.some((l) => l[campo] === data[campo])) {
          throw Object.assign(new Error(`Unique constraint failed on ${nome}.${campo}`), { code: "P2002" });
        }
      }
      seq++;
      const linha = { ...(opcoes.padrao?.() ?? {}), id: `${nome}${String(seq).padStart(4, "0")}`, criadoEm: new Date(), ...data };
      linhas.push(linha);
      return { ...linha };
    },
    async update({ where, data }: any) {
      const l = linhas.find((x) => filtra(x, where));
      if (!l) throw new Error(`${nome}.update: não encontrado`);
      Object.assign(l, data);
      return { ...l };
    },
    async updateMany({ where, data }: any) {
      const alvo = linhas.filter((x) => filtra(x, where));
      for (const l of alvo) Object.assign(l, data);
      return { count: alvo.length };
    },
  };
}

export function criarPrismaMemoria() {
  return {
    clinica: tabela("clinica"),
    canalWhatsApp: tabela("canal"),
    paciente: tabela("paciente"),
    conversaWhatsapp: tabela("conversa", {
      padrao: () => ({
        estado: "aberta",
        pacienteId: null,
        leadOrigem: null,
        leadNome: null,
        leadCta: null,
        contatoNome: null,
        zeradoEm: null,
        iaProcessandoEm: null,
        iaProcessandoPor: null,
      }),
    }),
    mensagemWhatsapp: tabela("msg", { unicos: ["wamid"], padrao: () => ({ respondidaPorIa: false, agendamentoId: null }) }),
  };
}
