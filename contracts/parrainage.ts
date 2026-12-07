/** « Jib sa7bek » : une cliente donne le numéro de l'amie qui lui a
 * conseillé Chez Laziz. Si c'est sa PREMIÈRE commande et que l'amie a déjà
 * été livrée au moins une fois, elle reçoit 500 g aux dattes offerts, et
 * l'amie a 500 g qui l'attendent sur sa prochaine commande du site.
 *
 * Aucun message n'est envoyé à personne : c'est la cliente qui tape le
 * numéro de son amie, et le cadeau de l'amie arrive tout seul quand ELLE
 * recommande. Rien d'autre n'est fait de ces numéros.
 *
 * Un client acquis par la pub coûte 12 à 18 DT ; par une amie, ~4 DT de
 * matière (2 × 500 g aux dattes). Fonctions pures, voir parrainage.test.ts. */

import { GIFT_PRODUCT_NAME } from "./shop";

export const PARRAINAGE_KEY = "parrainage.credits";
export const PARRAINAGE_GIFT_KG = 0.5 as const;

/** numéro local (8 chiffres) → nombre de 500 g en attente. */
export type ParrainageCredits = Record<string, number>;

export function parseCredits(raw: string | null): ParrainageCredits {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return {};
    return Object.fromEntries(
      Object.entries(v).filter(([k, n]) => /^\d{8}$/.test(k) && Number.isInteger(n) && (n as number) > 0),
    ) as ParrainageCredits;
  } catch {
    return {};
  }
}

export function withCredit(c: ParrainageCredits, phone: string, delta: number): ParrainageCredits {
  const n = (c[phone] ?? 0) + delta;
  const out = { ...c };
  if (n > 0) out[phone] = n;
  else delete out[phone];
  return out;
}

/** Le parrainage compte seulement pour une vraie nouvelle cliente, recommandée
 * par quelqu'un qui a vraiment reçu une commande, et pas par elle-même. */
export function parrainageValide(a: {
  client: string | null;
  parrain: string | null;
  clientADejaCommande: boolean;
  parrainLivre: boolean;
}): boolean {
  return Boolean(a.client && a.parrain && a.client !== a.parrain && !a.clientADejaCommande && a.parrainLivre);
}

/** La ligne cadeau : 500 g aux dattes à 0 DT, ou null si le produit est retiré. */
export function parrainageLine(catalog: readonly { id: number; name: string }[]) {
  const p = catalog.find((c) => c.name === GIFT_PRODUCT_NAME);
  return p
    ? { kind: "product" as const, productId: p.id, name: p.name, weightKg: PARRAINAGE_GIFT_KG, qty: 1, unitPriceMillimes: 0 }
    : null;
}
