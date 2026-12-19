/** The message of anything thrown, with its cause's code and message when it has one ("fetch failed" says nothing alone). */
export function errorMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause as { code?: unknown; message?: unknown } | undefined;
  if (!cause || typeof cause !== "object") return err.message;
  const parts = [typeof cause.code === "string" ? cause.code : "", typeof cause.message === "string" ? cause.message : ""].filter(Boolean);
  return parts.length ? `${err.message} (${parts.join(": ")})` : err.message;
}
