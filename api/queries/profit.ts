import { getDb } from "./connection";
import { orders, products } from "@db/schema";
import { and, gte, lt } from "drizzle-orm";
import { readSetting, swapSetting, writeSetting } from "./settingsStore";
import { daysInPeriod, lineCostMillimes, type CostsByProductId, type OrderItem, type Period } from "./analytics";
import {
  PROFIT_AD_SPEND_KEY,
  PROFIT_SETTINGS_KEY,
  computeProfit,
  parseAdSpend,
  parseProfitSettings,
  type AdSpendEntry,
  type ProfitOrder,
  type ProfitSettings,
} from "@contracts/profit";
import { buildAdvice } from "@contracts/profitAdvice";

function parseItems(json: string): OrderItem[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

async function fetchProfitOrders(period: Period): Promise<ProfitOrder[]> {
  const db = getDb();
  const [rows, catalog] = await Promise.all([
    db
      .select({
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        subtotalMillimes: orders.subtotalMillimes,
        deliveryFeeMillimes: orders.deliveryFeeMillimes,
        carrier: orders.carrier,
        trackingNumber: orders.trackingNumber,
        items: orders.items,
      })
      .from(orders)
      .where(and(gte(orders.createdAt, period.start), lt(orders.createdAt, period.end))),
    db.select({ id: products.id, cost: products.costPerKgMillimes }).from(products),
  ]);

  const costs: CostsByProductId = new Map();
  for (const p of catalog) if (p.cost !== null) costs.set(p.id, p.cost);

  return rows
    // Un paiement rejeté (ancien D17) n'a jamais été une vente.
    .filter((r) => r.paymentStatus !== "rejected")
    .map((r) => {
      let cost: number | null = 0;
      for (const it of parseItems(r.items)) {
        const c = lineCostMillimes(it, costs);
        if (c === null) {
          cost = null;
          break;
        }
        cost += c;
      }
      return {
        status: r.status,
        subtotalMillimes: r.subtotalMillimes,
        deliveryFeeMillimes: r.deliveryFeeMillimes,
        carrier: r.carrier,
        shipped: r.trackingNumber !== null || r.carrier !== null,
        productCostMillimes: cost,
      };
    });
}

export async function getProfit(period: Period) {
  const [profitOrders, settingsRaw, spendRaw] = await Promise.all([
    fetchProfitOrders(period),
    readSetting(PROFIT_SETTINGS_KEY),
    readSetting(PROFIT_AD_SPEND_KEY),
  ]);
  const settings = parseProfitSettings(settingsRaw);
  const entries = parseAdSpend(spendRaw).sort((a, b) => (a.from < b.from ? 1 : -1));
  const report = computeProfit(profitOrders, settings, entries, daysInPeriod(period));
  return { settings, entries, report, advice: buildAdvice(report, settings) };
}

export async function saveProfitSettings(s: ProfitSettings): Promise<void> {
  await writeSetting(PROFIT_SETTINGS_KEY, JSON.stringify(s));
}

/** Lire, modifier, réécrire la liste — avec la même garde que les autres
 * registres JSON : si deux personnes saisissent en même temps, on relit au
 * lieu d'effacer la saisie de l'autre. */
export async function updateAdSpend(change: (list: AdSpendEntry[]) => AdSpendEntry[]): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await readSetting(PROFIT_AD_SPEND_KEY);
    const after = JSON.stringify(change(parseAdSpend(before)));
    if (await swapSetting(PROFIT_AD_SPEND_KEY, before, after)) return;
  }
  throw new Error("Enregistrement impossible, réessayez.");
}
