// Le passage d'une commande d'un état à l'autre — et tout ce qu'il déclenche.
//
// Un seul endroit, parce qu'une confirmation vient désormais de DEUX endroits :
// le tableau de bord et le bouton ✅ dans Telegram. Dupliquer ce qui suit,
// c'est garantir qu'un jour l'un des deux oubliera Meta ou la cuisine.

import type { OrderItem } from "../queries/orders";
import { markMetaPurchaseReported, unmarkMetaPurchaseReported, updateOrderStatus } from "../queries/orders";
import { sendMetaPurchaseEvent, shouldReportMetaPurchase } from "./metaConversionsApi";
import { metaContentId } from "@contracts/metaContentId";
import { metaPurchaseValueMillimes } from "../queries/profit";
import { refreshKitchenBoard, refreshKitchenBoardSoon } from "./telegramKitchen";

export type OrderStatus = "nouvelle" | "en_preparation" | "prete" | "terminee" | "annulee";

/** Les références Meta d'une commande, identiques à celles que le Pixel du
 * navigateur a envoyées à l'ajout au panier — voir contracts/metaContentId.ts
 * pour ce que coûtait leur divergence. */
export function metaContentIds(items: OrderItem[]): string[] {
  return items.map((i) => {
    // Les champs d'OrderItem sont optionnels : les toutes premières commandes
    // n'avaient pas de `kind`. Une ligne qu'on ne sait pas nommer rend une
    // chaîne vide plutôt qu'une référence inventée — Meta ignorera la ligne,
    // ce qui vaut mieux que de lui apprendre un produit qui n'existe pas.
    if (i.kind === "pack") return i.packId ? metaContentId({ kind: "pack", packId: i.packId }) : "";
    if (i.kind === "custom") {
      const ids = (i.contents ?? [])
        .map((c) => c.productId)
        .filter((id): id is number => typeof id === "number");
      return ids.length > 0 ? metaContentId({ kind: "custom", productIds: ids }) : "";
    }
    return typeof i.productId === "number"
      ? metaContentId({ kind: "product", productId: i.productId })
      : "";
  });
}

/** Signale l'achat à Meta si (et seulement si) cette commande vient de
 * franchir le seuil de confirmation réelle — voir shouldReportMetaPurchase.
 * Ne lève jamais ; appelée après une mise à jour de statut/paiement. */
export async function maybeReportMetaPurchase(order: {
  id: number;
  phone: string;
  /** Hors livraison — voir l'appel à sendMetaPurchaseEvent plus bas. */
  subtotalMillimes: number;
  deliveryFeeMillimes?: number;
  items: string;
  paymentMethod: "cod" | "d17";
  status: "nouvelle" | "en_preparation" | "prete" | "terminee" | "annulee";
  metaPurchaseReportedAt: Date | null;
  customerName?: string;
  city?: string;
  governorate?: string;
  metaFbc?: string | null;
  metaFbp?: string | null;
  metaClientIp?: string | null;
  metaClientUserAgent?: string | null;
  acquisitionSource?: string | null;
}): Promise<void> {
  if (!shouldReportMetaPurchase(order)) return;
  if (!(await markMetaPurchaseReported(order.id))) return;
  let items: OrderItem[] = [];
  try {
    items = JSON.parse(order.items);
  } catch {
    // ignore — contentIds vides plutôt que de bloquer l'envoi
  }
  // La MARGE, pas le chiffre d'affaires : l'enchère à la valeur apprend
  // ainsi à chercher les commandes qui rapportent (voir orderMarginMillimes).
  const valueMillimes = await metaPurchaseValueMillimes(order);
  void sendMetaPurchaseEvent({
    signals: {
      fbc: order.metaFbc,
      fbp: order.metaFbp,
      clientIp: order.metaClientIp,
      clientUserAgent: order.metaClientUserAgent,
    },
    orderId: order.id,
    phone: order.phone,
    // LE SOUS-TOTAL, PAS LE TOTAL. Les 8 DT de livraison ne sont pas du
    // chiffre d'affaires : ils partent au livreur, et le tableau de bord les
    // exclut déjà. Les compter dans la valeur de l'achat gonflait le ROAS
    // que Meta rapporte — d'un quart sur un panier à 30 DT — et faussait
    // l'enchère à la valeur, qui croyait un petit panier plus rentable
    // qu'il ne l'est. C'est aussi la même base que AddToCart,
    // InitiateCheckout et Lead côté navigateur : sans quoi l'entonnoir
    // change d'unité en cours de route.
    subtotalMillimes: order.subtotalMillimes,
    valueMillimes,
    // Une ligne sans référence rendait une chaîne VIDE, qui partait telle
    // quelle dans content_ids : Meta la signalait comme référence invalide
    // sur chaque commande contenant une vieille ligne sans `kind`.
    contentIds: metaContentIds(items).filter(Boolean),
    quantities: items.filter((i) => metaContentIds([i])[0]).map((i) => i.qty),
    customerName: order.customerName,
    city: order.city,
    governorate: order.governorate,
  })
    // Toujours sans await : un aller-retour vers Meta, sans délai maximum,
    // sur le chemin du bouton ✅ de Telegram et du tableau de bord ferait
    // attendre le patron pour rien. Mais si l'envoi a échoué, on rend la
    // réservation — sinon la vente reste invisible pour Meta à vie.
    .then((envoye) => (envoye ? undefined : unmarkMetaPurchaseReported(order.id)))
    .catch(() => {});
}

/** Une commande qui pèse sur la cuisine : confirmée par un humain, et pas
 * encore sortie. « En préparation » et rien d'autre — une commande prête,
 * livrée ou annulée n'a plus rien à faire cuire (voir
 * contracts/kitchenBoard.ts, et ce qu'il en a coûté de compter aussi les
 * commandes livrées). */
export function enCuisine(status: OrderStatus): boolean {
  return status === "en_preparation";
}

/** Change le statut d'une commande et en tire toutes les conséquences :
 * l'achat signalé à Meta, et le tableau du matbakh remis à jour — mais
 * seulement si la commande ENTRE en cuisine ou en SORT.
 *
 * Il SONNE quand elle entre, tout de suite : c'est du travail en plus. Quand
 * elle sort — prête, livrée, annulée — il se corrige sur place, sans bruit,
 * et quelques secondes plus tard : les sorties arrivent par lots (voir
 * refreshKitchenBoardSoon). */
export async function transitionOrderStatus(id: number, status: OrderStatus, avant: OrderStatus) {
  // null = la commande n'est plus dans l'état `avant` (quelqu'un d'autre a
  // tranché entre-temps) ou n'existe pas : rien n'a été écrit.
  const order = await updateOrderStatus(id, status, avant);
  if (!order) return null;
  await maybeReportMetaPurchase(order);
  if (enCuisine(status) && !enCuisine(avant)) void refreshKitchenBoard(true);
  if (enCuisine(avant) && !enCuisine(status)) refreshKitchenBoardSoon();
  return order;
}
