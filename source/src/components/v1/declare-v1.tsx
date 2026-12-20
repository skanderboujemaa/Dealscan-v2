// Déclarations du client sur une opportunité (V1) : demande faite, refus, remboursement obtenu avec preuve.
// Le serveur vérifie tout (propriétaire, preuve, plafond) ; ici, on n'envoie que l'empreinte et un montant.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { useLocale } from "@/hooks/use-locale";
import { hasMessage } from "@/lib/i18n";
import { sha256Hex } from "@/lib/receipt-file";
import { moneyToCents } from "@/lib/v1/price-provider";
import { declareRefundV1, prepareProofV1 } from "@/lib/v1/wallet-v1.functions";
import type { DeclarableStatus } from "@/lib/v1/wallet-v1";

class DeclareError extends Error {}

export function DeclareActions({
  opportunityId,
  status,
  receiptId,
}: {
  opportunityId: string;
  status: string;
  receiptId: string;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const declare = useServerFn(declareRefundV1);
  const prepare = useServerFn(prepareProofV1);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [file, setFile] = useState<File | null>(null);

  const m = useMutation({
    mutationFn: async (v: { status: DeclarableStatus; amountCents?: number; file?: File }) => {
      let proof = null;
      if (v.status === "refund_received" && v.file) {
        const hash = await sha256Hex(await v.file.arrayBuffer());
        proof = { hash, mime: v.file.type, size: v.file.size };
        const prep = await prepare({ data: { opportunityId, ...proof } });
        if (prep.status !== "ready") return { status: "proof_invalid" as const };
        const up = await supabase.storage
          .from("proofs")
          .upload(prep.path, v.file, { contentType: v.file.type, upsert: false });
        // Même fichier déjà déposé pour cette opportunité : le serveur le revérifie de toute façon.
        if (up.error && !/exists|duplicate/i.test(up.error.message))
          throw new DeclareError(t("v1.declare.uploadFailed"));
      }
      return declare({
        data: { opportunityId, status: v.status, amountCents: v.amountCents ?? null, proof },
      });
    },
    onSuccess: (r) => {
      const key = `v1.declare.result.${r.status}`;
      const text = hasMessage(key) ? t(key) : t("v1.declare.failed");
      if (r.status === "saved") toast.success(text);
      else if (r.status === "unchanged") toast.info(text);
      else toast.error(text);
      if (r.status === "saved") {
        setOpen(false);
        setFile(null);
        setAmount("");
      }
      void qc.invalidateQueries({ queryKey: ["v1-receipt", receiptId] });
      void qc.invalidateQueries({ queryKey: ["v1-wallet"] });
      void qc.invalidateQueries({ queryKey: ["v1-home"] });
    },
    onError: (e) => toast.error(e instanceof DeclareError ? e.message : t("v1.declare.failed")),
  });

  const actions: { status: DeclarableStatus; label: Parameters<typeof t>[0] }[] = [];
  if (status === "to_confirm" || status === "eligible")
    actions.push({ status: "claim_in_progress", label: "v1.declare.claim" });
  if (status === "rejected")
    actions.push({ status: "claim_in_progress", label: "v1.declare.reclaim" });
  if (status !== "rejected" && status !== "refund_received")
    actions.push({ status: "rejected", label: "v1.declare.rejected" });

  const amountId = `declare-amount-${opportunityId}`;
  const proofId = `declare-proof-${opportunityId}`;
  return (
    <div className="mt-3 space-y-2" data-testid="v1-declare">
      {!open ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" disabled={m.isPending} onClick={() => setOpen(true)}>
            {t(status === "refund_received" ? "v1.declare.correct" : "v1.declare.received")}
          </Button>
          {actions.map((a) => (
            <Button
              key={a.status + a.label}
              type="button"
              size="sm"
              variant="outline"
              disabled={m.isPending}
              onClick={() => m.mutate({ status: a.status })}
            >
              {t(a.label)}
            </Button>
          ))}
        </div>
      ) : (
        <form
          className="space-y-2 rounded-2xl border border-border bg-card p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const cents = moneyToCents(amount);
            if (cents == null) {
              toast.error(t("v1.declare.result.amount_invalid"));
              return;
            }
            if (!file) {
              toast.error(t("v1.declare.result.proof_required"));
              return;
            }
            m.mutate({ status: "refund_received", amountCents: cents, file });
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={amountId} className="text-xs">
              {t("v1.declare.amount")}
            </Label>
            <Input
              id={amountId}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">{t("v1.declare.amountHelp")}</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={proofId} className="text-xs">
              {t("v1.declare.proof")}
            </Label>
            <Input
              id={proofId}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("v1.declare.note")}</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={m.isPending}>
              {t("v1.declare.submit")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={m.isPending}
              onClick={() => setOpen(false)}
            >
              {t("v1.declare.cancel")}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
