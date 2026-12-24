// Gives a company the sample inventory, so a new account has something to work with.
// Use it with: npm run db:seed -- <company ID>   (or db:seed:live)
import { Client } from "pg";
import { addSampleInventory } from "./sample-data.ts";

const orgId = process.argv[2];
if (!orgId) throw new Error("Add the company's ID: npm run db:seed -- <company ID>");
const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Lost the database connection:", error.message));
await client.connect();
try {
  await addSampleInventory(client, orgId);
  console.log(`Company ${orgId} now has the sample inventory.`);
} finally {
  await client.end();
}
