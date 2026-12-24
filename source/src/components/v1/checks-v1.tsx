// Contrôles « à vérifier » d'un ticket V1 : l'utilisateur corrige UN champ à la fois, jamais un formulaire complet.
// La valeur saisie est revalidée par le serveur, qui recalcule les surveillances.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { correctReceiptCheckV1 } from "@/lib/v1/receipts-v1.functions";
import type { CheckCode, CheckField } from "@/lib/v1/receipt-checks";

export type OpenCheck = {
  id: string;
  field: CheckField;
  code: CheckCode;
  readValue: string | null;
  line: number | null;
};

/** Libellé du statut d'un ticket V1 : enseigne inconnue = « à confirmer » ; contrôle échoué = « à vérifier ». */
export function receiptStatusKey(status: string, failureCode: string | null): MessageKey {
  if (
    status === "needs_review" &&
    (failureCode === "merchant_unknown" || failureCode === "merchant_ambiguous")
  )
    return "v1.receiptStatus.to_confirm";
  if (status === "needs_review" && failureCode === "checks_pending")
    return "v1.receiptStatus.to_check";
  return `receiptStatus.${status}` as MessageKey;
}

function CheckCard({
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
  const correct = useServerFn(correctReceiptCheckV1);
  const [value, setValue] = useState("");
  const m = useMutation({
    mutationFn: () => correct({ data: { checkId: check.id, value } }),
    onSuccess: (r) => {
      if (r.status === "saved") toast.success(t("v1.check.saved"));
      else toast.error(t(`v1.check.result.${r.status}` as MessageKey));
      void qc.invalidateQueries({ queryKey: ["v1-receipt", receiptId] });
      void qc.invalidateQueries({ queryKey: ["v1-receipts"] });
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
      className="space-y-2 rounded-2xl border border-warning/40 bg-warning/5 p-4"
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
        {t("v1.check.save")}
      </Button>
    </li>
  );
}

export function ReceiptChecksV1({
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
  if (!checks.length) return null;
  return (
    <section
      className="space-y-3 rounded-3xl border border-warning/50 bg-card p-5"
      data-testid="v1-checks"
    >
      <h2 className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 text-warning" />
        {t("v1.check.sectionTitle")}
      </h2>
      <p className="text-sm text-muted-foreground">{t("v1.check.sectionIntro")}</p>
      <ul className="space-y-3">
        {checks.map((c) => (
          <CheckCard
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
