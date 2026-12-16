// Pré-visualização da semana de destino no modal "Empurrar sessões"
// (EmpurrarModal). Só exibição: a regra de empurrar continua na rota.
// Trabalha com a data de calendário (ano/mês/dia de São Paulo) e soma dias
// em UTC puro, sem fuso, para não errar o dia.

export interface DataCalendario {
  ano: number;
  mes: number; // 1-12
  dia: number;
}

function somarDias(d: DataCalendario, dias: number): DataCalendario {
  const t = new Date(Date.UTC(d.ano, d.mes - 1, d.dia + dias));
  return { ano: t.getUTCFullYear(), mes: t.getUTCMonth() + 1, dia: t.getUTCDate() };
}

const dd = (n: number) => String(n).padStart(2, "0");
const ddmm = (d: DataCalendario) => `${dd(d.dia)}/${dd(d.mes)}`;

// segundaBase: segunda-feira da semana base. Destino = base + semanas × 7
// (segunda) até +4 dias (sexta). O ano aparece no fim quando a segunda de
// destino é de outro ano que a base.
export function textoSemanaDestino(segundaBase: DataCalendario, semanas: number): string {
  const inicio = somarDias(segundaBase, semanas * 7);
  const fim = somarDias(inicio, 4);
  const ano = inicio.ano !== segundaBase.ano ? `/${fim.ano}` : "";
  const intervalo = `${ddmm(inicio)} a ${ddmm(fim)}${ano}`;
  return semanas === 0 ? `semana atual · ${intervalo}` : intervalo;
}
