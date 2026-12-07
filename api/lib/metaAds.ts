/** Synchronisation de la dépense Meta (Marketing API, lecture seule).
 *
 * Deux variables sur Railway : META_ACCESS_TOKEN (jeton d'un utilisateur
 * système, permission ads_read) et META_AD_ACCOUNT_ID (chiffres, avec ou
 * sans « act_ »). Sans elles, rien ne tourne et la saisie à la main reste. */

import { readSetting, writeSetting } from "../queries/settingsStore";
import { META_SPEND_KEY, META_SYNC_START, mergeHourly, parseMetaSpend, type InsightRow } from "@contracts/metaSpend";
import { daysBetween } from "@contracts/profit";

const API = "https://graph.facebook.com/v21.0";

export function metaConfigured(): boolean {
  return !!process.env.META_ACCESS_TOKEN && !!process.env.META_AD_ACCOUNT_ID;
}

function account(): string {
  const id = (process.env.META_AD_ACCOUNT_ID ?? "").replace(/^act_/, "");
  return `act_${id}`;
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url);
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || body.error) throw new Error(body.error?.message ?? `Meta ${res.status}`);
  return body;
}

const day = (t: Date) => t.toISOString().slice(0, 10);

/** Synchronise les `days` derniers jours (heure du compte). Ne lève pas :
 * l'erreur est rangée et affichée dans la page. */
export async function syncMetaSpend(daysBack = 4): Promise<{ ok: boolean; error?: string }> {
  if (!metaConfigured()) return { ok: false, error: "non configuré" };
  const token = encodeURIComponent(process.env.META_ACCESS_TOKEN!);
  const stored = parseMetaSpend(await readSetting(META_SPEND_KEY));
  // Ancienne version (pubs par nom) : on repart de zéro, par identifiant.
  const store = stored.version === 2 ? stored : { ...stored, days: {}, names: {} };
  try {
    const acc = await get<{ timezone_name: string; currency: string }>(
      `${API}/${account()}?fields=timezone_name,currency&access_token=${token}`,
    );
    // Premier passage : tout l'historique depuis le lancement.
    const first = Object.keys(store.days).length === 0;
    const until = new Date();
    const since = new Date(first ? `${META_SYNC_START}T00:00:00Z` : until.getTime() - daysBack * 86400_000);
    const rows: InsightRow[] = [];
    // Par tranches de 30 jours : l'API refuse les fenêtres horaires trop longues.
    for (let start = since; start <= until; start = new Date(start.getTime() + 30 * 86400_000)) {
      const end = new Date(Math.min(start.getTime() + 29 * 86400_000, until.getTime()));
      const params = new URLSearchParams({
        level: "ad",
        fields: "ad_id,ad_name,spend",
        time_increment: "1",
        breakdowns: "hourly_stats_aggregated_by_advertiser_time_zone",
        time_range: JSON.stringify({ since: day(start), until: day(end) }),
        limit: "500",
        access_token: process.env.META_ACCESS_TOKEN!,
      });
      let url: string | undefined = `${API}/${account()}/insights?${params}`;
      while (url) {
        const page: { data: InsightRow[]; paging?: { next?: string } } = await get(url);
        rows.push(...page.data);
        url = page.paging?.next;
      }
    }
    const synced = daysBetween(day(since), day(until));
    const next = mergeHourly({ ...store, currency: acc.currency }, rows, acc.timezone_name, synced);
    await writeSetting(META_SPEND_KEY, JSON.stringify({ ...next, version: 2, syncedAt: new Date().toISOString(), error: null }));
    return { ok: true };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error("[meta] synchro impossible :", error);
    await writeSetting(META_SPEND_KEY, JSON.stringify({ ...store, error }));
    return { ok: false, error };
  }
}

/** Toutes les heures, sans rien attendre au démarrage du site. */
export function startMetaSpendScheduler(): void {
  if (!metaConfigured()) return;
  setTimeout(() => void syncMetaSpend(), 60_000).unref();
  setInterval(() => void syncMetaSpend(), 60 * 60_000).unref();
  console.log("[meta] synchro horaire de la dépense publicitaire activée");
}
