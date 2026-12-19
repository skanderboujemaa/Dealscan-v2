// Décision D (19 déc. 2026) : « on repère une baisse possible, vous confirmez en magasin ».
// Aucun texte ne promet de récupérer de l'argent, SAUF le slogan retenu par le propriétaire (liste d'exceptions),
// qui doit toujours être suivi, juste en dessous, de la phrase « baisse possible, à confirmer en magasin ».
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

/** Exceptions explicites : slogan choisi par le propriétaire (19 déc. 2026). Texte exact, rien d'autre. */
const APPROVED_SLOGAN: Record<string, { fr: string; en: string }> = {
  "app.tagline": {
    fr: "Un ticket scanné, des dollars à la clé !",
    en: "Scan a receipt, get money back!",
  },
  "scanner.headlineAccent": { fr: "des dollars à la clé !", en: "get money back!" },
};
const FORBIDDEN = [
  /récupér(er|able|é) la différence/i,
  /encore récupérable/i,
  /à récupérer/i,
  /dollars à la clé/i,
  /get (the )?(money|difference|price differences?) back/i,
  /still recoverable/i,
  /money back/i,
];

describe("decision D: no promise to get money back", () => {
  for (const [lang, dict] of [
    ["fr", fr],
    ["en", en],
  ] as const) {
    it(`${lang}: no text promises to recover money, except the approved slogan`, () => {
      const bad = Object.entries(dict).filter(
        ([k, v]) => !(k in APPROVED_SLOGAN) && FORBIDDEN.some((re) => re.test(v)),
      );
      expect(bad).toEqual([]);
    });
    it(`${lang}: the approved slogan is exactly the owner's wording`, () => {
      for (const [k, v] of Object.entries(APPROVED_SLOGAN))
        expect(dict[k as keyof typeof dict], k).toBe(v[lang]);
    });
  }
  it("the estimated potential always says « to confirm in store »", () => {
    expect(fr["home.potentialTotal"]).toContain("à confirmer en magasin");
    expect(fr["wallet.potentialLeft"]).toContain("à confirmer en magasin");
    expect(en["home.potentialTotal"]).toContain("to confirm in store");
    expect(en["wallet.potentialLeft"]).toContain("to confirm in store");
  });
});

describe("the slogan is always followed by « possible drop, to confirm in store »", () => {
  it("texts shown under the slogan carry the explanation", () => {
    for (const k of ["app.sloganNote", "scanner.lead"] as const) {
      expect(fr[k], k).toContain("baisse possible, à confirmer en magasin");
      expect(en[k], k).toContain("possible drop");
      expect(en[k], k).toContain("to confirm in store");
    }
  });
  // L'élément suivant immédiatement le slogan est l'explication (connexion et scanner).
  const nextAfterSlogan = (file: string) => {
    const src = readFileSync(file, "utf8");
    const m =
      /data-testid="slogan"[\s\S]*?<\/(?:p|h1)>\s*<p data-testid="slogan-note"[^>]*>\s*\{t\("([\w.]+)"\)\}/.exec(
        src,
      );
    return m?.[1] ?? null;
  };
  it("sign-in screen", () => expect(nextAfterSlogan("src/routes/auth.tsx")).toBe("app.sloganNote"));
  it("scanner", () => expect(nextAfterSlogan("src/routes/index.tsx")).toBe("scanner.lead"));
  it("public presentation draft", () => {
    const page = readFileSync("docs/drafts/PAGE_PRESENTATION.md", "utf8");
    expect(page).toMatch(
      /### DealScan — Un ticket scanné, des dollars à la clé !\n\n\*\*On repère une baisse possible, à confirmer en magasin\.\*\*/,
    );
    expect(page).toMatch(
      /### DealScan — Scan a receipt, get money back!\n\n\*\*We spot a possible drop, to confirm in store\.\*\*/,
    );
    expect(page).toMatch(/juriste[\s\S]*slogan/i);
  });
});
