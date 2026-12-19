import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { findHardcodedText } from "@/lib/hardcoded-text";

const root = resolve(__dirname, "../..");
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === "api" ? [] : walk(p);
    return /\.tsx?$/.test(f) && !f.endsWith(".gen.ts") ? [p] : [];
  });
// UI only: src/routes/api holds server workers with no screen.
const files = [...walk(join(root, "src/routes")), ...walk(join(root, "src/components/dealscan")), ...walk(join(root, "src/hooks")), join(root, "src/components/ui/dialog.tsx")];

describe("No hard-coded UI text", () => {
  it("keeps every visible text of routes and components in src/locales", () => {
    const found = files.flatMap((f) => findHardcodedText(readFileSync(f, "utf8"), f).map((h) => `${relative(root, f)}:${h.line} ${h.text}`));
    expect(found).toEqual([]);
  });

  it("catches JSX text, visible attributes, page titles and texts inside expressions", () => {
    const src = `export const Route = { head: () => ({ meta: [{ title: "Mes tickets" }] }) };
      const A = () => <div><p>Bonjour</p><input placeholder="Rechercher" aria-label="Search stores" />{ok ? "Actualiser" : t("x")}</div>;`;
    expect(findHardcodedText(src).map((h) => h.text)).toEqual(["Mes tickets", "Bonjour", "Rechercher", "Search stores", "Actualiser"]);
  });

  it("ignores keys, classes, codes and technical values", () => {
    const src = `const A = () => <a className="grid grid-cols-[auto_minmax(0,1fr)] gap-4" href="/politiques" type="button">{t("nav.home")}{code("channel", "store")}</a>;
      const m = [{ property: "og:type", content: "website" }, { name: "robots", content: "noindex" }]; if (s === "confirmed_scope") {}`;
    expect(findHardcodedText(src)).toEqual([]);
  });
});
