/** Trésorerie de Chez Laziz : l'argent qu'il y a réellement en caisse.
 *
 * Le bénéfice dit si l'activité gagne de l'argent ; la trésorerie dit s'il
 * en reste pour payer demain. Les deux divergent tout le temps avec le
 * paiement à la livraison : on achète la matière et on paie la pub AVANT,
 * Jetpack reverse les encaissements APRÈS, le mardi et le jeudi.
 *
 * Tout est saisi à la main (solde de départ + mouvements), rien n'est
 * deviné. Montants en millimes, signés : + entrée, − sortie. */

export const TREASURY_KEY = "profit.treasury";

export const MOVEMENT_CATEGORIES = [
  "jetpack",
  "pub",
  "matiere",
  "salaires",
  "emballage",
  "proprietaire",
  "apport",
  "autre",
] as const;
export type MovementCategory = (typeof MOVEMENT_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<MovementCategory, string> = {
  jetpack: "Versement Jetpack",
  pub: "Publicité",
  matiere: "Matière première",
  salaires: "Salaires",
  emballage: "Emballage",
  proprietaire: "Retrait du propriétaire",
  apport: "Apport en capital",
  autre: "Autre",
};

export type Movement = {
  id: string;
  /** `YYYY-MM-DD` */
  date: string;
  amountMillimes: number;
  category: MovementCategory;
  note?: string;
};

export type Treasury = {
  openingMillimes: number | null;
  /** `YYYY-MM-DD` : date du solde de départ. */
  openingDate: string | null;
  movements: Movement[];
};

export const EMPTY_TREASURY: Treasury = { openingMillimes: null, openingDate: null, movements: [] };

export function parseTreasury(raw: string | null): Treasury {
  if (!raw) return EMPTY_TREASURY;
  try {
    const v = JSON.parse(raw);
    return {
      openingMillimes: typeof v.openingMillimes === "number" ? v.openingMillimes : null,
      openingDate: typeof v.openingDate === "string" ? v.openingDate : null,
      movements: Array.isArray(v.movements)
        ? v.movements.filter(
            (m: Movement) =>
              m &&
              typeof m.id === "string" &&
              typeof m.date === "string" &&
              typeof m.amountMillimes === "number" &&
              (MOVEMENT_CATEGORIES as readonly string[]).includes(m.category),
          )
        : [],
    };
  } catch {
    return EMPTY_TREASURY;
  }
}

/** Solde actuel = départ + mouvements datés à partir du départ. */
export function treasuryBalance(t: Treasury): number | null {
  if (t.openingMillimes === null) return null;
  return t.movements
    .filter((m) => t.openingDate === null || m.date >= t.openingDate)
    .reduce((s, m) => s + m.amountMillimes, t.openingMillimes);
}

/** Prochain versement Jetpack : mardi ou jeudi, aujourd'hui compris. */
export function nextPayoutDay(today: Date): string {
  const d = new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate(), 12));
  for (let i = 0; i < 7; i++) {
    const wd = d.getUTCDay();
    if (wd === 2 || wd === 4) return d.toISOString().slice(0, 10);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}
