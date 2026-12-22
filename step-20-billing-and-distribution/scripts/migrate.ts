// Runs the numbered files in db/migrations/ in order, each one only once.
// Use it with: npm run db:migrate
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

const folder = join(import.meta.dirname, "../db/migrations");

export async function migrate(connectionString: string) {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("Lost the database connection:", error.message));
  await client.connect();
  try {
    // This table remembers which files already ran.
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (file text PRIMARY KEY, ran_at timestamptz NOT NULL DEFAULT now())");
    const { rows } = await client.query<{ file: string }>("SELECT file FROM schema_migrations");
    const done = new Set(rows.map((row) => row.file));

    for (const file of readdirSync(folder).filter((name) => name.endsWith(".sql")).sort()) {
      if (done.has(file)) continue;
      // All of a file happens, or none of it. A mistake never leaves the database half changed.
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(join(folder, file), "utf8"));
        await client.query("INSERT INTO schema_migrations (file) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file} failed, so nothing in it was kept.`, { cause: error });
      }
      console.log(`Ran ${file}`);
    }
  } finally {
    await client.end();
  }
}

// True when this file is started directly, and false when the tests import it.
if (import.meta.main) {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is missing.");
  await migrate(process.env.DATABASE_URL);
  console.log("The database is up to date.");
}
