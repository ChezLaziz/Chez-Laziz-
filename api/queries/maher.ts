/** Maher, le comptable de la page Bénéfice : trésorerie + contexte chiffré
 * + appel au modèle.
 *
 * Ce qui part vers le modèle est AGRÉGÉ : pas de nom, pas de téléphone, pas
 * d'adresse de client. Maher n'a besoin que des chiffres. */

import { getDb } from "./connection";
import { orders, products } from "@db/schema";
import { readSetting, swapSetting } from "./settingsStore";
import { daysInPeriod, type Period } from "./analytics";
import { combinedAdSpend, getProfit, excludedIds, parseItems, readReturnedIds, setReturned, toProfitOrder, type CatalogRow } from "./profit";
import { buildHistories } from "@contracts/customerHistory";
import { META_SPEND_KEY, parseMetaSpend } from "@contracts/metaSpend";
import { eq } from "drizzle-orm";
import {
  PROFIT_AD_SPEND_KEY,
  PROFIT_SETTINGS_KEY,
  adSpendForPeriod,
  daysBetween,
  parseAdSpend,
  parseProfitSettings,
  withOwnerDefaults,
} from "@contracts/profit";
import {
  CATEGORY_LABELS,
  TREASURY_KEY,
  nextPayoutDay,
  parseTreasury,
  treasuryBalance,
  type Treasury,
} from "@contracts/treasury";

const d = (m: number | null | undefined) => (m === null || m === undefined ? null : Math.round(m) / 1000);
const tunisDay = (t: Date) => new Date(t.getTime() + 3600_000).toISOString().slice(0, 10);

/* ------------------------------ Trésorerie ------------------------------ */

export async function readTreasury(): Promise<Treasury> {
  return parseTreasury(await readSetting(TREASURY_KEY));
}

export async function updateTreasury(change: (t: Treasury) => Treasury): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const before = await readSetting(TREASURY_KEY);
    const after = JSON.stringify(change(parseTreasury(before)));
    if (await swapSetting(TREASURY_KEY, before, after)) return;
  }
  throw new Error("Enregistrement impossible, réessayez.");
}

/** Ce que Jetpack doit encore reverser, ESTIMÉ : commandes passées à
 * « livrée » depuis le dernier versement saisi (ou depuis le solde de
 * départ), montant encaissé chez le client moins ce que Jetpack garde. */
export async function treasurySummary() {
  const [t, settingsRaw] = await Promise.all([readTreasury(), readSetting(PROFIT_SETTINGS_KEY)]);
  const settings = withOwnerDefaults(parseProfitSettings(settingsRaw));
  const lastPayout = t.movements
    .filter((m) => m.category === "jetpack")
    .map((m) => m.date)
    .sort()
    .pop();
  const since = lastPayout ?? t.openingDate;
  let receivable: number | null = null;
  let receivableOrders = 0;
  if (since) {
    const rows = await getDb()
      .select({
        status: orders.status,
        subtotal: orders.subtotalMillimes,
        fee: orders.deliveryFeeMillimes,
        carrier: orders.carrier,
        updatedAt: orders.updatedAt,
      })
      .from(orders);
    const carrierFee = settings.carrierFeeMillimes.jetpack ?? settings.carrierFeeMillimes.autre ?? 0;
    receivable = 0;
    for (const r of rows) {
      if (r.status !== "terminee") continue;
      // Livrée APRÈS le jour du dernier versement : pas encore reversée.
      if (tunisDay(new Date(r.updatedAt)) <= since) continue;
      receivable += r.subtotal + r.fee - carrierFee;
      receivableOrders++;
    }
  }
  const balance = treasuryBalance(t);
  return {
    treasury: t,
    balanceMillimes: balance,
    receivableMillimes: receivable,
    receivableOrders,
    since: since ?? null,
    nextPayout: nextPayoutDay(new Date()),
  };
}

/* ------------------------------ Contexte de Maher ------------------------------ */

async function buildContext(period: Period) {
  const [profit, treasury, settingsRaw, spendRaw, catalog, allOrders] = await Promise.all([
    getProfit(period),
    treasurySummary(),
    readSetting(PROFIT_SETTINGS_KEY),
    readSetting(PROFIT_AD_SPEND_KEY),
    getDb()
      .select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes })
      .from(products) as Promise<CatalogRow[]>,
    getDb()
      .select({
        id: orders.id,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        subtotalMillimes: orders.subtotalMillimes,
        deliveryFeeMillimes: orders.deliveryFeeMillimes,
        carrier: orders.carrier,
        trackingNumber: orders.trackingNumber,
        items: orders.items,
        source: orders.acquisitionSource,
        campaign: orders.acquisitionCampaign,
        content: orders.acquisitionContent,
        governorate: orders.governorate,
        createdAt: orders.createdAt,
      })
      .from(orders),
  ]);
  const settings = withOwnerDefaults(parseProfitSettings(settingsRaw));
  const meta = parseMetaSpend(await readSetting(META_SPEND_KEY));
  const ads = combinedAdSpend(parseAdSpend(spendRaw), meta);
  const forced = new Set(await readReturnedIds());
  const returnsList: { commande: number; date: string; frais_retour_DT: number | null; matiere_perdue_DT: number | null; emballage_perdu_DT: number; total_DT: number | null }[] = [];
  const excluded = excludedIds(settings, catalog);
  const excludedNames = catalog.filter((p) => excluded.has(p.id)).map((p) => p.name);
  const perDay =
    (settings.dailyCharges.chef ?? 0) + (settings.dailyCharges.confirmation ?? 0) + (settings.dailyCharges.other ?? 0);
  const { packaging: pk } = settings;
  const boxCost = (b: { box1kg: number; box500g: number }) =>
    b.box1kg * (pk.box1kg ?? 0) +
    b.box500g * (pk.box500g ?? 0) +
    (b.box1kg + b.box500g) * ((pk.sticker ?? 0) + (pk.bag ?? 0) + (pk.outerBag ?? 0)) +
    (pk.label ?? 0) +
    (pk.card ?? 0);

  // Par mois, depuis la première commande.
  type Month = { orders: number; cancelled: number; returned: number; valid: number; revenue: number; material: number; packaging: number; materialUnknown: boolean };
  const months = new Map<string, Month>();
  // Sur la période : par produit, par origine, par gouvernorat.
  const inPeriod = (t: Date) => t >= period.start && t < period.end;
  const byProduct = new Map<string, { kg: number; revenue: number; orders: number }>();
  const bySource = new Map<string, { orders: number; cancelled: number; revenue: number }>();
  const byGov = new Map<string, number>();
  const basketBuckets = { "<20": 0, "20-30": 0, "30-40": 0, "40-60": 0, "60+": 0 };

  for (const r of allOrders) {
    if (r.paymentStatus === "rejected") continue;
    const items = parseItems(r.items);
    const isForced = forced.has(r.id);
    const po = toProfitOrder(
      {
        status: isForced ? "annulee" : r.status,
        subtotalMillimes: r.subtotalMillimes,
        deliveryFeeMillimes: r.deliveryFeeMillimes,
        carrier: r.carrier,
        shipped: isForced || r.trackingNumber !== null || r.carrier !== null,
        items,
      },
      catalog,
      settings.productCosts,
      excluded,
      undefined,
      settings.costRateHypothesis,
    );
    if (!po) continue;
    const created = new Date(r.createdAt);
    const key = tunisDay(created).slice(0, 7);
    const m = months.get(key) ?? { orders: 0, cancelled: 0, returned: 0, valid: 0, revenue: 0, material: 0, packaging: 0, materialUnknown: false };
    months.set(key, m);
    m.orders++;
    const cancelled = isForced || r.status === "annulee";
    if (cancelled) {
      m.cancelled++;
      if (po.shipped) {
        m.returned++;
        const fee = settings.returnFeeMillimes;
        const pack = boxCost(po.boxes);
        returnsList.push({
          commande: r.id,
          date: tunisDay(created),
          frais_retour_DT: d(fee),
          matiere_perdue_DT: d(po.productCostMillimes),
          emballage_perdu_DT: d(pack) ?? 0,
          total_DT: fee === null || po.productCostMillimes === null ? null : d(fee + po.productCostMillimes + pack),
        });
        m.packaging += boxCost(po.boxes);
        if (po.productCostMillimes === null) m.materialUnknown = true;
        else m.material += po.productCostMillimes;
      }
    } else {
      m.valid++;
      m.revenue += po.subtotalMillimes;
      m.packaging += boxCost(po.boxes);
      if (po.productCostMillimes === null) m.materialUnknown = true;
      else m.material += po.productCostMillimes;
    }

    if (!inPeriod(created)) continue;
    const src = r.source ? `${r.source}${r.content ? " · " + r.content : ""}` : "inconnue";
    const s = bySource.get(src) ?? { orders: 0, cancelled: 0, revenue: 0 };
    bySource.set(src, s);
    s.orders++;
    if (cancelled) {
      s.cancelled++;
      continue;
    }
    s.revenue += po.subtotalMillimes;
    byGov.set(r.governorate, (byGov.get(r.governorate) ?? 0) + 1);
    const v = po.subtotalMillimes / 1000;
    basketBuckets[v < 20 ? "<20" : v < 30 ? "20-30" : v < 40 ? "30-40" : v < 60 ? "40-60" : "60+"]++;
    for (const it of items) {
      const lines = it.contents?.length ? it.contents.map((c) => ({ name: c.name, kg: (c.weightKg ?? 0) * (it.qty ?? 1), rev: 0 })) : [{ name: it.name, kg: (it.weightKg ?? 0) * (it.qty ?? 1), rev: it.qty * it.unitPriceMillimes }];
      if (it.contents?.length) lines[0].rev = it.qty * it.unitPriceMillimes;
      for (const l of lines) {
        if (excludedNames.includes(l.name)) continue;
        const p = byProduct.get(l.name) ?? { kg: 0, revenue: 0, orders: 0 };
        byProduct.set(l.name, p);
        p.kg += l.kg;
        p.revenue += l.rev;
        p.orders++;
      }
    }
  }

  const monthly = Array.from(months.entries())
    .sort()
    .map(([month, m]) => {
      const [y, mo] = month.split("-").map(Number);
      const first = `${month}-01`;
      const last = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
      const today = tunisDay(new Date());
      const days = daysBetween(first, last < today ? last : today);
      const ad = adSpendForPeriod(ads, days, settings.aedToTndMillimes);
      const before = m.revenue - m.material - m.packaging - m.returned * (settings.returnFeeMillimes ?? 0);
      return {
        mois: month,
        commandes: m.orders,
        annulees: m.cancelled,
        retours: m.returned,
        ventes_DT: d(m.revenue),
        matiere_DT: d(m.material),
        matiere_incomplete: m.materialUnknown,
        emballage_DT: d(m.packaging),
        avant_pub_DT: d(before),
        pub_DT: d(ad.millimes),
        jours_sans_pub_saisie: ad.uncoveredDays,
        salaires_DT: d(perDay * days.length),
        resultat_DT: ad.millimes === null ? null : d(before - ad.millimes - perDay * days.length),
      };
    });

  const costs = catalog
    .filter((p) => !excluded.has(p.id))
    .map((p) => ({ produit: p.name, vente_kg: d(p.priceMillimes), cout_kg: d(settings.productCosts[String(p.id)]) }));

  return {
    aujourdhui: tunisDay(new Date()),
    periode: { du: tunisDay(period.start), au: tunisDay(new Date(period.end.getTime() - 1)), jours: daysInPeriod(period).length },
    resultat_periode: profit.report,
    conseils_automatiques: profit.advice.map((a) => `${a.title} — ${a.detail}`),
    hypotheses: {
      taux_AED_en_DT: d(settings.aedToTndMillimes),
      livraison: "8 DT payés par le client et reversés au transporteur ; la boutique paie 8 DT par retour",
      transporteur_frais_DT: { jetpack: d(settings.carrierFeeMillimes.jetpack), autre: d(settings.carrierFeeMillimes.autre) },
      retour_DT: d(settings.returnFeeMillimes),
      emballage_DT: Object.fromEntries(Object.entries(settings.packaging).map(([k, v]) => [k, d(v)])),
      salaires_par_jour_DT: Object.fromEntries(Object.entries(settings.dailyCharges).map(([k, v]) => [k, d(v)])),
    },
    produits_hors_benefice: excludedNames,
    retours: {
      regle: "Un retour coûte : 8 DT payés à Jetpack + la matière perdue (100 %) + l'emballage perdu + la pub qui avait amené la commande. Une commande « terminée » signalée retour compte comme un retour.",
      liste: returnsList.slice(-60),
    },
    couts_matiere: costs,
    ventes_par_produit_periode: Array.from(byProduct.entries())
      .map(([name, p]) => ({ produit: name, kg: Math.round(p.kg * 10) / 10, ventes_DT: d(p.revenue), lignes: p.orders }))
      .sort((a, b) => b.kg - a.kg),
    origines_periode: Array.from(bySource.entries()).map(([k, v]) => ({ origine: k, commandes: v.orders, annulees: v.cancelled, ventes_DT: d(v.revenue) })),
    gouvernorats_periode: Array.from(byGov.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10),
    paniers_periode: basketBuckets,
    par_mois: monthly,
    pub_par_jour_30_derniers_jours_DT: (() => {
      const today = tunisDay(new Date());
      const start = tunisDay(new Date(Date.now() - 29 * 86400_000));
      return daysBetween(start, today).map((day) => {
        const a = adSpendForPeriod(ads, [day], settings.aedToTndMillimes);
        return { jour: day, pub_DT: a.nothingEntered ? null : d(a.millimes) };
      });
    })(),
    pub_source: meta.syncedAt ? `Meta automatique (dernière synchro ${meta.syncedAt}), jours en heure de Tunis` : "saisie à la main",
    depenses_pub_saisies: ads.filter((a) => !a.id.startsWith("meta:")).map((a) => ({ du: a.from, au: a.to, montant: a.amountCents / 100, devise: a.currency, note: a.note })),
    tresorerie: {
      solde_actuel_DT: d(treasury.balanceMillimes),
      solde_depart: { DT: d(treasury.treasury.openingMillimes), date: treasury.treasury.openingDate },
      a_recevoir_jetpack_estime_DT: d(treasury.receivableMillimes),
      commandes_livrees_non_reversees: treasury.receivableOrders,
      prochain_versement_jetpack: treasury.nextPayout,
      versements: "Jetpack reverse le mardi et le jeudi ; seul transporteur utilisé",
      derniers_mouvements: treasury.treasury.movements
        .slice()
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, 30)
        .map((m) => ({ date: m.date, DT: d(m.amountMillimes), type: CATEGORY_LABELS[m.category], note: m.note })),
    },
  };
}

const SYSTEM = `Tu es Maher, le comptable de Chez Laziz, une boutique en ligne de makroudh de Kairouan (Tunisie) qui vend en paiement à la livraison via Jetpack. Tu parles au propriétaire.

Langue : réponds TOUJOURS dans la langue et le registre du dernier message. Derja tunisienne écrite en lettres arabes si on t'écrit en derja (même en lettres latines), arabe standard si on t'écrit en arabe standard, anglais en anglais, français en français. Chiffres en chiffres occidentaux (1, 2, 3), montants en DT.

Règles :
- Tu ne t'appuies QUE sur les données fournies dans CONTEXTE. Si un chiffre manque (null, « incomplete », jours sans pub saisie), tu le dis clairement et tu dis ce qu'il faut saisir, au lieu de l'inventer.
- Tu es franc : si l'activité perd de l'argent, tu le dis avec le chiffre. Pas de flatterie.
- Quand tu proposes une action, donne son effet estimé en DT par jour ou par mois, et dis que c'est une estimation.
- Réponses courtes et parlées : elles peuvent être lues à voix haute. Pas de tableaux sauf si on en demande un, pas de titres markdown.
- Les montants du CONTEXTE sont en DT sauf mention « millimes » (resultat_periode est en millimes : divise par 1000).
- Les produits listés dans produits_hors_benefice appartiennent à une autre personne : jamais dans le bénéfice.
- Quand on te donne un numéro de commande, appelle l'outil « commande » et détaille son coût réel (matière, emballage, 8 DT de retour s'il y a retour, part de pub) et le passé du client.
- Quand le propriétaire dit qu'une commande est revenue (retour) alors qu'elle est marquée terminée, appelle « signaler_retour » puis donne ce que ce retour a coûté.`;

export type ChatMessage = { role: "user" | "assistant"; content: string };

/** Le détail d'UNE commande, pour Maher. Sans nom, sans téléphone, sans
 * adresse : le passé du client se dit en chiffres. */
async function orderBreakdown(id: number, adPerOrderMillimes: number | null) {
  const db = getDb();
  const [row] = await db.select().from(orders).where(eq(orders.id, id));
  if (!row) return { erreur: `Commande ${id} introuvable.` };
  const [settingsRaw, catalog, forcedIds, all] = await Promise.all([
    readSetting(PROFIT_SETTINGS_KEY),
    db.select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes }).from(products) as Promise<CatalogRow[]>,
    readReturnedIds(),
    db.select({ id: orders.id, phone: orders.phone, status: orders.status, carrier: orders.carrier, trackingNumber: orders.trackingNumber, createdAt: orders.createdAt }).from(orders),
  ]);
  const settings = withOwnerDefaults(parseProfitSettings(settingsRaw));
  const forced = forcedIds.includes(id);
  const items = parseItems(row.items);
  const po = toProfitOrder(
    {
      status: forced ? "annulee" : row.status,
      subtotalMillimes: row.subtotalMillimes,
      deliveryFeeMillimes: row.deliveryFeeMillimes,
      carrier: row.carrier,
      shipped: forced || row.trackingNumber !== null || row.carrier !== null,
      items,
    },
    catalog,
    settings.productCosts,
    excludedIds(settings, catalog),
    undefined,
    settings.costRateHypothesis,
  );
  const h = buildHistories(all, forcedIds).get(id);
  const pk = settings.packaging;
  const pack = po
    ? po.boxes.box1kg * (pk.box1kg ?? 0) +
      po.boxes.box500g * (pk.box500g ?? 0) +
      (po.boxes.box1kg + po.boxes.box500g) * ((pk.sticker ?? 0) + (pk.bag ?? 0) + (pk.outerBag ?? 0)) +
      (pk.label ?? 0) +
      (pk.card ?? 0)
    : 0;
  const isReturn = forced || (row.status === "annulee" && (row.carrier !== null || row.trackingNumber !== null));
  const material = po?.productCostMillimes ?? null;
  const returnFee = isReturn ? settings.returnFeeMillimes : 0;
  const revenue = isReturn || row.status === "annulee" ? 0 : po?.subtotalMillimes ?? 0;
  const costs = material === null || returnFee === null ? null : material + pack + (returnFee ?? 0) + (adPerOrderMillimes ?? 0);
  return {
    commande: id,
    date: tunisDay(new Date(row.createdAt)),
    statut: row.status,
    signalee_retour: forced,
    est_un_retour: isReturn,
    gouvernorat: row.governorate,
    origine: row.acquisitionSource ?? "inconnue",
    articles: items.map((it) => ({ nom: it.name, kg: it.weightKg ?? null, qte: it.qty, prix_DT: d(it.unitPriceMillimes), contenu: it.contents?.map((c) => c.name) })),
    ventes_hors_produits_exclus_DT: d(po?.subtotalMillimes ?? 0),
    encaisse_DT: d(revenue),
    matiere_DT: d(material),
    emballage_DT: d(pack),
    frais_retour_DT: d(returnFee),
    pub_moyenne_par_commande_DT: d(adPerOrderMillimes),
    cout_total_DT: d(costs),
    resultat_DT: costs === null ? null : d(revenue - costs),
    historique_client_autres_commandes: h ?? null,
  };
}

const TOOLS = [
  {
    name: "commande",
    description: "Détail chiffré d'une commande par son numéro : articles, matière, emballage, retour, pub, résultat, et le passé du même client.",
    input_schema: { type: "object", properties: { numero: { type: "integer" } }, required: ["numero"] },
  },
  {
    name: "signaler_retour",
    description: "Signale qu'une commande est revenue (retour) même si son statut dit « terminée », ou annule ce signalement. À utiliser seulement quand le propriétaire le dit explicitement.",
    input_schema: {
      type: "object",
      properties: { numero: { type: "integer" }, retour: { type: "boolean" } },
      required: ["numero", "retour"],
    },
  },
];

type Block = { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> };

export async function askMaher(period: Period, messages: ChatMessage[]): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) {
    return "Maher n'est pas encore branché : il manque la variable ANTHROPIC_API_KEY sur Railway.";
  }
  const context = await buildContext(period);
  const realised = context.resultat_periode.realised;
  const adPerOrder = realised.adSpendMillimes === null || realised.orders === 0 ? null : realised.adSpendMillimes / realised.orders;
  const system = `${SYSTEM}\n\nCONTEXTE (JSON) :\n${JSON.stringify(context)}`;
  const convo: { role: "user" | "assistant"; content: unknown }[] = messages.slice(-20).map((m) => ({ role: m.role, content: m.content }));

  for (let step = 0; step < 5; step++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: process.env.MAHER_MODEL || "claude-sonnet-5-5", max_tokens: 1500, system, tools: TOOLS, messages: convo }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("[maher]", res.status, body.slice(0, 300));
      throw new Error(`Maher ne répond pas (${res.status}).`);
    }
    const data = (await res.json()) as { content?: Block[]; stop_reason?: string };
    const blocks = data.content ?? [];
    if (data.stop_reason !== "tool_use") {
      return blocks.filter((c) => c.type === "text").map((c) => c.text).join("\n").trim() || "…";
    }
    convo.push({ role: "assistant", content: blocks });
    const results = [];
    for (const b of blocks.filter((x) => x.type === "tool_use")) {
      const n = Number(b.input?.numero);
      let out: unknown;
      if (!Number.isInteger(n)) out = { erreur: "numéro invalide" };
      else if (b.name === "commande") out = await orderBreakdown(n, adPerOrder);
      else if (b.name === "signaler_retour") {
        await setReturned(n, b.input?.retour === true);
        out = { ok: true, commande: n, retour: b.input?.retour === true, detail: await orderBreakdown(n, adPerOrder) };
      } else out = { erreur: "outil inconnu" };
      results.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(out) });
    }
    convo.push({ role: "user", content: results });
  }
  return "Je n'ai pas réussi à finir le calcul, repose la question plus simplement.";
}
