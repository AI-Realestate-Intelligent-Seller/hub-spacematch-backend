// All database queries for seller lists. Only the seller-lists module calls this file.
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getOrm } from "../../db/client.js";
import { newId } from "../../utils/id.js";
import { type OrderStatus, type SellerListOrder, sellerListOrders } from "./seller-list.model.js";

type Insert = Omit<typeof sellerListOrders.$inferInsert, "id">;
type Patch = Partial<Omit<SellerListOrder, "id" | "createdAt" | "updatedAt">>;

export async function insert(values: Insert): Promise<SellerListOrder> {
  const [row] = await getOrm().insert(sellerListOrders).values({ id: newId(), ...values }).returning();
  return row!;
}

export async function findById(id: string): Promise<SellerListOrder | undefined> {
  const [row] = await getOrm().select().from(sellerListOrders).where(eq(sellerListOrders.id, id)).limit(1);
  return row;
}

export async function update(id: string, patch: Patch): Promise<SellerListOrder | undefined> {
  const [row] = await getOrm().update(sellerListOrders).set({ ...patch, updatedAt: new Date() }).where(eq(sellerListOrders.id, id)).returning();
  return row;
}

/** Moves an order on only if it's still in `from` (two workers or two taps can't both win). */
export async function transition(id: string, from: OrderStatus[], patch: Patch): Promise<SellerListOrder | undefined> {
  const [row] = await getOrm()
    .update(sellerListOrders)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(sellerListOrders.id, id), inArray(sellerListOrders.status, from)))
    .returning();
  return row;
}

/**
 * Reads the order with a row lock, lets `decide` compute a patch, saves it, and returns `decide`'s result.
 * Jobs that finish at the same moment (one per card design) run here one at a time, so exactly one of them
 * moves the order on. Keep `decide` quick: no network calls inside.
 */
export async function lockedUpdate<T>(id: string, decide: (o: SellerListOrder) => { patch?: Patch; result: T }): Promise<T | undefined> {
  return getOrm().transaction(async tx => {
    const [o] = await tx.select().from(sellerListOrders).where(eq(sellerListOrders.id, id)).for("update");
    if (!o) return undefined;
    const { patch, result } = decide(o);
    if (patch) await tx.update(sellerListOrders).set({ ...patch, updatedAt: new Date() }).where(eq(sellerListOrders.id, id));
    return result;
  });
}

export async function listByAgent(agentEmail: string, limit = 50): Promise<SellerListOrder[]> {
  return getOrm().select().from(sellerListOrders).where(eq(sellerListOrders.agentEmail, agentEmail)).orderBy(desc(sellerListOrders.createdAt)).limit(limit);
}

export async function listRecent(limit = 300): Promise<SellerListOrder[]> {
  return getOrm().select().from(sellerListOrders).orderBy(desc(sellerListOrders.createdAt)).limit(limit);
}

/** Orders waiting or building, oldest first (the queue position shown to agents). */
export async function listOpen(): Promise<Pick<SellerListOrder, "id" | "status" | "createdAt">[]> {
  return getOrm()
    .select({ id: sellerListOrders.id, status: sellerListOrders.status, createdAt: sellerListOrders.createdAt })
    .from(sellerListOrders)
    .where(inArray(sellerListOrders.status, ["queued", "building"]))
    .orderBy(sellerListOrders.createdAt);
}

/** True when the agent has an order that wasn't cancelled or failed (their first list is free). */
export async function hasRealOrder(agentEmail: string): Promise<boolean> {
  const [row] = await getOrm()
    .select({ id: sellerListOrders.id })
    .from(sellerListOrders)
    .where(and(eq(sellerListOrders.agentEmail, agentEmail), ne(sellerListOrders.status, "cancelled"), ne(sellerListOrders.status, "failed")))
    .limit(1);
  return !!row;
}

/** Delivered orders whose Zelle the agent says they sent (shown to the people who confirm payments). */
export async function countPaymentsToConfirm(): Promise<number> {
  const [row] = await getOrm()
    .select({ n: sql<number>`count(*)::int` })
    .from(sellerListOrders)
    .where(sql`${sellerListOrders.payment}->>'status' = 'sent'`);
  return row?.n ?? 0;
}
