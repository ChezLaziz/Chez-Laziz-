import { describe, expect, it } from "vitest";
import { parseDesignation, rescaleItems } from "./carrierReconcile";

const catalog = [
  { id: 1, name: "Makroudh Blanc Laziz", priceMillimes: 25000 },
  { id: 2, name: "Makroudh Laziz aux Dattes", priceMillimes: 8000 },
];

describe("parseDesignation", () => {
  it("lit les lignes Jetpack et colle au prix encaissé", () => {
    const items = parseDesignation("1 × Makroudh Blanc Laziz (1 kg) 2 × Makroudh Laziz aux Dattes (0.5 kg)", 33000, catalog)!;
    expect(items.map((i) => [i.productId, i.qty, i.weightKg])).toEqual([[1, 1, 1], [2, 2, 0.5]]);
    expect(items.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0)).toBe(33000);
  });
  it("rend null pour une désignation vague ou un prix incohérent", () => {
    expect(parseDesignation("makroudh", 30000, catalog)).toBeNull();
    expect(parseDesignation("1 × Makroudh Blanc Laziz (1 kg)", 60000, catalog)).toBeNull();
    expect(parseDesignation("1 × Inconnu (1 kg)", 25000, catalog)).toBeNull();
  });
});

describe("rescaleItems — prix de la commande ramenés à ce que le transporteur a encaissé", () => {
  const it2 = (n: string, p: number, qty = 1) => ({ kind: "product" as const, productId: 1, name: n, weightKg: 1 as const, qty, unitPriceMillimes: p });
  it("répartit au prorata et tombe pile sur le nouveau sous-total", () => {
    const out = rescaleItems([it2("a", 25000), it2("b", 30000)], 50000);
    expect(out.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0)).toBe(50000);
    expect(out[1].unitPriceMillimes).toBe(27273);
  });
  it("une ligne offerte reste à 0 DT", () => {
    const out = rescaleItems([it2("a", 33000, 3), it2("cadeau", 0)], 93000);
    expect(out[1].unitPriceMillimes).toBe(0);
    expect(out.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0)).toBe(93000);
  });
});
