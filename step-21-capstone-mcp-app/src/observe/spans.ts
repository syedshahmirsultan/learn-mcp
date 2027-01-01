import { tracing } from "cloudflare:workers";
import { errorType } from "./current-call";

/**
 * CUSTOM SPANS: timed steps inside a trace. Cloudflare already records the
 * request, D1 and Durable Objects. It can't see inside our Postgres
 * connection, or which tool a request called, so src/db and ./tool-calls.ts use this.
 *
 * Labels are IDs, counts and fixed words, like the log line: never SQL values,
 * names or emails. "app.request_id" joins a trace to the log
 * line and the audit rows of the same request.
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
      // stack, and a Postgres message can quote a company's row.
      span.setAttribute("error.type", errorType(err));
      span.setStatus({ code: "error" });
      throw err;
    }
  });
}
