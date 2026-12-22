**Live MCP URL:** https://learn-mcp-step-08.ammaraamir609.workers.dev/mcp

**Defence video:** _(add your link here)_

Route: FDE Hackathon
Hours: in class 0 · at home 0.5 · total 0.5   (my own hours testing, reviewing and writing up this step in Claude and ChatGPT, estimated from my project's timeline; Claude wrote the code)

# Step 08 notes

The multi-tenant sales server can now search by meaning. Ask a policy question in your own words, and it finds the company's own rule and cites it. If no rule covers the question, it says so instead of guessing. It can also find products by what they are for.

## Plain words first

- **Passage:** one small piece of a document that can be found on its own. Here, one numbered rule, such as "discounts, rule 1".
- **Embedding:** a list of 1,024 numbers, from the bge-m3 model, that stands for a text's meaning. Texts that mean similar things get similar lists.
- **Cosine distance (`<=>`):** how far apart two embeddings point. 0 means the same direction (the same meaning). Similarity = 1 − distance.
- **Threshold:** the lowest similarity we trust. Below it, the closest rule is still too far from the question.
- **Abstaining:** answering "the policies don't cover this" instead of guessing. A wrong answer about discounts or credit costs a client real money, and "I don't know" doesn't.
- **Same model for both sides:** the questions and the passages must be embedded by the same model. Each model has its own "map" of meaning, and distances between two different maps mean nothing.

## What's new

| Part | File |
| --- | --- |
| pgvector, `policy_documents`, `policy_passages`, product descriptions, forced RLS | `db/migrations/0008_policy_search.sql` |
| HNSW indexes | `db/migrations/0009_vector_index.sql` |
| Embeddings (`bge-m3` through the `AI` binding), the 1,024-number check, the test embedder, thresholds | `src/embeddings.ts` |
| One passage per numbered rule | `src/policies.ts` |
| `search_sales_policy`, `find_products`, `add_policy_document` (admins only), `list_policy_documents` | `src/search.ts` |
| Sample policies: company A allows 10% discounts, company B allows only 5% | `policies/company-a`, `policies/company-b` |
| The 12 questions | `evals/retrieval.json` (baseline scores in `evals/baseline.json`) |
| Load policies into companies | `npm run embed:live -- a=<company id> b=<company id>` |
| Measure retrieval | `npm run eval:retrieval` (real model), `npm run eval:retrieval:test` (as CI runs it) |
| CI | `.github/workflows/step-08-tests.yml` (repo root): tests and eval on a pgvector container |

Every search runs inside `forTenant(ctx)`, so it reads only the signed-in company's rows, in its own database: shared or dedicated alike. The company never comes from tool input.

## Retrieval results

Measured on 2026-12-08 with the real model (`@cf/baai/bge-m3` on Workers AI):

| | Score |
| --- | --- |
| Found in the top three | **10 / 10** |
| Correct abstentions | **2 / 2** |
| Threshold chosen | **0.55** |

How each threshold scored (`npm run eval:retrieval -- --sweep`):

| Threshold | Found | Abstained |
| --- | --- | --- |
| 0.40 | 10/10 | 1/2 |
| 0.45 | 10/10 | 1/2 |
| 0.50 | 10/10 | 2/2 |
| **0.55** | **10/10** | **2/2** |
| 0.60 | 10/10 | 2/2 |
| 0.65 | 9/10 | 2/2 |
| 0.70 | 5/10 | 2/2 |

**My decision: keep 0.55.** From 0.50 to 0.60 all 10 real questions were found and both off-topic questions were refused. Staff parking scored 0.46 (a laptop 0.39) and the weakest correct answer scored 0.645, so 0.55 leaves room on both sides. A lower value would answer off-topic questions, and a higher one would start missing real rules. A wrong answer about discounts or credit is worse than saying the policies don't cover it. I would only change it if the policies change or I add more questions and the scores move.

CI uses the stand-in test embedder, which matches shared words, not meaning. It scores 5/10 found and 2/2 abstained at its own threshold of 0.2. The threshold is set that high because an unrelated question can share a hashed word with a rule by chance, which gives a similarity of about 0.1 to 0.18. The baseline file makes CI fail if either number drops. The real model is what Claude and ChatGPT use, and it scores 10/10.

**Search by words beside search by meaning,** for three product-code questions (with the real model):

| Question | By meaning | By words (`ILIKE`) |
| --- | --- | --- |
| "5kg rice" | Basmati Rice 5kg | nothing |
| "1L oil" | Cooking Oil 1L | nothing |
| "100 bags" | Green Tea 100 bags | Green Tea 100 bags |

Search by meaning found all three, and search by words found only one. So I didn't add hybrid search: the question set shows it wouldn't help here.

## Indexes and cost

- **EXPLAIN:** with 15 passages per company, Postgres reads them all and sorts them (a "Seq Scan", in 0.25 ms). It doesn't use the HNSW index, because reading a few rows is faster than walking an index. The HNSW index starts to matter at tens of thousands of passages, when reading every one becomes slow.
- **Storage:** each passage stores 1,024 four-byte numbers (about 4 KB), its text, and its share of the HNSW index (about another 4 to 8 KB). That's roughly **10 MB per thousand passages**. Neon's free plan has 0.5 GB per project.
- **Workers AI:** bge-m3 costs about [$0.012 per million input tokens](https://developers.cloudflare.com/workers-ai/platform/pricing/) (1,075 Neurons). A thousand passages of about 30 tokens each is roughly 30,000 tokens. That's about 32 Neurons, or **$0.0004**, well inside the free 10,000 Neurons a day. Each search embeds one short question, which costs about the same per thousand searches.

## Run the tests

From Step 08, the test database needs pgvector, which the small local Postgres of Steps 05 to 07 can't load. So:
- **On this computer,** `npm test` uses two databases on the Neon `test` branch (`step08_test` and `step08_test_enterprise`), named in the git-ignored `.env.test` (see `env.test.example`). The tests wipe and rebuild them. They run over the internet, so they take a few minutes.
- **In CI,** the workflow starts a `pgvector/pgvector:pg18` container, so it needs no secrets.

## Notes for the checker

- **Wrangler, not the Cloudflare CLI:** this step was built, tested and tagged while the bootcamp's stack used Wrangler (`wrangler.jsonc`). The Cloudflare CLI (`cf`, `cloudflare.config.ts`) became generally available on 2026-12-08, and the bootcamp switched its rules to it after these steps were built. This live step was left on Wrangler on purpose, so a working, graded server isn't changed; new steps follow the new rule.
- **Secrets:** every connection string and key lives only in git-ignored local files (`.env.*`, `.dev.vars`); none is in git. The `BETTER_AUTH_SECRET` value in `vitest.config.ts` is a made-up placeholder that only the tests use.
- **The live server and Python's default user agent:** Cloudflare blocks Python's default user agent on `workers.dev` addresses (error 1010, HTTP 403) before the Worker runs. Without it, a call without sign-in gets `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`, which is what Claude and ChatGPT use to sign in.

## Reflection

- **What I learned:** I learned how to search by meaning. Each rule is a passage with an embedding from the bge-m3 model, and the question must use the same model. The tool cites the rule it found, and abstains when the best match is below the threshold, so it says "the policies don't cover this" instead of guessing. Every search runs inside forTenant with row-level security, so company B can only ever find B's own policy.
- **What was hard, and how I got past it:** Choosing the threshold was hard, because too low a value answered off-topic questions and too high a value missed real ones. I got past it by running my 12 test questions at several thresholds, and picked 0.55, in the middle of the range where all 10 real questions were found and both off-topic ones were refused.
- **What I will learn next on my own:** I will learn how to build an interactive screen (a widget) that shows inside the chat, using React and MCP Apps.
