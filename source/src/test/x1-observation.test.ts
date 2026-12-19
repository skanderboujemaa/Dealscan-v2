import { describe, expect, it } from "vitest";
import { usableOpportunityPrice, newestOpportunityEvidence } from "@/lib/x1-observation";
const now = new Date("2026-12-17T15:00:00Z");
const base = { price: 20, localized: true, site: "walmart.ca", failedAt: null, observedAt: "2026-12-17T14:00:00Z" };
describe("X1 — evidence guards", () => {
  it("accepts only a fresh same-merchant observation", () => expect(usableOpportunityPrice(base, "walmart.ca", now)).toBe(true));
  it.each([null, {...base,price:0}, {...base,price:NaN}, {...base,localized:false}, {...base,site:"other.ca"}, {...base,failedAt:"2026-12-17T14:30:00Z"}, {...base,observedAt:"2026-12-16T14:59:00Z"}, {...base,observedAt:"2026-12-17T15:00:01Z"}, {...base,observedAt:"bad"}])("rejects invalid evidence %j", (p) => expect(usableOpportunityPrice(p, "walmart.ca", now)).toBe(false));
  it("preserves a later closure timestamp", () => expect(newestOpportunityEvidence({observed_at: "2026-12-16T09:00:00Z", closed_observed_at: "2026-12-17T09:00:00Z"})).toBe("2026-12-17T09:00:00Z"));
  it("handles missing evidence", () => expect(newestOpportunityEvidence({observed_at:"bad"})).toBeNull());
});
