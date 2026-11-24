// Liga/desliga um CanalWhatsApp (ARCHITECTURE.md §10.15). Com ativo = true o
// webhook processa o número em modo LEAD; com false, responde 200 sem gravar.
//
// Uso:
//   node --env-file=.env scripts/ativar-canal.mjs <phoneNumberId> <true|false>
//
// Mostra o canal antes e depois. Nunca lê nem imprime o accessToken.
import pg from "pg";

function abortar(mensagem) {
  console.error(`ABORTADO: ${mensagem}`);
  console.error("Nada foi alterado.");
  process.exit(1);
}

const [phoneNumberId, valor] = process.argv.slice(2);
if (!phoneNumberId || !/^\d+$/.test(phoneNumberId) || !["true", "false"].includes(valor)) {
  abortar("uso: node --env-file=.env scripts/ativar-canal.mjs <phoneNumberId> <true|false>");
}
const ativo = valor === "true";

const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connectionString) abortar("DIRECT_URL/DATABASE_URL não definida.");

const COLUNAS = `id, "clinicaId", "wabaId", "phoneNumberId", ativo, "criadoEm"`;

function mostrar(rotulo, c) {
  console.log(
    `${rotulo}: canal ${c.id} | clínica ${c.clinicaId} | WABA ${c.wabaId} | ` +
      `phoneNumberId ${c.phoneNumberId} | ativo ${c.ativo}`
  );
}

const client = new pg.Client({ connectionString });
await client.connect();
try {
  const { rows } = await client.query(`SELECT ${COLUNAS} FROM "CanalWhatsApp" WHERE "phoneNumberId" = $1`, [
    phoneNumberId,
  ]);
  if (rows.length === 0) abortar(`nenhum CanalWhatsApp com phoneNumberId ${phoneNumberId}.`);
  mostrar("Antes ", rows[0]);

  const { rows: depois } = await client.query(
    `UPDATE "CanalWhatsApp" SET ativo = $2 WHERE "phoneNumberId" = $1 RETURNING ${COLUNAS}`,
    [phoneNumberId, ativo]
  );
  mostrar("Depois", depois[0]);
} catch (erro) {
  console.error("ERRO:", erro instanceof Error ? erro.message : erro);
  process.exitCode = 1;
} finally {
  await client.end();
}
