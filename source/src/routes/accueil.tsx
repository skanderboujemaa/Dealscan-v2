import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/dealscan/app-shell";
import { V1HomePage } from "@/components/v1/wallet-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { HomeSections } from "@/components/dealscan/home-sections";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { getMyHome } from "@/lib/home.functions";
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
  component: HomePageRoute,
});

/** V1 si le serveur le dit, sinon l'ancien moteur (gelé). */
function HomePageRoute() {
  const mode = useAppMode();
  if (!mode.ready) return null;
  return mode.dataModel === "v1" ? <V1HomePage /> : <HomePage />;
}

function HomePage() {
  const { t } = useLocale();
  const { user } = useAuth();
  const fetchHome = useServerFn(getMyHome);
  const { data, isPending, isError } = useQuery({ queryKey: ["home", user?.id], enabled: !!user, queryFn: () => fetchHome() });
  return (
    <AppShell title={t("nav.home")}>
      {isError ? (
        <p className="text-sm text-destructive" role="alert">{t("home.loadFailed")}</p>
      ) : isPending || !data ? (
        <div className="space-y-3" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 rounded-3xl" />)}</div>
      ) : (
        <HomeSections data={data} />
      )}
    </AppShell>
  );
}
