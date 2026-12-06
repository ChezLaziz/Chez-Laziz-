/** Bénéfice de la boutique sur une période — le calcul, sans base de données.
 *
 * POURQUOI À PART de api/queries/analytics/margin.ts : la marge produit ne
 * regarde que le prix et le coût des makroudh. Le bénéfice, lui, dépend de
 * ce que la base ne connaît pas toute seule — ce que la publicité a coûté,
 * ce que le transporteur prend par colis, l'emballage. Ces montants sont
 * SAISIS dans l'admin (page Bénéfice) ; ici on les combine.
 *
 * MÊMES RÈGLES QUE LA MARGE :
 *  - un montant non saisi n'est jamais lu comme zéro. Zéro se tape (« 0 »),
 *    l'absence se dit, et le bénéfice qui en dépend reste vide avec la
 *    liste de ce qui manque ;
 *  - le coût des makroudh vient du catalogue (coût au kilo). L'hypothèse
 *    « % du prix » ne comble QUE le chiffre d'affaires sans coût saisi, et le
 *    résultat est alors marqué « estimé ».
 *
 * Tous les montants sont en millimes (1 DT = 1000), comme le reste du site. */

export const PROFIT_SETTINGS_KEY = "profit.settings";
export const PROFIT_AD_SPEND_KEY = "profit.adSpend";

export type ProfitSettings = {
  /** Combien de millimes vaut 1 AED : le compte Meta est facturé en
   * dirhams. 810 = 1 AED pour 0,810 DT. */
  aedToTndMillimes: number | null;
  /** Ce que le transporteur garde par colis LIVRÉ — pas les 8 DT facturés
   * au client, ce que la boutique lui verse réellement. */
  carrierFeeMillimes: { tpe: number | null; jetpack: number | null; autre: number | null };
  /** Ce que coûte un colis RETOURNÉ (refusé à la porte), tout compris. */
  returnFeeMillimes: number | null;
  /** Prix d'une boîte de 1 kg, d'une boîte de 500 g, et de ce qui va avec
   * CHAQUE boîte : un sticker et un sachet plastique à l'intérieur. Le
   * nombre de boîtes se déduit des poids commandés. */
  packaging: {
    box1kg: number | null;
    box500g: number | null;
    sticker: number | null;
    bag: number | null;
    /** Sac plastique extérieur, mis autour de la boîte fermée. */
    outerBag: number | null;
    /** Par COMMANDE, pas par boîte : le bordereau du transporteur imprimé
     * et collé sur le colis, et la carte de remerciement glissée dedans. */
    label: number | null;
    card: number | null;
  };
  /** Coût matière au kilo, par identifiant de produit. Gardé ICI, derrière
   * le verrou, et pas dans la fiche produit : la liste publique des
   * produits renvoie toute la fiche, n'importe qui la lirait. */
  productCosts: Record<string, number>;
  /** Produits vendus pour quelqu'un d'autre (la sœur du chef) : ni leurs
   * ventes ni leurs coûts n'entrent dans le bénéfice. null = jamais réglé,
   * on applique alors DEFAULT_EXCLUDED_NAMES. */
  excludedProductIds: number[] | null;
  /** Hypothèse « le coût des makroudh vaut X % du prix de vente », entre 0
   * et 1. Ne sert que pour les ventes dont le produit n'a pas de coût au kilo
   * dans le catalogue. null = pas d'hypothèse. */
  costRateHypothesis: number | null;
};

export const EMPTY_PROFIT_SETTINGS: ProfitSettings = {
  aedToTndMillimes: null,
  carrierFeeMillimes: { tpe: null, jetpack: null, autre: null },
  returnFeeMillimes: null,
  packaging: { box1kg: null, box500g: null, sticker: null, bag: null, outerBag: null, label: null, card: null },
  productCosts: {},
  excludedProductIds: null,
  costRateHypothesis: null,
};

/** Les produits de la sœur du chef, exclus tant que personne n'a réglé la
 * liste à la main. */
export const DEFAULT_EXCLUDED_NAMES = ["Zouza caramel", "youyou", "PACK zouzza"];

/** Boîtes pour un poids donné : des boîtes de 1 kg, plus une de 500 g s'il
 * reste un demi-kilo. 2,5 kg = 2 × 1 kg + 1 × 500 g. */
export function boxesFor(weightKg: number): { box1kg: number; box500g: number } {
  const halves = Math.round(weightKg * 2);
  return { box1kg: Math.floor(halves / 2), box500g: halves % 2 };
}

/** Une dépense pub saisie telle qu'Ads Manager la donne : un montant sur
 * une plage de jours. `amountCents` en centièmes de la devise (fils pour
 * l'AED, centimes de dinar pour le TND) : 78 300 = 783,00. */
export type AdSpendEntry = {
  id: string;
  /** `YYYY-MM-DD`, inclus. */
  from: string;
  /** `YYYY-MM-DD`, inclus. */
  to: string;
  amountCents: number;
  currency: "AED" | "TND";
  note?: string;
};

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Les jours `YYYY-MM-DD` de from à to inclus. Vide si la plage est
 * invalide — jamais d'exception sur une saisie. */
export function daysBetween(from: string, to: string): string[] {
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) return [];
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  // Garde-fou : une faute de frappe sur l'année ne doit pas générer
  // des dizaines de milliers de jours.
  while (d <= end && out.length < 800) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

/** Normalise ce qui sort de la table settings — une valeur abîmée ou
 * ancienne ne doit jamais casser la page. */
export function parseProfitSettings(raw: string | null): ProfitSettings {
  if (!raw) return EMPTY_PROFIT_SETTINGS;
  try {
    const v = JSON.parse(raw) as Partial<ProfitSettings>;
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null);
    const rate = num(v.costRateHypothesis);
    return {
      aedToTndMillimes: num(v.aedToTndMillimes),
      carrierFeeMillimes: {
        tpe: num(v.carrierFeeMillimes?.tpe),
        jetpack: num(v.carrierFeeMillimes?.jetpack),
        autre: num(v.carrierFeeMillimes?.autre),
      },
      returnFeeMillimes: num(v.returnFeeMillimes),
      packaging: {
        box1kg: num(v.packaging?.box1kg),
        box500g: num(v.packaging?.box500g),
        sticker: num(v.packaging?.sticker),
        bag: num(v.packaging?.bag),
        outerBag: num(v.packaging?.outerBag),
        label: num(v.packaging?.label),
        card: num(v.packaging?.card),
      },
      productCosts: Object.fromEntries(
        Object.entries(v.productCosts ?? {}).filter(([, c]) => num(c) !== null),
      ) as Record<string, number>,
      excludedProductIds: Array.isArray(v.excludedProductIds)
        ? v.excludedProductIds.filter((x): x is number => typeof x === "number")
        : null,
      costRateHypothesis: rate !== null && rate <= 1 ? rate : null,
    };
  } catch {
    return EMPTY_PROFIT_SETTINGS;
  }
}

export function parseAdSpend(raw: string | null): AdSpendEntry[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is AdSpendEntry =>
        e &&
        typeof e.id === "string" &&
        typeof e.from === "string" &&
        typeof e.to === "string" &&
        typeof e.amountCents === "number" &&
        (e.currency === "AED" || e.currency === "TND"),
    );
  } catch {
    return [];
  }
}

/** Une commande, réduite à ce que le bénéfice regarde. */
export type ProfitOrder = {
  status: string;
  /** Ventes de la commande HORS produits exclus. */
  subtotalMillimes: number;
  deliveryFeeMillimes: number;
  carrier: string | null;
  /** Vrai si le colis a été remis à un transporteur (numéro de suivi ou
   * transporteur posé). Une commande annulée APRÈS remise est un retour,
   * qui coûte ; annulée avant, elle ne coûte rien. */
  shipped: boolean;
  /** Coût des makroudh de la commande d'après les coûts saisis, ou null si
   * un article au moins n'a pas de coût. */
  productCostMillimes: number | null;
  /** Boîtes à préparer pour cette commande, produits exclus non compris. */
  boxes: { box1kg: number; box500g: number };
};

export type ProfitMissing =
  | "depense_pub"
  | "taux_aed"
  | "frais_transporteur"
  | "frais_retour"
  | "emballage"
  | "cout_produit";

export type ProfitScenario = {
  orders: number;
  revenueMillimes: number;
  deliveryCollectedMillimes: number;
  carrierCostMillimes: number | null;
  returnCostMillimes: number | null;
  packagingMillimes: number | null;
  adSpendMillimes: number | null;
  productCostMillimes: number | null;
  /** Vrai si une part du coût produit vient de l'hypothèse « % du prix ». */
  productCostEstimated: boolean;
  /** Tout sauf le coût des makroudh. null si un montant manque. */
  beforeProductCostMillimes: number | null;
  /** Bénéfice net. null si un montant manque. */
  profitMillimes: number | null;
  missing: ProfitMissing[];
};

export type AdSpendForPeriod = {
  millimes: number | null;
  /** Jours de la période qu'aucune saisie ne couvre. */
  uncoveredDays: number;
  /** Vrai si une saisie déborde de la période : sa part a été calculée au
   * prorata des jours, ce qui suppose une dépense égale chaque jour. */
  prorated: boolean;
  missingRate: boolean;
  nothingEntered: boolean;
};

export function adSpendForPeriod(
  entries: AdSpendEntry[],
  periodDays: string[],
  aedToTndMillimes: number | null,
): AdSpendForPeriod {
  const inPeriod = new Set(periodDays);
  const covered = new Set<string>();
  let total = 0;
  let prorated = false;
  let missingRate = false;

  for (const e of entries) {
    const days = daysBetween(e.from, e.to);
    if (days.length === 0) continue;
    const overlap = days.filter((d) => inPeriod.has(d));
    if (overlap.length === 0) continue;
    overlap.forEach((d) => covered.add(d));
    if (overlap.length < days.length) prorated = true;

    let millimes: number;
    if (e.currency === "TND") {
      millimes = e.amountCents * 10;
    } else {
      if (aedToTndMillimes === null) {
        missingRate = true;
        continue;
      }
      millimes = (e.amountCents / 100) * aedToTndMillimes;
    }
    total += (millimes * overlap.length) / days.length;
  }

  const uncoveredDays = periodDays.filter((d) => !covered.has(d)).length;
  // Aucune saisie sur toute la période = on ne sait pas, pas « zéro
  // dépensé ». Une campagne en pause se saisit à 0.
  const nothingEntered = periodDays.length > 0 && uncoveredDays === periodDays.length;
  return {
    millimes: missingRate || nothingEntered ? null : Math.round(total),
    uncoveredDays,
    prorated,
    missingRate,
    nothingEntered,
  };
}

function carrierFee(s: ProfitSettings, carrier: string | null): number | null {
  if (carrier === "tpe") return s.carrierFeeMillimes.tpe;
  if (carrier === "jetpack") return s.carrierFeeMillimes.jetpack;
  return s.carrierFeeMillimes.autre;
}

/** Un scénario : `delivered` sont les commandes comptées comme livrées et
 * encaissées, `returned` les colis revenus. La pub est celle de toute la
 * période, quel que soit le scénario — elle est dépensée de toute façon. */
export function computeScenario(
  delivered: ProfitOrder[],
  returned: ProfitOrder[],
  s: ProfitSettings,
  ad: AdSpendForPeriod,
): ProfitScenario {
  const missing = new Set<ProfitMissing>();

  let revenue = 0;
  let deliveryCollected = 0;
  let carrierCost: number | null = 0;
  for (const o of delivered) {
    revenue += o.subtotalMillimes;
    deliveryCollected += o.deliveryFeeMillimes;
    const fee = carrierFee(s, o.carrier);
    if (fee === null) {
      missing.add("frais_transporteur");
      carrierCost = null;
    } else if (carrierCost !== null) carrierCost += fee;
  }

  let returnCost: number | null = 0;
  if (returned.length > 0) {
    if (s.returnFeeMillimes === null) {
      missing.add("frais_retour");
      returnCost = null;
    } else returnCost = s.returnFeeMillimes * returned.length;
  }

  let packaging: number | null = 0;
  const { box1kg, box500g, sticker, bag, outerBag, label, card } = s.packaging;
  for (const o of [...delivered, ...returned]) {
    const n = o.boxes.box1kg + o.boxes.box500g;
    if (
      label === null ||
      card === null ||
      (n > 0 && (sticker === null || bag === null || outerBag === null)) ||
      (o.boxes.box1kg > 0 && box1kg === null) ||
      (o.boxes.box500g > 0 && box500g === null)
    ) {
      missing.add("emballage");
      packaging = null;
      continue;
    }
    if (packaging !== null) {
      packaging +=
        label +
        card +
        o.boxes.box1kg * (box1kg ?? 0) +
        o.boxes.box500g * (box500g ?? 0) +
        n * ((sticker ?? 0) + (bag ?? 0) + (outerBag ?? 0));
    }
  }

  if (ad.missingRate) missing.add("taux_aed");
  if (ad.nothingEntered) missing.add("depense_pub");

  // Makroudh : ceux des colis livrés ET des colis retournés — un makroudh
  // revenu après deux jours de route ne se revend pas.
  let productCost: number | null = 0;
  let estimated = false;
  for (const o of [...delivered, ...returned]) {
    if (o.productCostMillimes !== null) {
      if (productCost !== null) productCost += o.productCostMillimes;
    } else if (s.costRateHypothesis !== null) {
      estimated = true;
      if (productCost !== null) productCost += Math.round(o.subtotalMillimes * s.costRateHypothesis);
    } else {
      productCost = null;
    }
  }
  if (productCost === null) missing.add("cout_produit");

  const parts = [carrierCost, returnCost, packaging, ad.millimes];
  const beforeProduct = parts.some((p) => p === null)
    ? null
    : revenue + deliveryCollected - (parts as number[]).reduce((a, b) => a + b, 0);

  return {
    orders: delivered.length,
    revenueMillimes: revenue,
    deliveryCollectedMillimes: deliveryCollected,
    carrierCostMillimes: carrierCost,
    returnCostMillimes: returnCost,
    packagingMillimes: packaging,
    adSpendMillimes: ad.millimes,
    productCostMillimes: productCost,
    productCostEstimated: estimated,
    beforeProductCostMillimes: beforeProduct,
    profitMillimes: beforeProduct === null || productCost === null ? null : beforeProduct - productCost,
    missing: Array.from(missing),
  };
}

export type ProfitReport = {
  counts: { delivered: number; inProgress: number; returned: number; cancelledBeforeShipping: number };
  /** Seulement ce qui est livré : l'argent réellement gagné à ce jour. */
  realised: ProfitScenario;
  /** Si les commandes encore en cours sont toutes livrées. Un plafond, pas
   * une prévision : une part d'entre elles sera refusée. */
  ifAllDelivered: ProfitScenario;
  adSpend: AdSpendForPeriod;
};

const IN_PROGRESS = new Set(["nouvelle", "en_preparation", "prete"]);

export function computeProfit(
  orders: ProfitOrder[],
  settings: ProfitSettings,
  entries: AdSpendEntry[],
  periodDays: string[],
): ProfitReport {
  const delivered = orders.filter((o) => o.status === "terminee");
  const inProgress = orders.filter((o) => IN_PROGRESS.has(o.status));
  const returned = orders.filter((o) => o.status === "annulee" && o.shipped);
  const cancelledBefore = orders.filter((o) => o.status === "annulee" && !o.shipped);

  const ad = adSpendForPeriod(entries, periodDays, settings.aedToTndMillimes);

  return {
    counts: {
      delivered: delivered.length,
      inProgress: inProgress.length,
      returned: returned.length,
      cancelledBeforeShipping: cancelledBefore.length,
    },
    realised: computeScenario(delivered, returned, settings, ad),
    ifAllDelivered: computeScenario([...delivered, ...inProgress], returned, settings, ad),
    adSpend: ad,
  };
}

export const MISSING_LABELS: Record<ProfitMissing, string> = {
  depense_pub: "la dépense pub de la période",
  taux_aed: "le taux AED → DT",
  frais_transporteur: "les frais du transporteur par colis",
  frais_retour: "le coût d'un colis retourné",
  emballage: "le prix de l'emballage (boîtes, sticker, sachets, bordereau, carte)",
  cout_produit: "le coût des makroudh",
};
