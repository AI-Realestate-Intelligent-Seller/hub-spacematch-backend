// All database queries for listing plans. Only the listing-plans module calls this file.
import { eq } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type ListingPlanRow, listingPlans } from "./listing-plan.model.js";

export async function findByListing(listingId: string): Promise<ListingPlanRow | undefined> {
  const [row] = await getOrm().select().from(listingPlans).where(eq(listingPlans.listingId, listingId)).limit(1);
  return row;
}

type PlanPatch = Partial<Omit<ListingPlanRow, "id" | "listingId" | "createdAt" | "updatedAt">>;

/** Creates the listing's plan row, or overwrites the existing one. */
export async function upsert(listingId: string, values: PlanPatch & Pick<ListingPlanRow, "status" | "requestedByEmail">): Promise<void> {
  await getOrm()
    .insert(listingPlans)
    .values({ id: newId(), listingId, ...values })
    .onConflictDoUpdate({ target: listingPlans.listingId, set: { ...values, updatedAt: new Date() } });
}

export async function update(listingId: string, patch: PlanPatch): Promise<void> {
  await getOrm()
    .update(listingPlans)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(listingPlans.listingId, listingId));
}
