/**
 * Tool errors the model can act on.
 *
 * A tool never throws to the client. Instead it returns isError: true with a
 * message that says what went wrong and what to do next, so the model can fix
 * its call or tell the user, instead of hitting an opaque failure.
 *
 * Invalid input never reaches a handler: the SDK checks it against the Zod
 * schema first and returns isError: true with the schema's messages, which
 * is why the schemas in schemas.ts carry their own error text.
 */
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

export const notFound = (id: string, action = "") =>
  toolError(`No note has the ID ${id}${action}. Call list_notes to see the IDs that exist, then try again with one of those.`);

/**
 * Runs a tool handler and turns an unexpected failure (for example, Workers
 * KV being briefly unavailable) into a recoverable error. The real error goes
 * to the Worker's logs, not to the model.
 */
export function guard<A, R>(tool: string, handler: (args: A) => Promise<R>) {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (err) {
      console.error(`${tool} failed`, err);
      return toolError(
        `${tool} could not reach the notes store just now, so nothing was changed. Wait a moment and try once more; if it fails again, tell the user the notes service is unavailable.`,
      );
    }
  };
}
