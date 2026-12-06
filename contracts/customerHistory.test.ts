import { describe, expect, it } from "vitest";
import { buildHistories } from "./customerHistory";

const o = (id: number, phone: string, status: string, shipped = false) => ({
  id, phone, status, carrier: shipped ? "jetpack" : null, trackingNumber: null, createdAt: "2026-12-01",
});

describe("buildHistories", () => {
  it("même client reconnu malgré le format du numéro", () => {
    const h = buildHistories([o(1, "+216 20 123 456", "terminee"), o(2, "20123456", "nouvelle")], []);
    expect(h.get(2)).toMatchObject({ delivered: 1, level: "green" });
    expect(h.get(1)).toMatchObject({ inProgress: 1, level: "new" });
  });
  it("rouge si retour ou annulation avant", () => {
    const h = buildHistories([o(1, "20123456", "annulee", true), o(2, "20123456", "annulee"), o(3, "20123456", "nouvelle")], []);
    expect(h.get(3)).toMatchObject({ returned: 1, cancelled: 1, level: "red" });
  });
  it("retour signalé à la main sur une commande « terminée »", () => {
    const h = buildHistories([o(1, "20123456", "terminee"), o(2, "20123456", "nouvelle")], [1]);
    expect(h.get(2)).toMatchObject({ returned: 1, delivered: 0, level: "red" });
  });
});
