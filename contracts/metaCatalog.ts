/** Flux catalogue pour Meta (Commerce Manager) : un produit par ligne, au
 * format TSV que Meta lit depuis une URL et relit tout seul chaque jour.
 *
 * Il sert aux publicités catalogue Advantage+ : Meta remontre à chacun le
 * makroudh qu'il a regardé ou mis au panier, au prix du jour. L'identifiant
 * est EXACTEMENT celui des événements du Pixel et de l'API Conversions
 * (metaContentId : l'id produit) — sinon Meta ne relie pas le panier au
 * produit du catalogue et le reciblage tombe à côté.
 *
 * Prix au kilo, comme sur le site. Les produits vendus pour la sœur du chef
 * (DEFAULT_EXCLUDED_NAMES) et ceux sans photo ne sont pas listés : une
 * publicité sans image est refusée, et ces produits-là ne sont pas à nous. */

import { metaContentId } from "./metaContentId";

export type CatalogProduct = {
  id: number;
  name: string;
  description: string | null;
  priceMillimes: number;
  imageUrl: string | null;
  available: boolean;
};

const HEADERS = ["id", "title", "description", "availability", "condition", "price", "link", "image_link", "brand"];

const clean = (s: string) => s.replace(/[\t\r\n]+/g, " ").trim();

export function buildMetaCatalogTsv(products: CatalogProduct[], siteUrl: string, excludedNames: readonly string[] = []): string {
  const base = siteUrl.replace(/\/+$/, "");
  const rows = products
    .filter((p) => p.imageUrl && !excludedNames.includes(p.name))
    .map((p) => {
      const image = /^https?:\/\//.test(p.imageUrl!) ? p.imageUrl! : `${base}${p.imageUrl!.startsWith("/") ? "" : "/"}${p.imageUrl}`;
      return [
        metaContentId({ kind: "product", productId: p.id }),
        clean(`${p.name} (1 kg)`),
        clean(p.description || `${p.name}, makroudh artisanal de Kairouan, livré partout en Tunisie.`),
        p.available ? "in stock" : "out of stock",
        "new",
        `${(p.priceMillimes / 1000).toFixed(2)} TND`,
        `${base}/commande`,
        image,
        "Chez Laziz",
      ].join("\t");
    });
  return [HEADERS.join("\t"), ...rows].join("\n") + "\n";
}
