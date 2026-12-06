import { describe, expect, it } from "vitest";
import { computeProfit, daysBetween, type ProfitOrder, type ProfitSettings } from "./profit";
import { buildAdvice } from "./profitAdvice";

const S: ProfitSettings = {
  aedToTndMillimes: 1000,
  carrierFeeMillimes: { tpe: 9000, jetpack: 7000, autre: 0 },
  returnFeeMillimes: 8000,
  packaging: { box1kg: 600, box500g: 300, sticker: 100, bag: 50, outerBag: 50, label: 150, card: 50 },
  productCosts: {},
  excludedProductIds: null,
  dailyCharges: { chef: 0, confirmation: 0, other: 0 },
  costRateHypothesis: 0.4,
};
const DAYS = daysBetween("2026-12-01", "2026-12-05");
const o = (status: string, shipped = true): ProfitOrder => ({
  status, subtotalMillimes: 50000, deliveryFeeMillimes: 8000, carrier: "tpe", shipped, productCostMillimes: null, boxes: { box1kg: 1, box500g: 0 },
});
const spend = (aed: number) => [{ id: "a", from: "2026-12-01", to: "2026-12-05", amountCents: aed * 100, currency: "AED" as const }];

describe("buildAdvice", () => {
  it("se tait sous 10 commandes livrées", () => {
    const r = computeProfit([o("terminee")], S, spend(10), DAYS);
    expect(buildAdvice(r, S)).toHaveLength(1);
    expect(buildAdvice(r, S)[0].title).toMatch(/Pas encore/);
  });

  it("signale perte par commande, livraison, retours et pub trop lourde", () => {
    const orders = [...Array(12)].map(() => o("terminee")).concat([...Array(4)].map(() => o("annulee")));
    const r = computeProfit(orders, S, spend(400), DAYS);
    const titles = buildAdvice(r, S).map((a) => a.title).join(" | ");
    expect(titles).toMatch(/coûte/);
    expect(titles).toMatch(/Team Parcel/);
    expect(titles).toMatch(/reviennent/);
    expect(titles).toMatch(/La pub prend/);
    expect(buildAdvice(r, S)[0].level).toBe("urgent");
  });

  it("rien d'anormal quand tout va bien", () => {
    const ok = { ...S, carrierFeeMillimes: { tpe: 6000, jetpack: 6000, autre: 0 } };
    const r = computeProfit([...Array(12)].map(() => o("terminee")), ok, spend(50), DAYS);
    expect(buildAdvice(r, ok).map((a) => a.title)).toContain("Rien d'anormal sur la période");
  });
});
