// Measures retrieval with the 12 questions in evals/retrieval.json.
// Use it with:
//   npm run eval:retrieval          the real model (Workers AI), on the dev database
//   npm run eval:retrieval:test     the stand-in embedder, as CI runs it
// Add --sweep to see how other thresholds would score, to tune POLICY_THRESHOLD in src/embeddings.ts.
// It fails (exit code 1) if either score drops below evals/baseline.json.
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { asVector, type Embedder, POLICY_THRESHOLD } from "../src/embeddings.ts";
import { FIND_PRODUCTS_BY_MEANING, SEARCH_POLICY } from "../src/queries.ts";
import { embedWith } from "./ai.ts";
import { copyDemoData } from "./copy-demo-data.ts";
import { loadPolicies } from "./load-policies.ts";

type Expect = { document: string; line: number } | "abstain";
type Question = { company: "a" | "b"; question: string; expect: Expect };

const embedder: Embedder = process.argv.includes("--test") ? "test" : "workers-ai";
const { questions } = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as { questions: Question[] };
const baseline = JSON.parse(readFileSync("evals/baseline.json", "utf8"))[embedder] as { found: number; abstained: number };

const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => console.error("Lost the database connection:", error.message));
await client.connect();

// Two made-up companies, used only by this eval.
const ORGS = { a: "eval-company-a", b: "eval-company-b" };
await copyDemoData(client, ORGS.a);
for (const [label, orgId] of Object.entries(ORGS)) await loadPolicies(client, orgId, `policies/company-${label}`, embedder);

async function asCompany<Result>(orgId: string, sql: string, params: unknown[]) {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const { rows } = await client.query(sql, params);
  await client.query("COMMIT");
  return rows as Result[];
}

// Search once per question, then score at any threshold without searching again.
const vectors = await embedWith(embedder, questions.map((q) => q.question));
const results: (Question & { rows: { document: string; line: number; similarity: number }[] })[] = [];
for (const [i, q] of questions.entries()) {
  const rows = await asCompany<{ document: string; line: number; similarity: number }>(ORGS[q.company], SEARCH_POLICY, [ORGS[q.company], asVector(vectors[i])]);
  results.push({ ...q, rows });
}

function score(threshold: number) {
  let found = 0;
  let abstained = 0;
  const lines = results.map(({ company, question, expect, rows }) => {
    const kept = rows.filter((row) => row.similarity >= threshold);
    const ok =
      expect === "abstain" ? kept.length === 0 : kept.some((row) => row.document === expect.document && row.line === expect.line);
    if (ok && expect === "abstain") abstained++;
    else if (ok) found++;
    const best = rows[0] ? `${rows[0].document} ${rows[0].line} (${rows[0].similarity.toFixed(3)})` : "nothing";
    const wanted = expect === "abstain" ? "abstain" : `${expect.document} ${expect.line}`;
    return `${ok ? "✓" : "✗"} [${company}] ${question}\n    wanted ${wanted}, best ${best}${kept.length ? "" : ", abstained"}`;
  });
  return { found, abstained, lines };
}

const answerable = questions.filter((q) => q.expect !== "abstain").length;
const offTopic = questions.length - answerable;
const threshold = POLICY_THRESHOLD[embedder];
const result = score(threshold);
console.log(`Embedder: ${embedder}, threshold ${threshold}\n`);
console.log(result.lines.join("\n"));
console.log(`\nFound in the top three: ${result.found}/${answerable}`);
console.log(`Correct abstentions:    ${result.abstained}/${offTopic}`);

if (process.argv.includes("--sweep")) {
  console.log("\nThreshold sweep (found / abstained):");
  for (let t = 0.3; t <= 0.751; t += 0.05) {
    const s = score(t);
    console.log(`  ${t.toFixed(2)}: ${s.found}/${answerable} found, ${s.abstained}/${offTopic} abstained`);
  }
  // Search by meaning beside search by words, for three questions that use product sizes and codes.
  console.log("\nProduct-code questions, by meaning and by words:");
  for (const need of ["5kg rice", "1L oil", "100 bags"]) {
    const [vector] = await embedWith(embedder, [need]);
    const meaning = await asCompany<{ name: string }>(ORGS.a, FIND_PRODUCTS_BY_MEANING, [ORGS.a, asVector(vector)]);
    const words = await asCompany<{ name: string }>(ORGS.a, "SELECT name FROM products WHERE org_id = $1 AND name ILIKE '%' || $2 || '%' ORDER BY name", [ORGS.a, need]);
    console.log(`  "${need}": meaning → ${meaning[0]?.name ?? "nothing"}; words → ${words.map((w) => w.name).join(", ") || "nothing"}`);
  }
}
await client.end();

if (result.found < baseline.found || result.abstained < baseline.abstained) {
  console.error(`\nFAILED: below the baseline (${baseline.found} found, ${baseline.abstained} abstained) in evals/baseline.json.`);
  process.exit(1);
}
console.log("\nAt or above the baseline.");
