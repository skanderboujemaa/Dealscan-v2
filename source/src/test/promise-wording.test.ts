// Décision D (19 déc. 2026) : « on repère une baisse possible, vous confirmez en magasin ».
// Aucun texte ne promet de récupérer de l'argent. Seul le slogan attend le choix du propriétaire.
import { describe, expect, it } from "vitest";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const PENDING_SLOGAN = new Set(["app.tagline", "scanner.headlineAccent"]);
const FORBIDDEN = [
  /récupér(er|able|é) la différence/i,
  /encore récupérable/i,
  /à récupérer/i,
  /get (the )?(money|difference|price differences?) back/i,
  /still recoverable/i,
  /money back/i,
];

describe("decision D: no promise to get money back", () => {
  for (const [lang, dict] of [
    ["fr", fr],
    ["en", en],
  ] as const) {
    it(`${lang}: no text promises to recover money`, () => {
      const bad = Object.entries(dict).filter(
        ([k, v]) => !PENDING_SLOGAN.has(k) && FORBIDDEN.some((re) => re.test(v)),
      );
      expect(bad).toEqual([]);
    });
  }
  it("the estimated potential always says « to confirm in store »", () => {
    expect(fr["home.potentialTotal"]).toContain("à confirmer en magasin");
    expect(fr["wallet.potentialLeft"]).toContain("à confirmer en magasin");
    expect(en["home.potentialTotal"]).toContain("to confirm in store");
    expect(en["wallet.potentialLeft"]).toContain("to confirm in store");
  });
});
