// Used only by "npm run auth:schema", which writes the SQL for Better Auth's tables.
// That tool can't open a Cloudflare database, so it gets an empty one in memory.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/auth";

export const auth = betterAuth({
  ...authOptions({ db: undefined as never, url: "http://localhost:8787", secret: "only-used-to-write-the-table-definitions" }),
  database: new DatabaseSync(":memory:"),
});
