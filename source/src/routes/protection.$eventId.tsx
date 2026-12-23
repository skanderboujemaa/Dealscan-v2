// Écran de choix du Price Protect SIMULÉ (V1 uniquement).
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { ProtectChoiceScreen } from "@/components/v1/protect-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle } from "@/lib/i18n";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/protection/$eventId")({
  head: ({
    match: {
      context: { locale },
    },
  }) => ({
    meta: [
      { title: pageTitle(locale, "v1.protect.metaTitle") },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ProtectionRoute,
});

function ProtectionRoute() {
  const mode = useAppMode();
  const { eventId } = Route.useParams();
  const { t } = useLocale();
  if (!mode.ready) return null;
  if (mode.dataModel !== "v1") return <Navigate to="/" />;
  return (
    <AppShell>
      <Link
        to="/wallet"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {t("v1.protect.back")}
      </Link>
      {UUID.test(eventId) ? (
        <ProtectChoiceScreen eventId={eventId} />
      ) : (
        <p data-testid="v1-protect-missing">{t("v1.protect.notFound")}</p>
      )}
    </AppShell>
  );
}
