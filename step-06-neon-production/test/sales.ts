// The owner role: seeding and inspecting need rights the connector role does not have.
import { withOwnerDb } from "./owner-db";

/** Copies the demo company's sales into `orgId`, exactly like the seed script does. */
export async function seedDemoInto(orgId: string): Promise<void> {
  await withOwnerDb((db) => db.query("SELECT copy_demo_sales($1)", [orgId]));
}
