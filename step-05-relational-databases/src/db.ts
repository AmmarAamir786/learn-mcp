import { env } from "cloudflare:workers";
import { Client } from "pg";

// Opens a connection to Neon, does the work, then always closes it.
// Each call gets its own connection, because a Worker can't share one between requests.
export async function withDatabase<Result>(work: (client: Client) => Promise<Result>) {
  const client = new Client({ connectionString: env.DATABASE_URL });
  let closing = false;
  // Without this, a dropped connection would crash the request. Once we are closing it ourselves, that is expected.
  client.on("error", (error) => {
    if (!closing) console.error("Lost the database connection:", error.message);
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    closing = true;
    await client.end();
  }
}
