// Runs the numbered migrations on every tenant database: the shared one and each dedicated one.
// Use it with: npm run db:migrate (dev) or npm run db:migrate:live (production)
// Each database keeps its own schema_migrations list, so a file runs once per database.
import { migrate } from "./migrate.ts";

// Every tenant database, by the env variable that holds its owner connection string.
// A new dedicated company adds a line here, in wrangler.jsonc (a Hyperdrive binding) and in the tenants table.
const DATABASES = ["DATABASE_URL"]; // Stockroom Inventory has no dedicated tier (an extra we left out)

for (const name of DATABASES) {
  const url = process.env[name];
  if (!url) throw new Error(`${name} is missing from the env file.`);
  console.log(`--- ${name}`);
  await migrate(url);
}
console.log("Every tenant database is up to date.");
