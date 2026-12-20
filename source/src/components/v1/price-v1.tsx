// Prix en ligne relevé et baisse possible d'une ligne de ticket (V1). Tout vient du serveur ; une baisse est
// toujours « à confirmer en magasin », jamais un remboursement.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FlaskConical, TrendingDown } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { visibleReasons } from "@/lib/v1/notifications-v1";
import { canDeclare } from "@/lib/v1/wallet-v1";
import { DeclareActions } from "./declare-v1";
import { moneyToCents } from "@/lib/v1/price-provider";
import { simulatePriceReadingV1 } from "@/lib/v1/prices-v1.functions";
import { SIMULATED_MAX_DAY_OFFSET } from "@/lib/v1/simulated-price-provider";

export type ItemPrice = {
  id: string;
  watch: { deadline: string | null; status: string } | null;
  onlinePrice: { priceCents: number; observedOn: string; simulated: boolean } | null;
  opportunity: {
    id: string;
    status: string;
    potentialCents: number;
    reasons: string[];
    declaredCents: number | null;
  } | null;
};

export function ItemPriceV1({
  item,
  currency,
  receiptId,
}: {
  item: ItemPrice;
  currency: string;
  receiptId: string;
}) {
  const { t, money, day } = useLocale();
  if (!item.watch) return null;
  const opp = item.opportunity && canDeclare(item.opportunity.status) ? item.opportunity : null;
  const possible = opp?.status === "to_confirm" || opp?.status === "eligible";
  return (
    <div className="space-y-1 pt-1">
      {item.onlinePrice ? (
        <p className="text-xs text-muted-foreground" data-testid="v1-online-price">
          {t("v1.price.online", {
            amount: money(item.onlinePrice.priceCents, currency),
            date: day(item.onlinePrice.observedOn),
          })}
          {item.onlinePrice.simulated ? ` (${t("v1.price.simulatedTag")})` : ""}
          {" · "}
          {t("v1.price.notInStore")}
        </p>
      ) : null}
      {opp ? (
        <div
          data-testid="v1-opportunity"
          className="rounded-2xl border border-warning/40 bg-warning/10 p-3 text-sm"
        >
          <p className="flex items-center gap-2 font-semibold">
            <TrendingDown className="h-4 w-4" />
            {t("v1.opportunity.title", { amount: money(opp.potentialCents, currency) })}
          </p>
          {possible ? null : (
            <p className="mt-1 text-xs font-semibold" data-testid="v1-opportunity-status">
              {t(`v1.status.${opp.status}` as MessageKey, {
                amount: money(opp.declaredCents ?? 0, currency),
              })}
            </p>
          )}
          {opp.status === "refund_received" ? null : (
            <p className="mt-1 text-xs" data-testid="v1-opportunity-confirm">
              {t("v1.opportunity.confirm")}
            </p>
          )}
          {possible && visibleReasons(opp.reasons).length ? (
            <>
              <p className="mt-2 text-xs font-semibold">{t("v1.opportunity.reasons")}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
                {visibleReasons(opp.reasons).map((k) => (
                  <li key={k}>{t(k)}</li>
                ))}
              </ul>
            </>
          ) : null}
          <DeclareActions opportunityId={opp.id} status={opp.status} receiptId={receiptId} />
        </div>
      ) : item.onlinePrice ? (
        <p className="text-xs text-muted-foreground">{t("v1.opportunity.none")}</p>
      ) : null}
    </div>
  );
}

const RESULT_KEY: Record<string, MessageKey> = {
  simulation_disabled: "v1.simulate.disabled",
  not_watched: "v1.simulate.notWatched",
  invalid: "v1.simulate.invalid",
};

/** Formulaire de simulation : visible seulement quand le serveur confirme la simulation locale. */
export function SimulatePriceForm({ itemId, receiptId }: { itemId: string; receiptId: string }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const simulate = useServerFn(simulatePriceReadingV1);
  const [price, setPrice] = useState("");
  const [offset, setOffset] = useState("0");
  const m = useMutation({
    mutationFn: (v: { priceCents: number; dayOffset: number }) =>
      simulate({ data: { itemId, ...v } }),
    onSuccess: (r) => {
      if (r.status !== "done") toast.error(t(RESULT_KEY[r.status] ?? "v1.simulate.failed"));
      else if (r.alreadyToday) toast.warning(t("v1.simulate.alreadyToday"));
      else if (r.stopped) toast.error(t("v1.simulate.stopped"));
      else toast.success(t(r.opportunity ? "v1.simulate.doneOpportunity" : "v1.simulate.done"));
      void qc.invalidateQueries({ queryKey: ["v1-receipt", receiptId] });
      void qc.invalidateQueries({ queryKey: ["v1-notifications"] });
    },
    onError: () => toast.error(t("v1.simulate.failed")),
  });
  const priceId = `sim-price-${itemId}`;
  const dayId = `sim-day-${itemId}`;
  return (
    <form
      data-testid="v1-simulate"
      className="mt-2 space-y-2 rounded-2xl border border-dashed border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const priceCents = moneyToCents(price);
        const dayOffset = Number(offset);
        if (
          priceCents == null ||
          !Number.isInteger(dayOffset) ||
          dayOffset < 0 ||
          dayOffset > SIMULATED_MAX_DAY_OFFSET
        ) {
          toast.error(t("v1.simulate.invalid"));
          return;
        }
        m.mutate({ priceCents, dayOffset });
      }}
    >
      <p className="flex items-center gap-1 text-xs font-semibold">
        <FlaskConical className="h-3.5 w-3.5" />
        {t("v1.simulate.title")}
      </p>
      <p className="text-xs text-muted-foreground">{t("v1.simulate.note")}</p>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor={priceId} className="text-xs">
            {t("v1.simulate.price")}
          </Label>
          <Input
            id={priceId}
            inputMode="decimal"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={dayId} className="text-xs">
            {t("v1.simulate.day")}
          </Label>
          <Input
            id={dayId}
            type="number"
            min={0}
            max={SIMULATED_MAX_DAY_OFFSET}
            value={offset}
            onChange={(e) => setOffset(e.target.value)}
          />
        </div>
      </div>
      <Button type="submit" size="sm" variant="secondary" disabled={m.isPending}>
        {t("v1.simulate.submit")}
      </Button>
    </form>
  );
}
