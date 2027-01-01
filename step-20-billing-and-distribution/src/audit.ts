import { waitUntil } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { forTenant } from "./db/tenant";
import { noteError } from "./observe/current-call";
import { describeError } from "./redact";
import type { TenantContext } from "./tenant/context";
import type { ServiceEnvelope } from "./tenant/service";

/**
 * THE AUDIT LOG: who called which tool, when, and how it ended (table
 * audit_log, migration 0021).
 *
 * It never takes a tool's arguments, its answer or an error's text, so no
 * secret and no customer's data can get into it. It takes IDs and these words:
 *
 * - started:      a tool that can change data is about to run
 * - ok:           it did what it was asked
 * - asked:        nothing happened yet, the user was asked to confirm first
 * - forbidden:    the person's role, or the app's scopes, don't allow it
 * - rate_limited: too many calls that change data, or too many searches, or
 *                 the action needs more than is left of the company's plan
 * - error:        it couldn't be done; the Worker's logs say why
 */
export type AuditResult = "started" | "ok" | "asked" | "forbidden" | "rate_limited" | "error";

export interface AuditEntry {
  /** The person it was done for, or the service when there is none. */
  by: { userId: string; requestId: string; clientId?: string } | ServiceEnvelope;
  action: string;
  result: AuditResult;
}

/**
 * Adds one row, inside the caller's transaction. Background work uses this
 * directly: the action and its row are then saved together or not at all.
 */
export async function recordAudit(db: Client, orgId: string, { by, action, result }: AuditEntry): Promise<void> {
  const [type, actor, clientId] = "service" in by ? ["service", by.service, null] : ["user", by.userId, by.clientId?.slice(0, 300) || null];
  await db.query("INSERT INTO audit_log (org_id, actor_type, actor, action, result, client_id, request_id) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    orgId,
    type,
    actor,
    action,
    result,
    clientId,
    by.requestId,
  ]);
}

const save = (ctx: TenantContext, action: string, result: AuditResult) => forTenant(ctx, (db) => recordAudit(db, ctx.orgId, { by: ctx, action, result }));

/**
 * Records how a call ended, after the answer has gone out (waitUntil keeps the
 * Worker alive for it), so nobody waits for the log. If the row can't be
 * saved, the same facts go to the Worker's logs instead.
 */
function saveLater(ctx: TenantContext, action: string, result: AuditResult): void {
  waitUntil(
    save(ctx, action, result).catch((err) =>
      console.error("audit row not saved", { orgId: ctx.orgId, userId: ctx.userId, clientId: ctx.clientId, requestId: ctx.requestId, action, result, error: describeError(err) }),
    ),
  );
}

/** Thrown when a change can't be recorded, so it isn't made. */
export class AuditUnavailableError extends Error {}

/**
 * Runs `work` and records it. For work that `changes` something, a "started"
 * row is saved FIRST, and the work doesn't run without it: otherwise a crash
 * at the wrong moment would leave a change that nobody can trace.
 */
export async function audited<T>(ctx: TenantContext, action: string, changes: boolean, work: () => Promise<T>, resultOf: (answer: T) => AuditResult = () => "ok"): Promise<T> {
  if (changes) {
    try {
      await save(ctx, action, "started");
    } catch (err) {
      noteError(err);
      console.error("audit log unavailable, so nothing was changed", { orgId: ctx.orgId, requestId: ctx.requestId, action, error: describeError(err) });
      throw new AuditUnavailableError();
    }
  }
  try {
    const answer = await work();
    saveLater(ctx, action, resultOf(answer));
    return answer;
  } catch (err) {
    saveLater(ctx, action, "error");
    throw err;
  }
}

/** How a tool call ended, read from its answer. */
export function resultOfTool(answer: unknown): AuditResult {
  const a = answer as { resultType?: string; isError?: boolean; structuredContent?: { confirmation_required?: unknown }; content?: { text?: string }[] } | undefined;
  if (a?.resultType === "input_required" || a?.structuredContent?.confirmation_required === true) return "asked";
  if (!a?.isError) return "ok";
  // Our own fixed beginnings: requiresRole (src/tenant) and the limits (src/tools/errors.ts, src/billing/usage.ts).
  const text = a.content?.[0]?.text ?? "";
  if (text.startsWith("403 Forbidden")) return "forbidden";
  if (text.startsWith("Rate limit reached") || text.startsWith("Plan limit reached")) return "rate_limited";
  return "error";
}

type Handler = (...args: unknown[]) => Promise<unknown>;
interface ToolConfig {
  annotations?: { readOnlyHint?: boolean };
  scopeChallenge?: (context: never) => unknown;
}

/**
 * Puts every tool registered on `server` from now on in the audit log. One
 * place, called before the first tool is registered (src/server.ts), so a new
 * tool can't be forgotten.
 *
 * NOT recorded: a call over the plan's limit (src/billing/usage.ts), which is
 * only in the Worker's logs; a call whose arguments don't match the tool's schema, which
 * never reaches the tool, and a call over the limit for all calls
 * (src/call-limit.ts), or a flood of calls would become a flood of rows.
 */
export function auditTools(server: McpServer, ctx: TenantContext): void {
  const register = server.registerTool.bind(server) as unknown as (name: string, config: ToolConfig, handler: Handler) => unknown;
  const recording = (name: string, config: ToolConfig, handler: Handler) => {
    const { scopeChallenge } = config;
    return register(
      name,
      {
        ...config,
        // The SDK asks this before the tool runs. An answer means "refuse".
        ...(scopeChallenge && {
          scopeChallenge: async (context: never) => {
            const refusal = await scopeChallenge(context);
            if (refusal) saveLater(ctx, name, "forbidden");
            return refusal;
          },
        }),
      },
      async (...args) => {
        try {
          return await audited(ctx, name, config.annotations?.readOnlyHint !== true, () => handler(...args), resultOfTool);
        } catch (err) {
          if (!(err instanceof AuditUnavailableError)) throw err;
          return {
            isError: true,
            content: [{ type: "text", text: `${name} could not start just now, so nothing was changed. Wait a moment and try once more; if it fails again, tell the user the sales service is unavailable.` }],
          };
        }
      },
    );
  };
  server.registerTool = recording as unknown as typeof server.registerTool;
}
