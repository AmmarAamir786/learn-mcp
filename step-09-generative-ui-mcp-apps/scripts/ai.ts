// Embeddings from this computer (the embed and eval scripts), through the Workers AI REST API.
// The Worker itself uses its AI binding instead (src/embeddings.ts); both call the same bge-m3 model.
import { execFileSync } from "node:child_process";
import { checkVectors, type Embedder, MODEL, testEmbed } from "../src/embeddings.ts";

// The API token: WORKERS_AI_API_TOKEN from the git-ignored .env.ai if you made one (with the
// "Workers AI: Read" permission), otherwise the token of your current "wrangler login".
// It is NOT called CLOUDFLARE_API_TOKEN, because Wrangler would also use that one for deploys.
function token() {
  if (process.env.WORKERS_AI_API_TOKEN) return process.env.WORKERS_AI_API_TOKEN;
  const windows = process.platform === "win32";
  return execFileSync("npx", ["wrangler", "auth", "token"], { encoding: "utf8", shell: windows }).trim().split(/\s+/).at(-1) ?? "";
}

function accountId() {
  if (process.env.WORKERS_AI_ACCOUNT_ID) return process.env.WORKERS_AI_ACCOUNT_ID;
  const windows = process.platform === "win32";
  const out = execFileSync("npx", ["wrangler", "whoami"], { encoding: "utf8", shell: windows });
  const id = out.match(/\b[0-9a-f]{32}\b/)?.[0];
  if (!id) throw new Error("Couldn't find your Cloudflare account ID. Set WORKERS_AI_ACCOUNT_ID in .env.ai.");
  return id;
}

let credentials: { token: string; account: string } | undefined;

async function workersAi(texts: string[]) {
  credentials ??= { token: token(), account: accountId() };
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += 100) {
    const batch = texts.slice(start, start + 100);
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${credentials.account}/ai/run/${MODEL}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${credentials.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: batch }),
    });
    const reply = (await response.json()) as { success?: boolean; result?: { data?: unknown }; errors?: unknown };
    if (!response.ok || !reply.success) throw new Error(`Workers AI refused the request: ${JSON.stringify(reply.errors)}`);
    vectors.push(...checkVectors(reply.result?.data, batch.length));
  }
  return vectors;
}

export function embedWith(embedder: Embedder, texts: string[]) {
  return embedder === "test" ? Promise.resolve(testEmbed(texts)) : workersAi(texts);
}
