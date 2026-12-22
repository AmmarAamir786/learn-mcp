// Moves a NEW company to the dedicated (enterprise) tier: its data then lives in its own Neon database.
// Use it with: npm run tenant:dedicated:live -- <company id>
// It records the tier in the shared database's tenants table, and gives the company the demo sales
// in its dedicated database, so there is something to ask about.
// It only does this for a company with no sales in the shared database yet: moving existing
// data between databases is a bigger job (export, copy, check, delete) that this script doesn't do.
import { Client } from "pg";
import { copyDemoData } from "./copy-demo-data.ts";

const orgId = process.argv[2];
if (!orgId) throw new Error("Add the company's ID: npm run tenant:dedicated:live -- <company ID>");

async function withClient<Result>(url: string | undefined, work: (client: Client) => Promise<Result>) {
  if (!url) throw new Error("A database URL is missing from the env file.");
  const client = new Client({ connectionString: url });
  client.on("error", (error) => console.error("Lost the database connection:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

await withClient(process.env.DATABASE_URL, async (client) => {
  await client.query("BEGIN");
  try {
    // The tables have forced row-level security, so even the owner's script says which company it means.
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await client.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]);
    if (rows[0].n > 0) throw new Error("This company already has sales in the shared database. This script only moves new companies.");
    await client.query(
      `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')
       ON CONFLICT (org_id) DO UPDATE SET tier = 'dedicated', database_binding = 'HYPERDRIVE_ENTERPRISE'`,
      [orgId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
});
await withClient(process.env.ENTERPRISE_DATABASE_URL, (client) => copyDemoData(client, orgId));
console.log(`Company ${orgId} is now on the dedicated tier, with the demo sales in its own database.`);
console.log("The server caches each company's tier for up to 5 minutes, so reconnecting may take that long to show it.");
