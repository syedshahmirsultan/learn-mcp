import type { PlanName } from "../billing/plans";
import { inSpan } from "../observe/spans";
import { tenantEnvelope, type TenantContext, type TenantEnvelope } from "../tenant/context";
import type { CsvRow } from "./csv";

/**
 * One message on the order-imports queue: up to 50 rows of one import.
 *
 * `tenant` says which company and user the work is for. It comes from the
 * verified token of the call that started the import, never from the CSV. It
 * carries no role: by the time the consumer runs, the user may have been
 * demoted or removed, so the consumer looks the role up again.
 */
export interface OrderImportMessage {
  tenant: TenantEnvelope;
  importId: string;
  /** The company's plan when the import was started. If it has a smaller one later, the import stops. */
  plan?: PlanName;
  rows: CsvRow[];
}

export const ROWS_PER_MESSAGE = 50;

/** The role that may import orders: checked by the tool, and again by the consumer before it saves anything. */
export const IMPORT_ROLE = "admin";

/** What the tool needs from the queue binding: only the sending side. */
export type ImportQueue = Pick<Queue<OrderImportMessage>, "sendBatch">;

/**
 * Splits the rows into messages and sends them in one call. The tool's limits
 * keep this inside the queue's own (100 messages and 256 KB per call, 128 KB
 * per message): 500 rows are 10 messages, from at most 50 KB of CSV.
 *
 * Sending the same import twice is harmless: each row keeps its import ID and
 * row number, which is how the consumer recognises one it has already handled.
 */
export async function sendRows(queue: ImportQueue, ctx: TenantContext, importId: string, rows: CsvRow[]): Promise<number> {
  const tenant = tenantEnvelope(ctx);
  const messages: { body: OrderImportMessage }[] = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_MESSAGE) {
    messages.push({ body: { tenant, importId, plan: ctx.plan, rows: rows.slice(i, i + ROWS_PER_MESSAGE) } });
  }
  const labels = { "app.request_id": tenant.requestId, "app.org_id": tenant.orgId, "app.import_id": importId, "app.messages": messages.length, "app.rows": rows.length };
  await inSpan("queue send order-imports", labels, () => queue.sendBatch(messages));
  return messages.length;
}
