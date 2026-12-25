import { createFileRoute } from "@tanstack/react-router";
import { AppShell } from "@/components/dealscan/app-shell";
import { V1FrozenPage } from "@/components/v1/frozen-v1";
import { AdminCorrectionsV1 } from "@/components/v1/admin-corrections-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle } from "@/lib/i18n";

// File de correction ADMIN (V1). Le serveur refuse tout appel d'un compte sans le drapeau admin :
// la page n'est pas seulement masquée. En dehors de la V1, rien n'est servi (page gelée).
export const Route = createFileRoute("/admin/corrections")({
  head: ({
    match: {
      context: { locale },
    },
  }) => ({
    meta: [{ title: pageTitle(locale, "v1.admin.title") }, { name: "robots", content: "noindex" }],
  }),
  validateSearch: (s: Record<string, unknown>): { receipt?: string } =>
    typeof s["receipt"] === "string" && /^[0-9a-f-]{36}$/.test(s["receipt"])
      ? { receipt: s["receipt"] }
      : {},
  component: AdminCorrectionsPage,
});

function AdminCorrectionsPage() {
  const { t } = useLocale();
  const mode = useAppMode();
  const { receipt } = Route.useSearch();
  if (!mode.ready) return null;
  if (mode.dataModel !== "v1") return <V1FrozenPage />;
  return (
    <AppShell title={t("v1.admin.title")} wide>
      <AdminCorrectionsV1 receiptId={receipt ?? null} />
    </AppShell>
  );
}
