// Search by meaning: the company's sales policies and its products.
// Every search runs inside forTenant(ctx), so it only ever sees the signed-in company's rows,
// on the shared tier or in a dedicated database alike.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { confirmationTokenField, requireConfirmation } from "./confirm";
import { z } from "zod";
import { forTenant } from "./db";
import { asVector, type Embedder, POLICY_THRESHOLD, PRODUCT_THRESHOLD, testEmbed, workersAiEmbed } from "./embeddings";
import { MAX_DOCUMENT_CHARACTERS, MAX_RULES, splitIntoPassages } from "./policies";
import { FIND_PRODUCTS_BY_MEANING, POLICY_DOCUMENTS, SEARCH_POLICY } from "./queries";
import type { TenantContext } from "./tenant";

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

// Tests and CI set EMBEDDER=test (no network). The live server uses the real model on Workers AI.
export function embedder(): Embedder {
  // wrangler types reads the live value ("workers-ai") as the only one, so compare as a plain string.
  return (env.EMBEDDER as string) === "test" ? "test" : "workers-ai";
}

export async function embed(texts: string[]) {
  return embedder() === "test" ? testEmbed(texts) : workersAiEmbed(env.AI, texts);
}

function safely<Args>(ctx: TenantContext, tool: string, work: (args: Args, request: ServerContext) => Promise<CallToolResult>) {
  return async (args: Args, request: ServerContext): Promise<CallToolResult> => {
    try {
      return await work(args, request);
    } catch (error) {
      const code = (error as { code?: string }).code ?? "unknown";
      console.error(JSON.stringify({ tool, error: "tool_failed", code, org: ctx.orgId, requestId: ctx.requestId }));
      return problem("Something went wrong on the server, so nothing was changed. Please try again in a moment.");
    }
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function registerSearchTools(server: McpServer, ctx: TenantContext) {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search the sales policies",
      description:
        "Search the user's company's own sales policies (discounts, returns, credit terms and any others it added) by meaning, for a question in the user's own words. Returns up to three rules, each with its document and rule number. Answer only from the rules returned, and cite them like 'discounts, rule 2'. If abstained is true, tell the user the company's policies don't cover the question. Never answer a policy question from general knowledge.",
      inputSchema: z.object({
        question: z.string().trim().min(3).max(500).describe("The user's policy question, in their own words."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        passages: z.array(z.object({ document: z.string(), title: z.string(), line: z.number(), content: z.string(), similarity: z.number() })),
        message: z.string(),
      }),
      annotations: readOnly,
    },
    safely(ctx, "search_sales_policy", async ({ question }) => {
      const [vector] = await embed([question]);
      const { rows } = await forTenant(ctx, (client) =>
        client.query<{ document: string; title: string; line: number; content: string; similarity: number }>(SEARCH_POLICY, [ctx.orgId, asVector(vector)]),
      );
      const threshold = POLICY_THRESHOLD[embedder()];
      const passages = rows.filter((row) => row.similarity >= threshold).map((row) => ({ ...row, similarity: round(row.similarity) }));
      if (!passages.length) {
        const message = "The company's sales policies don't cover this question. Tell the user so, and don't guess an answer.";
        return { content: [{ type: "text", text: message }], structuredContent: { abstained: true, passages: [], message } };
      }
      const message = "Answer only from these rules, and cite each one you use, like 'discounts, rule 2'.";
      const lines = passages.map((p) => `- ${p.document}, rule ${p.line} (similarity ${p.similarity}): ${p.content}`);
      return { content: [{ type: "text", text: `${lines.join("\n")}\n${message}` }], structuredContent: { abstained: false, passages, message } };
    }),
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find the user's company's products by what they are for, from their descriptions, such as 'something to clean dishes' or 'a spice to make food hot'. Returns up to five products with price (Pakistani rupees) and similarity. Mention only products returned here. For exact product names, list_orders or create_order work directly.",
      inputSchema: z.object({
        need: z.string().trim().min(3).max(300).describe("What the customer needs, in plain words."),
      }),
      outputSchema: z.object({
        products: z.array(z.object({ name: z.string(), description: z.string(), price: z.number(), similarity: z.number() })),
      }),
      annotations: readOnly,
    },
    safely(ctx, "find_products", async ({ need }) => {
      const [vector] = await embed([need]);
      const { rows } = await forTenant(ctx, (client) =>
        client.query<{ name: string; description: string; price: number; similarity: number }>(FIND_PRODUCTS_BY_MEANING, [ctx.orgId, asVector(vector)]),
      );
      const threshold = PRODUCT_THRESHOLD[embedder()];
      const products = rows.filter((row) => row.similarity >= threshold).map((row) => ({ ...row, similarity: round(row.similarity) }));
      const text = products.length
        ? products.map((p) => `- ${p.name} (Rs ${p.price}, similarity ${p.similarity}): ${p.description}`).join("\n")
        : "No product matches that need. Tell the user the company doesn't seem to sell it.";
      return { content: [{ type: "text", text }], structuredContent: { products } };
    }),
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description: `Add a sales policy document to the user's company, or replace an existing one with the same document_id. Only company admins can. Write the text as numbered rules ("1. ...", "2. ..."): each rule becomes one searchable passage. At most ${MAX_RULES} rules and ${MAX_DOCUMENT_CHARACTERS} characters. Only call it when the user gave the policy text and asked to save it.`,
      inputSchema: z.object({
        document_id: z
          .string()
          .regex(/^[a-z0-9-]{1,40}$/)
          .describe("A short ID in lower case with dashes, such as delivery or credit-terms. The same ID replaces that document."),
        title: z.string().trim().min(1).max(100).optional().describe("The document's title. Leave out to use its '# heading'."),
        text: z.string().min(1).max(MAX_DOCUMENT_CHARACTERS).describe("The policy as numbered rules, one per line."),
        confirmation_token: confirmationTokenField,
      }),
      outputSchema: z.object({ document: z.string(), title: z.string(), version: z.number(), rules: z.number() }).partial().extend({ needs_confirmation: z.boolean().optional(), confirmation_token: z.string().optional() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    safely(ctx, "add_policy_document", async ({ document_id, title, text, confirmation_token }, request) => {
      if (ctx.role !== "admin") return problem("403 Forbidden: only company admins can do this. Ask an admin of your company.");
      const split = splitIntoPassages(text);
      const passages = split.passages;
      if (!passages.length) return problem('No numbered rules were found. Write each rule on its own line, starting "1.", "2." and so on.');
      if (passages.length > MAX_RULES) return problem(`The document has ${passages.length} rules. The most is ${MAX_RULES}: split it into two documents.`);
      if (new Set(passages.map((p) => p.line)).size !== passages.length) return problem("Two rules have the same number. Number each rule once, then try again.");
      const name = title ?? split.title ?? document_id;
      // Replacing an existing document throws its old rules away, so the user confirms by typing its ID.
      const { rows: existing } = await forTenant(ctx, (client) =>
        client.query("SELECT 1 FROM policy_documents WHERE org_id = $1 AND document_id = $2", [ctx.orgId, document_id]),
      );
      if (existing.length) {
        const asked = await requireConfirmation(ctx, request, "add_policy_document", { document_id, title, text, confirmation_token }, {
          summary: `This replaces the company's "${document_id}" policy with ${passages.length} new rules. The old rules are deleted.`,
          word: document_id,
        });
        if (asked) return asked;
      }

      // Embed first: it calls the model over the network, so it stays outside the database transaction.
      const vectors = await embed(passages.map((p) => p.content));
      // Then replace the old version in one transaction: readers see the old rules or the new ones, never a mix.
      const version = await forTenant(ctx, async (client) => {
        const { rows } = await client.query<{ version: number }>(
          `INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
           ON CONFLICT (org_id, document_id) DO UPDATE SET title = $3, version = policy_documents.version + 1, updated_at = now()
           RETURNING version`,
          [ctx.orgId, document_id, name],
        );
        await client.query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [ctx.orgId, document_id]);
        for (const [i, passage] of passages.entries()) {
          await client.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)", [
            ctx.orgId,
            document_id,
            passage.line,
            passage.content,
            asVector(vectors[i]),
          ]);
        }
        return rows[0].version;
      });
      const result = { document: document_id, title: name, version, rules: passages.length };
      return { content: [{ type: "text", text: `Saved "${name}" (${document_id}), version ${version}, with ${passages.length} rules.` }], structuredContent: result };
    }),
  );

  server.registerTool(
    "list_policy_documents",
    {
      title: "List policy documents",
      description: "List the user's company's sales policy documents, with how many rules each has. Use search_sales_policy to answer a policy question.",
      inputSchema: z.object({}),
      outputSchema: z.object({ documents: z.array(z.object({ document: z.string(), title: z.string(), version: z.number(), rules: z.number() })) }),
      annotations: readOnly,
    },
    safely(ctx, "list_policy_documents", async () => {
      const { rows: documents } = await forTenant(ctx, (client) =>
        client.query<{ document: string; title: string; version: number; rules: number }>(POLICY_DOCUMENTS, [ctx.orgId]),
      );
      const text = documents.length
        ? documents.map((d) => `- ${d.title} (${d.document}): ${d.rules} rules, version ${d.version}`).join("\n")
        : "This company has no policy documents yet. An admin can add one with add_policy_document.";
      return { content: [{ type: "text", text }], structuredContent: { documents } };
    }),
  );
}
