// UserState: one Durable Object per signed-in user in one company, named org:<orgId>:user:<userId>.
//
// A Durable Object is a tiny single-threaded server with its own storage. Cloudflare runs exactly one
// copy of each named object in the world, and it handles one request at a time, so its state is
// strongly consistent: two simultaneous calls can never both read "19 calls" and both go through.
//
// It holds small per-user state that must not be lost or raced: a draft order and a rate-limit
// counter. It is NOT a business database: finished orders go to Neon. The /mcp handler itself stays
// stateless (createMcpHandler builds a new server for every request); state lives only here.
import { DurableObject } from "cloudflare:workers";

export type DraftLine = { product: string; quantity: number };
export type Draft = { customer: string | null; lines: DraftLine[]; updatedAt: number; version: number };

export const DRAFT_MAX_LINES = 20;
export const DRAFT_IDLE_MS = 24 * 60 * 60 * 1000; // a draft untouched for a day is cleared
export const WRITE_LIMIT = 20; // write-tool calls...
export const WRITE_WINDOW_MS = 60 * 1000; // ...per minute

const EMPTY: Draft = { customer: null, lines: [], updatedAt: 0, version: 0 };

export class UserState extends DurableObject<Env> {
  // SQLite-backed storage, used through its simple key-value API. Reads and writes are synchronous
  // and survive restarts: when no requests arrive, Cloudflare unloads the object from memory, and the
  // next request (or the alarm) loads it again with the same storage.
  #get<T>(key: string, fallback: T): T {
    return (this.ctx.storage.kv.get<T>(key) ?? fallback) as T;
  }

  draft(): Draft {
    return this.#get("draft", EMPTY);
  }

  #save(draft: Draft) {
    this.ctx.storage.kv.put("draft", draft);
    // Check again a day after the last change. Setting the alarm replaces any earlier one.
    void this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_IDLE_MS);
    return draft;
  }

  // Adds a product (or more of one already in the draft) and, optionally, sets the customer.
  // line is left out when only the customer is being set.
  addToDraft(line: DraftLine | undefined, customer?: string): Draft | { error: string } {
    const draft = structuredClone(this.draft());
    const existing = line && draft.lines.find((item) => item.product.toLowerCase() === line.product.toLowerCase());
    if (existing && line) existing.quantity += line.quantity;
    else if (line && draft.lines.length >= DRAFT_MAX_LINES) return { error: `A draft can hold at most ${DRAFT_MAX_LINES} products. Submit or clear it first.` };
    else if (line) draft.lines.push(line);
    if (existing && existing.quantity > 10_000) return { error: `That would make ${existing.quantity} of ${existing.product}; the most per product is 10,000.` };
    if (customer) draft.customer = customer;
    return this.#save({ ...draft, updatedAt: Date.now(), version: draft.version + 1 });
  }

  clearDraft(): Draft {
    this.ctx.storage.kv.delete("draft");
    void this.ctx.storage.deleteAlarm();
    return EMPTY;
  }

  // Clears the draft only if it is still the version that was submitted, so a line added while the
  // order was being saved is never lost.
  clearIfVersion(version: number): boolean {
    if (this.draft().version !== version) return false;
    this.clearDraft();
    return true;
  }

  // A sliding-window rate limit: at most WRITE_LIMIT calls in any WRITE_WINDOW_MS.
  // Returns how long to wait when the limit is reached.
  hit(now = Date.now()): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
    const recent = this.#get<number[]>("writes", []).filter((time) => time > now - WRITE_WINDOW_MS);
    if (recent.length >= WRITE_LIMIT) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + WRITE_WINDOW_MS - now) / 1000)) };
    }
    recent.push(now);
    this.ctx.storage.kv.put("writes", recent);
    return { allowed: true };
  }

  // Runs when the alarm goes off: clears the draft if it really has been idle for a day.
  async alarm() {
    const draft = this.draft();
    if (draft.lines.length && Date.now() - draft.updatedAt >= DRAFT_IDLE_MS) this.clearDraft();
  }
}
