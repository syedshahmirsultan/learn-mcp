/**
 * Tool errors the model can act on.
 *
 * A tool never throws to the client. Instead it returns isError: true with a
 * message that says what went wrong and what to do next, so the model can fix
 * its call or tell the user, instead of hitting an opaque failure.
 *
 * Invalid input never reaches a handler: the SDK checks it against the Zod
 * schema first and returns isError: true with the schema's messages, which
 * is why the schemas carry their own error text.
 */
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Runs a tool handler and turns an unexpected failure (for example, Neon or
 * D1 being briefly unreachable) into a recoverable error. The real error goes
 * to the Worker's logs, not to the model, so no SQL or connection detail leaks.
 */
export function guard<A, R>(tool: string, handler: (args: A) => Promise<R>) {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (err) {
      console.error(`${tool} failed`, err);
      return toolError(
        `${tool} could not reach the database just now. This tool only reads, so nothing was changed. Wait a moment and try once more; if it fails again, tell the user the sales service is unavailable.`,
      );
    }
  };
}
