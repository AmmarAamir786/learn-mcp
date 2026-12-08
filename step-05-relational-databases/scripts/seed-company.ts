// Gives your own company a copy of the demo sales, so your signed-in account has something to ask about.
// Use it with: npm run db:seed -- <your company's ID>
import { Client } from "pg";
import { copyDemoData } from "./copy-demo-data.ts";

const orgId = process.argv[2];
if (!orgId) throw new Error("Add your company's ID: npm run db:seed -- <company ID>");

const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Lost the database connection:", error.message));
await client.connect();
try {
  await copyDemoData(client, orgId);
  console.log(`Company ${orgId} now has the demo sales.`);
} finally {
  await client.end();
}
