/** Dépense Meta par jour (heure de TUNIS) et par publicité.
 *
 * Le compte publicitaire compte ses journées dans SON fuseau (Pacifique) :
 * une « journée Meta » commence 8 à 9 h après la journée tunisienne. On
 * demande donc la dépense heure par heure et on range chaque heure dans le
 * jour de Tunis où elle tombe vraiment. */

export const META_SPEND_KEY = "profit.metaSpend";

/** Premier jour que la synchronisation Meta couvre (lancement des pubs) :
 * un jour couvert sans ligne Meta vaut 0, pas « inconnu ». */
export const META_SYNC_START = "2026-08-01";

export type MetaSpendStore = {
  syncedAt: string | null;
  currency: string | null;
  /** jour de Tunis `YYYY-MM-DD` → nom de la pub → montant en CENTIÈMES de
   * la devise du compte. */
  days: Record<string, Record<string, number>>;
  /** identifiant de pub → nom, pour l'affichage. */
  names?: Record<string, string>;
  /** 2 = pubs rangées par identifiant (le lien des commandes porte
   * l'identifiant). Une ancienne version est resynchronisée en entier. */
  version?: number;
  error?: string | null;
};

export const EMPTY_META_SPEND: MetaSpendStore = { syncedAt: null, currency: null, days: {} };

export function parseMetaSpend(raw: string | null): MetaSpendStore {
  if (!raw) return EMPTY_META_SPEND;
  try {
    const v = JSON.parse(raw);
    return {
      syncedAt: typeof v.syncedAt === "string" ? v.syncedAt : null,
      currency: typeof v.currency === "string" ? v.currency : null,
      days: v.days && typeof v.days === "object" ? v.days : {},
      names: v.names && typeof v.names === "object" ? v.names : {},
      version: typeof v.version === "number" ? v.version : 1,
      error: typeof v.error === "string" ? v.error : null,
    };
  } catch {
    return EMPTY_META_SPEND;
  }
}

/** Décalage (ms) d'un fuseau IANA à un instant donné. */
function tzOffsetMs(tz: string, at: Date): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .filter((p) => p.type !== "literal")
      .map((p) => [p.type, Number(p.value)]),
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - at.getTime();
}

/** L'heure `hour` du jour `day` dans le fuseau `tz` → jour de Tunis (UTC+1). */
export function tunisDayOf(tz: string, day: string, hour: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, 30);
  const utc = guess - tzOffsetMs(tz, new Date(guess));
  return new Date(utc + 3600_000).toISOString().slice(0, 10);
}

/** Une ligne de l'API Insights (niveau pub, jour, tranche horaire). */
export type InsightRow = { ad_id?: string; ad_name?: string; spend?: string; date_start?: string; hourly_stats_aggregated_by_advertiser_time_zone?: string };

/** Range des lignes horaires dans les jours de Tunis. Remplace les jours
 * touchés par la synchro (jamais d'addition sur un jour déjà compté). */
export function mergeHourly(store: MetaSpendStore, rows: InsightRow[], tz: string, syncedDays: string[]): MetaSpendStore {
  const fresh: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    if (!r.date_start || !r.spend) continue;
    const hour = Number((r.hourly_stats_aggregated_by_advertiser_time_zone ?? "00").slice(0, 2));
    const day = tunisDayOf(tz, r.date_start, hour);
    const name = r.ad_id || r.ad_name || "Sans nom";
    const cents = Math.round(Number(r.spend) * 100);
    if (!Number.isFinite(cents) || cents === 0) continue;
    fresh[day] ??= {};
    fresh[day][name] = (fresh[day][name] ?? 0) + cents;
  }
  // Les jours de Tunis que la fenêtre synchronisée couvre ENTIÈREMENT sont
  // remplacés ; un jour au bord (à moitié dans la fenêtre) est complété.
  const days = { ...store.days };
  const covered = new Set(syncedDays.slice(1, -1));
  for (const d of covered) delete days[d];
  for (const [d, ads] of Object.entries(fresh)) {
    if (covered.has(d)) days[d] = ads;
    else days[d] = { ...(days[d] ?? {}), ...ads };
  }
  const names = { ...(store.names ?? {}) };
  for (const r of rows) if (r.ad_id && r.ad_name) names[r.ad_id] = r.ad_name;
  return { ...store, days, names };
}
