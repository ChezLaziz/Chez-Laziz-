/** Rapprochement avec les transporteurs (Jetpack, Team Parcel Express).
 *
 * Le transporteur est la vérité sur ce qui est arrivé chez le client : livré,
 * payé, revenu. Le statut « terminée » de l'admin, lui, veut dire « fini en
 * cuisine ». Ce module :
 *
 *  1. relie chaque colis à sa commande (transporteur + numéro), passe en
 *     « terminée » une commande livrée restée « en cours », note l'encaissement
 *     quand le transporteur a payé, et signale les retours ;
 *  2. crée les commandes qui n'existent QUE chez le transporteur (prises au
 *     téléphone avant le bouton « Commande téléphone »), à leur vraie date,
 *     sans Telegram ni Meta.
 *
 * Rejouable sans doublon : une commande créée porte la clé
 * « transporteur:numéro » (colonne unique idempotency_key). */

import { getDb } from "./connection";
import { orders, products } from "@db/schema";
import { eq, inArray } from "drizzle-orm";
import { DEFAULT_PAYMENT_METHOD, DELIVERY_FEE_MILLIMES } from "@contracts/shop";
import { setReturned } from "./profit";
import type { OrderItem } from "./orders";

export type CarrierOutcome = "transit" | "delivered" | "paid" | "returned";

export type ReconcileLink = {
  id: number;
  carrier: "jetpack" | "tpe";
  tracking: string;
  outcome: CarrierOutcome;
  /** Montant contre remboursement chez le transporteur, s'il est connu. C'est
   * l'argent réellement encaissé : une commande modifiée au téléphone après
   * coup (produit changé, remise) y apparaît avec son vrai prix. */
  amountMillimes?: number;
};

/** Ramène les prix des lignes au nouveau sous-total, proportionnellement ;
 * le reste d'arrondi va sur la première ligne payante. Les lignes offertes
 * (0 DT) le restent. */
export function rescaleItems(items: OrderItem[], newSubtotal: number): OrderItem[] {
  const sum = items.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0);
  if (sum <= 0) return items;
  const k = newSubtotal / sum;
  const out = items.map((i) => ({ ...i, unitPriceMillimes: Math.round(i.unitPriceMillimes * k) }));
  const first = out.find((i) => i.unitPriceMillimes > 0);
  if (first) {
    const fixed = out.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0);
    first.unitPriceMillimes += Math.round((newSubtotal - fixed) / first.qty);
  }
  return out;
}

export type ReconcileCreate = {
  carrier: "jetpack" | "tpe";
  tracking: string;
  name: string;
  phone: string;
  governorate: string;
  city: string;
  /** `YYYY-MM-DD`, jour où le colis a été créé chez le transporteur. */
  date: string;
  totalMillimes: number;
  designation: string;
  outcome: Exclude<CarrierOutcome, "transit">;
};

import { IMPORT_ITEM_NAME } from "@contracts/profit";

/** « 1 × Makroudh Blanc Laziz (1 kg) 2 × Makroudh Jwayed (0,5 kg) » → lignes
 * du catalogue. Rend null si une seule ligne ne se lit pas ou si le total ne
 * colle pas au prix du colis : on préfère alors une ligne générique honnête. */
export function parseDesignation(
  designation: string,
  subtotalMillimes: number,
  catalog: { id: number; name: string; priceMillimes: number }[],
): OrderItem[] | null {
  const norm = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
  const byName = new Map(catalog.map((p) => [norm(p.name), p]));
  const re = /(\d+)\s*[×x]\s*([^()]+?)\s*\((\d+(?:[.,]\d+)?)\s*(kg|g)\)/gi;
  const items: OrderItem[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(designation))) {
    const p = byName.get(norm(m[2]));
    if (!p) return null;
    const kg = Number(m[3].replace(",", ".")) / (m[4].toLowerCase() === "g" ? 1000 : 1);
    items.push({
      kind: "product",
      productId: p.id,
      name: p.name,
      weightKg: kg as OrderItem["weightKg"],
      qty: Number(m[1]),
      unitPriceMillimes: Math.round(p.priceMillimes * kg),
    });
  }
  if (items.length === 0) return null;
  const sum = items.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0);
  // Remise, prix d'époque : jusqu'à 15 % d'écart, on ramène les lignes au
  // prix réellement encaissé ; au-delà, la lecture est douteuse.
  if (Math.abs(sum - subtotalMillimes) > subtotalMillimes * 0.15) return null;
  if (sum !== subtotalMillimes && sum > 0) {
    const k = subtotalMillimes / sum;
    for (const i of items) i.unitPriceMillimes = Math.round(i.unitPriceMillimes * k);
    const fixed = items.reduce((s, i) => s + i.qty * i.unitPriceMillimes, 0);
    items[0].unitPriceMillimes += Math.round((subtotalMillimes - fixed) / items[0].qty);
  }
  return items;
}

/** Ce que le transporteur dit du colis, affiché tel quel dans l'admin. */
export const CARRIER_STATUS_LABEL: Record<CarrierOutcome, string> = {
  transit: "En route",
  delivered: "Livré",
  paid: "Livré et payé",
  returned: "Retour",
};

export async function reconcileCarriers(input: { link: ReconcileLink[]; create: ReconcileCreate[] }) {
  const db = getDb();
  const out = { linked: 0, delivered: 0, paid: 0, returned: 0, created: 0, skipped: 0, amounts: 0 };

  const ids = input.link.map((l) => l.id);
  const current = ids.length
    ? await db
        .select({
          id: orders.id,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          carrier: orders.carrier,
          trackingNumber: orders.trackingNumber,
          totalMillimes: orders.totalMillimes,
          deliveryFeeMillimes: orders.deliveryFeeMillimes,
          items: orders.items,
          note: orders.note,
        })
        .from(orders)
        .where(inArray(orders.id, ids))
    : [];
  const byId = new Map(current.map((o) => [o.id, o]));

  for (const l of input.link) {
    const o = byId.get(l.id);
    if (!o) continue;
    const patch: Partial<typeof orders.$inferInsert> = { carrierStatus: CARRIER_STATUS_LABEL[l.outcome], carrierSyncedAt: new Date() };
    if (!o.carrier) patch.carrier = l.carrier;
    if (!o.trackingNumber) patch.trackingNumber = l.tracking;
    if ((l.outcome === "delivered" || l.outcome === "paid") && o.status !== "terminee") {
      patch.status = "terminee";
      out.delivered++;
    }
    if (l.outcome === "paid" && o.paymentStatus !== "paid") {
      patch.paymentStatus = "paid";
      patch.paidAt = new Date();
      out.paid++;
    }
    // Le montant du transporteur fait foi pour l'argent : la commande a pu
    // changer au téléphone après avoir été passée sur le site.
    if (l.amountMillimes !== undefined && l.amountMillimes > o.deliveryFeeMillimes && l.amountMillimes !== o.totalMillimes) {
      const subtotal = l.amountMillimes - o.deliveryFeeMillimes;
      let items: OrderItem[] = [];
      try {
        items = JSON.parse(o.items) as OrderItem[];
      } catch {
        items = [];
      }
      patch.totalMillimes = l.amountMillimes;
      patch.subtotalMillimes = subtotal;
      if (items.length) patch.items = JSON.stringify(rescaleItems(items, subtotal));
      const trace = `Montant corrigé d'après ${l.carrier === "tpe" ? "TPE" : "Jetpack"} : ${o.totalMillimes / 1000} → ${l.amountMillimes / 1000} DT`;
      patch.note = (o.note ? `${o.note}\n${trace}` : trace).slice(0, 1000);
      out.amounts++;
    }
    {
      patch.updatedAt = new Date();
      await db.update(orders).set(patch).where(eq(orders.id, l.id));
      out.linked++;
    }
    if (l.outcome === "returned") {
      await setReturned(l.id, true);
      out.returned++;
    }
  }

  if (input.create.length) {
    const catalog = await db.select({ id: products.id, name: products.name, priceMillimes: products.priceMillimes }).from(products);
    for (const c of input.create) {
      const key = `${c.carrier}:${c.tracking}`;
      const [exists] = await db.select({ id: orders.id }).from(orders).where(eq(orders.idempotencyKey, key));
      if (exists) {
        out.skipped++;
        continue;
      }
      const total = Math.max(0, c.totalMillimes);
      const delivery = total >= DELIVERY_FEE_MILLIMES ? DELIVERY_FEE_MILLIMES : 0;
      const subtotal = total - delivery;
      const items =
        parseDesignation(c.designation, subtotal, catalog) ??
        ([
          {
            kind: "product",
            name: IMPORT_ITEM_NAME,
            // Poids estimé (boîtes) : ~20 DT le kilo vendu, par demi-kilo.
            weightKg: Math.max(0.5, Math.round(subtotal / 20000 / 0.5) * 0.5) as OrderItem["weightKg"],
            qty: 1,
            unitPriceMillimes: subtotal,
          },
        ] satisfies OrderItem[]);
      const created = new Date(`${c.date}T12:00:00+01:00`);
      const [row] = await db
        .insert(orders)
        .values({
          customerName: c.name.slice(0, 255) || "Client",
          phone: c.phone,
          governorate: c.governorate || "Inconnu",
          city: c.city || "-",
          address: "-",
          items: JSON.stringify(items),
          subtotalMillimes: subtotal,
          deliveryFeeMillimes: delivery,
          totalMillimes: total,
          paymentMethod: DEFAULT_PAYMENT_METHOD,
          paymentStatus: c.outcome === "paid" ? "paid" : "pending",
          paidAt: c.outcome === "paid" ? created : null,
          idempotencyKey: key,
          note: `Importée depuis ${c.carrier === "tpe" ? "Team Parcel Express" : "Jetpack"} (${c.tracking}) : ${c.designation}`.slice(0, 1000),
          acquisitionSource: "telephone",
          carrier: c.carrier,
          trackingNumber: c.tracking,
          carrierStatus: CARRIER_STATUS_LABEL[c.outcome],
          carrierSyncedAt: new Date(),
          status: "terminee",
          // Jamais déclarée à Meta : marquée comme déjà traitée.
          metaPurchaseReportedAt: created,
          createdAt: created,
          updatedAt: created,
        })
        .returning({ id: orders.id });
      out.created++;
      if (c.outcome === "returned") {
        await setReturned(row.id, true);
        out.returned++;
      }
    }
  }
  return out;
}
