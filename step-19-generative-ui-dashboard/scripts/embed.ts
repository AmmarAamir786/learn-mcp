// Loads the sample sales policies into companies, with embeddings from the real model.
// Use it with: npm run embed:live -- a=<company id> [b=<company id>]
//   "a" gets policies/company-a (discount limit 10%), "b" gets policies/company-b (limit 5%).
// It writes to each company's own database (shared, or its dedicated one).
import { Client } from "pg";
import { loadPolicies } from "./load-policies.ts";

const targets = process.argv.slice(2).map((arg) => arg.match(/^([ab])=(.+)$/));
if (!targets.length || targets.some((t) => !t)) throw new Error("Use it like: npm run embed:live -- a=<company id> b=<company id>");

async function connect(url: string | undefined) {
  if (!url) throw new Error("A database URL is missing from the env file.");
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error("Lost the database connection:", error.message));
  await client.connect();
  return client;
}

for (const [, label, orgId] of targets as RegExpMatchArray[]) {
  // Which database is this company's? The tenants table in the shared database says.
  const shared = await connect(process.env.DATABASE_URL);
  await shared.query("BEGIN");
  await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const tier = (await shared.query("SELECT tier FROM tenants WHERE org_id = $1", [orgId])).rows[0]?.tier ?? "shared";
  await shared.query("COMMIT");
  await shared.end();

  const client = await connect(tier === "dedicated" ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL);
  try {
    const loaded = await loadPolicies(client, orgId, `policies/company-${label}`, "workers-ai");
    console.log(`Company ${orgId} (${tier}): ${loaded.documents} documents, ${loaded.passages} rules, ${loaded.products} product descriptions embedded.`);
  } finally {
    await client.end();
  }
}
