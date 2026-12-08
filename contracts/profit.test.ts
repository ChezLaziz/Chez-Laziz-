import { describe, expect, it } from "vitest";
import {
  adSpendForPeriod,
  computeProfit,
  daysBetween,
  adPerDeliveredMillimes,
  orderMarginMillimes,
  parseProfitSettings,
  type AdSpendEntry,
  type ProfitOrder,
  type ProfitSettings,
} from "./profit";

const FULL: ProfitSettings = {
  aedToTndMillimes: 800,
  carrierFeeMillimes: { tpe: 6000, jetpack: 7000, autre: 6500 },
  returnFeeMillimes: 9000,
  packaging: { box1kg: 600, box500g: 300, sticker: 100, bag: 50, outerBag: 50, label: 150, card: 50 },
  productCosts: {},
  excludedProductIds: null,
  costRateHypothesis: null,
};

const order = (p: Partial<ProfitOrder>): ProfitOrder => ({
  status: "terminee",
  subtotalMillimes: 50000,
  deliveryFeeMillimes: 8000,
  carrier: "tpe",
  shipped: true,
  productCostMillimes: 20000,
  boxes: { box1kg: 1, box500g: 0 },
  ...p,
});

const DAYS = daysBetween("2026-12-02", "2026-12-06");

describe("daysBetween", () => {
  it("inclut les deux bornes, traverse les mois", () => {
    expect(daysBetween("2026-11-30", "2026-12-01")).toEqual(["2026-11-30", "2026-12-01"]);
  });
  it("rend vide sur une saisie invalide", () => {
    expect(daysBetween("2026-12-05", "2026-12-01")).toEqual([]);
    expect(daysBetween("hier", "2026-12-01")).toEqual([]);
  });
});

describe("adSpendForPeriod", () => {
  const aed = (from: string, to: string, amount: number): AdSpendEntry => ({
    id: from,
    from,
    to,
    amountCents: amount * 100,
    currency: "AED",
  });

  it("convertit l'AED au taux saisi", () => {
    const r = adSpendForPeriod([aed("2026-12-02", "2026-12-06", 783)], DAYS, 810);
    expect(r.millimes).toBe(634230);
    expect(r.uncoveredDays).toBe(0);
    expect(r.prorated).toBe(false);
  });

  it("sans taux, la dépense en AED est inconnue, pas nulle", () => {
    const r = adSpendForPeriod([aed("2026-12-02", "2026-12-06", 783)], DAYS, null);
    expect(r.millimes).toBeNull();
    expect(r.missingRate).toBe(true);
  });

  it("aucune saisie = inconnu", () => {
    const r = adSpendForPeriod([], DAYS, 810);
    expect(r.millimes).toBeNull();
    expect(r.nothingEntered).toBe(true);
  });

  it("une saisie qui déborde est prise au prorata et signalée", () => {
    const r = adSpendForPeriod([aed("2026-12-01", "2026-12-10", 1000)], DAYS, 1000);
    // 5 jours sur 10
    expect(r.millimes).toBe(500000);
    expect(r.prorated).toBe(true);
  });

  it("compte les jours non couverts", () => {
    const r = adSpendForPeriod([aed("2026-12-02", "2026-12-03", 100)], DAYS, 1000);
    expect(r.uncoveredDays).toBe(3);
    expect(r.millimes).toBe(100000);
  });

  it("le TND est pris tel quel", () => {
    const r = adSpendForPeriod(
      [{ id: "x", from: "2026-12-02", to: "2026-12-06", amountCents: 15000, currency: "TND" }],
      DAYS,
      null,
    );
    expect(r.millimes).toBe(150000);
  });
});

describe("computeProfit", () => {
  const spend: AdSpendEntry[] = [
    { id: "a", from: "2026-12-02", to: "2026-12-06", amountCents: 10000, currency: "AED" },
  ];

  it("calcule le bénéfice réalisé ligne par ligne", () => {
    const r = computeProfit(
      [order({}), order({ carrier: "jetpack" }), order({ status: "annulee", shipped: true })],
      FULL,
      spend,
      DAYS,
    );
    const s = r.realised;
    expect(s.orders).toBe(2);
    expect(s.revenueMillimes).toBe(100000);
    expect(s.deliveryCollectedMillimes).toBe(16000);
    expect(s.carrierCostMillimes).toBe(13000);
    expect(s.returnCostMillimes).toBe(9000);
    expect(s.packagingMillimes).toBe(3000);
    expect(s.adSpendMillimes).toBe(80000);
    // makroudh livrés + retournés
    expect(s.productCostMillimes).toBe(60000);
    expect(s.beforeProductCostMillimes).toBe(100000 + 16000 - 13000 - 9000 - 3000 - 80000);
    expect(s.profitMillimes).toBe(11000 - 60000);
    expect(s.missing).toEqual([]);
  });

  it("une annulation avant remise au transporteur ne coûte rien", () => {
    const r = computeProfit([order({ status: "annulee", shipped: false })], FULL, spend, DAYS);
    expect(r.counts.cancelledBeforeShipping).toBe(1);
    expect(r.realised.returnCostMillimes).toBe(0);
    expect(r.realised.packagingMillimes).toBe(0);
  });

  it("la projection ajoute les commandes en cours", () => {
    const r = computeProfit([order({}), order({ status: "en_preparation" })], FULL, spend, DAYS);
    expect(r.realised.orders).toBe(1);
    expect(r.ifAllDelivered.orders).toBe(2);
    expect(r.counts.inProgress).toBe(1);
  });

  it("sans coût des makroudh : bénéfice avant coût produit, net inconnu", () => {
    const r = computeProfit([order({ productCostMillimes: null })], FULL, spend, DAYS);
    expect(r.realised.beforeProductCostMillimes).not.toBeNull();
    expect(r.realised.profitMillimes).toBeNull();
    expect(r.realised.missing).toContain("cout_produit");
  });

  it("l'hypothèse % ne comble que les coûts absents, et le dit", () => {
    const r = computeProfit(
      [order({ productCostMillimes: null }), order({ productCostMillimes: 10000 })],
      { ...FULL, costRateHypothesis: 0.4 },
      spend,
      DAYS,
    );
    expect(r.realised.productCostMillimes).toBe(20000 + 10000);
    expect(r.realised.productCostEstimated).toBe(true);
    expect(r.realised.profitMillimes).not.toBeNull();
  });

  it("un frais non saisi n'est jamais lu comme zéro", () => {
    const r = computeProfit(
      [order({ carrier: "jetpack" })],
      { ...FULL, carrierFeeMillimes: { tpe: 6000, jetpack: null, autre: null } },
      spend,
      DAYS,
    );
    expect(r.realised.carrierCostMillimes).toBeNull();
    expect(r.realised.beforeProductCostMillimes).toBeNull();
    expect(r.realised.missing).toContain("frais_transporteur");
  });
});

describe("parseProfitSettings", () => {
  it("résiste à une valeur abîmée", () => {
    expect(parseProfitSettings("{pas du json").aedToTndMillimes).toBeNull();
    expect(parseProfitSettings(JSON.stringify({ costRateHypothesis: 3 })).costRateHypothesis).toBeNull();
  });
});

describe("boxesFor", () => {
  it("1 kg par boîte, une de 500 g pour le reste", async () => {
    const { boxesFor } = await import("./profit");
    expect(boxesFor(0.5)).toEqual({ box1kg: 0, box500g: 1 });
    expect(boxesFor(1)).toEqual({ box1kg: 1, box500g: 0 });
    expect(boxesFor(2.5)).toEqual({ box1kg: 2, box500g: 1 });
  });
});

describe("prévision et rentabilité par pub", () => {
  const spendA: AdSpendEntry[] = [
    { id: "a", from: "2026-12-02", to: "2026-12-06", amountCents: 10000, currency: "AED", adLabel: "A" },
  ];
  const orders = [
    ...Array.from({ length: 16 }, () => order({ adLabel: "A" })),
    ...Array.from({ length: 4 }, () => order({ status: "annulee", shipped: true, adLabel: "A" })),
    order({ status: "en_preparation", adLabel: "A" }),
  ];
  it("prévision au taux réel, entre « livré » et « tout livré »", () => {
    const r = computeProfit(orders, FULL, spendA, DAYS);
    expect(r.deliveryRate).toBeCloseTo(0.8);
    expect(r.deliveryRateBasis).toBe("periode");
    const e = r.expected.profitMillimes!;
    expect(e).toBeGreaterThan(r.realised.profitMillimes!);
    expect(e).toBeLessThan(r.ifAllDelivered.profitMillimes!);
  });
  it("chaque pub a sa dépense, ses livrées, ses retours", () => {
    const r = computeProfit(orders, FULL, spendA, DAYS);
    const a = r.byAd.find((x) => x.label === "A")!;
    expect(a).toMatchObject({ delivered: 16, returned: 4, pending: 1, spendMillimes: 80000 });
    expect(a.costPerDeliveredMillimes).toBe(5000);
    expect(a.profitMillimes).toBe(a.contributionMillimes! - 80000);
  });
});

describe("orderMarginMillimes — la valeur d'achat envoyée à Meta", () => {
  it("ventes − matière − emballage", () => {
    // 50 − 20 − (0,6 + 0,1 + 0,05 + 0,05 + 0,15 + 0,05) = 29 DT
    expect(orderMarginMillimes(order({}), FULL)).toBe(29000);
  });
  it("null si un coût manque, jamais le chiffre d'affaires brut", () => {
    expect(orderMarginMillimes(order({ productCostMillimes: null }), FULL)).toBeNull();
  });
  it("jamais négative", () => {
    expect(orderMarginMillimes(order({ subtotalMillimes: 5000 }), FULL)).toBe(0);
  });
});

describe("adPerDeliveredMillimes", () => {
  it("pub ÷ (livrées + 94 % des colis en route)", () => {
    // 100 DT pour 4 livrées + 6 en route → 100 / 9,64 ≈ 10,37 DT
    expect(adPerDeliveredMillimes(100000, 4, 6)).toBe(10373);
  });
  it("null sans pub ou sans rien de livrable", () => {
    expect(adPerDeliveredMillimes(null, 3, 0)).toBeNull();
    expect(adPerDeliveredMillimes(50000, 0, 0)).toBeNull();
  });
});
