// Observability (step 17): one structured JSON log line per tool call, and simple "spans" around
// slow work (database, queue, Workflow). Workers Logs stores every line and lets you search them by
// field in the dashboard; automatic tracing (wrangler.jsonc) records each request's subrequests.
//
// What a line may contain: names, IDs, durations and outcomes. Never secrets, tokens, arguments,
// results or personal data such as names and emails (user IDs are opaque random strings).

type Fields = Record<string, string | number | boolean | null | undefined>;

export function logEvent(event: string, fields: Fields) {
  console.log(JSON.stringify({ event, at: new Date().toISOString(), ...fields }));
}

// Times one piece of work and logs it as a span: { event: "span", span: "db.transaction", durationMs, ok }.
// requestId ties every span of one tool call together.
export async function span<Result>(name: string, requestId: string | undefined, work: () => Promise<Result>): Promise<Result> {
  const started = Date.now();
  try {
    const result = await work();
    logEvent("span", { span: name, requestId, durationMs: Date.now() - started, ok: true });
    return result;
  } catch (error) {
    logEvent("span", { span: name, requestId, durationMs: Date.now() - started, ok: false, errorType: errorType(error) });
    throw error;
  }
}

// A short, safe label for an error: its class and Postgres or protocol code, never its message
// (a database error message can quote row values).
export function errorType(error: unknown) {
  const code = (error as { code?: string | number })?.code;
  const name = (error as Error)?.name ?? "Error";
  return code === undefined ? name : `${name}:${code}`;
}
