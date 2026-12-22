// Gives the server's database role (stockroom_app) its password, so Hyperdrive can sign in as it.
// The password is read from a git-ignored file and never written in a migration.
// Use it with: npm run db:app-password (or db:app-password:live)
import { Client } from "pg";

const password = process.env.APP_DB_PASSWORD;
if (!password || password.length < 32) throw new Error("Set APP_DB_PASSWORD (at least 32 random characters) in the env file first.");

const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Lost the database connection:", error.message));
await client.connect();
try {
  // A role's password can't be a $1 parameter, so we quote it safely with format('%L').
  const { rows } = await client.query("SELECT format('ALTER ROLE stockroom_app PASSWORD %L', $1::text) AS sql", [password]);
  await client.query(rows[0].sql);
  console.log("stockroom_app can now sign in with the password from your env file.");
} finally {
  await client.end();
}
