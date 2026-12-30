import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate, type MessageKey } from "@/lib/i18n";
import { getPrivacyOfficer } from "@/lib/v1/privacy.functions";

export const Route = createFileRoute("/confidentialite")({
  loader: () => getPrivacyOfficer(),
  head: ({
    match: {
      context: { locale },
    },
  }) => ({
    meta: [
      { title: pageTitle(locale, "privacy.metaTitle") },
      { name: "description", content: translate(locale, "privacy.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "privacy.metaTitle") },
      { property: "og:description", content: translate(locale, "privacy.metaDescription") },
      { property: "og:type", content: "website" },
    ],
  }),
  component: PrivacyPage,
});

const SECTIONS: readonly (readonly [MessageKey, MessageKey])[] = [
  ["privacy.collectTitle", "privacy.collectText"],
  ["privacy.useTitle", "privacy.useText"],
  ["privacy.ocrTitle", "privacy.ocrText"],
  ["privacy.manualReviewTitle", "privacy.manualReviewText"],
  ["privacy.keepTitle", "privacy.keepText"],
  ["privacy.rightsTitle", "privacy.rightsText"],
  ["privacy.securityTitle", "privacy.securityText"],
];

function PrivacyPage() {
  const officer = Route.useLoaderData();
  const { t } = useLocale();
  return (
    <main className="mx-auto max-w-2xl space-y-6 px-5 py-8">
      <Link
        to="/"
        className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {t("privacy.back")}
      </Link>
      <h1 className="text-2xl font-extrabold tracking-tight">{t("privacy.title")}</h1>
      <p
        role="note"
        className="rounded-[16px] border border-border bg-ds-yellow-soft p-3 text-sm text-ds-ink"
      >
        {t("privacy.draft")}
      </p>
      <section className="space-y-1">
        <h2 className="font-bold">{t("privacy.officerTitle")}</h2>
        <p className="text-sm" data-testid="privacy-officer">
          {officer
            ? t("privacy.officerContact", { name: officer.name, email: officer.email })
            : t("privacy.officerMissing")}
        </p>
      </section>
      {SECTIONS.map(([title, text]) => (
        <section key={title} className="space-y-1">
          <h2 className="font-bold">{t(title)}</h2>
          <p className="text-sm text-muted-foreground">{t(text)}</p>
        </section>
      ))}
    </main>
  );
}
