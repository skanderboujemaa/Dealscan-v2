import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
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
import { useLocale } from "@/hooks/use-locale";
import { LOCALES, LOCALE_NAMES, pageTitle, translate } from "@/lib/i18n";
import { GOOGLE_CONSENT_KEY, signupConsent } from "@/lib/v1/privacy";

export const Route = createFileRoute("/auth")({
  head: ({ match: { context: { locale } } }) => ({
    meta: [
      { title: pageTitle(locale, "auth.metaTitle") },
      { name: "description", content: translate(locale, "auth.metaDescription") },
      { property: "og:title", content: pageTitle(locale, "auth.metaTitle") },
      { property: "og:description", content: translate(locale, "app.tagline") },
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
  const [privacyOk, setPrivacyOk] = useState(false);
  const [ocrOk, setOcrOk] = useState(false);
  // Garde de consentement Google : aucun départ vers Google sans la case cochée (le compte peut y être créé).
  const [googleOk, setGoogleOk] = useState(false);
  const { t, locale, setLocale } = useLocale();

  if (!loading && user) return <Navigate to="/" />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw new Error(error.message === "Email not confirmed" ? t("auth.errEmailNotConfirmed") : t("auth.errBadCredentials"));
      } else if (mode === "signup") {
        if (!privacyOk) throw new Error(t("auth.errConsent"));
        // Consentements transmis au compte ; l'heure d'acceptation est fixée par la base (schéma V1).
        const consent = signupConsent(privacyOk, ocrOk, locale);
        const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin, data: consent } });
        if (error) throw new Error(error.message.includes("Password") ? t("auth.errWeakPassword") : t("auth.errSignup"));
        setSent(t("auth.sentSignup"));
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
        if (error) throw new Error(t("auth.errSend"));
        setSent(t("auth.sentForgot"));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("common.error"));
    } finally {
      setBusy(false);
    }
  }

  async function google() {
    if (!googleOk) { toast.error(t("auth.googleConsentRequired")); return; }
    // L'accord donné ici est enregistré par le serveur au retour (écran de consentement V1, heure du serveur).
    try { window.sessionStorage.setItem(GOOGLE_CONSENT_KEY, "1"); } catch { /* stockage indisponible : l'écran de consentement le redemandera */ }
    const res = await lovable.auth.signInWithOAuth("google", { redirect_uri: window.location.origin });
    if (res.error) toast.error(t("auth.errGoogle"));
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-5">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <LogoMark className="h-16 w-16" />
          <h1 className="mt-4 text-2xl font-extrabold tracking-tight">Deal<span className="text-primary">Scan</span></h1>
          <p data-testid="slogan" className="mt-1 text-sm text-muted-foreground">{t("app.tagline")}</p>
          <p data-testid="slogan-note" className="mt-1 text-xs text-muted-foreground">{t("app.sloganNote")}</p>
          <div role="group" aria-label={t("profile.language")} className="mt-3 flex gap-1 text-sm">
            {LOCALES.map((l) => (
              <button key={l} type="button" lang={l} aria-pressed={l === locale} onClick={() => setLocale(l)} className="rounded-full px-3 py-1 text-muted-foreground aria-pressed:bg-secondary aria-pressed:font-semibold aria-pressed:text-secondary-foreground">
                {LOCALE_NAMES[l]}
              </button>
            ))}
          </div>
        </div>
        {sent ? (
          <div className="rounded-3xl border border-border bg-card p-6 text-center">
            <p className="font-semibold">{t("auth.sentTitle")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{sent}</p>
            <Button variant="ghost" className="mt-4" onClick={() => { setSent(null); setMode("signin"); }}>{t("auth.backToSignin")}</Button>
          </div>
        ) : (
          <div className="rounded-3xl border border-border bg-card p-6 shadow-elegant">
            <h2 className="mb-4 text-lg font-bold">{mode === "signin" ? t("auth.signin") : mode === "signup" ? t("auth.signup") : t("auth.forgot")}</h2>
            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor="email">{t("auth.email")}</Label>
                <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11 rounded-xl" />
              </div>
              {mode !== "forgot" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="password">{t("auth.password")}</Label>
                  <Input id="password" type="password" minLength={8} autoComplete={mode === "signup" ? "new-password" : "current-password"} required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11 rounded-xl" />
                </div>
              ) : null}
              {mode === "signup" ? (
                <div className="space-y-3 text-sm">
                  <label className="flex items-start gap-2">
                    <input id="consent-privacy" type="checkbox" required checked={privacyOk} onChange={(e) => setPrivacyOk(e.target.checked)} className="mt-1 h-4 w-4 accent-primary" />
                    <span>
                      {t("auth.consentPrivacyPrefix")}{" "}
                      <Link to="/confidentialite" target="_blank" className="font-semibold text-primary underline">{t("auth.consentPrivacyLink")}</Link>
                    </span>
                  </label>
                  <label className="flex items-start gap-2">
                    <input id="consent-ocr" type="checkbox" checked={ocrOk} onChange={(e) => setOcrOk(e.target.checked)} className="mt-1 h-4 w-4 accent-primary" />
                    <span className="text-muted-foreground">{t("auth.consentOcr")}</span>
                  </label>
                </div>
              ) : null}
              <Button type="submit" size="lg" className="w-full rounded-xl" disabled={busy || (mode === "signup" && !privacyOk)}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {mode === "signin" ? t("auth.submitSignin") : mode === "signup" ? t("auth.submitSignup") : t("auth.submitForgot")}
              </Button>
            </form>
            {mode === "signin" ? (
              <>
                <div className="my-4 flex items-center gap-3 text-xs text-muted-foreground"><span className="h-px flex-1 bg-border" />{t("auth.or")}<span className="h-px flex-1 bg-border" /></div>
                <label className="mb-3 flex items-start gap-2 text-sm">
                  <input id="consent-google" type="checkbox" checked={googleOk} onChange={(e) => setGoogleOk(e.target.checked)} className="mt-1 h-4 w-4 accent-primary" />
                  <span>
                    {t("auth.consentPrivacyPrefix")}{" "}
                    <Link to="/confidentialite" target="_blank" className="font-semibold text-primary underline">{t("auth.consentPrivacyLink")}</Link>
                    {" "}<span className="text-muted-foreground">{t("auth.googleConsentNote")}</span>
                  </span>
                </label>
                <Button type="button" variant="outline" size="lg" className="w-full rounded-xl" disabled={!googleOk} onClick={() => void google()}>
                  <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.3 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.3a12 12 0 0 0 0 10.8l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/></svg>
                  {t("auth.google")}
                </Button>
              </>
            ) : null}
            <div className="mt-5 flex flex-col items-center gap-2 text-sm">
              {mode === "signin" ? (
                <>
                  <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => setMode("forgot")}>{t("auth.forgotLink")}</button>
                  <button type="button" className="font-semibold text-primary" onClick={() => setMode("signup")}>{t("auth.signup")}</button>
                </>
              ) : (
                <button type="button" className="font-semibold text-primary" onClick={() => setMode("signin")}>{t("auth.haveAccount")}</button>
              )}
              <Link to="/confidentialite" className="text-xs text-muted-foreground underline hover:text-foreground">{t("auth.privacyLink")}</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
