// Sets up Stripe (TEST MODE) for this server: products and monthly prices for Pro and Business, the
// prices' IDs in the plans table, and the webhook endpoint (its signing secret becomes a Wrangler secret).
// Use it with: npm run stripe:setup:live
//
// Needs, in the git-ignored .env.stripe: STRIPE_SECRET_KEY=sk_test_... from a bootcamp-only Stripe account
// (Developers → API keys, with "Test mode" on). It refuses a live key (sk_live_...).
import { execFileSync } from "node:child_process";
import { Client } from "pg";

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) throw new Error("Put a TEST mode key (sk_test_...) in .env.stripe. Live keys are refused.");
const base = process.env.BETTER_AUTH_URL ?? "https://learn-mcp-step-20.ammar-stockroom.workers.dev";

async function stripe(path: string, form: Record<string, string>) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const body = (await response.json()) as { id: string; secret?: string; error?: { message: string } };
  if (!response.ok) throw new Error(`Stripe: ${body.error?.message}`);
  return body;
}

const plans = [
  { id: "pro", name: "Stockroom Pro", pkr: 4900 },
  { id: "business", name: "Stockroom Business", pkr: 19900 },
];
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
for (const plan of plans) {
  const product = await stripe("products", { name: plan.name });
  // Stripe amounts are in the smallest unit: paisa for PKR.
  const price = await stripe("prices", { product: product.id, currency: "pkr", unit_amount: String(plan.pkr * 100), "recurring[interval]": "month" });
  await db.query("UPDATE plans SET stripe_price_id = $2 WHERE plan_id = $1", [plan.id, price.id]);
  console.log(`${plan.name}: ${price.id}`);
}
await db.end();

const endpoint = await stripe("webhook_endpoints", {
  url: `${base}/stripe/webhook`,
  "enabled_events[0]": "checkout.session.completed",
  "enabled_events[1]": "customer.subscription.deleted",
  "enabled_events[2]": "customer.subscription.updated",
});
// Hand both keys to the Worker as secrets (never in a file the repo tracks).
const windows = process.platform === "win32";
execFileSync("npx", ["wrangler", "secret", "put", "STRIPE_WEBHOOK_SECRET", "--env", "production"], { input: endpoint.secret, stdio: ["pipe", "inherit", "inherit"], shell: windows });
execFileSync("npx", ["wrangler", "secret", "put", "STRIPE_SECRET_KEY", "--env", "production"], { input: key, stdio: ["pipe", "inherit", "inherit"], shell: windows });
// The page for changing plan later (Pro to Business) needs its own settings.
execFileSync("node", ["scripts/stripe-portal.ts"], { stdio: "inherit" });
console.log(`Webhook endpoint ${endpoint.id} → ${base}/stripe/webhook. Both secrets are set on the Worker.`);
