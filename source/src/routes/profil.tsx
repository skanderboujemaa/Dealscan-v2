import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { Download, LogOut, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/dealscan/app-shell";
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

export const Route = createFileRoute("/profil")({
  head: () => ({
    meta: [
      { title: "Profil et paramètres — DealScan" },
      { name: "description", content: "Gérez votre compte, votre région et vos préférences DealScan." },
      { property: "og:title", content: "Profil et paramètres — DealScan" },
      { property: "og:description", content: "Votre compte DealScan." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProfilePage,
});

const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];
const TIMEZONES = ["America/St_Johns", "America/Halifax", "America/Toronto", "America/Winnipeg", "America/Regina", "America/Edmonton", "America/Vancouver"];

function ProfilePage() {
  return (
    <AppShell title="Profil et paramètres">
      <ProfileForm />
    </AppShell>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}

function ProfileForm() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const exportFn = useServerFn(exportMyData);
  const deleteFn = useServerFn(deleteMyAccount);
  const [theme, setTheme] = useState<ThemePref>("system");
  useEffect(() => setTheme(getThemePref()), []);

  const { data: profile } = useQuery({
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
    onError: () => toast.error("Enregistrement impossible."),
  });

  const exportData = useMutation({
    mutationFn: () => exportFn(),
    onSuccess: (json) => {
      const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "dealscan-mes-donnees.json";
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
    onError: () => toast.error("Suppression impossible."),
  });

  if (!profile) return null;

  return (
    <div className="space-y-5">
      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">Compte</h2>
        <p className="text-sm text-muted-foreground">{user?.email}</p>
        <Field label="Nom affiché">
          <Input defaultValue={profile.display_name ?? ""} onBlur={(e) => e.target.value !== (profile.display_name ?? "") && save.mutate({ display_name: e.target.value })} />
        </Field>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">Région et langue</h2>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Pays"><Input value="Canada" disabled /></Field>
          <Field label="Province">
            <Select value={profile.region ?? ""} onValueChange={(v) => save.mutate({ region: v })}>
              <SelectTrigger><SelectValue placeholder="Choisir" /></SelectTrigger>
              <SelectContent>{PROVINCES.map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Langue"><Input value="Français" disabled /></Field>
          <Field label="Devise"><Input value={profile.currency} disabled /></Field>
        </div>
        <Field label="Fuseau horaire">
          <Select value={profile.timezone} onValueChange={(v) => save.mutate({ timezone: v })}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>{TIMEZONES.map((t) => <SelectItem key={t} value={t}>{t.replace("America/", "").replace("_", " ")}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </section>

      <section className="space-y-4 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">Préférences</h2>
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor="notif">Notifications de baisses de prix</Label>
          <Switch id="notif" checked={profile.notifications_enabled} onCheckedChange={(v) => save.mutate({ notifications_enabled: v })} />
        </div>
        <Field label="Apparence">
          <Select value={theme} onValueChange={(v) => { const t = v as ThemePref; setTheme(t); applyTheme(t); }}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="system">Automatique</SelectItem>
              <SelectItem value="light">Clair</SelectItem>
              <SelectItem value="dark">Sombre</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <div className="flex items-center justify-between gap-4 text-sm">
          <span>Import par email</span>
          <span className="text-muted-foreground">Bientôt disponible</span>
        </div>
      </section>

      <section className="space-y-3 rounded-3xl border border-border bg-card p-5">
        <h2 className="font-bold">Confidentialité</h2>
        <p className="text-sm text-muted-foreground">Vos tickets sont stockés de façon privée et ne sont visibles que par vous.</p>
        <Button variant="outline" className="w-full" onClick={() => exportData.mutate()} disabled={exportData.isPending}><Download className="h-4 w-4" />Exporter mes données</Button>
        <Button variant="outline" className="w-full" onClick={() => void supabase.auth.signOut().then(() => navigate({ to: "/auth" }))}><LogOut className="h-4 w-4" />Se déconnecter</Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="ghost" className="w-full text-destructive hover:text-destructive"><Trash2 className="h-4 w-4" />Supprimer mon compte</Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Supprimer définitivement votre compte ?</AlertDialogTitle>
              <AlertDialogDescription>Vos tickets et toutes vos données seront effacés. Cette action est irréversible.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Annuler</AlertDialogCancel>
              <AlertDialogAction onClick={() => del.mutate()} className="bg-destructive text-destructive-foreground">Supprimer</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </div>
  );
}
