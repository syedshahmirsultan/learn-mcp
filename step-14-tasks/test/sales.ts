// The owner role: seeding and inspecting need rights the connector role does not have.
import { withOwnerDb } from "./owner-db";

/** Copies the demo sales into a company, in the shared database or the dedicated one. */
export async function seedDemoInto(orgId: string, database: "shared" | "enterprise" = "shared"): Promise<void> {
  await withOwnerDb((db) => db.query("SELECT copy_demo_sales($1)", [orgId]), database);
}
