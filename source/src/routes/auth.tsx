import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LogoMark } from "@/components/dealscan/logo";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable";
import { useAuth } from "@/hooks/use-auth";

export const Route = createFileRoute("/auth")({
  head: () => ({
    meta: [
      { title: "Connexion — DealScan" },
      { name: "description", content: "Connectez-vous à DealScan pour récupérer la différence de prix sur vos achats." },
      { property: "og:title", content: "Connexion — DealScan" },
      { property: "og:description", content: "Un ticket scanné, des dollars à la clé." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: AuthPage,
});

type Mode = "signin" | "signup" | "forgot";

function AuthPage() {
  const { user, loading } = useAuth();
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);

  if (!loading && user) return <Navigate to="/" />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw new Error(error.message === "Email not confirmed" ? "Confirmez d'abord votre courriel." : "Courriel ou mot de passe incorrect.");
      } else if (mode === "signup") {
        const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } });
        if (error) throw new Error(error.message.includes("Password") ? "Mot de passe trop faible (8 caractères minimum)." : "Inscription impossible avec ce courriel.");
        setSent("Vérifiez votre boîte de réception pour confirmer votre courriel.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
        if (error) throw new Error("Envoi impossible. Réessayez.");
        setSent("Si un compte existe, un lien de réinitialisation vous a été envoyé.");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erreur");
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    const res = await lovable.auth.signInWithOAuth("google", { redirect_uri: window.location.origin });
    if (res.error) toast.error("Connexion Google impossible.");
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-5">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark className="h-16 w-16" />
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight">Deal<span className="text-primary">Scan</span></h1>
          <p className="mt-1 text-sm text-muted-foreground">Un ticket scanné, des dollars à la clé.</p>
        </div>
        {sent ? (
          <div className="rounded-3xl border border-border bg-card p-6 text-center">
            <p className="font-semibold">C'est envoyé</p>
            <p className="mt-1 text-sm text-muted-foreground">{sent}</p>
            <Button variant="ghost" className="mt-4" onClick={() => { setSent(null); setMode("signin"); }}>Retour à la connexion</Button>
          </div>
        ) : (
          <div className="rounded-3xl border border-border bg-card p-6 shadow-elegant">
            <h2 className="mb-4 text-lg font-bold">{mode === "signin" ? "Connexion" : mode === "signup" ? "Créer un compte" : "Mot de passe oublié"}</h2>
            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">Courriel</Label>
                <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 rounded-xl" />
              </div>
              {mode !== "forgot" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="password">Mot de passe</Label>
                  <Input id="password" type="password" minLength={8} autoComplete={mode === "signup" ? "new-password" : "current-password"} required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 rounded-xl" />
                </div>
              ) : null}
              <Button type="submit" size="lg" className="w-full rounded-xl" disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {mode === "signin" ? "Se connecter" : mode === "signup" ? "Créer mon compte" : "Envoyer le lien"}
              </Button>
            </form>
            {mode !== "forgot" ? (
              <>
                <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />ou<span className="h-px flex-1 bg-border" /></div>
                <Button type="button" variant="outline" size="lg" className="w-full rounded-xl" onClick={() => void google()}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/></svg>
                  Continuer avec Google
                </Button>
              </>
            ) : null}
            <div className="mt-5 flex flex-col items-center gap-2 text-sm">
              {mode === "signin" ? (
                <>
                  <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setMode("forgot")}>Mot de passe oublié ?</button>
                  <button type="button" className="font-semibold text-primary" onClick={() => setMode("signup")}>Créer un compte</button>
                </>
              ) : (
                <button type="button" className="font-semibold text-primary" onClick={() => setMode("signin")}>J'ai déjà un compte</button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
