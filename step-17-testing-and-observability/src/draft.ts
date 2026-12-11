// Draft orders built over several calls, kept in the user's UserState Durable Object,
// and the per-user rate limit on every write tool.
import { env } from "cloudflare:workers";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { FIND_PRODUCTS } from "./queries";
import { createOrder } from "./sales";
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
  customer: z.string().nullable(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number() })),
});

function draftResult(draft: Draft, heading: string): CallToolResult {
  const lines = draft.lines.map((line) => `- ${line.product}: ${line.quantity}`);
  const text = draft.lines.length
    ? `${heading}\nCustomer: ${draft.customer ?? "not chosen yet"}\n${lines.join("\n")}`
    : `${heading}\nThe draft is empty.`;
  return { content: [{ type: "text", text }], structuredContent: { customer: draft.customer, lines: draft.lines } };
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
    "add_to_draft",
    {
      title: "Add to the draft order",
      description: `Add a product to the user's own draft order, which is kept between messages until they submit or clear it. Adding a product already in the draft increases its quantity. Optionally set or change the customer; to set only the customer, give customer and leave out product and quantity. Use it when the user builds an order step by step ("add 5 cooking oil", "also 2 rice"). At most ${DRAFT_MAX_LINES} products. Nothing is ordered until submit_draft.`,
      inputSchema: z.object({
        product: z.string().trim().min(1).max(80).optional().describe("The product's exact name, for example Cooking Oil 1L. Leave out to set only the customer."),
        quantity: z.number().int().min(1).max(10000).optional().describe("How many to add, 1 to 10,000. Needed with product."),
        customer: z.string().trim().min(1).max(80).optional().describe("The customer's exact name, if the user named one."),
      }),
      outputSchema: draftSchema,
      annotations: write,
    },
    async ({ product, quantity, customer }) => {
      // Setting only the customer is allowed, so a draft started without one can be finished.
      if (!product) {
        if (quantity !== undefined) return problem("Give product together with quantity, for example product \"Cooking Oil 1L\" and quantity 2.");
        if (!customer) return problem("Give a product and quantity to add, or a customer to set.");
        const result = await userState(ctx).addToDraft(undefined, customer);
        if ("error" in result) return problem(result.error);
        return draftResult(result, `The draft's customer is now ${customer}.`);
      }
      if (quantity === undefined) return problem(`Say how many ${product} to add, 1 to 10,000.`);
      // Check the product exists in this company, and store its exact name.
      const { rows } = await forTenant(ctx, (client) => client.query<{ name: string }>(FIND_PRODUCTS, [ctx.orgId, [product.toLowerCase()]]));
      if (!rows.length) return problem(`No product named "${product}" was found. Check the exact name, then try again.`);
      const result = await userState(ctx).addToDraft({ product: rows[0].name, quantity }, customer);
      if ("error" in result) return problem(result.error);
      return draftResult(result, `Added ${quantity} x ${rows[0].name}.`);
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description: "Show the user's own draft order: the customer and each product and quantity so far.",
      inputSchema: z.object({}),
      outputSchema: draftSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async () => draftResult(await userState(ctx).draft(), "Your draft order:"),
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description: "Throw away the user's draft order. Only call it when the user asked to clear, cancel or start over.",
      inputSchema: z.object({ confirmation_token: confirmationTokenField }),
      outputSchema: draftSchema.partial().extend({ needs_confirmation: z.boolean().optional(), confirmation_token: z.string().optional() }),
      annotations: { ...write, destructiveHint: true, idempotentHint: true },
    },
    async ({ confirmation_token }, request) => {
      const draft = await userState(ctx).draft();
      if (!draft.lines.length) return draftResult(draft, "The draft is already empty.");
      // Throwing a draft away can't be undone, so the user confirms by typing CLEAR.
      const asked = await requireConfirmation(ctx, request, "clear_draft", { confirmation_token }, {
        summary: `This throws away your draft order (${draft.lines.length} products${draft.customer ? ` for ${draft.customer}` : ""}). It can't be undone.`,
        word: "CLEAR",
      });
      if (asked) return asked;
      return draftResult(await userState(ctx).clearDraft(), "Cleared.");
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description: "Turn the user's draft order into a real order, at today's prices. The draft needs a customer and at least one product. The draft is cleared only after the order is saved. Only call it when the user asked to submit or place the order.",
      inputSchema: z.object({}),
      outputSchema: z.object({ order_id: z.number(), date: z.string(), customer: z.string(), total: z.number() }).loose(),
      annotations: write,
    },
    async () => {
      const state = userState(ctx);
      const draft = await state.draft();
      if (!draft.lines.length) return problem("The draft is empty. Add products with add_to_draft first.");
      if (!draft.customer) return problem("The draft has no customer yet. Set one with add_to_draft (customer only, no product needed), then submit again.");
      // The same checks and the same transaction as create_order.
      const result = await createOrder(ctx, { customer: draft.customer, items: draft.lines });
      // Clear only after the order is saved, and only if nobody changed the draft meanwhile.
      if (!result.isError) await state.clearIfVersion(draft.version);
      return result;
    },
  );
}
