import { describe, expect, it } from "vitest";
import { nextPayoutDay, parseTreasury, treasuryBalance } from "./treasury";

describe("treasury", () => {
  it("solde = départ + mouvements depuis le départ", () => {
    const t = parseTreasury(
      JSON.stringify({
        openingMillimes: 1_000_000,
        openingDate: "2026-12-01",
        movements: [
          { id: "a", date: "2026-12-02", amountMillimes: 500_000, category: "jetpack" },
          { id: "b", date: "2026-12-03", amountMillimes: -200_000, category: "pub" },
          { id: "c", date: "2026-11-30", amountMillimes: -999_000, category: "autre" },
        ],
      }),
    );
    expect(treasuryBalance(t)).toBe(1_300_000);
  });
  it("sans solde de départ, inconnu", () => {
    expect(treasuryBalance(parseTreasury(null))).toBeNull();
  });
  it("prochain mardi ou jeudi", () => {
    expect(nextPayoutDay(new Date(2026, 11, 6))).toBe("2026-12-08"); // dimanche → mardi
    expect(nextPayoutDay(new Date(2026, 11, 9))).toBe("2026-12-10"); // mercredi → jeudi
    expect(nextPayoutDay(new Date(2026, 11, 10))).toBe("2026-12-10");
  });
});
