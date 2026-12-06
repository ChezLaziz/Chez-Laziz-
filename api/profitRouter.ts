import { z } from "zod";
import { randomUUID } from "node:crypto";
import { createRouter, publicQuery } from "./middleware";
import { assertAdmin } from "./queries/admin";
import { PRESET_RANGES, resolveCustom, resolvePreset } from "./queries/analytics";
import { getProfit, saveProfitSettings, updateAdSpend } from "./queries/profit";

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
  /** Bénéfice de la période + réglages + dépenses pub saisies. */
  get: publicQuery
    .input(z.object({ token: z.string(), period: periodInput }))
    .query(async ({ input }) => {
      await assertAdmin(input.token);
      const p = input.period;
      const periods = p.start && p.end ? resolveCustom(p.start, p.end) : resolvePreset(p.preset ?? "30d");
      return getProfit(periods.current);
    }),

  saveSettings: publicQuery
    .input(
      z.object({
        token: z.string(),
        settings: z.object({
          aedToTndMillimes: millimes,
          carrierFeeMillimes: z.object({ tpe: millimes, jetpack: millimes, autre: millimes }),
          returnFeeMillimes: millimes,
          packagingPerOrderMillimes: millimes,
          costRateHypothesis: z.number().min(0).max(1).nullable(),
        }),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAdmin(input.token);
      await saveProfitSettings(input.settings);
      return { ok: true };
    }),

  addAdSpend: publicQuery
    .input(
      z.object({
        token: z.string(),
        from: day,
        to: day,
        amountCents: z.number().int().min(0).max(1_000_000_000),
        currency: z.enum(["AED", "TND"]),
        note: z.string().max(80).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      await assertAdmin(input.token);
      if (input.from > input.to) throw new Error("La date de début est après la date de fin.");
      const entry = {
        id: randomUUID(),
        from: input.from,
        to: input.to,
        amountCents: input.amountCents,
        currency: input.currency,
        note: input.note,
      };
      await updateAdSpend((list) => [...list, entry]);
      return { ok: true };
    }),

  deleteAdSpend: publicQuery
    .input(z.object({ token: z.string(), id: z.string() }))
    .mutation(async ({ input }) => {
      await assertAdmin(input.token);
      await updateAdSpend((list) => list.filter((e) => e.id !== input.id));
      return { ok: true };
    }),
});
