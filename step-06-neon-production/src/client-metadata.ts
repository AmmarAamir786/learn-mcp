// When Claude or ChatGPT connects, its ID is a web address that describes the app.
// Our server opens that address, so it must only open addresses we trust.
const TRUSTED_HOSTS = ["claude.ai", "chatgpt.com"];

export function isTrustedApp(clientId: string) {
  return TRUSTED_HOSTS.includes(new URL(clientId).hostname);
}

// A redirect could send our server to a different address than the one we checked.
// 304 is not a redirect: it means "nothing changed since last time".
const REDIRECTS = [301, 302, 303, 307, 308];

export async function fetchClientMetadata(url: string | URL | Request, init?: RequestInit) {
  // Workers don't support redirect: "error", so we ask for the reply as it is and check it ourselves.
  const response = await fetch(url, { ...init, redirect: "manual" });
  if (REDIRECTS.includes(response.status)) throw new Error("The app's description must not redirect.");
  return response;
}
