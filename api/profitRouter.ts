import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createRouter, publicQuery } from "./middleware";
import { assertAdmin } from "./queries/admin";
import { PRESET_RANGES, resolveCustom, resolvePreset } from "./queries/analytics";
import { getProfit, saveProfitSettings, updateAdSpend } from "./queries/profit";
import { assertProfitUnlocked, confirmSetup, lockStatus, startSetup, unlock } from "./queries/profitLock";
import { askMaher, treasurySummary, updateTreasury } from "./queries/maher";
import { MOVEMENT_CATEGORIES } from "@contracts/treasury";
import { syncMetaSpend } from "./lib/metaAds";

/** Toute lecture ou écriture du bénéfice passe deux contrôles : la session
 * admin, puis le code de l'appli d'authentification (voir profitLock.ts). */
async function assertAccess(token: string, unlockToken: string | undefined): Promise<void> {
  const email = await assertAdmin(token);
  await assertProfitUnlocked(email, unlockToken);
}

const code = z.string().max(10);

const periodInput = z
  .object({
    preset: z.enum(PRESET_RANGES).optional(),
    start: z.coerce.date().optional(),
    end: z.coerce.date().optional(),
  })
  .default({ preset: "30d" });

const millimes = z.number().int().min(0).max(100_000_000).nullable();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const profitRouter = createRouter({
  /** Le verrou est-il configuré ? Ne dit rien d'autre. */
  lockStatus: publicQuery.input(z.object({ token: z.string() })).query(async ({ input }) => {
    await assertAdmin(input.token);
    return lockStatus();
  }),

  startSetup: publicQuery.input(z.object({ token: z.string() })).mutation(async ({ input }) => {
    const email = await assertAdmin(input.token);
    return startSetup(email);
  }),

  confirmSetup: publicQuery
    .input(z.object({ token: z.string(), code }))
    .mutation(async ({ input }) => {
      const email = await assertAdmin(input.token);
      return { unlock: await confirmSetup(email, input.code) };
    }),

  unlock: publicQuery
    .input(z.object({ token: z.string(), code }))
    .mutation(async ({ input }) => {
      const email = await assertAdmin(input.token);
      return { unlock: await unlock(email, input.code) };
    }),

  /** Bénéfice de la période + réglages + dépenses pub saisies. */
  get: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional(), period: periodInput }))
    .query(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      const p = input.period;
      const periods = p.start && p.end ? resolveCustom(p.start, p.end) : resolvePreset(p.preset ?? "30d");
      return getProfit(periods.current);
    }),

  saveSettings: publicQuery
    .input(
      z.object({
        token: z.string(),
        unlock: z.string().optional(),
        settings: z.object({
          aedToTndMillimes: millimes,
          carrierFeeMillimes: z.object({ tpe: millimes, jetpack: millimes, autre: millimes }),
          returnFeeMillimes: millimes,
          packaging: z.object({ box1kg: millimes, box500g: millimes, sticker: millimes, bag: millimes, outerBag: millimes, label: millimes, card: millimes }),
          productCosts: z.record(z.string().regex(/^(\d+|name:.{1,120})$/), z.number().int().min(0).max(100_000_000)),
          excludedProductIds: z.array(z.number().int()).max(500).nullable(),
          dailyCharges: z.object({ chef: millimes, confirmation: millimes, other: millimes }),
          costRateHypothesis: z.number().min(0).max(1).nullable(),
        }),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      await saveProfitSettings(input.settings);
      return { ok: true };
    }),

  addAdSpend: publicQuery
    .input(
      z.object({
        token: z.string(),
        unlock: z.string().optional(),
        from: day,
        to: day,
        amountCents: z.number().int().min(0).max(1_000_000_000),
        currency: z.enum(["AED", "TND"]),
        note: z.string().max(80).optional(),
        adLabel: z.string().max(120).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      if (input.from > input.to) throw new Error("La date de début est après la date de fin.");
      const entry = {
        id: randomUUID(),
        from: input.from,
        to: input.to,
        amountCents: input.amountCents,
        currency: input.currency,
        note: input.note,
        adLabel: input.adLabel || undefined,
      };
      await updateAdSpend((list) => [...list, entry]);
      return { ok: true };
    }),

  deleteAdSpend: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional(), id: z.string() }))
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      await updateAdSpend((list) => list.filter((e) => e.id !== input.id));
      return { ok: true };
    }),

  /** Trésorerie : solde, mouvements, ce que Jetpack doit encore reverser. */
  treasury: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional() }))
    .query(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      return treasurySummary();
    }),

  setOpening: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional(), amountMillimes: z.number().int().min(-1e9).max(1e9), date: day }))
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      await updateTreasury((t) => ({ ...t, openingMillimes: input.amountMillimes, openingDate: input.date }));
      return { ok: true };
    }),

  addMovement: publicQuery
    .input(
      z.object({
        token: z.string(),
        unlock: z.string().optional(),
        date: day,
        amountMillimes: z.number().int().min(-1e9).max(1e9),
        category: z.enum(MOVEMENT_CATEGORIES),
        note: z.string().max(80).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      const m = { id: randomUUID(), date: input.date, amountMillimes: input.amountMillimes, category: input.category, note: input.note };
      await updateTreasury((t) => ({ ...t, movements: [...t.movements, m] }));
      return { ok: true };
    }),

  deleteMovement: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional(), id: z.string() }))
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      await updateTreasury((t) => ({ ...t, movements: t.movements.filter((m) => m.id !== input.id) }));
      return { ok: true };
    }),

  /** Maher : une question, la conversation récente, la période affichée. */
  maher: publicQuery
    .input(
      z.object({
        token: z.string(),
        unlock: z.string().optional(),
        period: periodInput,
        messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(4000) })).min(1).max(30),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      const p = input.period;
      const periods = p.start && p.end ? resolveCustom(p.start, p.end) : resolvePreset(p.preset ?? "30d");
      return { reply: await askMaher(periods.current, input.messages) };
    }),

  /** Relance la synchro Meta tout de suite (sinon : toutes les heures). */
  metaSync: publicQuery
    .input(z.object({ token: z.string(), unlock: z.string().optional() }))
    .mutation(async ({ input }) => {
      await assertAccess(input.token, input.unlock);
      return syncMetaSpend(7);
    }),
});
