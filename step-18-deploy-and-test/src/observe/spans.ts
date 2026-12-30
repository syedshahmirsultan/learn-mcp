import { tracing } from "cloudflare:workers";
import { errorType } from "./current-call";

/**
 * CUSTOM SPANS: timed steps inside a trace. Cloudflare already records the
 * request, D1, KV, Durable Objects and the bare queue calls. It can't see
 * inside our Postgres connection or say what a queue message or a Workflow
 * step was for, so src/db, src/imports, src/events and src/reports use this.
 *
 * Labels are IDs, counts and fixed words, like the log line: never SQL values,
 * names or emails. Work that runs later (a queue, a Workflow) is a trace of
 * its own. "app.request_id" is the same in all of them, and joins them.
 */
type Labels = Record<string, string | number | boolean | undefined>;
type Span = Parameters<Parameters<typeof tracing.enterSpan>[1]>[0];

export function inSpan<T>(name: string, labels: Labels, work: (span: Span) => Promise<T>): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(labels);
    try {
      return await work(span);
    } catch (err) {
      // Not span.recordException(err): it would store the error's message and
      // stack, and a Postgres message can quote a customer's row.
      span.setAttribute("error.type", errorType(err));
      span.setStatus({ code: "error" });
      throw err;
    }
  });
}

/** "learn-mcp-step-18-order-imports" as "order-imports", for a span's name: the same in every environment. */
export const shortName = (queue: string) => queue.replace(/^learn-mcp-step-\d+-(?:dev-|staging-)?/, "");
