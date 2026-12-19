import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ScanLine, ShieldCheck, TrendingDown, Wallet } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { LogoMark } from "@/components/dealscan/logo";
import { ScanSheet } from "@/components/dealscan/scan-sheet";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/")({
  head: ({ match: { context: { locale } } }) => ({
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
  return (
    <AppShell>
      <section className="flex min-h-[68vh] flex-col items-center justify-center text-center">
        <div className="relative mb-8">
          <div className="absolute inset-0 -z-10 scale-150 rounded-full bg-gradient-primary opacity-20 blur-3xl" />
          <LogoMark className="h-24 w-24 drop-shadow-xl" />
        </div>
        <h1 data-testid="slogan" className="max-w-xs text-3xl font-extrabold leading-tight tracking-tight">
          {t("scanner.headline")} <span className="text-primary">{t("scanner.headlineAccent")}</span>
        </h1>
        <p data-testid="slogan-note" className="mt-3 max-w-xs text-muted-foreground">
          {t("scanner.lead")}
        </p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-10 inline-flex items-center gap-3 rounded-full bg-gradient-primary px-9 py-4 text-lg font-bold text-primary-foreground shadow-elegant transition-transform hover:scale-[1.03] active:scale-[0.98]"
        >
          <ScanLine className="h-6 w-6" />
          {t("scanner.cta")}
        </button>
        <ul className="mt-12 grid w-full grid-cols-3 gap-3 text-xs text-muted-foreground">
          <li className="flex flex-col items-center gap-1.5"><TrendingDown className="h-5 w-5 text-primary" />{t("scanner.featureWatch")}</li>
          <li className="flex flex-col items-center gap-1.5"><ShieldCheck className="h-5 w-5 text-primary" />{t("scanner.featurePolicies")}</li>
          <li className="flex flex-col items-center gap-1.5"><Wallet className="h-5 w-5 text-primary" />{t("scanner.featureRefunds")}</li>
        </ul>
      </section>
      <ScanSheet open={open} onOpenChange={setOpen} />
    </AppShell>
  );
}
