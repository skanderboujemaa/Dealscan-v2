import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Camera, ChevronRight, Mail, Upload } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { DMark } from "@/components/dealscan/brand-d";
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

// Phase 10 (maquette « Scanner ») : titre, le D avec son trait de lumière, une phrase, deux boutons et la ligne
// « Importer par courriel » désactivée (à venir : aucun comportement, aucun appel).
function ScannerPage() {
  const [start, setStart] = useState<"camera" | "upload" | null>(null);
  const { t } = useLocale();
  return (
    <AppShell title={t("scanner.title")} accent={t("scanner.titleAccent")}>
      <section className="flex flex-col items-center text-center">
        <DMark size={124} className="mt-3" />
        <p
          data-testid="slogan"
          className="mt-4 max-w-[20rem] text-[18px] leading-snug text-foreground"
        >
          {t("scanner.intro")}
        </p>
        <p data-testid="slogan-note" className="mt-1 text-[10.5px] text-muted-foreground">
          {t("scanner.lead")}
        </p>
        <div className="mt-6 w-full space-y-3.5">
          <button
            type="button"
            data-testid="scanner-photo"
            onClick={() => setStart("camera")}
            className="grid h-[60px] w-full grid-cols-[2.5rem_1fr_2.5rem] items-center rounded-[14px] bg-ds-button px-3 text-[18px] font-bold text-white shadow-[0_6px_16px_rgba(96,16,236,0.28)] transition hover:brightness-110"
          >
            <Camera className="h-6 w-6 justify-self-center" strokeWidth={1.9} aria-hidden="true" />
            <span>{t("scanner.takePhoto")}</span>
            <ChevronRight
              className="h-5 w-5 justify-self-center"
              strokeWidth={2.6}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            data-testid="scanner-upload"
            onClick={() => setStart("upload")}
            className="ds-card grid h-[60px] w-full grid-cols-[2.5rem_1fr_2.5rem] items-center px-3 text-[18px] font-bold text-foreground transition hover:bg-accent"
          >
            <Upload className="h-6 w-6 justify-self-center" strokeWidth={1.9} aria-hidden="true" />
            <span>{t("scanner.importFile")}</span>
            <ChevronRight
              className="h-5 w-5 justify-self-center"
              strokeWidth={2.6}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            disabled
            data-testid="scanner-email"
            className="grid h-[60px] w-full cursor-not-allowed grid-cols-[2.5rem_1fr_auto] items-center gap-1 rounded-[14px] border border-border bg-ds-teal-soft/60 px-3 text-[17px] text-muted-foreground"
          >
            <Mail className="h-6 w-6 justify-self-center" strokeWidth={1.7} aria-hidden="true" />
            <span className="text-left">{t("scanner.importEmail")}</span>
            <span className="rounded-full bg-ds-yellow-soft px-2.5 py-1 text-[13px] font-semibold text-ds-ink-2">
              {t("scanner.soon")}
            </span>
          </button>
        </div>
      </section>
      <ScanSheet
        open={start !== null}
        onOpenChange={(o) => {
          if (!o) setStart(null);
        }}
        startWith={start ?? undefined}
      />
    </AppShell>
  );
}
