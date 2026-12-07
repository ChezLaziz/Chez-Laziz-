import { sql } from "drizzle-orm";
import { getDb } from "./connection";
import { orders } from "@db/schema";
import { readSetting, swapSetting } from "./settingsStore";
import { PARRAINAGE_KEY, parseCredits, withCredit, type ParrainageCredits } from "@contracts/parrainage";

/** Commandes déjà passées par ce numéro (8 chiffres), et combien livrées.
 * Les numéros sont rangés tels que tapés (« 23 691 039 », « +216… ») :
 * on compare sur les seuls chiffres. */
export async function phoneStats(local: string): Promise<{ commandes: number; livrees: number }> {
  const rows = await getDb()
    .select({ status: orders.status })
    .from(orders)
    .where(sql`regexp_replace(${orders.phone}, '\\D', '', 'g') like ${"%" + local}`);
  return { commandes: rows.length, livrees: rows.filter((r) => r.status === "terminee").length };
}

export async function readCredits(): Promise<ParrainageCredits> {
  return parseCredits(await readSetting(PARRAINAGE_KEY));
}

/** Ajoute (ou retire) un 500 g en attente, sans écraser une écriture
 * simultanée : compare-et-échange, trois essais. */
export async function addCredit(phone: string, delta: number): Promise<boolean> {
  for (let i = 0; i < 3; i++) {
    const avant = await readSetting(PARRAINAGE_KEY);
    const apres = JSON.stringify(withCredit(parseCredits(avant), phone, delta));
    if (await swapSetting(PARRAINAGE_KEY, avant, apres)) return true;
  }
  return false;
}
