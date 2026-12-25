import { z } from "zod";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";

/**
 * A company's sales playbook: stored in Neon (company_playbook, migration
 * 0013, row-level security), read and written only inside the caller's own
 * company transaction (forTenant), with the company taken from the verified
 * tenant context. No function here takes a company ID.
 *
 * Every item is ONE short line of plain text. The schema below is the rule
 * for what an admin may store, and the skill (src/skills/company-playbook.ts)
 * shows the items only as quoted strings. Not cached in KV: the skill's
 * digests must match the content a client reads moments later, and a KV copy
 * that is up to a minute stale at another location could break that.
 */

/** One playbook line: plain text on one line, 3 to 160 characters. */
export const PlaybookItem = z
  .string()
  .trim()
  .min(3, { error: "Each item must be at least 3 characters." })
  .max(160, { error: "Each item can be at most 160 characters: keep it to one short line." })
  // No line breaks, tabs or other control characters: an item can't start a
  // new line, a heading or a list of its own in the skill.
  // A refine, not a regex: zod would copy a regex into the tool's JSON Schema,
  // where \p{...} is not portable (Python rejects it), and ChatGPT then appears
  // to drop every tool. The rule still runs here, on every call.
  .refine((item) => /^[^\p{Cc}\p{Cf}]+$/u.test(item), { error: "Each item must be one line of plain text, with no line breaks or control characters." })
  // No backticks: the skill shows the items inside a code fence.
  .regex(/^[^`]+$/, { error: "Each item can't contain backticks (`)." });

export const PLAYBOOK_LIMITS = { salesTargets: 5, productTerms: 10, signOffSteps: 6 } as const;

const list = (max: number, what: string, example: string) =>
  z
    .array(PlaybookItem)
    .max(max, { error: `At most ${max} ${what}.` })
    .describe(`Up to ${max} ${what}, each one short line, for example "${example}". An empty list clears them.`);

/** What an admin sends: the whole playbook, replacing the old one. */
export const PlaybookInput = z.strictObject({
  salesTargets: list(PLAYBOOK_LIMITS.salesTargets, "sales targets", "Monthly revenue of PKR 1,200,000"),
  productTerms: list(PLAYBOOK_LIMITS.productTerms, "product terms", "Green tea: no discount above 10%"),
  signOffSteps: list(PLAYBOOK_LIMITS.signOffSteps, "sign-off steps", "Discounts above 15% need the sales manager's approval"),
});
export type PlaybookInput = z.infer<typeof PlaybookInput>;

export const Playbook = z.object({
  salesTargets: z.array(z.string()),
  productTerms: z.array(z.string()),
  signOffSteps: z.array(z.string()),
  updatedAt: z.string().describe("When the playbook last changed (ISO 8601, UTC)."),
});
export type Playbook = z.infer<typeof Playbook>;

/** The caller's company's playbook, or null if its admins haven't set one. */
export async function getPlaybook(ctx: TenantContext): Promise<Playbook | null> {
  return forTenant(ctx, (db) => readPlaybook(db, ctx.orgId), { readOnly: true });
}

/** Replaces the caller's company's playbook. Admin-only: the TOOL checks the role first. */
export async function savePlaybook(ctx: TenantContext, playbook: PlaybookInput): Promise<Playbook> {
  return forTenant(ctx, async (db) => {
    await db.query(
      `INSERT INTO company_playbook (org_id, sales_targets, product_terms, sign_off_steps, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (org_id) DO UPDATE
         SET sales_targets = EXCLUDED.sales_targets,
             product_terms = EXCLUDED.product_terms,
             sign_off_steps = EXCLUDED.sign_off_steps,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
      [ctx.orgId, playbook.salesTargets, playbook.productTerms, playbook.signOffSteps, ctx.userId],
    );
    return (await readPlaybook(db, ctx.orgId))!;
  });
}

async function readPlaybook(db: import("pg").Client, orgId: string): Promise<Playbook | null> {
  const { rows } = await db.query<{ sales_targets: string[]; product_terms: string[]; sign_off_steps: string[]; updated_at: Date }>(
    "SELECT sales_targets, product_terms, sign_off_steps, updated_at FROM company_playbook WHERE org_id = $1",
    [orgId],
  );
  const r = rows[0];
  if (!r) return null;
  return Playbook.parse({
    salesTargets: r.sales_targets,
    productTerms: r.product_terms,
    signOffSteps: r.sign_off_steps,
    updatedAt: r.updated_at.toISOString(),
  });
}
