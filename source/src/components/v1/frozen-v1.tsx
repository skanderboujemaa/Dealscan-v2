// Page de l'ancien moteur en mode V1 : gelée (rien n'est supprimé, rien n'est appelé).
import { Link } from "@tanstack/react-router";
import { Snowflake } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { useLocale } from "@/hooks/use-locale";

export function V1FrozenPage() {
  const { t } = useLocale();
  return (
    <AppShell title={t("v1.frozen.title")}>
      <section
        data-testid="v1-frozen"
        className="space-y-3 rounded-3xl border border-border bg-card p-5 text-sm"
      >
        <p className="flex items-center gap-2 font-semibold">
          <Snowflake className="h-4 w-4" />
          {t("v1.frozen.text")}
        </p>
        <Link to="/wallet" className="block font-semibold text-primary underline">
          {t("v1.frozen.wallet")}
        </Link>
      </section>
    </AppShell>
  );
}
