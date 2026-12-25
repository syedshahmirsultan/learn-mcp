import type { Client } from "pg";
import { z } from "zod";
import { roleInCompany } from "../auth/create-auth";
import { forTenant, lookupPlacement } from "../db/tenant";
import { publishAfter, type EventQueue } from "../events/queue";
import { lockOrders } from "../sales/create-order";
import type { TenantEnvelope } from "../tenant/context";
import { logFailure } from "../tools/errors";
import { IMPORT_ROLE, type OrderImportMessage } from "./queue";
import { quote, validateRow, type ValidRow } from "./rows";
import { failRows, findImport, handledRows, lookUp, refuseImport, saveOrders } from "./store";

/**
 * THE QUEUE CONSUMER: saves the orders that bulk_import_orders put on the
 * queue. Cloudflare calls the Worker's queue() handler (src/index.ts), which
 * calls one of the two functions at the bottom of this file.
 *
 * RETRY OR NOT: one question decides. Could the same message succeed later?
 *
 * - Yes: throw, so the message is retried. Neon or D1 can't be reached, a
 *   query timed out, or anything we didn't expect. Nothing was saved: each
 *   message is one transaction.
 * - No: record the answer and let the message go. A bad date or an unknown
 *   product is just as wrong in 30 seconds, so the ROW fails, with a reason.
 *   If the person may no longer import, the IMPORT is refused. A message that
 *   isn't ours, or names an import this company doesn't have, is logged and
 *   dropped.
 *
 * Each message is acknowledged on its own, so one that fails doesn't make the
 * rest of its batch run again.
 */

/** Checked again on arrival: a message is data, and an older version of the Worker may have sent it. */
const Message = z.object({
  tenant: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
  importId: z.uuid(),
  rows: z
    .array(
      z.object({
        row: z.number().int().min(2),
        order_date: z.string(),
        customer_email: z.string(),
        product: z.string(),
        quantity: z.string(),
        unit_price: z.string().optional(),
        problem: z.string().optional(),
      }),
    )
    .min(1),
}) satisfies z.ZodType<OrderImportMessage>;

/** The import-orders queue: save the valid rows as orders, and record the rest as failed. */
async function importOrders(authDb: D1Database, { tenant, importId, rows }: OrderImportMessage): Promise<void> {
  await inImport(tenant, importId, async (db) => {
    // A message can arrive twice. Rows that already have a result are done.
    const handled = await handledRows(db, tenant.orgId, importId, rows.map((r) => r.row));
    const todo = rows.filter((r) => !handled.has(r.row));
    if (todo.length === 0) return;

    const failed: { row: number; reason: string }[] = [];
    const valid: ValidRow[] = [];
    for (const r of todo) {
      const checked = validateRow(r);
      if ("reason" in checked) failed.push(checked);
      else valid.push(checked);
    }
    const ids = await lookUp(db, tenant.orgId, valid);
    const orders: Parameters<typeof saveOrders>[3] = [];
    valid.forEach((row, i) => {
      const { customerId, productId } = ids[i];
      if (customerId !== null && productId !== null) {
        orders.push({ row, customerId, productId });
        return;
      }
      const missing = [
        customerId === null && `No customer with the email ${quote(row.customerEmail)}.`,
        productId === null && `No product named ${quote(row.product)}.`,
      ].filter(Boolean);
      failed.push({ row: row.row, reason: missing.join(" ") });
    });

    // Last, right before writing: minutes or hours may have passed since the
    // tool call, so ask the membership table, not the message, what this
    // person may do NOW.
    const refusal = await whyRefused(authDb, tenant);
    if (refusal) {
      console.warn("import refused", { ...tenant, importId, refusal });
      await refuseImport(db, tenant.orgId, importId, refusal);
      return;
    }
    await saveOrders(db, tenant, importId, orders);
    await failRows(db, tenant.orgId, importId, failed);
  });
}

/**
 * The dead-letter queue: messages that failed every retry. Their rows are
 * recorded as failed, so the import still finishes. Rows that do have a result
 * keep it: the last try may have saved them just before its connection broke.
 *
 * No membership check: this saves no orders, and the import has to finish even
 * if the person has left.
 */
async function failDeadRows({ tenant, importId, rows }: OrderImportMessage): Promise<void> {
  const reason = "The import service could not save this row after several tries. No order was saved for it.";
  await inImport(tenant, importId, (db) => failRows(db, tenant.orgId, importId, rows.map(({ row }) => ({ row, reason }))));
}

/**
 * Runs `work` in one transaction in the company's own database (the step 7
 * tenant router), under row-level security, after checking that the import
 * really is this company's, was started by this user, and wasn't stopped.
 *
 * lockOrders comes first: messages of one company take turns, so when the same
 * message is delivered twice at once, the second sees what the first saved.
 */
async function inImport({ orgId, userId, requestId }: TenantEnvelope, importId: string, work: (db: Client) => Promise<void>): Promise<void> {
  const placement = await lookupPlacement(orgId);
  await forTenant({ orgId, placement }, async (db) => {
    await lockOrders(db, orgId);
    const record = await findImport(db, orgId, importId);
    if (!record || record.created_by !== userId) {
      console.error("import message dropped: this company and user have no such import", { orgId, userId, requestId, importId });
      return;
    }
    if (record.status === "refused") return;
    await work(db);
  });
}

/** Why this person may not import orders right now, or null when they may. */
async function whyRefused(authDb: D1Database, { orgId, userId }: TenantEnvelope): Promise<string | null> {
  const role = await roleInCompany(authDb, userId, orgId);
  if (role === IMPORT_ROLE) return null;
  return role === null
    ? "The person who started this import is no longer a member of the company, so the import was stopped."
    : "The person who started this import is no longer an admin of the company, so the import was stopped.";
}

async function eachMessage(batch: MessageBatch, handle: (message: OrderImportMessage) => Promise<void>): Promise<void> {
  for (const message of batch.messages) {
    const parsed = Message.safeParse(message.body);
    if (!parsed.success) {
      // Only the paths: the values could be a company's data.
      console.error("import message dropped: not the expected shape", { id: message.id, at: parsed.error.issues.map((i) => i.path.join(".")) });
      message.ack();
      continue;
    }
    try {
      await handle(parsed.data);
      message.ack();
    } catch (err) {
      logFailure(`queue ${batch.queue}`, err);
      message.retry();
    }
  }
}

// Imported orders can reach the monthly target, so an event may need publishing.
export const consumeOrderImports = (batch: MessageBatch, authDb: D1Database, events: EventQueue) =>
  eachMessage(batch, (m) => publishAfter(m.tenant, events, () => importOrders(authDb, m)));
export const consumeDeadOrderImports = (batch: MessageBatch) => eachMessage(batch, failDeadRows);
