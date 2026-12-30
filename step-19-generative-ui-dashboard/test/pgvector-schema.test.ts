import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { withOwnerDb } from "./owner-db";
import { seedDemoInto } from "./sales";

/**
 * Migration 0011: pgvector, the policy tables and product descriptions.
 * Each test uses its own made-up company ids, so it never touches the rows
 * other test files count.
 */

const run = crypto.randomUUID().slice(0, 8);
const A = `org_vec_a_${run}`;
const B = `org_vec_b_${run}`;
const shared = (orgId: string) => ({ orgId, placement: { tier: "shared" as const } });
const HASH = "0".repeat(64);
/** A 1,024-number vector as SQL text, e.g. vec(0.1) or vec(0.1, 1023) for a wrong length. */
const vec = (x: number, dims = 1024) => `[${Array(dims).fill(x).join(",")}]`;

/** Adds a document with two passages for a company, as the owner, with the company set (as the scripts do). */
async function plantDocument(orgId: string, documentId: string): Promise<void> {
  await withOwnerDb(async (db) => {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    await db.query("INSERT INTO policy_documents (org_id, document_id, title, created_by) VALUES ($1, $2, 'Returns', 'test')", [
      orgId,
      documentId,
    ]);
    for (const line of [1, 2]) {
      await db.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model, content_hash)
         VALUES ($1, $2, $3, $4, $5::vector, '@cf/baai/bge-m3', $6)`,
        [orgId, documentId, line, `Line ${line} of ${orgId}'s returns policy.`, vec(0.1 * line), HASH],
      );
    }
    await db.query("COMMIT");
  });
}

async function refused(db: Client, sql: string, params: unknown[], pattern: RegExp) {
  await db.query("SAVEPOINT attempt");
  await expect(db.query(sql, params)).rejects.toThrow(pattern);
  await db.query("ROLLBACK TO SAVEPOINT attempt");
}

class RollBack extends Error {}

describe("pgvector (migration 0011)", () => {
  it("is installed in both tenant databases", async () => {
    for (const database of ["shared", "enterprise"] as const) {
      const { rows } = await withOwnerDb((db) => db.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'"), database);
      expect(rows, database).toHaveLength(1);
    }
  });

  it("lets the connector compare vectors (its distance functions are granted)", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query("SELECT ('[1,0]'::vector <=> '[0,1]'::vector)::float8 AS cosine, ('[0,0]'::vector <-> '[3,4]'::vector)::float8 AS l2"),
    );
    expect(rows[0]).toEqual({ cosine: 1, l2: 5 });
  });

  it("refuses an embedding that is not exactly 1,024 numbers", () =>
    withOwnerDb(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [A]);
        await db.query("INSERT INTO policy_documents (org_id, document_id, title, created_by) VALUES ($1, 'dims', 'Dims', 'test')", [A]);
        const insert = `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model, content_hash)
                        VALUES ($1, 'dims', 1, 'x', $2::vector, 'm', $3)`;
        await refused(db, insert, [A, vec(0.1, 1023), HASH], /expected 1024 dimensions, not 1023/);
        await refused(db, insert, [A, vec(0.1, 1025), HASH], /expected 1024 dimensions, not 1025/);
        await db.query(insert, [A, vec(0.1), HASH]);
      } finally {
        await db.query("ROLLBACK");
      }
    }));

  it("gives the connector SELECT, INSERT and DELETE on the policy tables, and no UPDATE or TRUNCATE", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query(
        `SELECT t AS table, has_table_privilege(t, 'SELECT') AS select, has_table_privilege(t, 'INSERT') AS insert,
                has_table_privilege(t, 'DELETE') AS delete, has_table_privilege(t, 'UPDATE') AS update,
                has_table_privilege(t, 'TRUNCATE') AS truncate
           FROM unnest(ARRAY['policy_documents', 'policy_passages']) AS t`,
      ),
    );
    for (const r of rows) {
      expect(r).toEqual({ table: r.table, select: true, insert: true, delete: true, update: false, truncate: false });
    }
  });
});

describe("policy tables: row-level security as the connector", () => {
  it("shows company A only its own documents and passages", async () => {
    await Promise.all([plantDocument(A, "returns"), plantDocument(B, "returns")]);
    const seen = await forTenant(
      shared(A),
      async (db) => ({
        // No WHERE org_id on purpose: this tests the policy, not a filter.
        documents: (await db.query("SELECT org_id FROM policy_documents")).rows,
        passages: (await db.query("SELECT org_id, line FROM policy_passages ORDER BY line")).rows,
      }),
      { readOnly: true },
    );
    expect(seen.documents).toEqual([{ org_id: A }]);
    expect(seen.passages).toEqual([
      { org_id: A, line: 1 },
      { org_id: A, line: 2 },
    ]);
  });

  it("refuses to write a document or passage for another company (WITH CHECK)", async () => {
    await forTenant(shared(A), async (db) => {
      const rls = /row-level security policy/;
      await refused(db, "INSERT INTO policy_documents (org_id, document_id, title, created_by) VALUES ($1, 'sneaky', 'S', 'a')", [B], rls);
      await refused(
        db,
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model, content_hash)
         VALUES ($1, 'returns', 99, 'planted', $2::vector, 'm', $3)`,
        [B, vec(0.2), HASH],
        rls,
      );
      throw new RollBack();
    }).catch((err) => {
      if (!(err instanceof RollBack)) throw err;
    });
  });

  it("deleting a document deletes its passages, and only that company's", async () => {
    await Promise.all([plantDocument(A, "delivery"), plantDocument(B, "delivery")]);
    const deleted = await forTenant(shared(A), async (db) => {
      // B's document has the same id; the policy keeps it out of reach.
      const { rowCount } = await db.query("DELETE FROM policy_documents WHERE document_id = 'delivery'");
      return rowCount;
    });
    expect(deleted).toBe(1);
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT org_id, count(*)::int AS n FROM policy_passages
          WHERE document_id = 'delivery' AND org_id = ANY($1::text[]) GROUP BY org_id`,
        [[A, B]],
      ),
    );
    expect(rows).toEqual([{ org_id: B, n: 2 }]);
  });
});

describe("product descriptions (migration 0011)", () => {
  it("gives every demo product one sentence, and no embedding yet", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT count(*)::int AS products, count(description)::int AS described,
                count(DISTINCT description)::int AS distinct_descriptions, count(description_embedding)::int AS embedded
           FROM products WHERE org_id = 'demo'`,
      ),
    );
    expect(rows[0]).toEqual({ products: 21, described: 21, distinct_descriptions: 21, embedded: 0 });
  });

  it("copies the descriptions when a company is seeded from the demo", async () => {
    const seeded = `org_vec_seed_${run}`;
    await seedDemoInto(seeded);
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT count(*)::int AS n FROM products s JOIN products d ON d.org_id = 'demo' AND d.name = s.name
          WHERE s.org_id = $1 AND s.description IS NOT DISTINCT FROM d.description AND s.description IS NOT NULL`,
        [seeded],
      ),
    );
    expect(rows[0].n).toBe(21);
  });

  it("keeps an embedding and its model name together", () =>
    withOwnerDb(async (db) => {
      await db.query("BEGIN");
      try {
        await refused(
          db,
          "UPDATE products SET description_embedding = $1::vector WHERE org_id = 'demo' AND name = 'Wireless Mouse'",
          [vec(0.1)],
          /products_embedding_with_model/,
        );
      } finally {
        await db.query("ROLLBACK");
      }
    }));
});

describe("HNSW indexes (migration 0012)", () => {
  it("indexes passages and product descriptions for cosine distance, in both tenant databases", async () => {
    for (const database of ["shared", "enterprise"] as const) {
      const { rows } = await withOwnerDb(
        (db) =>
          db.query<{ indexname: string; indexdef: string }>(
            "SELECT indexname, indexdef FROM pg_indexes WHERE indexname IN ('policy_passages_embedding_hnsw', 'products_description_embedding_hnsw') ORDER BY indexname",
          ),
        database,
      );
      expect(rows.map((r) => r.indexname)).toEqual(["policy_passages_embedding_hnsw", "products_description_embedding_hnsw"]);
      for (const r of rows) expect(r.indexdef).toMatch(/USING hnsw .*vector_cosine_ops/);
    }
  });

  it("starts the connector's connections with iterative index scans, so a company filter still finds enough rows", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ config: string[] | null }>("SELECT rolconfig AS config FROM pg_roles WHERE rolname = 'stockroom_app'"),
    );
    expect(rows[0].config).toContain("hnsw.iterative_scan=relaxed_order");
  });
});
