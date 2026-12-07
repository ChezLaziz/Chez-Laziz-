import { describe, expect, it } from "vitest";
import { parrainageLine, parrainageValide, parseCredits, withCredit } from "./parrainage";

describe("parrainageValide", () => {
  const base = { client: "23691039", parrain: "98111222", clientADejaCommande: false, parrainLivre: true };
  it("nouvelle cliente recommandée par une cliente livrée", () => expect(parrainageValide(base)).toBe(true));
  it("pas pour une cliente qui a déjà commandé", () => expect(parrainageValide({ ...base, clientADejaCommande: true })).toBe(false));
  it("pas si le parrain n'a jamais été livré", () => expect(parrainageValide({ ...base, parrainLivre: false })).toBe(false));
  it("pas soi-même", () => expect(parrainageValide({ ...base, parrain: base.client })).toBe(false));
  it("pas sans numéro valable", () => expect(parrainageValide({ ...base, parrain: null })).toBe(false));
});

describe("crédits", () => {
  it("ajoute, retire, et oublie à zéro", () => {
    const c = withCredit(withCredit({}, "98111222", 1), "98111222", 1);
    expect(c).toEqual({ "98111222": 2 });
    expect(withCredit({ "98111222": 1 }, "98111222", -1)).toEqual({});
  });
  it("ignore ce qui n'est pas un numéro ou un nombre positif", () => {
    expect(parseCredits('{"98111222":2,"abc":3,"23691039":0}')).toEqual({ "98111222": 2 });
    expect(parseCredits("pas du json")).toEqual({});
  });
});

describe("parrainageLine", () => {
  it("500 g aux dattes à 0 DT", () =>
    expect(parrainageLine([{ id: 1, name: "Makroudh Laziz aux Dattes" }])).toEqual({
      kind: "product",
      productId: 1,
      name: "Makroudh Laziz aux Dattes",
      weightKg: 0.5,
      qty: 1,
      unitPriceMillimes: 0,
    }));
  it("rien si le produit est retiré", () => expect(parrainageLine([])).toBeNull());
});
