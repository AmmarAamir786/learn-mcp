// The web pages people see while connecting an app: sign in, choose a company, allow access.
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";

// Turns special characters into harmless text, so a name like "<script>" can't run as code on our page.
function escape(text: string) {
  return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function page(title: string, body: string, script = "", status = 200) {
  // Only the script and style with this one-time code may run on the page.
  const nonce = crypto.randomUUID();
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style nonce="${nonce}">
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 24rem; margin: 4rem auto; padding: 0 1rem; color: #1c1c1c; background: #fff; }
  label { display: block; margin-top: 1rem; }
  [hidden] { display: none; }
  input { font: inherit; width: 100%; padding: .5rem; box-sizing: border-box; }
  button { font: inherit; width: 100%; padding: .6rem; margin-top: 1rem; cursor: pointer; border: 1px solid #14532d; border-radius: 6px; color: #14532d; background: #fff; }
  #submit, #allow { color: #fff; background: #14532d; }
  #error { color: #b00020; }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
${body}
<p id="error" role="alert"></p>
<script nonce="${nonce}">
  // Sends data to Better Auth. The page's address holds the signed details of the app that is connecting.
  async function send(path, data) {
    const response = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Only the sign-in pages of a connecting app carry signed details (sig=...) to send back.
      body: JSON.stringify({ ...data, oauth_query: location.search.includes("sig=") ? location.search.slice(1) : undefined }),
    });
    const reply = await response.json().catch(() => ({}));
    // The signed details in the address only work for 10 minutes.
    if (reply.error === "invalid_signature") throw new Error("This page has expired. Go back to your app and connect again.");
    if (!response.ok) throw new Error(reply.message || reply.error_description || "Something went wrong. Please try again.");
    return reply;
  }
  // Runs one action, then moves to the next page. Any problem is shown to the person.
  async function run(action) {
    document.getElementById("error").textContent = "";
    try {
      const reply = await action();
      if (reply.url) location.href = reply.url;
      else if (!reply.done) document.body.textContent = "You are signed in. You can close this page.";
    } catch (error) {
      document.getElementById("error").textContent = error.message;
    }
  }
  ${script}
</script>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "same-origin",
      // No other website may show this page inside its own, to trick people into clicking Allow.
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

function errorPage(message: string) {
  return page("Please start again", `<p>${escape(message)}</p>`, "", 400);
}

export function signInPage() {
  return page(
    "Sign in to Stockroom",
    `<form id="form">
  <label id="name-row" hidden>Name <input name="name" autocomplete="name" maxlength="80"></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button id="submit">Sign in</button>
</form>
<button id="switch" type="button">I'm new here: create an account</button>`,
    `const form = document.getElementById("form");
  let isNew = false;
  document.getElementById("switch").onclick = () => {
    isNew = !isNew;
    document.getElementById("name-row").hidden = !isNew;
    form.elements.name.required = isNew;
    form.elements.password.autocomplete = isNew ? "new-password" : "current-password";
    document.getElementById("submit").textContent = isNew ? "Create account" : "Sign in";
    document.getElementById("switch").textContent = isNew ? "I already have an account" : "I'm new here: create an account";
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const { name, email, password } = Object.fromEntries(new FormData(form));
    run(() => isNew ? send("/sign-up/email", { name, email, password }) : send("/sign-in/email", { email, password }));
  };`,
  );
}

export async function chooseCompanyPage(request: Request, auth: Auth) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return errorPage("You are not signed in. Go back to your app and connect again.");
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  return page(
    "Choose a company",
    companies.map((company) => `<button class="company" value="${escape(company.id)}">${escape(company.name)}</button>`).join("\n"),
    `for (const button of document.querySelectorAll(".company")) {
    button.onclick = () => run(async () => {
      await send("/organization/set-active", { organizationId: button.value });
      return send("/oauth2/continue", { postLogin: true });
    });
  }`,
  );
}

export async function consentPage(request: Request, auth: Auth) {
  // Keep only the signed details. If someone changed them, the check fails.
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key)));
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query.toString(), secret))) {
    return errorPage("This link has expired or was changed. Go back to your app and connect again.");
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return errorPage("You are not signed in. Go back to your app and connect again.");
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  const company = companies.find((item) => item.id === session.session.activeOrganizationId);
  const app = await auth.api.getOAuthClientPublic({
    query: { client_id: query.get("client_id") ?? "" },
    headers: request.headers,
  });
  // An app can call itself anything, so we also show where the person will be sent.
  const redirect = new URL(query.get("redirect_uri") ?? "");
  return page(
    "Allow access?",
    `<p><strong>${escape(app.client_name ?? "An app")}</strong> wants to read your company's Stockroom sales.</p>
<p>After this you will be sent to <strong>${escape(redirect.host || redirect.href)}</strong>. Only continue if you know this address.</p>
<p>Signed in as ${escape(session.user.email)}, company: ${escape(company?.name ?? "none")}.</p>
<button id="allow">Allow</button>
<button id="deny">Don't allow</button>`,
    `document.getElementById("allow").onclick = () => run(() => send("/oauth2/consent", { accept: true }));
  document.getElementById("deny").onclick = () => run(() => send("/oauth2/consent", { accept: false }));`,
  );
}

// Opened from the link invite_member returns. The person signs in with the invited email, then accepts.
export async function acceptInvitationPage(request: Request, auth: Auth) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    // Not signed in yet: the same form as the sign-in page. After signing in, the page reloads.
    return page(
      "Sign in to accept your invitation",
      `<form id="form">
  <label id="name-row" hidden>Name <input name="name" autocomplete="name" maxlength="80"></label>
  <label>Email <input name="email" type="email" autocomplete="email" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" minlength="8" required></label>
  <button id="submit">Sign in</button>
</form>
<button id="switch" type="button">I'm new here: create an account</button>`,
      `const form = document.getElementById("form");
  let isNew = false;
  document.getElementById("switch").onclick = () => {
    isNew = !isNew;
    document.getElementById("name-row").hidden = !isNew;
    form.elements.name.required = isNew;
    document.getElementById("submit").textContent = isNew ? "Create account" : "Sign in";
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const { name, email, password } = Object.fromEntries(new FormData(form));
    run(async () => {
      await (isNew ? send("/sign-up/email", { name, email, password }) : send("/sign-in/email", { email, password }));
      location.reload();
      return { done: true };
    });
  };`,
    );
  }
  // Only the invited person may see the invitation: Better Auth checks the email matches.
  const invitation = await auth.api.getInvitation({ query: { id }, headers: request.headers }).catch(() => null);
  if (!invitation) {
    return errorPage("This invitation was not found, has expired, or is for a different email address than the one you are signed in with.");
  }
  // Written into the page's script, so "<" is escaped and can't end the script early.
  const invitationId = JSON.stringify(invitation.id).replace(/</g, "\\u003c");
  return page(
    "Join a company?",
    `<p>You are invited to join <strong>${escape(invitation.organizationName)}</strong> as <strong>${escape(invitation.role)}</strong>.</p>
<p>Signed in as ${escape(session.user.email)}.</p>
<button id="allow">Accept</button>
<button id="deny">Decline</button>`,
    `const finish = (text) => { document.body.textContent = text; return {}; };
  document.getElementById("allow").onclick = () => run(async () => {
    await send("/organization/accept-invitation", { invitationId: ${invitationId} });
    return finish("You have joined the company. In Claude or ChatGPT, disconnect and connect again, then choose it.");
  });
  document.getElementById("deny").onclick = () => run(async () => {
    await send("/organization/reject-invitation", { invitationId: ${invitationId} });
    return finish("You declined the invitation.");
  });`,
  );
}

// /billing and /billing/done: plain pages outside the chat. Paying happens only on Stripe's own page,
// which an owner or admin opens with upgrade_plan (it creates the checkout for their company).
export function billingPage(url: URL) {
  if (url.pathname === "/billing/done") {
    const canceled = url.searchParams.has("canceled");
    return page(
      canceled ? "Checkout canceled" : "Thank you",
      `<p>${canceled ? "Nothing was charged." : "Stripe is confirming your payment. Your plan changes in a moment."} You can close this page and go back to your chat.</p>`,
    );
  }
  return page(
    "Stockroom plans",
    `<p><strong>Free</strong>: 300 tool calls a month.</p>
<p><strong>Pro</strong>: Rs 4,900 a month, 5,000 tool calls, imports and yearly reports.</p>
<p><strong>Business</strong>: Rs 19,900 a month, 50,000 tool calls, imports and yearly reports.</p>
<p>To upgrade, a company owner or admin asks in the chat: "Upgrade us to Pro". That opens Stripe's secure checkout page.</p>`,
  );
}
