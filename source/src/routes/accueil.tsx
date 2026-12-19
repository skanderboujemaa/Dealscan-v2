import { createFileRoute } from "@tanstack/react-router";
import { Megaphone, Newspaper, Sparkles, TrendingDown } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/accueil")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "home.metaTitle") },
      { name: "description", content: translate(locale, "home.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "home.metaTitle") },
      { property: "og:description", content: translate(locale, "home.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: HomePage,
});

const SECTIONS = [
  { icon: Sparkles, title: "home.newsTitle", text: "home.newsText" },
  { icon: Newspaper, title: "home.updatesTitle", text: "home.updatesText" },
  { icon: TrendingDown, title: "home.dropsTitle", text: "home.dropsText" },
  { icon: Megaphone, title: "home.partnersTitle", text: "home.partnersText" },
] as const;

function HomePage() {
  const { t } = useLocale();
  return (
    <AppShell title={t("nav.home")}>
      <div className="space-y-3">
        {SECTIONS.map(({ icon: Icon, title, text }) => (
          <section key={title} className="flex gap-4 rounded-3xl border border-border bg-card p-5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground"><Icon className="h-5 w-5" /></span>
            <div className="min-w-0">
              <h2 className="font-bold">{t(title)}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">{t(text)}</p>
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
}
