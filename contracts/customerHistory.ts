/** Le passé d'un client, lu AVANT de préparer sa commande.
 *
 * Un client qui a déjà refusé un colis coûte 8 DT de retour, la matière, la
 * boîte et la pub qui l'a amené. On veut le voir en rouge avant d'envoyer,
 * pas après. Le client est reconnu par son téléphone (seul identifiant).
 *
 * Retour = commande annulée APRÈS remise au transporteur, ou commande
 * signalée « retour » à la main (liste returnedIds, quand le statut dit
 * « terminée » alors que le colis est revenu). */

import { tunisianLocalPhone } from "./phone";

export const RETURNED_ORDERS_KEY = "orders.returned";

export type HistoryOrder = {
  id: number;
  phone: string;
  status: string;
  carrier: string | null;
  trackingNumber: string | null;
  createdAt: Date | string;
};

export type CustomerHistory = {
  delivered: number;
  returned: number;
  cancelled: number;
  inProgress: number;
  /** red = a déjà renvoyé un colis ou annulé ; green = déjà livré sans
   * incident ; new = jamais commandé avant. */
  level: "red" | "green" | "new";
};

export function parseReturnedIds(raw: string | null): number[] {
  try {
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : [];
  } catch {
    return [];
  }
}

export function isReturn(o: Pick<HistoryOrder, "id" | "status" | "carrier" | "trackingNumber">, returned: Set<number>): boolean {
  return returned.has(o.id) || (o.status === "annulee" && (o.carrier !== null || o.trackingNumber !== null));
}

const phoneKey = (raw: string) => tunisianLocalPhone(raw) ?? raw.replace(/\D/g, "");

/** Pour chaque commande : ce que le MÊME client a fait dans ses AUTRES
 * commandes (celle-ci exclue, sinon un nouveau client se compterait lui-même). */
export function buildHistories(orders: HistoryOrder[], returnedIds: number[]): Map<number, CustomerHistory> {
  const returned = new Set(returnedIds);
  const byPhone = new Map<string, HistoryOrder[]>();
  for (const o of orders) {
    const k = phoneKey(o.phone);
    if (!k) continue;
    const list = byPhone.get(k) ?? [];
    list.push(o);
    byPhone.set(k, list);
  }
  const out = new Map<number, CustomerHistory>();
  for (const list of byPhone.values()) {
    for (const o of list) {
      const h = { delivered: 0, returned: 0, cancelled: 0, inProgress: 0 };
      for (const other of list) {
        if (other.id === o.id) continue;
        if (isReturn(other, returned)) h.returned++;
        else if (other.status === "annulee") h.cancelled++;
        else if (other.status === "terminee") h.delivered++;
        else h.inProgress++;
      }
      const level = h.returned > 0 || h.cancelled > 0 ? "red" : h.delivered > 0 ? "green" : "new";
      out.set(o.id, { ...h, level });
    }
  }
  return out;
}
