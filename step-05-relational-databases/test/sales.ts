import { withDb } from "../src/db/client";

/** Copies the demo company's sales into `orgId`, exactly like the seed script does. */
export async function seedDemoInto(orgId: string): Promise<void> {
  await withDb((db) => db.query("SELECT copy_demo_sales($1)", [orgId]));
}
