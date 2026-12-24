// Profil V1 : tout passe par le serveur (réglages vérifiés, export et suppression Loi 25 du schéma V1).
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Download, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/dealscan/app-shell";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { clearCachedRewards } from "@/lib/v1/protect-cache";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import { isLocale, LOCALE_NAMES, LOCALES } from "@/lib/i18n";
import { applyTheme, getThemePref, type ThemePref } from "@/lib/theme";
import { deleteMyAccountV1, exportMyDataV1 } from "@/lib/v1/privacy.functions";
import { getMyProfileV1, PROVINCES, updateMyProfileV1 } from "@/lib/v1/profile-v1.functions";
import { getAdminRoleV1 } from "@/lib/v1/admin-v1.functions";
import { MemberStatusV1 } from "./member-status-v1";

const card = "space-y-4 rounded-3xl border border-border bg-card p-5";
const select = "h-10 w-full rounded-md border border-input bg-background px-3 text-sm";

export function V1ProfilePage() {
  const { user } = useAuth();
  const { t, locale, setLocale } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const get = useServerFn(getMyProfileV1);
  const update = useServerFn(updateMyProfileV1);
  const exportFn = useServerFn(exportMyDataV1);
  const deleteFn = useServerFn(deleteMyAccountV1);
  const [theme, setTheme] = useState<ThemePref>("system");
  useEffect(() => setTheme(getThemePref()), []);
  const profile = useQuery({
    queryKey: ["v1-profile", user?.id],
    enabled: !!user,
    queryFn: () => get(),
  });
  const save = useMutation({
    mutationFn: (v: { region?: (typeof PROVINCES)[number]; notificationsEnabled?: boolean }) =>
      update({ data: v }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["v1-profile"] }),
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
    onError: () => toast.error(t("common.error")),
  });
  const del = useMutation({
    mutationFn: () => deleteFn(),
    onSuccess: async () => {
      clearCachedRewards();
      await supabase.auth.signOut();
      void navigate({ to: "/auth" });
    },
    onError: () => toast.error(t("profile.deleteFailed")),
  });
  const p = profile.data;
  return (
    <AppShell title={t("profile.metaTitle")}>
      <MemberStatusV1 />
      <div className="space-y-5" data-testid="v1-profile">
        <section className={card}>
          <h2 className="font-bold">{t("profile.account")}</h2>
          <p className="text-sm text-muted-foreground">{user?.email}</p>
        </section>
        <section className={card}>
          <h2 className="font-bold">{t("profile.regionLanguage")}</h2>
          <div className="space-y-1.5">
            <Label htmlFor="v1-province">{t("profile.province")}</Label>
            <select
              id="v1-province"
              className={select}
              value={p?.region ?? ""}
              disabled={!p || save.isPending}
              onChange={(e) => {
                const v = PROVINCES.find((x) => x === e.target.value);
                if (v) save.mutate({ region: v });
              }}
            >
              <option value="" disabled>
                {t("profile.choose")}
              </option>
              {PROVINCES.map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="v1-language">{t("profile.language")}</Label>
            <select
              id="v1-language"
              className={select}
              value={locale}
              onChange={(e) => {
                if (isLocale(e.target.value)) setLocale(e.target.value);
              }}
            >
              {LOCALES.map((l) => (
                <option key={l} value={l} lang={l}>
                  {LOCALE_NAMES[l]}
                </option>
              ))}
            </select>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("profile.country")} : {t("profile.countryCanada")} · CAD
          </p>
        </section>
        <section className={card}>
          <h2 className="font-bold">{t("profile.preferences")}</h2>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="v1-notif">{t("profile.notifications")}</Label>
            <Switch
              id="v1-notif"
              checked={p?.notificationsEnabled ?? true}
              disabled={!p || save.isPending}
              onCheckedChange={(v) => save.mutate({ notificationsEnabled: v })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="v1-theme">{t("profile.appearance")}</Label>
            <select
              id="v1-theme"
              className={select}
              value={theme}
              onChange={(e) => {
                const v = e.target.value as ThemePref;
                setTheme(v);
                applyTheme(v);
              }}
            >
              <option value="system">{t("profile.themeSystem")}</option>
              <option value="light">{t("profile.themeLight")}</option>
              <option value="dark">{t("profile.themeDark")}</option>
            </select>
          </div>
        </section>
        <AdminLinkV1 />
        <section className="space-y-3 rounded-3xl border border-border bg-card p-5">
          <h2 className="font-bold">{t("profile.privacy")}</h2>
          <p className="text-sm text-muted-foreground">{t("profile.privacyText")}</p>
          <Link
            to="/confidentialite"
            className="block text-sm font-semibold text-primary underline"
          >
            {t("profile.privacyPolicy")}
          </Link>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => exportData.mutate()}
            disabled={exportData.isPending}
          >
            <Download className="h-4 w-4" />
            {t("profile.export")}
          </Button>
          <Button
            variant="outline"
            className="w-full"
            onClick={() => {
              clearCachedRewards();
              void supabase.auth.signOut().then(() => navigate({ to: "/auth" }));
            }}
          >
            <LogOut className="h-4 w-4" />
            {t("profile.signOut")}
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="w-full text-destructive hover:text-destructive">
                <Trash2 className="h-4 w-4" />
                {t("profile.deleteAccount")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("profile.deleteTitle")}</AlertDialogTitle>
                <AlertDialogDescription>{t("profile.deleteText")}</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => del.mutate()}
                  className="bg-destructive text-destructive-foreground"
                >
                  {t("common.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </section>
      </div>
    </AppShell>
  );
}

/** Lien vers la file « À corriger » : affiché seulement si le SERVEUR confirme le rôle admin (le serveur refuse de toute façon). */
function AdminLinkV1() {
  const { t } = useLocale();
  const getRole = useServerFn(getAdminRoleV1);
  const role = useQuery({ queryKey: ["v1-admin-role"], queryFn: () => getRole(), retry: false });
  if (!role.data?.admin) return null;
  return (
    <Link
      to="/admin/corrections"
      data-testid="v1-admin-link"
      className="block rounded-3xl border border-warning/40 bg-card p-5 text-sm font-semibold text-primary underline"
    >
      {t("v1.admin.link")}
    </Link>
  );
}
