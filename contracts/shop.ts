// Règles métier partagées entre le site public et l'API — source de vérité
// unique pour tout ce qui touche au prix, au poids et au paiement, afin
// qu'aucune valeur ne soit dupliquée (et potentiellement désynchronisée)
// entre le frontend et le backend.

/** Poids disponibles à la commande. Le prix produit en base reste le prix
 * pour 1 kg — jamais réinterprété comme un prix pour 500 g. */
export const ALLOWED_WEIGHTS_KG = [0.5, 1, 1.5, 2, 2.5] as const;
export type WeightKg = (typeof ALLOWED_WEIGHTS_KG)[number];

export function isValidWeight(value: unknown): value is WeightKg {
  return (
    typeof value === "number" &&
    (ALLOWED_WEIGHTS_KG as readonly number[]).includes(value)
  );
}

/** 0.5 → "500 g", 1.5 → "1,5 kg" (lang="ar" → "500 غ", "1,5 كغ"). */
export function formatWeight(kg: WeightKg, lang: "fr" | "ar" = "fr"): string {
  const unit = lang === "ar" ? { small: "غ", big: "كغ" } : { small: "g", big: "kg" };
  if (kg < 1) return `${Math.round(kg * 1000)} ${unit.small}`;
  return `${kg.toString().replace(".", ",")} ${unit.big}`;
}

/** Prix (en millimes) pour un poids donné, calculé depuis le prix de base
 * 1 kg — jamais accepté depuis le client, toujours recalculé côté serveur. */
export function priceForWeight(
  basePricePerKgMillimes: number,
  weightKg: WeightKg,
): number {
  return Math.round(basePricePerKgMillimes * weightKg);
}

/** Montant en millimes → dinars lisibles, sans zéros inutiles :
 * 8000 → "8", 69900 → "69,9", 8050 → "8,05", 0 → "0".
 * Source unique de l'affichage des prix (site public, admin, e-mails) —
 * ne jamais utiliser pour une valeur de données (analytics, JSON-LD,
 * base) qui doit rester un nombre brut. */
export function formatDinars(millimes: number): string {
  const sign = millimes < 0 ? "-" : "";
  const abs = Math.abs(Math.round(millimes));
  const mill = abs % 1000;
  const dinars = Math.floor(abs / 1000);
  if (mill === 0) return `${sign}${dinars}`;
  return `${sign}${dinars},${String(mill).padStart(3, "0").replace(/0+$/, "")}`;
}

// ---- Livraison ----
export const DELIVERY_FEE_MILLIMES = 8000; // 8 DT, fixe, toute la Tunisie
export const DELIVERY_REGION = "Toute la Tunisie";
export const DELIVERY_TIME_LABEL = "24h";
export const DELIVERY_METHOD_LABEL = "Livraison à domicile (porte-à-porte)";

// ---- Minimum de commande et cadeau ----
//
// Une commande du site coûte en moyenne ~12 DT de publicité, plus 2,6 DT
// d'emballage. En dessous de 25 DT de makroudh, elle ne rembourse même pas
// ce qu'elle a coûté pour arriver : 12 % des commandes du site d'août à
// décembre 2026 étaient dans ce cas. Les commandes prises au téléphone ne
// sont pas concernées (pas de pub derrière).
export const MIN_ORDER_SUBTOTAL_MILLIMES = 25000;
/** À partir de ce montant de makroudh, 1 kg aux dattes est offert : il
 * coûte ~4,5 DT et pousse les paniers de 60–80 DT vers le haut, là où la
 * marge couvre largement la pub. */
export const GIFT_THRESHOLD_MILLIMES = 80000;
export const GIFT_PRODUCT_NAME = "Makroudh Laziz aux Dattes";
export const GIFT_WEIGHT_KG = 1 as const;

export function orderGiftEarned(subtotalMillimes: number): boolean {
  return subtotalMillimes >= GIFT_THRESHOLD_MILLIMES;
}

/** La ligne cadeau à ajouter à la commande (0 DT), ou null : seuil pas
 * atteint ou produit retiré du catalogue. */
export function giftLine(
  subtotalMillimes: number,
  catalog: readonly { id: number; name: string }[],
): { kind: "product"; productId: number; name: string; weightKg: typeof GIFT_WEIGHT_KG; qty: 1; unitPriceMillimes: 0 } | null {
  if (!orderGiftEarned(subtotalMillimes)) return null;
  const p = catalog.find((c) => c.name === GIFT_PRODUCT_NAME);
  return p ? { kind: "product", productId: p.id, name: p.name, weightKg: GIFT_WEIGHT_KG, qty: 1, unitPriceMillimes: 0 } : null;
}

// ---- Paiement ----
//
// UN SEUL MOYEN : on paie au livreur, à la porte.
//
// Le virement mobile D17 a existé ici. Il demandait au client de quitter le
// site, de payer dans une autre application, de faire une capture d'écran,
// de la joindre — puis d'attendre qu'un humain l'approuve. Sur DIX-NEUF
// commandes reçues par la boutique, ZÉRO l'a emprunté. Il ne coûtait donc
// rien à retirer, et il coûtait cher à garder : un choix de plus dans le
// tunnel, un champ obligatoire de plus, un aller-retour hors du site au
// moment exact où le client décide, et tout un circuit d'approbation.
//
// La liste reste une LISTE, et c'est délibéré : le jour où un vrai moyen de
// paiement en ligne arrive, il s'ajoute ici sans rien casser. La colonne
// payment_method reste également en base, où elle décrit chaque commande.
export const PAYMENT_METHODS = ["cod"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** Le seul moyen de paiement, et donc celui que le serveur applique quoi
 * qu'il reçoive. */
export const DEFAULT_PAYMENT_METHOD: PaymentMethod = "cod";

export function isValidPaymentMethod(value: unknown): value is PaymentMethod {
  return (
    typeof value === "string" &&
    (PAYMENT_METHODS as readonly string[]).includes(value)
  );
}

// ---- Gouvernorats de Tunisie (liste officielle, pour le sélecteur de livraison) ----
export const TUNISIA_GOVERNORATES = [
  "Ariana",
  "Béja",
  "Ben Arous",
  "Bizerte",
  "Gabès",
  "Gafsa",
  "Jendouba",
  "Kairouan",
  "Kasserine",
  "Kébili",
  "Le Kef",
  "Mahdia",
  "La Manouba",
  "Médenine",
  "Monastir",
  "Nabeul",
  "Sfax",
  "Sidi Bouzid",
  "Siliana",
  "Sousse",
  "Tataouine",
  "Tozeur",
  "Tunis",
  "Zaghouan",
] as const;

/** Libellé arabe de chaque gouvernorat — AFFICHAGE UNIQUEMENT.
 * La valeur envoyée au serveur reste le nom français de
 * TUNISIA_GOVERNORATES : c'est lui qui est validé à la commande et stocké
 * en base. Traduire les valeurs (et pas seulement les libellés) ferait
 * échouer toute commande passée depuis la version arabe. */
export const GOVERNORATE_LABELS_AR: Record<string, string> = {
  Ariana: "أريانة",
  "Béja": "باجة",
  "Ben Arous": "بن عروس",
  Bizerte: "بنزرت",
  "Gabès": "قابس",
  Gafsa: "قفصة",
  Jendouba: "جندوبة",
  Kairouan: "القيروان",
  Kasserine: "القصرين",
  "Kébili": "قبلي",
  "Le Kef": "الكاف",
  Mahdia: "المهدية",
  "La Manouba": "منوبة",
  "Médenine": "مدنين",
  Monastir: "المنستير",
  Nabeul: "نابل",
  Sfax: "صفاقس",
  "Sidi Bouzid": "سيدي بوزيد",
  Siliana: "سليانة",
  Sousse: "سوسة",
  Tataouine: "تطاوين",
  Tozeur: "توزر",
  Tunis: "تونس",
  Zaghouan: "زغوان",
};

export function governorateLabel(value: string, lang: "fr" | "ar"): string {
  return lang === "ar" ? (GOVERNORATE_LABELS_AR[value] ?? value) : value;
}
