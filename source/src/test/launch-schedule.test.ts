import { describe, expect, it } from "vitest";
import { collectionContinues, nextCollectionAt, nextScheduledRun } from "@/lib/online-price";

const runs = ["2026-12-18T09:00:00Z", "2026-12-19T09:00:00Z"];
describe("programmation bornée des relevés", () => {
  it("annonce le prochain passage réellement programmé", () => {
    expect(nextScheduledRun(runs, new Date("2026-12-17T03:00:00Z"))).toBe("2026-12-18T09:00:00Z");
    expect(nextScheduledRun(runs, new Date("2026-12-18T09:00:10Z"))).toBe("2026-12-19T09:00:00Z");
  });
  it("s'arrête après le dernier passage", () => {
    expect(nextScheduledRun(runs, new Date("2026-12-19T09:00:10Z"))).toBeNull();
    expect(nextScheduledRun(null, new Date("2026-12-17T03:00:00Z"))).toBeNull();
  });
});

describe("planificateur général", () => {
  const now = new Date("2026-12-17T16:30:00Z");
  it("ne promet aucune vérification sans programmation", () => {
    expect(nextCollectionAt({}, now)).toBeNull();
    expect(nextCollectionAt({ first_at: "2026-12-17T16:00:00Z" }, now)).toBeNull();
    expect(nextCollectionAt({ daily_utc: "9 h" }, now)).toBeNull();
  });
  it("annonce le réveil posé cinq minutes après une activation", () => {
    expect(nextCollectionAt({ first_at: "2026-12-17T16:36:00Z" }, now)).toBe("2026-12-17T16:36:00.000Z");
  });
  it("annonce le prochain passage quotidien, et le plus proche des deux", () => {
    expect(nextCollectionAt({ daily_utc: "14:00" }, now)).toBe("2026-12-18T14:00:00.000Z");
    expect(nextCollectionAt({ daily_utc: "17:00" }, now)).toBe("2026-12-17T17:00:00.000Z");
    expect(nextCollectionAt({ daily_utc: "14:00", first_at: "2026-12-17T16:36:00Z" }, now)).toBe("2026-12-17T16:36:00.000Z");
  });
  it("passe au produit suivant après un relevé abouti ou refusé, jamais après une facturation incertaine", () => {
    for (const s of ["price_recorded_no_new_opportunity", "opportunity_opened", "price_rejected"]) expect(collectionContinues(s)).toBe(true);
    for (const s of ["billing_uncertain", "nothing_due", "dispatch_refused", "disabled", "balance_unavailable", "quota_overrun", "run_failed"]) expect(collectionContinues(s)).toBe(false);
  });
});
