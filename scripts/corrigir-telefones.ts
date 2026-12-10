// Revisão dos telefones gravados (ARCHITECTURE.md §10.21).
//
// Uso:
//   npx tsx scripts/corrigir-telefones.ts              → só lista (padrão, nada é alterado)
//   npx tsx scripts/corrigir-telefones.ts --executar   → grava Paciente.telefone em E.164
//
// Lista:
// 1. Pacientes cujo telefone muda com a regra nova (analisarTelefone):
//    - "ENVIO ERRADO": a regra antiga mandava para outro número (ex.:
//      "+1 (407) 308-1482" ia para 5514073081482);
//    - "ESTRANGEIRO": número válido de fora do Brasil;
//    - "FORMATO": mesmo número, só passa a ser gravado em E.164 sem "+";
//    - "INVÁLIDO": a biblioteca não valida (fica como está, corrigir à mão).
// 2. Conversas do WhatsApp com "55" a mais na frente de número estrangeiro
//    (ex.: 5514073081482) e o que foi enviado para elas.
//    Conversas nunca são alteradas pelo script (histórico).
//
// --executar só atualiza Paciente.telefone dos casos ENVIO ERRADO, ESTRANGEIRO
// e FORMATO, depois de gravar backup em scripts/_backup-telefones-<ts>.json
// (nunca commitado, ver .gitignore). Leitura/escrita via DIRECT_URL.
import "dotenv/config";
import fs from "node:fs";
import pg from "pg";
import { analisarTelefone, temFormatoBrasileiro } from "../src/lib/whatsapp/telefone";

const executar = process.argv.includes("--executar");

// Regra antiga (até 2026-12-10), só para mostrar para onde os envios iam.
function normalizacaoAntiga(bruto: string): string | null {
  const d = bruto.replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if (d.length === 12 || d.length === 13) return d;
  return null;
}

// "55" + número estrangeiro válido → o número certo; senão null.
function numeroComBugDo55(telefone: string): string | null {
  const d = telefone.replace(/\D/g, "");
  if (!d.startsWith("55") || analisarTelefone(`+${d}`)?.valido || temFormatoBrasileiro(d.slice(2))) return null;
  const resto = analisarTelefone(`+${d.slice(2)}`);
  return resto?.valido && resto.pais !== "BR" ? resto.e164 : null;
}

type Categoria = "ENVIO ERRADO" | "ESTRANGEIRO" | "FORMATO" | "INVÁLIDO";

async function main() {
  const client = new pg.Client({ connectionString: process.env.DIRECT_URL });
  await client.connect();
  try {
    const pacientes = (
      await client.query<{ id: string; nome: string; telefone: string; clinicaId: string }>(
        `SELECT id, nome, telefone, "clinicaId" FROM "Paciente" WHERE telefone IS NOT NULL AND btrim(telefone) <> '' ORDER BY nome`
      )
    ).rows;

    const mudancas: { id: string; nome: string; atual: string; novo: string | null; pais: string | null; antigo: string | null; categoria: Categoria }[] = [];
    for (const p of pacientes) {
      const a = analisarTelefone(p.telefone);
      const antigo = normalizacaoAntiga(p.telefone);
      if (!a?.valido) {
        mudancas.push({ id: p.id, nome: p.nome, atual: p.telefone, novo: null, pais: null, antigo, categoria: "INVÁLIDO" });
        continue;
      }
      let categoria: Categoria | null = null;
      if (antigo !== a.e164) categoria = "ENVIO ERRADO";
      else if (a.pais !== "BR" && p.telefone !== a.e164) categoria = "ESTRANGEIRO";
      else if (p.telefone !== a.e164) categoria = "FORMATO";
      else if (a.pais !== "BR") categoria = "ESTRANGEIRO"; // já em E.164, só informativo
      if (categoria) mudancas.push({ id: p.id, nome: p.nome, atual: p.telefone, novo: a.e164, pais: a.pais, antigo, categoria });
    }

    const ordem: Categoria[] = ["ENVIO ERRADO", "ESTRANGEIRO", "INVÁLIDO", "FORMATO"];
    console.log(`\n== Pacientes: ${pacientes.length} com telefone, ${mudancas.length} na lista`);
    for (const cat of ordem) {
      const itens = mudancas.filter((m) => m.categoria === cat);
      console.log(`\n-- ${cat} (${itens.length})`);
      for (const m of itens) {
        console.log(
          `  ${m.id}  ${m.nome}  |  gravado: "${m.atual}"  →  novo: ${m.novo ?? "(fica como está)"}${m.pais ? ` [${m.pais}]` : ""}` +
            (m.categoria === "ENVIO ERRADO" ? `  |  regra antiga enviava para: ${m.antigo ?? "(não enviava)"}` : "")
        );
      }
    }

    const conversas = (
      await client.query<{ id: string; telefone: string; modo: string; canal: boolean; pacienteId: string | null; nome: string | null }>(
        `SELECT c.id, c.telefone, c.modo, c."canalWhatsAppId" IS NOT NULL AS canal, c."pacienteId", p.nome
           FROM "ConversaWhatsapp" c LEFT JOIN "Paciente" p ON p.id = c."pacienteId"`
      )
    ).rows;
    // Suspeita = o bug: "55" na frente de um número estrangeiro válido
    // (5514073081482 = 55 + 14073081482). Celular BR antigo sem o nono dígito
    // (ex.: 554799124403) é o ID real da Meta e não entra aqui.
    const suspeitas = conversas.filter((c) => numeroComBugDo55(c.telefone) !== null);
    console.log(`\n== Conversas com "55" a mais na frente de número estrangeiro: ${suspeitas.length} de ${conversas.length} (não são alteradas)`);
    for (const c of suspeitas) {
      const envios = (
        await client.query<{ tipo: string; n: string; ultima: Date }>(
          `SELECT tipo, count(*) n, max("criadoEm") ultima FROM "MensagemWhatsapp" WHERE "conversaId" = $1 AND direcao = 'saida' GROUP BY tipo ORDER BY 3 DESC`,
          [c.id]
        )
      ).rows;
      const entradas = (await client.query<{ n: string }>(`SELECT count(*) n FROM "MensagemWhatsapp" WHERE "conversaId" = $1 AND direcao = 'entrada'`, [c.id])).rows[0].n;
      console.log(
        `  ${c.id}  ${c.telefone} (certo: ${numeroComBugDo55(c.telefone)})  ${c.modo}${c.canal ? " (consultório)" : " (agenda)"}  paciente: ${c.nome ?? "-"}  |  entradas: ${entradas}  |  envios: ` +
          (envios.map((e) => `${e.tipo}×${e.n} (último ${e.ultima.toISOString().slice(0, 10)})`).join(", ") || "nenhum")
      );
    }

    const aplicar = mudancas.filter((m) => m.novo && m.novo !== m.atual);
    console.log(`\n== ${aplicar.length} paciente(s) seriam gravados em E.164 com --executar.`);
    if (!executar) {
      console.log("Nada foi alterado (rode com --executar depois de aprovar a lista).");
      return;
    }

    const arquivo = `scripts/_backup-telefones-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
    fs.writeFileSync(arquivo, JSON.stringify(aplicar.map(({ id, nome, atual, novo }) => ({ id, nome, atual, novo })), null, 2));
    console.log(`Backup: ${arquivo}`);
    await client.query("BEGIN");
    for (const m of aplicar) {
      await client.query(`UPDATE "Paciente" SET telefone = $1 WHERE id = $2 AND telefone = $3`, [m.novo, m.id, m.atual]);
    }
    await client.query("COMMIT");
    console.log(`${aplicar.length} paciente(s) atualizados.`);
  } catch (erro) {
    await client.query("ROLLBACK").catch(() => {});
    throw erro;
  } finally {
    await client.end();
  }
}

main().catch((erro) => {
  console.error(erro);
  process.exit(1);
});
