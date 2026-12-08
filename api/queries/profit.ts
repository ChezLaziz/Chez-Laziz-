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
  withOwnerDefaults,
  orderMarginMillimes,
  adPerDeliveredMillimes,
  IMPORT_ITEM_NAME,
  daysBetween,
  type AdSpendEntry,
  type ProfitOrder,
  type ProfitSettings,
} from "@contracts/profit";
import { buildAdvice } from "@contracts/profitAdvice";
import { RETURNED_ORDERS_KEY, parseReturnedIds } from "@contracts/customerHistory";
import { META_SPEND_KEY, META_SYNC_START, parseMetaSpend } from "@contracts/metaSpend";
import { metaConfigured } from "../lib/metaAds";

export function parseItems(json: string): OrderItem[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export type CatalogRow = { id: number; name: string; priceMillimes: number };

/** Ramène une commande à ce que le bénéfice regarde, en retirant les
 * produits exclus (vendus pour la sœur du chef). Rend null si la commande
 * ne contient QUE des produits exclus : elle n'existe pas pour le bénéfice.
 *
 * Les packs prêts (VIP, Premium…) ne portent que des NOMS de produits : on
 * les retrouve par nom exact dans le catalogue, noms que contracts/packs.ts
 * interdit de renommer. */
export function toProfitOrder(
  o: { status: string; subtotalMillimes: number; deliveryFeeMillimes: number; carrier: string | null; shipped: boolean; items: OrderItem[]; adLabel?: string | null },
  catalog: CatalogRow[],
  costs: Record<string, number>,
  excluded: Set<number>,
  /** Rempli avec le nom des produits sans coût au kilo : la page les liste
   * pour que le trou se comble en une saisie. */
  uncosted?: Map<string, number>,
  /** Produit sans coût au kilo : coût = cette part du prix de la LIGNE
   * (réglage « % du prix »). null = coût inconnu, la commande attend. */
  fallbackRate: number | null = null,
): ProfitOrder | null {
  const norm = (s: string) => s.normalize("NFC").trim().toLowerCase();
  // Ratio moyen coût/prix du catalogue : sert aux lignes importées d'un
  // transporteur sans détail lisible (« makroudh »).
  const ratios = catalog
    .filter((p) => costs[String(p.id)] !== undefined && p.priceMillimes > 0 && !excluded.has(p.id))
    .map((p) => costs[String(p.id)] / p.priceMillimes);
  const avgRatio = ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : null;
  const byName = new Map(catalog.map((p) => [norm(p.name), p]));
  const byId = new Map(catalog.map((p) => [p.id, p]));
  let revenue = o.subtotalMillimes;
  let cost: number | null = 0;
  let box1kg = 0;
  let box500g = 0;
  let kept = 0;
  let estimated = false;

  // Le coût se cherche par identifiant, puis par NOM : une ancienne
  // commande peut garder l'identifiant d'une fiche produit refaite depuis.
  const addCost = (id: number | undefined, kg: number, name: string, lineRevenue: number) => {
    let perKg = id === undefined ? undefined : costs[String(id)];
    if (perKg === undefined) {
      const same = byName.get(norm(name));
      if (same) perKg = costs[String(same.id)];
    }
    // Produit qui n'existe plus dans le catalogue : coût saisi par son nom.
    if (perKg === undefined) perKg = costs[`name:${norm(name)}`];
    if (perKg === undefined && name === IMPORT_ITEM_NAME && avgRatio !== null) {
      estimated = true;
      if (cost !== null) cost += Math.round(lineRevenue * avgRatio);
      return;
    }
    if (perKg === undefined) {
      if (fallbackRate !== null) {
        estimated = true;
        if (cost !== null) cost += Math.round(lineRevenue * fallbackRate);
      } else {
        cost = null;
        uncosted?.set(name, (uncosted.get(name) ?? 0) + 1);
      }
    } else if (cost !== null) cost += Math.round(perKg * kg);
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
        const id = c.productId ?? byName.get(norm(c.name))?.id;
        const kg = c.weightKg ?? 0;
        if (id !== undefined && excluded.has(id)) {
          revenue -= Math.round((byId.get(id)?.priceMillimes ?? 0) * kg) * qty;
          continue;
        }
        lineKept++;
        addCost(id, kg * qty, c.name, Math.round((it.qty * it.unitPriceMillimes) / it.contents.length));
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
    addCost(it.productId ?? undefined, kg * qty, it.name, it.qty * it.unitPriceMillimes);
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
    adLabel: o.adLabel ?? null,
    costEstimated: estimated,
  };
}

/** Commandes signalées « retour » à la main (livrées sur le papier,
 * revenues en vrai). Elles comptent comme des retours partout. */
export async function readReturnedIds(): Promise<number[]> {
  return parseReturnedIds(await readSetting(RETURNED_ORDERS_KEY));
}

export async function setReturned(id: number, returned: boolean): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await readSetting(RETURNED_ORDERS_KEY);
    const set = new Set(parseReturnedIds(before));
    if (returned) set.add(id);
    else set.delete(id);
    if (await swapSetting(RETURNED_ORDERS_KEY, before, JSON.stringify(Array.from(set)))) return;
  }
  throw new Error("Enregistrement impossible, réessayez.");
}

/** Les commandes d'une plage, ramenées à ce que le bénéfice regarde, avec
 * leur jour de création à Tunis (pour le relevé par mois). */
async function fetchDatedProfitOrders(
  start: Date,
  end: Date,
  settings: ProfitSettings,
  catalog: CatalogRow[],
  uncosted?: Map<string, number>,
): Promise<{ day: string; order: ProfitOrder }[]> {
  const returnedIds = new Set(await readReturnedIds());
  const rows = await getDb()
    .select({
      id: orders.id,
      status: orders.status,
      paymentStatus: orders.paymentStatus,
      subtotalMillimes: orders.subtotalMillimes,
      deliveryFeeMillimes: orders.deliveryFeeMillimes,
      carrier: orders.carrier,
      trackingNumber: orders.trackingNumber,
      items: orders.items,
      adLabel: orders.acquisitionContent,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(and(gte(orders.createdAt, start), lt(orders.createdAt, end)));

  const excluded = excludedIds(settings, catalog);
  const out: { day: string; order: ProfitOrder }[] = [];
  for (const r of rows) {
    // Un paiement rejeté (ancien D17) n'a jamais été une vente.
    if (r.paymentStatus === "rejected") continue;
    const forcedReturn = returnedIds.has(r.id);
    const o = toProfitOrder(
      {
        status: forcedReturn ? "annulee" : r.status,
        subtotalMillimes: r.subtotalMillimes,
        deliveryFeeMillimes: r.deliveryFeeMillimes,
        carrier: r.carrier,
        shipped: forcedReturn || r.trackingNumber !== null || r.carrier !== null,
        items: parseItems(r.items),
        adLabel: r.adLabel,
      },
      catalog,
      settings.productCosts,
      excluded,
      uncosted,
      settings.costRateHypothesis,
    );
    if (o) out.push({ day: tunisDay(new Date(r.createdAt)), order: o });
  }
  return out;
}

const tunisDay = (t: Date) => new Date(t.getTime() + 3600_000).toISOString().slice(0, 10);

async function fetchProfitOrders(period: Period, settings: ProfitSettings, catalog: CatalogRow[]): Promise<ProfitOrder[]> {
  return (await fetchDatedProfitOrders(period.start, period.end, settings, catalog)).map((x) => x.order);
}

/** Relevé mois par mois depuis la première commande, avec EXACTEMENT le même
 * calcul que la page (computeProfit) : pub des jours du
 * mois (jusqu'à aujourd'hui pour le mois en cours), retours, emballage. */
async function monthlyStatement(
  settings: ProfitSettings,
  catalog: CatalogRow[],
  entries: AdSpendEntry[],
  rate: number | null,
  uncosted: Map<string, number>,
) {
  const all = await fetchDatedProfitOrders(new Date("2020-01-01T00:00:00Z"), new Date(Date.now() + 86400_000), settings, catalog, uncosted);
  const byMonth = new Map<string, ProfitOrder[]>();
  for (const { day, order } of all) {
    const m = day.slice(0, 7);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m)!.push(order);
  }
  const today = tunisDay(new Date());
  // La pub se compte à partir de la PREMIÈRE commande, pas du 1er du mois.
  const firstDay = all.map((x) => x.day).sort()[0] ?? today;
  return Array.from(byMonth.keys())
    .sort()
    .reverse()
    .map((month) => {
      const [y, mo] = month.split("-").map(Number);
      const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
      const from = `${month}-01` < firstDay ? firstDay : `${month}-01`;
      const end = last < today ? last : today;
      const days = from > end ? [] : daysBetween(from, end);
      const r = computeProfit(byMonth.get(month)!, settings, entries, days, rate);
      return { month, days: days.length, counts: r.counts, realised: r.realised, expected: r.expected, adSpend: r.adSpend };
    });
}


/** Les 14 derniers jours, un par ligne : pub du jour, commandes du jour et
 * ce qu'elles sont devenues. Le chiffre clé est la pub par commande livrée
 * (adPerDeliveredMillimes). */
async function dailyStatement(settings: ProfitSettings, catalog: CatalogRow[], entries: AdSpendEntry[], rate: number | null) {
  const today = tunisDay(new Date());
  const start = new Date(Date.now() - 14 * 86400_000);
  const rows = await fetchDatedProfitOrders(start, new Date(Date.now() + 86400_000), settings, catalog);
  const days = daysBetween(tunisDay(start), today).slice(-14);
  return days.reverse().map((day) => {
    const r = computeProfit(rows.filter((x) => x.day === day).map((x) => x.order), settings, entries, [day], rate);
    return {
      day,
      spendMillimes: r.realised.adSpendMillimes,
      delivered: r.counts.delivered,
      returned: r.counts.returned,
      inProgress: r.counts.inProgress,
      cancelled: r.counts.cancelledBeforeShipping,
      adPerDeliveredMillimes: adPerDeliveredMillimes(r.realised.adSpendMillimes, r.counts.delivered, r.counts.inProgress),
    };
  });
}

export function excludedIds(settings: ProfitSettings, catalog: CatalogRow[]): Set<number> {
  if (settings.excludedProductIds !== null) return new Set(settings.excludedProductIds);
  return new Set(catalog.filter((p) => DEFAULT_EXCLUDED_NAMES.includes(p.name)).map((p) => p.id));
}

export async function getProfit(period: Period) {
  const [settingsRaw, spendRaw, catalog, metaRaw] = await Promise.all([
    readSetting(PROFIT_SETTINGS_KEY),
    readSetting(PROFIT_AD_SPEND_KEY),
    getDb()
      .select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes })
      .from(products)
      .orderBy(products.priceMillimes),
    readSetting(META_SPEND_KEY),
  ]);
  const settings = withOwnerDefaults(parseProfitSettings(settingsRaw));
  const [profitOrders, history] = await Promise.all([
    fetchProfitOrders(period, settings, catalog),
    deliveryHistory(),
  ]);
  const excluded = excludedIds(settings, catalog);
  const manual = parseAdSpend(spendRaw).sort((a, b) => (a.from < b.from ? 1 : -1));
  const meta = parseMetaSpend(metaRaw);
  const entries = combinedAdSpend(manual, meta);
  const report = computeProfit(profitOrders, settings, entries, daysInPeriod(period), history.rate);
  const uncosted = new Map<string, number>();
  const months = await monthlyStatement(settings, catalog, entries, history.rate, uncosted);
  const daily = await dailyStatement(settings, catalog, entries, history.rate);
  // Les pubs Meta sont rangées par IDENTIFIANT (c'est ce que porte le lien
  // des commandes) ; on affiche leur nom.
  const names = meta.names ?? {};
  // Deux pubs Meta peuvent porter le même nom : une ligne par nom.
  const merged = new Map<string, (typeof report.byAd)[number]>();
  const add = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  for (const r of report.byAd) {
    const label = names[r.label] ?? r.label;
    const prev = merged.get(label);
    if (!prev) {
      merged.set(label, { ...r, label });
      continue;
    }
    const spend = prev.spendMillimes === null ? r.spendMillimes : r.spendMillimes === null ? prev.spendMillimes : prev.spendMillimes + r.spendMillimes;
    const contribution = add(prev.contributionMillimes, r.contributionMillimes);
    const delivered = prev.delivered + r.delivered;
    merged.set(label, {
      ...prev,
      spendMillimes: spend,
      placed: prev.placed + r.placed,
      delivered,
      returned: prev.returned + r.returned,
      cancelled: prev.cancelled + r.cancelled,
      pending: prev.pending + r.pending,
      revenueMillimes: prev.revenueMillimes + r.revenueMillimes,
      contributionMillimes: contribution,
      profitMillimes: contribution === null || spend === null ? null : contribution - spend,
      costPerDeliveredMillimes: spend === null || delivered === 0 ? null : Math.round(spend / delivered),
    });
  }
  report.byAd = Array.from(merged.values()).sort((a, b) => b.placed - a.placed);
  return {
    months,
    daily,
    uncosted: Array.from(uncosted.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([name, lines]) => ({ name, lines })),
    settings,
    entries: manual,
    meta: {
      configured: metaConfigured(),
      syncedAt: meta.syncedAt,
      error: meta.error ?? null,
      firstDay: Object.keys(meta.days).sort()[0] ?? null,
    },
    report,
    advice: buildAdvice(report, settings),
    // Catalogue pour la saisie des coûts, avec ce qui est exclu.
    catalog: catalog.map((p) => ({ ...p, excluded: excluded.has(p.id) })),
    adLabels: history.adLabels,
  };
}

/** La dépense pub qui compte : Meta (automatique) pour les jours qu'il
 * couvre, la saisie à la main pour les jours d'avant. Jamais les deux sur le
 * même jour, sinon la pub serait comptée deux fois. */
export function combinedAdSpend(manual: AdSpendEntry[], meta: ReturnType<typeof parseMetaSpend>): AdSpendEntry[] {
  const days = Object.keys(meta.days).sort();
  if (days.length === 0) return manual;
  // Le premier passage couvre tout depuis META_SYNC_START : les jours d'avant
  // la première pub sont connus (0 DT), pas « sans saisie ».
  const firstMeta = days[0] < META_SYNC_START ? days[0] : META_SYNC_START;
  const currency = meta.currency === "TND" ? "TND" : "AED";
  const fromMeta: AdSpendEntry[] = [];
  for (const d of days) {
    for (const [ad, cents] of Object.entries(meta.days[d])) {
      fromMeta.push({ id: `meta:${d}:${ad}`, from: d, to: d, amountCents: cents, currency, adLabel: ad, note: "Meta" });
    }
  }
  // Un jour synchronisé sans aucune ligne Meta = AUCUNE pub ce jour-là
  // (0, connu), pas un jour « sans dépense saisie ».
  const lastSynced = meta.syncedAt ? new Date(new Date(meta.syncedAt).getTime() + 3600_000).toISOString().slice(0, 10) : days[days.length - 1];
  for (const d of daysBetween(firstMeta, lastSynced)) {
    if (!meta.days[d]) fromMeta.push({ id: `meta:${d}:none`, from: d, to: d, amountCents: 0, currency, note: "Meta" });
  }
  // Les saisies à la main gardées : seulement celles d'avant Meta.
  return [...manual.filter((e) => e.to < firstMeta), ...fromMeta];
}

/** Taux de livraison sur TOUT l'historique (livrés ÷ livrés + retours), et
 * les étiquettes de pub déjà vues sur des commandes. */
async function deliveryHistory(): Promise<{ rate: number | null; adLabels: string[] }> {
  const [rows, returnedIds] = await Promise.all([
    getDb()
      .select({ id: orders.id, status: orders.status, carrier: orders.carrier, tracking: orders.trackingNumber, label: orders.acquisitionContent })
      .from(orders),
    readReturnedIds(),
  ]);
  const forced = new Set(returnedIds);
  let delivered = 0;
  let returned = 0;
  const labels = new Map<string, number>();
  for (const r of rows) {
    if (forced.has(r.id) || (r.status === "annulee" && (r.carrier !== null || r.tracking !== null))) returned++;
    else if (r.status === "terminee") delivered++;
    if (r.label) labels.set(r.label, (labels.get(r.label) ?? 0) + 1);
  }
  return {
    rate: delivered + returned >= 15 ? delivered / (delivered + returned) : null,
    adLabels: Array.from(labels.entries()).sort((a, b) => b[1] - a[1]).map(([l]) => l).slice(0, 40),
  };
}

/** Valeur de l'achat pour Meta : la marge avant pub de la commande. Si un
 * coût manque ou que la base ne répond pas, 35 % des ventes (la marge
 * moyenne constatée), jamais le chiffre d'affaires brut. */
export async function metaPurchaseValueMillimes(o: {
  subtotalMillimes: number;
  deliveryFeeMillimes?: number;
  items: string;
}): Promise<number> {
  const repli = Math.round(o.subtotalMillimes * 0.35);
  try {
    // L'un après l'autre : getDb() peut lever tout de suite (base absente),
    // et la lecture déjà lancée resterait alors un rejet sans personne.
    const raw = await readSetting(PROFIT_SETTINGS_KEY);
    const catalog = await getDb().select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes }).from(products);
    const settings = withOwnerDefaults(parseProfitSettings(raw));
    const po = toProfitOrder(
      { status: "terminee", subtotalMillimes: o.subtotalMillimes, deliveryFeeMillimes: o.deliveryFeeMillimes ?? 0, carrier: null, shipped: true, items: parseItems(o.items) },
      catalog,
      settings.productCosts,
      excludedIds(settings, catalog),
      undefined,
      settings.costRateHypothesis,
    );
    return (po && orderMarginMillimes(po, settings)) ?? repli;
  } catch {
    return repli;
  }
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
