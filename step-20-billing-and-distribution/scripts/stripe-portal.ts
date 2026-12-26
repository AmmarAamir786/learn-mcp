// Sets up changing plan on an existing subscription (TEST MODE): the settings of Stripe's "confirm your new plan" page,
// and the webhook event that tells the server about the change. Safe to run again.
// Use it with: npm run stripe:portal:live   (scripts/stripe-setup.ts also runs it for a new Stripe account)
//
// Needs STRIPE_SECRET_KEY=sk_test_... in the git-ignored .env.stripe. It refuses a live key.
import { execFileSync } from "node:child_process";
import { Client } from "pg";

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) throw new Error("Put a TEST mode key (sk_test_...) in .env.stripe. Live keys are refused.");
const base = process.env.BETTER_AUTH_URL ?? "https://learn-mcp-step-20.ammar-stockroom.workers.dev";

async function stripe<Reply>(path: string, form?: Record<string, string>) {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: form ? "POST" : "GET",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form && new URLSearchParams(form),
  });
  const body = (await response.json()) as Reply & { error?: { message: string } };
  if (!response.ok) throw new Error(`Stripe: ${body.error?.message}`);
  return body;
}

// 1. The page may only move a subscription between the prices in our plans table.
const db = new Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const { rows } = await db.query<{ stripe_price_id: string }>("SELECT stripe_price_id FROM plans WHERE stripe_price_id IS NOT NULL ORDER BY price_pkr");
await db.end();
if (rows.length < 2) throw new Error("Pro and Business have no Stripe prices yet. Run npm run stripe:setup:live first.");
const form: Record<string, string> = {
  // Stripe allows changing a plan only if the customer can also change their card.
  "features[payment_method_update][enabled]": "true",
  "features[subscription_update][enabled]": "true",
  "features[subscription_update][default_allowed_updates][0]": "price",
  // Credit the unused days of the old plan and invoice the difference now, not on next month's bill.
  "features[subscription_update][proration_behavior]": "always_invoice",
};
for (const [i, { stripe_price_id }] of rows.entries()) {
  const price = await stripe<{ product: string }>(`prices/${stripe_price_id}`);
  form[`features[subscription_update][products][${i}][product]`] = price.product;
  form[`features[subscription_update][products][${i}][prices][0]`] = stripe_price_id;
}
const config = await stripe<{ id: string }>("billing_portal/configurations", form);

// 2. The existing webhook endpoint must also hear about changed subscriptions. Its signing secret stays the same.
const endpoints = await stripe<{ data: { id: string; url: string }[] }>("webhook_endpoints?limit=100");
for (const endpoint of endpoints.data.filter((e) => e.url === `${base}/stripe/webhook`)) {
  await stripe(`webhook_endpoints/${endpoint.id}`, {
    "enabled_events[0]": "checkout.session.completed",
    "enabled_events[1]": "customer.subscription.deleted",
    "enabled_events[2]": "customer.subscription.updated",
  });
  console.log(`Webhook endpoint ${endpoint.id} now also gets customer.subscription.updated.`);
}

// 3. Tell the Worker which settings to use.
execFileSync("npx", ["wrangler", "secret", "put", "STRIPE_PORTAL_CONFIG", "--env", "production"], { input: config.id, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" });
console.log(`Stripe's change-plan page uses ${config.id}.`);
