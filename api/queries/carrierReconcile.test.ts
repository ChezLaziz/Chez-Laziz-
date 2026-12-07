import { describe, expect, it } from "vitest";
import { parseDesignation } from "./carrierReconcile";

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
