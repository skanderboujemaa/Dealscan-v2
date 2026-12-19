import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useLocale } from "@/hooks/use-locale";
import { pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/reset-password")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "reset.metaTitle") },
      { name: "description", content: translate(locale, "reset.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "reset.metaTitle") },
      { property: "og:description", content: translate(locale, "reset.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ResetPage,
});

function ResetPage() {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const { t } = useLocale();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) toast.error(t("reset.failed"));
    else {
      toast.success(t("reset.done"));
      void navigate({ to: "/" });
    }
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-5">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm space-y-4 rounded-3xl border border-border bg-card p-6">
        <h1 className="text-lg font-bold">{t("reset.metaTitle")}</h1>
        <div className="space-y-1.5">
          <Label htmlFor="pw">{t("auth.password")}</Label>
          <Input id="pw" type="password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>{t("common.save")}</Button>
      </form>
    </div>
  );
}
