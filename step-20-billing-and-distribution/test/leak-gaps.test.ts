import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db/client";
import { logFailure } from "../src/tools/errors";
import { withOwnerDb } from "./owner-db";
import { callConfirmed } from "./rpc";
import { B_EMAIL, B_PRODUCT, twoCompanies } from "./two-companies";

/**
 * The gaps row-level security doesn't close by itself (book lesson 19.10),
 * each with a check. Hyperdrive query caching being off is in NOTES.md
 * (`npx cf hyperdrive get <id>` shows it), since tests can't reach that setting.
 */

const POLICY = "(org_id = current_setting('app.tenant_id'::text, true))";

describe("row-level security is on, forced, and the same on every company table", () => {
  it("every table with an org_id column has RLS enabled and forced, with one USING + WITH CHECK policy", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ table: string; enabled: boolean; forced: boolean; policies: { qual: string; check: string; roles: string; cmd: string }[] }>(
        `SELECT n.nspname || '.' || c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
                coalesce((SELECT json_agg(json_build_object('qual', p.qual, 'check', p.with_check, 'roles', array_to_string(p.roles, ','), 'cmd', p.cmd))
                            FROM pg_policies p WHERE p.schemaname = n.nspname AND p.tablename = c.relname), '[]') AS policies
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')
            AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
          ORDER BY 1`,
      ),
    );
    // 10 sales and staging tables, plus tenants (0008), company_settings (0010),
    // policy_documents and policy_passages (0011), company_playbook (0013), imports (0015), import_rows (0016)
    // sales_reports (0017), event_outbox (0019), audit_log (0021), and
    // company_plans, checkout_sessions and stripe_events (0022).
    expect(rows.length).toBe(23);
    for (const r of rows) {
      expect({ table: r.table, enabled: r.enabled, forced: r.forced }).toEqual({ table: r.table, enabled: true, forced: true });
      // Exactly one policy, for every command and every role, with the same
      // test in USING and WITH CHECK. (A second, permissive policy would be
      // OR-ed with this one and could widen it.)
      expect(r.policies, r.table).toEqual([{ qual: POLICY, check: POLICY, roles: "public", cmd: "ALL" }]);
    }
  });
});

describe("what row-level security doesn't cover (lesson 19.10)", () => {
  it("the connector can run two SECURITY DEFINER functions only (they run as their owner, skipping RLS): the webhook's lookup", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query(
        `SELECT p.oid::regprocedure::text AS fn, pg_get_function_result(p.oid) AS returns, p.proconfig AS config
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE p.prosecdef
            AND n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND has_function_privilege(current_user, p.oid, 'EXECUTE')
          ORDER BY 1`,
      ),
    );
    // Each takes one ID and returns one text, the company (migration 0022). Any other is a hole.
    const config = ["search_path=pg_catalog, pg_temp"];
    expect(rows).toEqual([
      { fn: "company_of_checkout_session(text)", returns: "text", config },
      { fn: "company_of_subscription(text)", returns: "text", config },
    ]);
  });

  it("the connector can read no view unless it is security_invoker, and no materialized view", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query(
        `SELECT n.nspname || '.' || c.relname AS relation, c.relkind
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
            AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false)))
            AND has_table_privilege(current_user, c.oid, 'SELECT')`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it("neither the connector nor the owner may TRUNCATE any table (TRUNCATE ignores RLS)", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT r.rolname AS role, n.nspname || '.' || c.relname AS table
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace,
                pg_roles r
          WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')
            AND r.rolname IN ('stockroom_app', current_user)
            AND has_table_privilege(r.oid, c.oid, 'TRUNCATE')`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it("'not found' is identical whether the row is missing or belongs to another company", async () => {
    const { a } = await twoCompanies();
    const text = async (args: object) => (await callConfirmed("create_order", args, a.token)).result.content[0].text as string;
    const item = [{ product: "Stapler Heavy Duty", quantity: 1 }];

    const othersCustomer = await text({ customerEmail: B_EMAIL, items: item });
    const noSuchCustomer = await text({ customerEmail: "nobody.at.all@nowhere.test", items: item });
    expect(othersCustomer.replace(B_EMAIL, "<email>")).toBe(noSuchCustomer.replace("nobody.at.all@nowhere.test", "<email>"));

    const ayesha = "ayesha@khanstationers.pk";
    const othersProduct = await text({ customerEmail: ayesha, items: [{ product: B_PRODUCT, quantity: 1 }] });
    const noSuchProduct = await text({ customerEmail: ayesha, items: [{ product: "No Such Thing", quantity: 1 }] });
    expect(othersProduct.replace(B_PRODUCT, "<name>")).toBe(noSuchProduct.replace("No Such Thing", "<name>"));
  });

  it("a database error is logged without the row values Postgres puts in its message and detail", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const pgError = Object.assign(new Error('duplicate key value violates unique constraint "customers_org_id_email_key"'), {
        code: "23505",
        detail: "Key (org_id, email)=(org_secret, someone@private.pk) already exists.",
        constraint: "customers_org_id_email_key",
        table: "customers",
      });
      logFailure("create_order", pgError);
      const out = JSON.stringify(logged.mock.calls);
      expect(out).toContain("23505");
      expect(out).toContain("customers_org_id_email_key");
      expect(out).not.toContain("someone@private.pk");
      expect(out).not.toContain("org_secret");
    } finally {
      logged.mockRestore();
    }
  });
});
