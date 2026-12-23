// What every tool answers with when something goes wrong, and the hints of a tool that only reads.

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

// A recoverable error: the model reads the text and can try something else.
export function toolError(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}

// Database problems are reported to the model in general terms, so table internals
// and connection details never reach a chat. The log gets only Postgres's error code
// and constraint name, never its message or detail: those can quote row values
// (for example "Key (org_id, email)=(...) already exists"), and rows stay out of logs.
export function databaseError(tool: string, error: unknown) {
  const pgError = error as { code?: unknown; constraint?: unknown };
  const code = typeof pgError?.code === "string" ? pgError.code : "unknown";
  const constraint = typeof pgError?.constraint === "string" ? ` (${pgError.constraint})` : "";
  console.error(`${tool} failed: Postgres error ${code}${constraint}`);
  // The mark tells a program, such as the AP worker, that this is no answer about the record: only that
  // the database could not be reached. Without it the worker could take an outage for "no such order".
  return { ...toolError("The sales database could not answer just now. Try again in a moment."), _meta: { "lsiw/temporary": true } };
}
