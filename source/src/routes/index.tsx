import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ScanLine, ShieldCheck, TrendingDown, Wallet } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { Squiggle, Tiki } from "@/components/dealscan/design-b";
import { Button } from "@/components/ui/button";
import { ScanSheet } from "@/components/dealscan/scan-sheet";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/")({
  head: ({
    match: {
      context: { locale },
    },
  }) => ({
    meta: [
      { title: pageTitle(locale, "scanner.metaTitle") },
      { name: "description", content: translate(locale, "scanner.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "scanner.metaTitle") },
      { property: "og:description", content: translate(locale, "app.tagline") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ScannerPage,
});

function ScannerPage() {
  const [open, setOpen] = useState(false);
  const { t } = useLocale();
  const accent = t("scanner.headlineAccent");
  const word = t("design.heroWord");
  const i = accent.indexOf(word);
  return (
    <AppShell>
      <section className="flex min-h-[68vh] flex-col items-center justify-center text-center">
        {/* Cadre de visée à gros arrondis, Tiki qui encourage. */}
        <div className="relative mb-7 flex h-52 w-52 items-center justify-center rounded-[44px] bg-card shadow-[0_6px_0_var(--ds-step)]">
          <Tiki size={110} coin className="-mt-4" />
          {[
            "left-0 top-0 border-l-[6px] border-t-[6px] rounded-tl-[44px]",
            "right-0 top-0 border-r-[6px] border-t-[6px] rounded-tr-[44px]",
            "bottom-0 left-0 border-b-[6px] border-l-[6px] rounded-bl-[44px]",
            "bottom-0 right-0 border-b-[6px] border-r-[6px] rounded-br-[44px]",
          ].map((c) => (
            <span key={c} className={`absolute h-14 w-14 border-ds-violet ${c}`} />
          ))}
          <span className="absolute inset-x-8 bottom-9 h-1 rounded-full bg-ds-yellow" />
        </div>
        <h1 data-testid="slogan" className="max-w-xs text-[32px] leading-[1.1]">
          {t("scanner.headline")}{" "}
          {i >= 0 ? (
            <>
              {accent.slice(0, i)}
              <span className="relative inline-block text-primary">
                {word}
                <Squiggle />
              </span>
              {accent.slice(i + word.length)}
            </>
          ) : (
            <span className="text-primary">{accent}</span>
          )}
        </h1>
        <p data-testid="slogan-note" className="mt-4 max-w-xs text-muted-foreground">
          {t("scanner.lead")}
        </p>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          onClick={() => setOpen(true)}
          className="mt-8 text-lg"
        >
          <ScanLine className="h-6 w-6" aria-hidden="true" />
          {t("scanner.cta")}
        </Button>
        <ul className="mt-10 flex flex-wrap justify-center gap-2 text-xs">
          <li className="ds-chip ds-chip-muted">
            <TrendingDown className="h-4 w-4" aria-hidden="true" />
            {t("scanner.featureWatch")}
          </li>
          <li className="ds-chip ds-chip-watch">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
            {t("scanner.featurePolicies")}
          </li>
          <li className="ds-chip ds-chip-yellow">
            <Wallet className="h-4 w-4" aria-hidden="true" />
            {t("scanner.featureRefunds")}
          </li>
        </ul>
      </section>
      <ScanSheet open={open} onOpenChange={setOpen} />
    </AppShell>
  );
}
