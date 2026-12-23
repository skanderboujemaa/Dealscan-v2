// Écran de consentement V1 : un compte sans accord enregistré (par exemple créé par la connexion Google) ne voit
// que cet écran. Accepter enregistre l'accord (heure du serveur) ; refuser supprime le compte.
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { clearCachedRewards } from "@/lib/v1/protect-cache";
import { useLocale } from "@/hooks/use-locale";
import { GOOGLE_CONSENT_KEY } from "@/lib/v1/privacy";
import { acceptPrivacyV1, deleteMyAccountV1 } from "@/lib/v1/privacy.functions";

function takeGoogleConsent(): boolean {
  try {
    const v = window.sessionStorage.getItem(GOOGLE_CONSENT_KEY) === "1";
    window.sessionStorage.removeItem(GOOGLE_CONSENT_KEY);
    return v;
  } catch {
    return false;
  }
}

export function V1ConsentGate() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const acceptFn = useServerFn(acceptPrivacyV1);
  const deleteFn = useServerFn(deleteMyAccountV1);
  const [checked, setChecked] = useState(false);
  const [confirmRefuse, setConfirmRefuse] = useState(false);
  const accept = useMutation({
    mutationFn: () => acceptFn(),
    onSuccess: () => {
      toast.success(t("v1.consent.accepted"));
      void qc.invalidateQueries();
    },
    onError: () => toast.error(t("v1.consent.failed")),
  });
  const refuse = useMutation({
    mutationFn: () => deleteFn(),
    onSuccess: async () => {
      clearCachedRewards();
      await supabase.auth.signOut();
      toast.info(t("v1.consent.deleted"));
      void navigate({ to: "/auth" });
    },
    onError: () => toast.error(t("profile.deleteFailed")),
  });
  // Retour de Google : la case avait été cochée sur la page de connexion, on enregistre cet accord une fois.
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    if (takeGoogleConsent()) accept.mutate();
  }, [accept]);

  return (
    <section
      data-testid="v1-consent-gate"
      className="space-y-4 rounded-3xl border border-border bg-card p-5"
    >
      <div className="flex items-center gap-2">
        <ShieldCheck className="h-5 w-5 text-primary" />
        <h1 className="text-xl font-extrabold">{t("v1.consent.title")}</h1>
      </div>
      <p className="text-sm text-muted-foreground">{t("v1.consent.text")}</p>
      <label className="flex items-start gap-2 text-sm">
        <input
          id="v1-consent-privacy"
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="mt-1 h-4 w-4 accent-primary"
        />
        <span>
          {t("auth.consentPrivacyPrefix")}{" "}
          <Link
            to="/confidentialite"
            target="_blank"
            className="font-semibold text-primary underline"
          >
            {t("auth.consentPrivacyLink")}
          </Link>
        </span>
      </label>
      <Button
        type="button"
        className="w-full"
        disabled={!checked || accept.isPending}
        onClick={() => accept.mutate()}
      >
        {t("v1.consent.accept")}
      </Button>
      {confirmRefuse ? (
        <div className="space-y-2 rounded-2xl border border-destructive/40 p-3 text-sm">
          <p>{t("v1.consent.refuseConfirm")}</p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={refuse.isPending}
              onClick={() => refuse.mutate()}
            >
              {t("v1.consent.refuseYes")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setConfirmRefuse(false)}
            >
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="link"
          className="h-auto w-full px-0 text-xs text-muted-foreground"
          onClick={() => setConfirmRefuse(true)}
        >
          {t("v1.consent.refuse")}
        </Button>
      )}
    </section>
  );
}
