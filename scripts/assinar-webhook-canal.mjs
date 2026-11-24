// Liga o webhook da WABA de um CanalWhatsApp (Coexistência, ARCHITECTURE.md
// §10.15): POST /{wabaId}/subscribed_apps com o accessToken do próprio canal
// e depois GET /{wabaId}/subscribed_apps para confirmar.
//
// Uso:
//   node --env-file=.env scripts/assinar-webhook-canal.mjs <phoneNumberId>
//
// Não muda CanalWhatsApp.ativo: com o canal inativo, o webhook responde 200
// sem processar. Ativar é outro passo (scripts/ativar-canal.mjs).
// O token nunca é impresso: só status HTTP, código/mensagem de erro da Meta e
// a lista de apps assinados.
import pg from "pg";

const GRAPH = "https://graph.facebook.com/v25.0";

function abortar(mensagem) {
  console.error(`ABORTADO: ${mensagem}`);
  process.exit(1);
}

const [phoneNumberId] = process.argv.slice(2);
if (!phoneNumberId || !/^\d+$/.test(phoneNumberId)) {
  abortar("informe o phoneNumberId (só dígitos). Ex.: node --env-file=.env scripts/assinar-webhook-canal.mjs 104795336055685");
}

const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!connectionString) abortar("DIRECT_URL/DATABASE_URL não definida.");

const client = new pg.Client({ connectionString });
await client.connect();
let canal;
try {
  const { rows } = await client.query(
    `SELECT id, "clinicaId", "wabaId", "phoneNumberId", "accessToken", ativo
       FROM "CanalWhatsApp" WHERE "phoneNumberId" = $1`,
    [phoneNumberId]
  );
  canal = rows[0];
} finally {
  await client.end();
}
if (!canal) abortar(`nenhum CanalWhatsApp com phoneNumberId ${phoneNumberId}.`);

console.log(
  `Canal ${canal.id} | clínica ${canal.clinicaId} | WABA ${canal.wabaId} | ` +
    `phoneNumberId ${canal.phoneNumberId} | ativo ${canal.ativo}`
);

const headers = { Authorization: `Bearer ${canal.accessToken}` };

// Resposta da Meta sem nada que possa conter o token.
function resumoErro(corpo, status) {
  const e = corpo?.error;
  return e ? `HTTP ${status} code=${e.code} subcode=${e.error_subcode ?? "-"} message=${e.message}` : `HTTP ${status}`;
}

async function chamar(metodo) {
  const resp = await fetch(`${GRAPH}/${canal.wabaId}/subscribed_apps`, { method: metodo, headers });
  const corpo = await resp.json().catch(() => null);
  return { resp, corpo };
}

const assinatura = await chamar("POST");
if (!assinatura.resp.ok) abortar(`POST subscribed_apps falhou: ${resumoErro(assinatura.corpo, assinatura.resp.status)}`);
console.log(`POST /${canal.wabaId}/subscribed_apps: success=${assinatura.corpo?.success}`);

const conferencia = await chamar("GET");
if (!conferencia.resp.ok) abortar(`GET subscribed_apps falhou: ${resumoErro(conferencia.corpo, conferencia.resp.status)}`);
const apps = conferencia.corpo?.data ?? [];
console.log(`GET /${canal.wabaId}/subscribed_apps: ${apps.length} app(s) assinado(s)`);
for (const app of apps) {
  const dados = app.whatsapp_business_api_data ?? app;
  console.log(`  - ${dados.name ?? "(sem nome)"} | id ${dados.id ?? "-"}`);
}
