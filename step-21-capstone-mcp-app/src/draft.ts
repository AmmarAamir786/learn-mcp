// Purchase-order drafts built over several calls, kept in the user's UserState Durable Object,
// and the per-user rate limit on every write tool.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { createPurchaseOrder } from "./inventory";
import { FIND_PRODUCT } from "./queries";
import { widgetMeta } from "./widgets";
import { type TenantContext, tenantObjectName } from "./tenant";
import { confirmationTokenField, requireConfirmation } from "./confirm";
import { type Draft, DRAFT_MAX_LINES, WRITE_LIMIT } from "./user-state";

// The signed-in user's own object. Its name comes only from the verified company and user IDs
// (org:<orgId>:user:<userId>), never from tool input, so nobody can reach another person's draft,
// and the same user ID in two companies gets two separate objects.
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">) {
  return env.USER_STATE.getByName(tenantObjectName(ctx));
}

function problem(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

const draftSchema = z.object({
  supplier: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number() })),
});

function draftResult(draft: Draft, heading: string): CallToolResult {
  const lines = draft.lines.map((line) => `- ${line.product}: ${line.quantity}`);
  const text = draft.lines.length
    ? `${heading}\nSupplier: ${draft.supplier ?? "not chosen yet"}\n${lines.join("\n")}`
    : `${heading}\nThe draft is empty.`;
  return { content: [{ type: "text", text }], structuredContent: { supplier: draft.supplier, lines: draft.lines } };
}

// Wraps every tool marked as writing (readOnlyHint false) so it first counts against the user's
// rate limit. It is done here, once, so a new write tool can't forget it.
export function limitWrites(server: McpServer, ctx: TenantContext) {
  // "any" on purpose: registerTool has many typed overloads, and this wrapper passes every one through unchanged.
  const register = server.registerTool.bind(server) as (name: string, config: any, callback: any) => any;
  server.registerTool = ((name: string, config: any, callback: (...args: any[]) => any) => {
    if (config.annotations?.readOnlyHint !== false) return register(name, config, callback);
    return register(name, config, async (...args: unknown[]) => {
      const verdict = await userState(ctx).hit();
      if (!verdict.allowed) {
        return problem(
          `429 Too many changes: at most ${WRITE_LIMIT} changes a minute. Nothing was changed. Wait ${verdict.retryAfterSeconds} seconds, then try again.`,
        );
      }
      return callback(...args);
    });
  }) as typeof server.registerTool;
}

export function registerDraftTools(server: McpServer, ctx: TenantContext) {
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add to the purchase-order draft",
      description: `Add a product to the user's own purchase-order draft, kept between messages until they submit or clear it. Adding a product already in it increases the quantity. Optionally set the supplier. Use it when the user builds an order step by step ("add 20 rice", "also 10 oil"). At most ${DRAFT_MAX_LINES} products. Nothing is ordered until submit_po_draft.`,
      inputSchema: z.object({
        product: z.string().trim().min(2).max(100).describe("The product's SKU or exact name."),
        quantity: z.number().int().min(1).max(10000),
        supplier: z.string().trim().min(1).max(100).optional().describe("The supplier's exact name, if the user named one."),
      }),
      outputSchema: draftSchema,
      annotations: write,
    },
    async ({ product, quantity, supplier }) => {
      // Check the product exists in this company, and store its exact name.
      const { rows } = await forTenant(ctx, (client) => client.query<{ name: string }>(FIND_PRODUCT, [ctx.orgId, product]));
      if (!rows.length) return problem(`No product "${product}" was found (or the name matches more than one product). Check with list_stock.`);
      const result = await userState(ctx).addToDraft({ product: rows[0].name, quantity }, supplier);
      if ("error" in result) return problem(result.error);
      return draftResult(result, `Added ${quantity} x ${rows[0].name}.`);
    },
  );

  server.registerTool(
    "view_po_draft",
    {
      title: "View the purchase-order draft",
      description: "Show the user's own purchase-order draft: the supplier and each product and quantity so far.",
      inputSchema: z.object({}),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => draftResult(await userState(ctx).draft(), "Your purchase-order draft:"),
  );

  server.registerTool(
    "clear_po_draft",
    {
      title: "Clear the purchase-order draft",
      description: "Throw away the user's purchase-order draft. They confirm by typing CLEAR. Only call it when the user asked to clear or start over.",
      inputSchema: z.object({ confirmation_token: confirmationTokenField }),
      outputSchema: draftSchema.partial().extend({ needs_confirmation: z.boolean().optional(), confirmation_token: z.string().optional() }),
      annotations: { ...write, destructiveHint: true, idempotentHint: true },
    },
    async ({ confirmation_token }, request) => {
      const draft = await userState(ctx).draft();
      if (!draft.lines.length) return draftResult(draft, "The draft is already empty.");
      const asked = await requireConfirmation(ctx, request, "clear_po_draft", { confirmation_token }, {
        summary: `This throws away your purchase-order draft (${draft.lines.length} products${draft.supplier ? ` for ${draft.supplier}` : ""}). It can't be undone.`,
        word: "CLEAR",
      });
      if (asked) return asked;
      return draftResult(await userState(ctx).clearDraft(), "Cleared.");
    },
  );

  server.registerTool(
    "submit_po_draft",
    {
      title: "Submit the purchase-order draft",
      description: "Turn the user's purchase-order draft into a real purchase order (waiting for a manager's approval). It needs at least one product and a supplier: if the draft has none, pass the one the user chose as supplier here. Always submit a draft with this tool, not with create_purchase_order, which would leave the draft behind. The draft is cleared only after the order is saved. Only call it when the user asked to submit or place it.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(100).optional().describe("The supplier's exact name. Only needed if the draft has no supplier yet, or the user wants another one."),
        even_if_already_ordered: z.boolean().optional().describe("Leave out. Set to true only after the user has seen that a product is already on an open order and still wants a second one."),
      }),
      annotations: write,
      _meta: widgetMeta("po-card"),
    },
    async ({ supplier, even_if_already_ordered }) => {
      const state = userState(ctx);
      const draft = await state.draft();
      if (!draft.lines.length) return problem("The draft is empty. Add products with add_to_po_draft first.");
      // Without this, the only way to name a supplier was to add another product to the draft.
      const chosen = supplier ?? draft.supplier;
      if (!chosen) return problem("The draft has no supplier yet, so nothing was ordered. Ask the user which supplier, then call submit_po_draft again with supplier.");
      const result = await createPurchaseOrder(ctx, { supplier: chosen, lines: draft.lines, even_if_already_ordered });
      if (!result.isError) await state.clearIfVersion(draft.version);
      return result;
    },
  );
}
