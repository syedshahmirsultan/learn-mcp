import { asService } from "../src/tenant/service";
// The owner role: seeding and inspecting need rights the connector role does not have.
import { withOwnerDb } from "./owner-db";

/** The tenant envelope a request by this test user would carry. */
export const envelopeOf = ({ orgId, userId }: { orgId: string; userId: string }) => ({ orgId, userId, requestId: "test-request" });

/** The service that publishes this company's events (no person behind it). */
export const publisherFor = (who: { orgId: string; userId: string }) => asService("event-publisher", envelopeOf(who));

/** Copies the demo sales into a company, in the shared database or the dedicated one. */
export async function seedDemoInto(orgId: string, database: "shared" | "enterprise" = "shared"): Promise<void> {
  await withOwnerDb((db) => db.query("SELECT copy_demo_sales($1)", [orgId]), database);
}
