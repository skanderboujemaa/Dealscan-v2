import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Nouveau mot de passe — DealScan" },
      { name: "description", content: "Choisissez un nouveau mot de passe DealScan." },
      { property: "og:title", content: "Nouveau mot de passe — DealScan" },
      { property: "og:description", content: "Réinitialisation du mot de passe." },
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
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) toast.error("Lien expiré ou mot de passe invalide.");
    else {
      toast.success("Mot de passe mis à jour.");
      void navigate({ to: "/" });
    }
  }
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-5">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm space-y-4 rounded-3xl border border-border bg-card p-6">
        <h1 className="text-lg font-bold">Nouveau mot de passe</h1>
        <div className="space-y-1.5">
          <Label htmlFor="pw">Mot de passe</Label>
          <Input id="pw" type="password" minLength={8} required value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
        </div>
        <Button type="submit" className="w-full" disabled={busy}>Enregistrer</Button>
      </form>
    </div>
  );
}
