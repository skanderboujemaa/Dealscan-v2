import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Download, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/dealscan/app-shell";
import { V1ProfilePage } from "@/components/v1/profile-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { deleteMyAccount, exportMyData } from "@/lib/account.functions";
import { applyTheme, getThemePref, type ThemePref } from "@/lib/theme";
import { useLocale } from "@/hooks/use-locale";
import { LOCALES, LOCALE_NAMES, isLocale, pageTitle, translate } from "@/lib/i18n";

export const Route = createFileRoute("/profil")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "profile.metaTitle") },
      { name: "description", content: translate(locale, "profile.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "profile.metaTitle") },
      { property: "og:description", content: translate(locale, "profile.metaDescription") },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProfilePage,
});

const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];
const TIMEZONES = ["America/St_Johns", "America/Halifax", "America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver"];

function ProfilePage() {
  const { t } = useLocale();
  const mode = useAppMode();
  if (!mode.ready) return null;
  // V1 : profil servi par le serveur (export et suppression du schéma V1) ; l'ancien formulaire est gelé.
  if (mode.dataModel === "v1") return <V1ProfilePage />;
  return (
    <AppShell title={t("profile.metaTitle")}>
      <ProfileForm />
    </AppShell>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}

/** The language never depends on the profile row: it lives in a cookie and works before the profile loads. */
function LanguageField() {
  const { t, locale, setLocale } = useLocale();
  return (
    <Field label={t("profile.language")}>
      <Select value={locale} onValueChange={(v) => { if (isLocale(v)) setLocale(v); }}>
        <SelectTrigger aria-label={t("profile.language")}><SelectValue /></SelectTrigger>
        <SelectContent>{LOCALES.map((l) => <SelectItem key={l} value={l} lang={l}>{LOCALE_NAMES[l]}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  );
}

function ProfileForm() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const exportFn = useServerFn(exportMyData);
  const deleteFn = useServerFn(deleteMyAccount);
  const [theme, setTheme] = useState<ThemePref>("system");
  const { t } = useLocale();
  useEffect(() => setTheme(getThemePref()), []);

  const { data: profile, isError } = useQuery({
    queryKey: ["profile", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.from("profiles").select("*").eq("id", user?.id ?? "").single();
      if (error) throw error;
      return data;
    },
  });

  const save = useMutation({
    mutationFn: async (patch: { display_name?: string; region?: string; timezone?: string; notifications_enabled?: boolean }) => {
      const { error } = await supabase.from("profiles").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", user?.id ?? "");
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["profile"] }),
    onError: () => toast.error(t("profile.saveFailed")),
  });

  const exportData = useMutation({
    mutationFn: () => exportFn(),
    onSuccess: (json) => {
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = t("profile.exportFile");
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  const del = useMutation({
    mutationFn: () => deleteFn(),
    onSuccess: async () => {
      await supabase.auth.signOut();
      void navigate({ to: "/auth" });
    },
    onError: () => toast.error(t("profile.deleteFailed")),
  });

  if (!profile) {
    return (
      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">{t("profile.regionLanguage")}</h2>
        <LanguageField />
        <p className="text-sm text-muted-foreground" role={isError ? "alert" : "status"}>{isError ? t("profile.loadFailed") : t("profile.loading")}</p>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">{t("profile.account")}</h2>
        <p className="text-sm text-muted-foreground">{user?.email}</p>
        <Field label={t("profile.displayName")}>
          <Input defaultValue={profile.display_name ?? ""} onBlur={(e) => e.target.value !== (profile.display_name ?? "") && save.mutate({ display_name: e.target.value })} />
        </Field>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">{t("profile.regionLanguage")}</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("profile.country")}><Input value={t("profile.countryCanada")} disabled /></Field>
          <Field label={t("profile.province")}>
            <Select value={profile.region ?? ""} onValueChange={(v) => save.mutate({ region: v })}>
              <SelectTrigger><SelectValue placeholder={t("profile.choose")} /></SelectTrigger>
              <SelectContent>{PROVINCES.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <LanguageField />
          <Field label={t("profile.currency")}><Input value={profile.currency} disabled /></Field>
        </div>
        <Field label={t("profile.timezone")}>
          <Select value={profile.timezone} onValueChange={(v) => save.mutate({ timezone: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{TIMEZONES.map((t) => <SelectItem key={t} value={t}>{t.replace("America/", "").replace("_", " ")}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">{t("profile.preferences")}</h2>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="notif">{t("profile.notifications")}</Label>
          <Switch id="notif" checked={profile.notifications_enabled} onCheckedChange={(v) => save.mutate({ notifications_enabled: v })} />
        </div>
        <Field label={t("profile.appearance")}>
          <Select value={theme} onValueChange={(v) => { const t = v as ThemePref; setTheme(t); applyTheme(t); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="system">{t("profile.themeSystem")}</SelectItem>
              <SelectItem value="light">{t("profile.themeLight")}</SelectItem>
              <SelectItem value="dark">{t("profile.themeDark")}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>{t("profile.emailImport")}</span>
          <span className="text-muted-foreground">{t("common.comingSoon")}</span>
        </div>
      </section>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">{t("profile.privacy")}</h2>
        <p className="text-sm text-muted-foreground">{t("profile.privacyText")}</p>
        <Link to="/confidentialite" className="block text-sm font-semibold text-primary underline">{t("profile.privacyPolicy")}</Link>
        <Button variant="outline" className="w-full" onClick={() => exportData.mutate()} disabled={exportData.isPending}><Download className="h-4 w-4" />{t("profile.export")}</Button>
        <Button variant="outline" className="w-full" onClick={() => void supabase.auth.signOut().then(() => navigate({ to: "/auth" }))}><LogOut className="h-4 w-4" />{t("profile.signOut")}</Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" className="w-full text-destructive hover:text-destructive"><Trash2 className="h-4 w-4" />{t("profile.deleteAccount")}</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("profile.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("profile.deleteText")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction onClick={() => del.mutate()} className="bg-destructive text-destructive-foreground">{t("common.delete")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </div>
  );
}
