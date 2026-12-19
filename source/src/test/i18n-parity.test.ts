import { describe, expect, it } from "vitest";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import { missingKeys } from "@/lib/i18n";

describe("FR/EN text files", () => {
  it("has every French key in English", () => {
    expect(missingKeys(fr, en), "keys missing in src/locales/en.ts").toEqual([]);
  });
  it("has every English key in French", () => {
    expect(missingKeys(en, fr), "keys missing in src/locales/fr.ts").toEqual([]);
  });
  it("reports a key that exists in one language only", () => {
    expect(missingKeys({ a: "A", b: "B" }, { a: "A" })).toEqual(["b"]);
    expect(missingKeys({ a: "A" }, { a: "A", b: "B" })).toEqual([]);
  });
});
