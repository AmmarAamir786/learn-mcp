// Gives your own company a copy of the demo sales, so your signed-in account has something to ask about.
// Use it with: npm run db:seed -- <your company's ID>
// It puts the sales in the company's own database: the shared one, or its dedicated one.
import { Client } from "pg";
import { copyDemoData } from "./copy-demo-data.ts";

const orgId = process.argv[2];
if (!orgId) throw new Error("Add your company's ID: npm run db:seed -- <company ID>");

async function connect(url: string | undefined) {
  if (!url) throw new Error("A database URL is missing from the env file.");
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error("Lost the database connection:", error.message));
  await client.connect();
  return client;
}

// Which database is this company's? The tenants table in the shared database says.
const shared = await connect(process.env.DATABASE_URL);
let tier = "shared";
try {
  await shared.query("BEGIN");
  await shared.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows } = await shared.query("SELECT tier FROM tenants WHERE org_id = $1", [orgId]);
  await shared.query("COMMIT");
  tier = rows[0]?.tier ?? "shared";
} finally {
  await shared.end();
}

const client = await connect(tier === "dedicated" ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL);
try {
  await copyDemoData(client, orgId);
  console.log(`Company ${orgId} (${tier} tier) now has the demo sales.`);
} finally {
  await client.end();
}
