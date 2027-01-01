import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { EVENTS, type EventName } from "../events/definitions";
import { fromCursor, occurrence, recentEvents, toCursor } from "../events/outbox";
import type { TenantContext } from "../tenant";
import { guard, toolError } from "./errors";
import { UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";

const NAMES = EVENTS.map((e) => e.name) as [EventName, ...EventName[]];

const Output = z.object({
  untrusted_text: UntrustedNote,
  events: z
    .array(
      z.object({
        eventId: z.string().describe("The same for every copy of an event, however it reached the user. Skip one you have already handled."),
        name: z.enum(NAMES),
        timestamp: z.string().describe("When it happened, ISO 8601, UTC."),
        data: z.record(z.string(), z.unknown()).describe("order.created: order_no, order_date, total, line_count. sales.threshold_reached: month, threshold, total, currency, order_no."),
      }),
    )
    .describe("In the order they happened, the newest last."),
  cursor: z.string().describe("Pass as after next time, to get only newer events."),
  has_more: z.boolean().describe("true when there are more events after this cursor: call again with it."),
});

/**
 * Read-only: the fallback for apps that don't support the Events extension.
 * It reads the same outbox as events/poll and the webhooks, so an event has
 * the same eventId whichever way it arrives.
 *
 * Nothing reaches the user by itself this way: somebody has to ask.
 */
export function registerListRecentEvents(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_recent_events",
    {
      title: "List recent events",
      description:
        "What happened lately in the user's company: new orders (order.created) and reached monthly sales targets (sales.threshold_reached). " +
        "Use it when the user asks what is new or when the target was reached, and this app can't subscribe to MCP events. " +
        "Without after, it returns the latest events. To see only what is new since then, pass the returned cursor back as after. " +
        "Orders from a bulk import are not listed one by one. It doesn't watch for events: it answers once, so don't call it in a loop. " +
        "An event is a snapshot of the moment it happened. For the current figures or an order's details, call list_orders (with order_no), or show_dashboard, which also shows how far the month is from its target.",
      inputSchema: z.strictObject({
        name: z.enum(NAMES, { error: `name must be ${NAMES.join(" or ")}.` }).optional().describe("Optional. Only this kind of event."),
        after: z
          .string()
          .regex(/^c[0-9]{1,15}$/, { error: "after must be a cursor from an earlier list_recent_events call, unchanged. Leave it out for the latest events." })
          .optional().describe("Optional. The cursor from an earlier call, to get only newer events."),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be at least 1." })
          .max(50, { error: "limit can be at most 50." })
          .default(10)
          .describe("How many events to return, 1 to 50. Default 10."),
      }),
      outputSchema: Output,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard("list_recent_events", async ({ name, after, limit }: { name?: EventName; after?: string; limit: number }) => {
      const position = after === undefined ? null : fromCursor(after);
      if (position === undefined) return toolError("after must be a cursor from an earlier list_recent_events call, unchanged. Leave it out for the latest events.");
      const { events, last, hasMore } = await forTenant(ctx, (db) => recentEvents(db, ctx.orgId, { name, after: position, limit }), { readOnly: true });

      const found = events.map(occurrence);
      const cursor = toCursor(last);
      const lines = [found.length ? `${found.length} event${found.length === 1 ? "" : "s"}, the newest last:` : after === undefined ? "No events yet." : "Nothing new since that cursor."];
      for (const e of found) lines.push(`- ${e.timestamp} ${e.name} ${JSON.stringify(e.data)} (eventId ${e.eventId})`);
      lines.push(hasMore ? `There are more: call again with after "${cursor}".` : `For newer events later, pass after "${cursor}".`);
      return { content: [{ type: "text" as const, text: marked(lines.join("\n")) }], structuredContent: { untrusted_text: UNTRUSTED, events: found, cursor, has_more: hasMore } };
    }),
  );
}
