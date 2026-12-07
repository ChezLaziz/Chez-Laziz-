import { describe, expect, it } from "vitest";
import { buildMetaCatalogTsv } from "./metaCatalog";

const p = (o: Partial<Parameters<typeof buildMetaCatalogTsv>[0][number]>) => ({
  id: 3,
  name: "Makroudh Laziz – Fruits Secs",
  description: "Fruits secs\tet miel",
  priceMillimes: 28000,
  imageUrl: "/api/uploads/products/a.jpg",
  available: true,
  ...o,
});

describe("buildMetaCatalogTsv", () => {
  it("une ligne par produit, id = celui du Pixel, prix au kilo, image absolue", () => {
    const lines = buildMetaCatalogTsv([p({})], "https://chezlaziz.com/").trim().split("\n");
    expect(lines[0].split("\t")).toEqual(["id", "title", "description", "availability", "condition", "price", "link", "image_link", "brand"]);
    expect(lines[1].split("\t")).toEqual([
      "3",
      "Makroudh Laziz – Fruits Secs (1 kg)",
      "Fruits secs et miel",
      "in stock",
      "new",
      "28.00 TND",
      "https://chezlaziz.com/commande",
      "https://chezlaziz.com/api/uploads/products/a.jpg",
      "Chez Laziz",
    ]);
  });
  it("écarte les produits sans photo et ceux de la sœur du chef", () => {
    const tsv = buildMetaCatalogTsv([p({ imageUrl: null }), p({ id: 9, name: "youyou" })], "https://chezlaziz.com", ["youyou"]);
    expect(tsv.trim().split("\n")).toHaveLength(1);
  });
  it("indisponible = out of stock, pas retiré (Meta arrête de le montrer)", () => {
    expect(buildMetaCatalogTsv([p({ available: false })], "https://chezlaziz.com")).toContain("out of stock");
  });
});
