// Confirming destructive actions (step 16).
//
// A destructive tool first asks the user to confirm, with a form-mode elicitation that says exactly
// what will happen and asks them to TYPE a word (an email, a document ID or CLEAR). The server keeps no
// state between the two rounds: it hands the client a sealed requestState and checks it on the retry.
//
// Sealing: MCP SDK v2's createRequestStateCodec (HMAC-SHA256 with REQUEST_STATE_KEY, a Wrangler secret).
// It checks the MAC, the expiry (5 minutes) and our "bind" value in constant time. It only binds what we
// give it, so:
//   * bind  = "<company>\0<user>"              → a state from another company or user is refused;
//   * payload = { tool, args: sha256(arguments) } → a state for another tool or other arguments is refused.
//
// Clients without elicitation get a plain two-call fallback: the first call returns a summary and a sealed
// confirmation_token; the second call must send that token back with the same arguments.
import { env } from "cloudflare:workers";
import { acceptedContent, type CallToolResult, createRequestStateCodec, inputRequired, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./tenant";

type Sealed = { tool: string; args: string };
export const CONFIRM_TTL_SECONDS = 300;

export function confirmationCodec(ctx: Pick<TenantContext, "orgId" | "userId">) {
  return createRequestStateCodec<Sealed>({
    key: env.REQUEST_STATE_KEY,
    ttlSeconds: CONFIRM_TTL_SECONDS,
    // Exactly what is bound: the company and the user, joined by a character neither can contain.
    bind: () => `${ctx.orgId}\0${ctx.userId}`,
  });
}

// A stable fingerprint of the arguments, ignoring the confirmation token itself.
export async function argsHash(args: Record<string, unknown>) {
  const { confirmation_token: _ignored, ...rest } = args;
  const sorted = JSON.stringify(Object.fromEntries(Object.entries(rest).sort(([a], [b]) => a.localeCompare(b))));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sorted));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

function refuse(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: `Not done: ${text}` }] };
}

function supportsElicitation(request: ServerContext) {
  const envelope = request.mcpReq.envelope as Record<string, { elicitation?: unknown } | undefined> | undefined;
  return Boolean(envelope?.["io.modelcontextprotocol/clientCapabilities"]?.elicitation);
}

const answerSchema = z.object({ confirm_text: z.string().max(200) });

// Returns null when the action is confirmed and may go ahead; otherwise the result to send back
// (a question, a confirmation token, or a refusal). Never asks for passwords, tokens or payment details.
export async function requireConfirmation(
  ctx: TenantContext,
  request: ServerContext,
  tool: string,
  args: Record<string, unknown>,
  what: { summary: string; word: string },
): Promise<CallToolResult | null> {
  const codec = confirmationCodec(ctx);
  const hash = await argsHash(args);
  const matches = (sealed: Sealed | undefined) => sealed?.tool === tool && sealed.args === hash;

  if (supportsElicitation(request)) {
    // Round 2: the SDK already checked the requestState's MAC, expiry and bind before this handler ran.
    const sealed = request.mcpReq.requestState<Sealed>();
    const answer = acceptedContent(request.mcpReq.inputResponses, "confirm", answerSchema);
    if (sealed !== undefined || answer !== undefined) {
      if (!matches(sealed)) return refuse("the confirmation doesn't match this action. Ask again from the start.");
      if (answer?.confirm_text.trim() !== what.word) return refuse(`the confirmation text didn't match "${what.word}".`);
      return null;
    }
    // Round 1: ask.
    return inputRequired({
      inputRequests: {
        confirm: inputRequired.elicit({
          message: `${what.summary}\nTo confirm, type: ${what.word}`,
          requestedSchema: answerSchema,
        }),
      },
      requestState: await codec.mint({ tool, args: hash }, request),
    }) as unknown as CallToolResult;
  }

  // Fallback for clients without elicitation: two calls.
  const token = args.confirmation_token;
  if (typeof token === "string") {
    const sealed = await codec.verify(token, request).catch(() => undefined);
    if (!sealed) return refuse("the confirmation token is invalid, expired, or belongs to someone else. Ask again from the start.");
    if (!matches(sealed)) return refuse("the confirmation token was made for a different action.");
    return null;
  }
  const confirmation_token = await codec.mint({ tool, args: hash }, request);
  return {
    content: [
      {
        type: "text",
        text: `${what.summary}\nNothing has been done yet. Ask the user to confirm. If they agree, call ${tool} again with the same arguments and confirmation_token: ${confirmation_token} (valid for ${CONFIRM_TTL_SECONDS / 60} minutes).`,
      },
    ],
    structuredContent: { needs_confirmation: true, confirmation_token },
  };
}

// Added to a destructive tool's input schema, for the fallback.
export const confirmationTokenField = z.string().max(2000).optional().describe("Only for the second call, when the first call returned a confirmation_token and the user agreed.");
