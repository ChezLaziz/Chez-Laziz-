import { describe, expect, it } from "vitest";
import { EMPTY_META_SPEND, mergeHourly, tunisDayOf } from "./metaSpend";

describe("metaSpend", () => {
  it("une heure du soir en Californie tombe le lendemain à Tunis", () => {
    // 20 h à Los Angeles le 5 déc. (UTC−8) = 4 h UTC le 6 = 5 h à Tunis le 6.
    expect(tunisDayOf("America/Los_Angeles", "2026-12-05", 20)).toBe("2026-12-06");
    expect(tunisDayOf("America/Los_Angeles", "2026-12-05", 10)).toBe("2026-12-05");
    expect(tunisDayOf("Africa/Tunis", "2026-12-05", 23)).toBe("2026-12-05");
  });
  it("range les heures par jour de Tunis et par pub", () => {
    const s = mergeHourly(
      EMPTY_META_SPEND,
      [
        { ad_name: "A", spend: "10.50", date_start: "2026-12-05", hourly_stats_aggregated_by_advertiser_time_zone: "10:00:00 - 10:59:59" },
        { ad_name: "A", spend: "4.00", date_start: "2026-12-05", hourly_stats_aggregated_by_advertiser_time_zone: "20:00:00 - 20:59:59" },
      ],
      "America/Los_Angeles",
      ["2026-12-04", "2026-12-05", "2026-12-06"],
    );
    expect(s.days["2026-12-05"].A).toBe(1050);
    expect(s.days["2026-12-06"].A).toBe(400);
  });
});
