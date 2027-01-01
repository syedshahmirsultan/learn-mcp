import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { dedicatedHyperdrive } from "../src/db/router";
import { forTenant } from "../src/db/tenant";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, request } from "./rpc";
import { saveSettings } from "./two-companies";

// The tenant router: a shared-tier company's queries go to the shared
// database, a dedicated company's go to its own (HYPERDRIVE_ENTERPRISE_1),
// and the tools can't tell the difference.

/** Routes `user`'s company to the dedicated database (as the operator would, with db:set-tenant). */
async function makeDedicated(user: TestUser, binding = "HYPERDRIVE_ENTERPRISE_1"): Promise<void> {
  await withOwnerDb((db) =>
    db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', $2, 'test: contract')", [
      user.orgId,
      binding,
    ]),
  );
}

/** How many settings rows (0 or 1) the company has in this database. */
const settingsIn = (database: "shared" | "enterprise", orgId: string) =>
  withOwnerDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM company_settings WHERE org_id = $1", [orgId])).rows[0].n, database);

let setup: Promise<{ ana: TestUser; ed: TestUser }> | undefined;
/** Ana: shared tier, settings in the shared database. Ed: dedicated, settings in his own. */
function companies() {
  return (setup ??= (async () => {
    const [ana, ed] = await Promise.all([signUpTestUser("Ana (shared)"), signUpTestUser("Ed (enterprise)")]);
    await makeDedicated(ed);
    await Promise.all([
      saveSettings(ana, { currency: "PKR", timeZone: "Asia/Karachi" }),
      saveSettings(ed, { currency: "AED", timeZone: "Asia/Muscat" }, "enterprise"),
    ]);
    return { ana, ed };
  })());
}

describe("the tenant router", () => {
  it("puts the tier in the context: shared by default, dedicated from the tenants table", async () => {
    const { ana, ed } = await companies();
    expect((await callTool("whoami", {}, ana.token)).result.structuredContent.tier).toBe("shared");
    expect((await callTool("whoami", {}, ed.token)).result.structuredContent.tier).toBe("dedicated");
  });

  it("serves a dedicated company from its own database", async () => {
    const { ed } = await companies();
    // Ed has no row at all in the shared database: what he sees comes from his own.
    expect(await settingsIn("shared", ed.orgId)).toBe(0);
    const res = await callTool("get_company_settings", {}, ed.token);
    expect(res.result.structuredContent.settings).toMatchObject({ currency: "AED", timeZone: "Asia/Muscat" });
  });

  it("writes a dedicated company's change into its own database, not the shared one", async () => {
    const { ed } = await companies();
    const res = await callConfirmed("update_company_settings", { currency: "USD" }, ed.token);
    expect(res.result.isError, JSON.stringify(res.result.content)).toBeFalsy();
    const saved = await withOwnerDb((db) => db.query("SELECT currency FROM company_settings WHERE org_id = $1", [ed.orgId]), "enterprise");
    expect(saved.rows).toEqual([{ currency: "USD" }]);
    expect(await settingsIn("shared", ed.orgId)).toBe(0);
  });

  it("keeps the shared company out of the dedicated database", async () => {
    const { ana } = await companies();
    expect(await settingsIn("enterprise", ana.orgId)).toBe(0);
    expect((await callTool("get_company_settings", {}, ana.token)).result.structuredContent.settings).toMatchObject({ currency: "PKR", timeZone: "Asia/Karachi" });
  });

  it("still applies row-level security inside a dedicated database", async () => {
    const { ana, ed } = await companies();
    // Routed to the enterprise database, but with Ana's company set: Ed's rows stay hidden.
    const rows = await forTenant({ orgId: ana.orgId, placement: { tier: "dedicated", binding: "HYPERDRIVE_ENTERPRISE_1" } }, async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM company_settings")).rows[0].n,
    );
    expect(rows).toBe(0);
    expect(await settingsIn("enterprise", ed.orgId)).toBeGreaterThan(0);
  });

  it("refuses (503) a company routed to a binding this Worker doesn't have, never falling back to shared", async () => {
    const user = await signUpTestUser("Misrouted");
    await saveSettings(user, { currency: "PKR", timeZone: "Asia/Karachi" }); // data in shared that must NOT be served
    await makeDedicated(user, "HYPERDRIVE_DOES_NOT_EXIST");
    const res = await request(1, "tools/call", { name: "get_company_settings", arguments: {} }, "get_company_settings", user.token);
    expect(res.status).toBe(503);
  });
});

describe("a Worker deployed without the dedicated binding (as step 21 is)", () => {
  it("finds no database for a dedicated company, so the request is refused", () => {
    expect(dedicatedHyperdrive("HYPERDRIVE_ENTERPRISE_1", {})).toBeUndefined();
    expect(dedicatedHyperdrive("HYPERDRIVE_DOES_NOT_EXIST")).toBeUndefined();
    expect(dedicatedHyperdrive("HYPERDRIVE_ENTERPRISE_1")).toBe(env.HYPERDRIVE_ENTERPRISE_1);
  });
});

describe("the tenants table", () => {
  it("the connector can read only its own company's row", async () => {
    const { ana, ed } = await companies();
    const seen = await forTenant({ orgId: ana.orgId, placement: { tier: "shared" } }, async (db) =>
      (await db.query<{ org_id: string }>("SELECT org_id FROM tenants")).rows.map((r) => r.org_id),
    );
    expect(seen).not.toContain(ed.orgId);
  });

  it("the connector can't change anyone's tier", async () => {
    const { ana } = await companies();
    await expect(
      forTenant({ orgId: ana.orgId, placement: { tier: "shared" } }, (db) =>
        db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE_1', 'x')", [ana.orgId]),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it("a dedicated row needs a binding and a written reason", async () => {
    await expect(
      withOwnerDb((db) => db.query("INSERT INTO tenants (org_id, tier, db_binding) VALUES ('org_x', 'dedicated', 'HYPERDRIVE_ENTERPRISE_1')")),
    ).rejects.toThrow(/tenants_tier_binding/);
  });

  it("both databases ran the same numbered migrations", async () => {
    const versions = (database: "shared" | "enterprise") =>
      withOwnerDb(async (db) => (await db.query("SELECT version, checksum FROM schema_migrations ORDER BY version")).rows, database);
    const [shared, enterprise] = await Promise.all([versions("shared"), versions("enterprise")]);
    expect(enterprise).toEqual(shared);
    expect(shared.length).toBeGreaterThanOrEqual(5);
  });
});

describe("no tool knows its tier", () => {
  it("tools and widgets never touch the router, a binding or the placement", () => {
    const files = Object.entries(env.TEST_SOURCES).filter(([path]) => /^src\/(tools|widgets)\//.test(path));
    expect(files.length).toBeGreaterThan(10);
    const offenders = files
      .filter(([path, text]) => {
        const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""); // comments may explain; code may not use
        if (/db\/router|HYPERDRIVE|\.placement\b|cloudflare:workers/.test(code)) return true;
        // whoami may SHOW the tier to the user; no other tool may read it.
        return !path.endsWith("tools/whoami.ts") && /\.tier\b/.test(code);
      })
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it("a plain withDb with no company set sees nothing in either database (fails closed)", async () => {
    await companies();
    for (const cs of [env.HYPERDRIVE.connectionString, env.HYPERDRIVE_ENTERPRISE_1.connectionString]) {
      const n = await withDb(cs, async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM company_settings")).rows[0].n);
      expect(n).toBe(0);
    }
  });
});
