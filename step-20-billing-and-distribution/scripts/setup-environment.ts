// Creates every resource one environment needs, and writes their IDs into wrangler.jsonc.
// Use it with: npm run setup:staging   or   npm run setup:production
//
// It needs, in the git-ignored .env.neon: NEON_API_KEY and NEON_PROJECT_ID (and, optionally,
// NEON_PARENT_BRANCH, the branch to copy: step-17 by default). Wrangler must be signed in.
// Run it again safely: anything that already exists is reused, not created twice.
//
// What it does, in order:
//   1. Neon: a branch (step-20-staging or step-18) copied from the previous step's branch; the migrations
//      on both of its databases; a new random password for stockroom_app. The owner connection strings and
//      the password go into the git-ignored .env.<environment>.
//   2. Cloudflare: two Hyperdrive configs (caching off), a D1 sign-in database with its migrations,
//      a KV namespace, four queues, and the two secrets.
//   3. wrangler.jsonc: every "SET-BY-scripts/setup-environment.sh" for this environment is replaced by the real ID.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const environment = process.argv[2];
if (environment !== "staging" && environment !== "production") throw new Error("Use: npm run setup:staging or npm run setup:production");
const worker = environment === "production" ? "learn-mcp-step-20" : "learn-mcp-step-20-staging";
const branchName = environment === "production" ? "step-20" : "step-20-staging";
const envFile = `.env.${environment}`;

const { NEON_API_KEY, NEON_PROJECT_ID, NEON_PARENT_BRANCH = "step-19" } = process.env;
if (!NEON_API_KEY || !NEON_PROJECT_ID) throw new Error("Put NEON_API_KEY and NEON_PROJECT_ID in .env.neon first.");

const windows = process.platform === "win32";
function wrangler(...args: string[]) {
  // On Windows npx runs through the shell, so arguments with spaces are quoted.
  const quoted = windows ? args.map((arg) => (/[\s"]/.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg)) : args;
  return execFileSync("npx", ["wrangler", ...quoted], { encoding: "utf8", shell: windows, stdio: ["pipe", "pipe", "pipe"] });
}
function wranglerWithInput(input: string, ...args: string[]) {
  return execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", shell: windows, input });
}

// ---- Neon ----
// "any" on purpose: each Neon endpoint returns its own JSON shape, read field by field below.
async function neon(path: string, init: RequestInit = {}): Promise<any> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(`https://console.neon.tech/api/v2/projects/${NEON_PROJECT_ID}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${NEON_API_KEY}`, Accept: "application/json", "Content-Type": "application/json" },
    });
    if (response.status === 423) {
      await new Promise((resolve) => setTimeout(resolve, 2000)); // the project is busy with another operation
      continue;
    }
    const body: any = await response.json();
    if (!response.ok) throw new Error(`Neon ${path}: ${response.status} ${JSON.stringify(body)}`);
    return body;
  }
  throw new Error(`Neon ${path}: still busy after a minute.`);
}

const branches = (await neon("/branches")).branches as { id: string; name: string }[];
const parent = branches.find((b) => b.name === NEON_PARENT_BRANCH);
if (!parent) throw new Error(`Neon branch ${NEON_PARENT_BRANCH} not found.`);
let branch = branches.find((b) => b.name === branchName);
if (!branch) {
  branch = (await neon("/branches", { method: "POST", body: JSON.stringify({ branch: { name: branchName, parent_id: parent.id }, endpoints: [{ type: "read_write" }] }) })).branch;
  console.log(`Created Neon branch ${branchName}.`);
}
async function ownerUrl(database: string) {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      return (await neon(`/connection_uri?branch_id=${branch!.id}&database_name=${database}&role_name=neondb_owner`)).uri as string;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 3000)); // the branch's compute is still starting
    }
  }
  throw new Error(`No connection string for ${database}.`);
}
const saved = existsSync(envFile) ? Object.fromEntries(readFileSync(envFile, "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])) : {};
const values: Record<string, string> = {
  DATABASE_URL: await ownerUrl("neondb"),
  ENTERPRISE_DATABASE_URL: await ownerUrl("stockroom_enterprise"),
  APP_DB_PASSWORD: saved.APP_DB_PASSWORD ?? randomBytes(24).toString("base64url"),
};
const appUrl = (owner: string) => {
  const url = new URL(owner);
  url.username = "stockroom_app";
  url.password = values.APP_DB_PASSWORD;
  url.hostname = url.hostname.replace("-pooler", "");
  url.search = "?sslmode=require";
  return url.href;
};
values.APP_DATABASE_URL = appUrl(values.DATABASE_URL);
values.APP_ENTERPRISE_DATABASE_URL = appUrl(values.ENTERPRISE_DATABASE_URL);
writeFileSync(envFile, `# Private (git-ignored): the ${environment} environment's Neon branch ${branchName}.\n${Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n")}\n`);
execFileSync("node", [`--env-file=${envFile}`, "scripts/migrate-all.ts"], { stdio: "inherit" });
execFileSync("node", [`--env-file=${envFile}`, "scripts/set-app-password.ts"], { stdio: "inherit" });

// ---- Cloudflare ----
const ids: Record<string, string> = {};
function hyperdrive(name: string, url: string) {
  const existing = JSON.parse(wrangler("hyperdrive", "list", "--json")) as { id: string; name: string }[];
  const found = existing.find((h) => h.name === name);
  if (found) {
    // Keep it, but make sure it has the current password.
    wrangler("hyperdrive", "update", found.id, `--connection-string=${url}`, "--caching-disabled");
    return found.id;
  }
  return wrangler("hyperdrive", "create", name, `--connection-string=${url}`, "--caching-disabled").match(/"id": "(\w+)"/)![1];
}
const hyperdriveIds = [hyperdrive(worker, values.APP_DATABASE_URL), hyperdrive(`${worker}-enterprise`, values.APP_ENTERPRISE_DATABASE_URL)];

const databases = JSON.parse(wrangler("d1", "list", "--json")) as { uuid: string; name: string }[];
ids.d1 = databases.find((d) => d.name === `${worker}-auth`)?.uuid ?? wrangler("d1", "create", `${worker}-auth`).match(/"database_id": "([\w-]+)"/)![1];

const namespaces = JSON.parse(wrangler("kv", "namespace", "list")) as { id: string; title: string }[];
ids.kv = namespaces.find((n) => n.title === `${worker}-cache`)?.id ?? wrangler("kv", "namespace", "create", `${worker}-cache`).match(/"id": "(\w+)"/)![1];

for (const queue of ["order-imports", "order-imports-dlq", "events", "events-dlq"]) {
  try {
    wrangler("queues", "create", `${worker}-${queue}`);
  } catch {
    // It already exists.
  }
}

// ---- wrangler.jsonc: fill in this environment's IDs, in order (D1, Hyperdrive x2, KV) ----
let config = readFileSync("wrangler.jsonc", "utf8");
const start = config.indexOf(`"${environment}": {`);
const end = config.indexOf('"ai": { "binding": "AI" }', start);
let section = config.slice(start, end);
for (const id of [ids.d1, ...hyperdriveIds, ids.kv]) section = section.replace("SET-BY-scripts/setup-environment.sh", id);
config = config.slice(0, start) + section + config.slice(end);
writeFileSync("wrangler.jsonc", config);

wrangler("d1", "migrations", "apply", "DB", "--remote", "--env", environment);
// Secrets: set once. Running the script again never rotates them (see SECURITY.md for rotating on purpose).
let existingSecrets: string[] = [];
try {
  existingSecrets = (JSON.parse(wrangler("secret", "list", "--env", environment, "--format", "json")) as { name: string }[]).map((s) => s.name);
} catch {
  // The Worker doesn't exist yet, so it has no secrets.
}
for (const secret of ["BETTER_AUTH_SECRET", "REQUEST_STATE_KEY"]) {
  if (!existingSecrets.includes(secret)) wranglerWithInput(randomBytes(32).toString("base64url"), "secret", "put", secret, "--env", environment);
}
console.log(`\nThe ${environment} environment is ready. Deploy it with: npm run deploy:${environment}`);
