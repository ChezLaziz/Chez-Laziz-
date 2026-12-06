import { getDb } from "./connection";
import { orders } from "@db/schema";
import { buildHistories, type CustomerHistory } from "@contracts/customerHistory";
import { readReturnedIds } from "./profit";

/** Le passé du client d'UNE commande, pour l'avertir dès la notification. */
export async function historyForOrder(id: number): Promise<CustomerHistory | null> {
  const [all, returned] = await Promise.all([
    getDb()
      .select({ id: orders.id, phone: orders.phone, status: orders.status, carrier: orders.carrier, trackingNumber: orders.trackingNumber, createdAt: orders.createdAt })
      .from(orders),
    readReturnedIds(),
  ]);
  return buildHistories(all, returned).get(id) ?? null;
}
