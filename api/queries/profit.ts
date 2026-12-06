import { getDb } from "./connection";
import { orders, products } from "@db/schema";
import { and, gte, lt } from "drizzle-orm";
import { readSetting, swapSetting, writeSetting } from "./settingsStore";
import { daysInPeriod, type OrderItem, type Period } from "./analytics";
import {
  PROFIT_AD_SPEND_KEY,
  PROFIT_SETTINGS_KEY,
  DEFAULT_EXCLUDED_NAMES,
  boxesFor,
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

type CatalogRow = { id: number; name: string; priceMillimes: number };

/** Ramène une commande à ce que le bénéfice regarde, en retirant les
 * produits exclus (vendus pour la sœur du chef). Rend null si la commande
 * ne contient QUE des produits exclus : elle n'existe pas pour le bénéfice.
 *
 * Les packs prêts (VIP, Premium…) ne portent que des NOMS de produits : on
 * les retrouve par nom exact dans le catalogue, noms que contracts/packs.ts
 * interdit de renommer. */
export function toProfitOrder(
  o: { status: string; subtotalMillimes: number; deliveryFeeMillimes: number; carrier: string | null; shipped: boolean; items: OrderItem[] },
  catalog: CatalogRow[],
  costs: Record<string, number>,
  excluded: Set<number>,
): ProfitOrder | null {
  const byName = new Map(catalog.map((p) => [p.name, p]));
  const byId = new Map(catalog.map((p) => [p.id, p]));
  let revenue = o.subtotalMillimes;
  let cost: number | null = 0;
  let box1kg = 0;
  let box500g = 0;
  let kept = 0;

  const addCost = (id: number | undefined, kg: number) => {
    const perKg = id === undefined ? undefined : costs[String(id)];
    if (perKg === undefined) cost = null;
    else if (cost !== null) cost += Math.round(perKg * kg);
  };
  const addBoxes = (kg: number, times: number) => {
    const b = boxesFor(kg);
    box1kg += b.box1kg * times;
    box500g += b.box500g * times;
  };

  for (const it of o.items) {
    const qty = it.qty ?? 1;
    if (it.contents && it.contents.length > 0) {
      let lineKept = 0;
      for (const c of it.contents) {
        const id = c.productId ?? byName.get(c.name)?.id;
        const kg = c.weightKg ?? 0;
        if (id !== undefined && excluded.has(id)) {
          revenue -= Math.round((byId.get(id)?.priceMillimes ?? 0) * kg) * qty;
          continue;
        }
        lineKept++;
        addCost(id, kg * qty);
        addBoxes(kg, qty);
      }
      kept += lineKept;
      continue;
    }
    const kg = it.weightKg ?? 0;
    if (it.productId != null && excluded.has(it.productId)) {
      revenue -= it.qty * it.unitPriceMillimes;
      continue;
    }
    kept++;
    addCost(it.productId ?? undefined, kg * qty);
    addBoxes(kg, qty);
  }

  if (kept === 0 && o.items.length > 0) return null;
  return {
    status: o.status,
    subtotalMillimes: Math.max(revenue, 0),
    deliveryFeeMillimes: o.deliveryFeeMillimes,
    carrier: o.carrier,
    shipped: o.shipped,
    productCostMillimes: cost,
    boxes: { box1kg, box500g },
  };
}

async function fetchProfitOrders(period: Period, settings: ProfitSettings, catalog: CatalogRow[]): Promise<ProfitOrder[]> {
  const rows = await getDb()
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
    .where(and(gte(orders.createdAt, period.start), lt(orders.createdAt, period.end)));

  const excluded = excludedIds(settings, catalog);
  const out: ProfitOrder[] = [];
  for (const r of rows) {
    // Un paiement rejeté (ancien D17) n'a jamais été une vente.
    if (r.paymentStatus === "rejected") continue;
    const o = toProfitOrder(
      {
        status: r.status,
        subtotalMillimes: r.subtotalMillimes,
        deliveryFeeMillimes: r.deliveryFeeMillimes,
        carrier: r.carrier,
        shipped: r.trackingNumber !== null || r.carrier !== null,
        items: parseItems(r.items),
      },
      catalog,
      settings.productCosts,
      excluded,
    );
    if (o) out.push(o);
  }
  return out;
}

export function excludedIds(settings: ProfitSettings, catalog: CatalogRow[]): Set<number> {
  if (settings.excludedProductIds !== null) return new Set(settings.excludedProductIds);
  return new Set(catalog.filter((p) => DEFAULT_EXCLUDED_NAMES.includes(p.name)).map((p) => p.id));
}

export async function getProfit(period: Period) {
  const [settingsRaw, spendRaw, catalog] = await Promise.all([
    readSetting(PROFIT_SETTINGS_KEY),
    readSetting(PROFIT_AD_SPEND_KEY),
    getDb()
      .select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes })
      .from(products)
      .orderBy(products.priceMillimes),
  ]);
  const settings = parseProfitSettings(settingsRaw);
  const profitOrders = await fetchProfitOrders(period, settings, catalog);
  const excluded = excludedIds(settings, catalog);
  const entries = parseAdSpend(spendRaw).sort((a, b) => (a.from < b.from ? 1 : -1));
  const report = computeProfit(profitOrders, settings, entries, daysInPeriod(period));
  return {
    settings,
    entries,
    report,
    advice: buildAdvice(report, settings),
    // Catalogue pour la saisie des coûts, avec ce qui est exclu.
    catalog: catalog.map((p) => ({ ...p, excluded: excluded.has(p.id) })),
  };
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
