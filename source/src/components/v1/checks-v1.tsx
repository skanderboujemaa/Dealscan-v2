// Phase 8 : l'utilisateur ne corrige JAMAIS sa lecture. Un ticket douteux affiche seulement « Ticket reçu » ;
// la correction se fait dans la file ADMIN (/admin/corrections), UN champ à la fois. La valeur saisie est revalidée
// par le serveur (même contrôles), qui recalcule les surveillances.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { adminCorrectCheckV1 } from "@/lib/v1/admin-v1.functions";
import type { CheckCode, CheckField } from "@/lib/v1/receipt-checks";

export type OpenCheck = {
  id: string;
  field: CheckField;
  code: CheckCode;
  readValue: string | null;
  line: number | null;
};

/** Échecs qui mettent le ticket dans la file admin : l'utilisateur voit seulement « Ticket reçu ». */
const IN_REVIEW = new Set(["merchant_unknown", "merchant_ambiguous", "checks_pending"]);
export const inAdminReview = (status: string, failureCode: string | null) =>
  status === "needs_review" && !!failureCode && IN_REVIEW.has(failureCode);

/** Libellé du statut d'un ticket V1 côté utilisateur (aucune question, aucune correction demandée). */
export function receiptStatusKey(status: string, failureCode: string | null): MessageKey {
  if (inAdminReview(status, failureCode)) return "v1.receiptStatus.received";
  return `receiptStatus.${status}` as MessageKey;
}

/** Couleur du badge de statut : vert quand la lecture est terminée sans aucun doute ; sinon neutre/avertissement. */
export function receiptStatusTone(
  status: string,
  failureCode: string | null,
): "success" | "warning" {
  return status === "completed" && !failureCode ? "success" : "warning";
}

/** Lecture refusée (réponse OCR invalide) : l'utilisateur reprend simplement la photo, sans rien corriger. */
export function canRetakePhoto(status: string, failureCode: string | null): boolean {
  return status === "failed" && failureCode === "ocr_invalid_response";
}

/** Texte d'échec côté utilisateur : neutre pendant le contrôle (aucune promesse, aucune question). */
export function receiptFailureKey(status: string, failureCode: string): MessageKey {
  if (inAdminReview(status, failureCode)) return "v1.failure.in_review";
  return `v1.failure.${failureCode}` as MessageKey;
}

export function AdminCheckCard({
  check,
  receiptId,
  currency,
  merchantChoices,
  itemLabel,
}: {
  check: OpenCheck;
  receiptId: string;
  currency: string;
  merchantChoices: { id: string; name: string }[];
  itemLabel: string | null;
}) {
  const { t, money } = useLocale();
  const qc = useQueryClient();
  const correct = useServerFn(adminCorrectCheckV1);
  const [value, setValue] = useState("");
  const m = useMutation({
    mutationFn: () => correct({ data: { checkId: check.id, value } }),
    onSuccess: (r) => {
      if (r.status === "saved") toast.success(t("v1.check.saved"));
      else toast.error(t(`v1.check.result.${r.status}` as MessageKey));
      void qc.invalidateQueries({ queryKey: ["v1-admin-ticket", receiptId] });
      void qc.invalidateQueries({ queryKey: ["v1-admin-queue"] });
    },
    onError: () => toast.error(t("common.error")),
  });
  const read =
    check.readValue == null
      ? t("v1.check.readNone")
      : check.field === "total" && /^\d+$/.test(check.readValue)
        ? money(Number(check.readValue), currency)
        : check.readValue;
  const inputId = `v1-check-${check.id}`;
  return (
    <li
      className="space-y-2 rounded-2xl border-2 border-border bg-muted p-4"
      data-testid={`v1-check-${check.field}`}
    >
      <p className="font-semibold">
        {t(`v1.check.title.${check.field}` as MessageKey, {
          line: check.line ?? "",
          item: itemLabel ?? "",
        })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t(`v1.check.code.${check.code}` as MessageKey)}
      </p>
      <p className="text-sm" data-testid="v1-check-read">
        {t("v1.check.read", { value: read })}
      </p>
      <label htmlFor={inputId} className="block text-sm font-medium">
        {t(`v1.check.label.${check.field}` as MessageKey)}
      </label>
      {check.field === "merchant" ? (
        <select
          id={inputId}
          data-testid="v1-check-input"
          className="h-11 w-full rounded-xl border border-input bg-background px-3 text-base"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        >
          <option value="">{t("v1.check.chooseMerchant")}</option>
          {merchantChoices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={inputId}
          data-testid="v1-check-input"
          className="h-11 w-full rounded-xl border border-input bg-background px-3 text-base"
          type={check.field === "purchase_date" ? "date" : "text"}
          inputMode={
            check.field === "sku" ? "numeric" : check.field === "total" ? "decimal" : undefined
          }
          autoComplete="off"
          maxLength={40}
          placeholder={check.field === "total" ? t("v1.check.totalPlaceholder") : undefined}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      )}
      <p className="text-xs text-muted-foreground">
        {t(`v1.check.hint.${check.field}` as MessageKey)}
      </p>
      <Button
        data-testid="v1-check-save"
        disabled={!value.trim() || m.isPending}
        onClick={() => m.mutate()}
      >
        {t("v1.admin.validate")}
      </Button>
    </li>
  );
}

export function AdminChecksV1({
  receiptId,
  checks,
  currency,
  merchantChoices,
  items,
}: {
  receiptId: string;
  checks: OpenCheck[];
  currency: string;
  merchantChoices: { id: string; name: string }[];
  items: { line: number; description: string }[];
}) {
  const { t } = useLocale();
  if (!checks.length)
    return (
      <p className="text-sm text-muted-foreground" data-testid="v1-admin-done">
        {t("v1.admin.ticketDone")}
      </p>
    );
  return (
    <section className="space-y-3" data-testid="v1-checks">
      <h2 className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 text-ds-yellow-dark" aria-hidden="true" />
        {t("v1.admin.toFix")}
      </h2>
      <ul className="space-y-3">
        {checks.map((c) => (
          <AdminCheckCard
            key={c.id}
            check={c}
            receiptId={receiptId}
            currency={currency}
            merchantChoices={merchantChoices}
            itemLabel={c.line ? (items.find((i) => i.line === c.line)?.description ?? null) : null}
          />
        ))}
      </ul>
    </section>
  );
}
