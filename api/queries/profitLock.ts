/** Verrou de la page Bénéfice : un code Google Authenticator.
 *
 * POURQUOI un second verrou alors que l'admin a déjà un mot de passe :
 * plusieurs personnes ont un compte admin (la confirmation des commandes,
 * par exemple), et le bénéfice ne regarde que celui qui tient le téléphone.
 * Le QR code se scanne UNE fois ; ensuite l'appli donne un code à six
 * chiffres qui change toutes les 30 secondes.
 *
 * Téléphone perdu : supprimer la ligne `profit.lock` de la table settings
 * (Neon, éditeur SQL) remet la page à zéro — les chiffres saisis restent. */

import { createHmac, timingSafeEqual } from "node:crypto";
import { TRPCError } from "@trpc/server";
import { readSetting, writeSetting } from "./settingsStore";
import { newTotpSecret, otpauthUrl, verifyTotp } from "../lib/totp";

const LOCK_KEY = "profit.lock";
const PENDING_KEY = "profit.lockPending";
/** Une ouverture dure 12 h : une journée de travail sans redemander. */
const UNLOCK_MS = 12 * 60 * 60 * 1000;
const SETUP_MS = 15 * 60 * 1000;

type Lock = { secret: string; by: string; at: number };

function parse(raw: string | null): Lock | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v.secret === "string" && v.secret.length >= 16 ? v : null;
  } catch {
    return null;
  }
}

/** Essais ratés par compte, en mémoire : cinq par quart d'heure. Un code à
 * six chiffres ne se devine pas en cinq essais. */
const failures = new Map<string, { n: number; since: number }>();
function guard(email: string) {
  const f = failures.get(email);
  if (f && Date.now() - f.since < SETUP_MS && f.n >= 5) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Trop d'essais, réessayez dans 15 minutes." });
  }
}
function fail(email: string): never {
  const f = failures.get(email);
  if (!f || Date.now() - f.since >= SETUP_MS) failures.set(email, { n: 1, since: Date.now() });
  else f.n++;
  throw new TRPCError({ code: "BAD_REQUEST", message: "Code incorrect." });
}

function signUnlock(lock: Lock, email: string, exp: number): string {
  return createHmac("sha256", `profit-unlock:${lock.secret}`).update(`${exp}:${email}`).digest("base64url");
}

function makeUnlock(lock: Lock, email: string): string {
  const exp = Date.now() + UNLOCK_MS;
  return `${exp}.${signUnlock(lock, email, exp)}`;
}

export async function lockStatus(): Promise<{ enrolled: boolean }> {
  return { enrolled: parse(await readSetting(LOCK_KEY)) !== null };
}

/** Premier réglage : un secret en attente, montré en QR code. Il ne devient
 * le verrou qu'une fois un code juste tapé — un QR scanné à moitié ne
 * ferme jamais la page à tout le monde. */
export async function startSetup(email: string) {
  if (parse(await readSetting(LOCK_KEY))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Le verrou est déjà en place." });
  }
  const secret = newTotpSecret();
  await writeSetting(PENDING_KEY, JSON.stringify({ secret, by: email, at: Date.now() }));
  return { secret, url: otpauthUrl(secret, "Bénéfice", "Chez Laziz") };
}

export async function confirmSetup(email: string, code: string): Promise<string> {
  guard(email);
  if (parse(await readSetting(LOCK_KEY))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Le verrou est déjà en place." });
  }
  const pending = parse(await readSetting(PENDING_KEY));
  if (!pending || pending.by !== email || Date.now() - pending.at > SETUP_MS) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "QR code expiré, recommencez." });
  }
  if (!verifyTotp(pending.secret, code)) fail(email);
  const lock: Lock = { secret: pending.secret, by: email, at: Date.now() };
  await writeSetting(LOCK_KEY, JSON.stringify(lock));
  await writeSetting(PENDING_KEY, "{}");
  return makeUnlock(lock, email);
}

export async function unlock(email: string, code: string): Promise<string> {
  guard(email);
  const lock = parse(await readSetting(LOCK_KEY));
  if (!lock) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Verrou non configuré." });
  if (!verifyTotp(lock.secret, code)) fail(email);
  failures.delete(email);
  return makeUnlock(lock, email);
}

/** Lève tant que la page n'est pas ouverte avec un code valide. Sans verrou
 * configuré, la page reste FERMÉE : elle ne montre que le réglage. */
export async function assertProfitUnlocked(email: string, unlockToken: string | undefined): Promise<void> {
  const lock = parse(await readSetting(LOCK_KEY));
  if (!lock || !unlockToken) throw new TRPCError({ code: "FORBIDDEN", message: "Page verrouillée." });
  const [expRaw, sig] = unlockToken.split(".");
  const exp = Number(expRaw);
  if (!sig || !Number.isFinite(exp) || exp < Date.now()) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Page verrouillée." });
  }
  const expected = Buffer.from(signUnlock(lock, email, exp));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Page verrouillée." });
  }
}
