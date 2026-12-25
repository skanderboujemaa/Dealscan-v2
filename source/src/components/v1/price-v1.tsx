// Prix en ligne relevé et baisse possible d'une ligne de ticket (V1). Tout vient du serveur ; une baisse est
// toujours « à confirmer en magasin », jamais un remboursement.
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FlaskConical, Paperclip } from "lucide-react";
import { DollarBadge } from "@/components/dealscan/design-b";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { visibleReasons } from "@/lib/v1/notifications-v1";
import { canDeclare, isPossible } from "@/lib/v1/wallet-v1";
import { DeclareActions } from "./declare-v1";
import { moneyToCents } from "@/lib/v1/price-provider";
import { simulatePriceReadingV1, runDailyTaskNowV1 } from "@/lib/v1/prices-v1.functions";
import { simulatePriceProtectV1 } from "@/lib/v1/protect-v1.functions";
import type { SimulateProtectStatus } from "@/lib/v1/protect-v1";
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
    proofAdded?: boolean;
  } | null;
};

export function ItemPriceV1({
  item,
  currency,
  receiptId,
  autoOpen = false,
}: {
  item: ItemPrice;
  currency: string;
  receiptId: string;
  /** Ouvre directement le montant (réponse « Oui » au rappel). */
  autoOpen?: boolean;
}) {
  const { t, money, day } = useLocale();
  if (!item.watch) return null;
  const opp = item.opportunity && canDeclare(item.opportunity.status) ? item.opportunity : null;
  // Une ancienne « demande faite » (claim_in_progress) s'affiche comme une baisse possible, à confirmer en magasin.
  const possible = !!opp && isPossible(opp.status);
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
          className="rounded-[20px] border-2 border-ds-yellow-dark bg-ds-yellow-soft p-3 text-sm text-ds-ink"
        >
          <p className="flex items-center gap-3 font-display text-base">
            <DollarBadge size={36} />
            {t("v1.opportunity.title", { amount: money(opp.potentialCents, currency) })}
          </p>
          {possible ? null : (
            <p className="mt-1 text-xs font-semibold" data-testid="v1-opportunity-status">
              {t(`v1.status.${opp.status}` as MessageKey, {
                amount: money(opp.declaredCents ?? 0, currency),
              })}
            </p>
          )}
          {opp.status === "refund_received" && opp.proofAdded ? <ProofAddedBadge /> : null}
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
          <DeclareActions
            opportunityId={opp.id}
            status={opp.status}
            receiptId={receiptId}
            prefillCents={opp.declaredCents ?? opp.potentialCents}
            autoOpen={autoOpen}
          />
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

/** Outils de test : UN seul panneau replié en bas du détail, visible seulement quand le serveur confirme la
 * simulation locale. Les règles serveur sont celles du relevé simulé (un relevé par produit et par jour, etc.). */
const PROTECT_RESULT_KEY: Partial<Record<SimulateProtectStatus, MessageKey>> = {
  created: "v1.protect.result.created",
  already: "v1.protect.result.already",
  not_covered: "v1.protect.result.not_covered",
  outside_window: "v1.protect.result.outside_window",
  budget_exhausted: "v1.protect.result.budget_exhausted",
  simulation_disabled: "v1.simulate.disabled",
};

export function SimulationTools({
  items,
  receiptId,
}: {
  items: { id: string; description: string }[];
  receiptId: string;
}) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const simulate = useServerFn(simulatePriceReadingV1);
  const [itemId, setItemId] = useState(items[0]?.id ?? "");
  const [price, setPrice] = useState("");
  const [offset, setOffset] = useState("0");
  const m = useMutation({
    mutationFn: (v: { itemId: string; priceCents: number; dayOffset: number }) =>
      simulate({ data: v }),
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
  const simulateProtect = useServerFn(simulatePriceProtectV1);
  const protect = useMutation({
    mutationFn: (v: { itemId: string; dayOffset: number }) => simulateProtect({ data: v }),
    onSuccess: (r) => {
      toast[r.status === "created" ? "success" : r.status === "already" ? "warning" : "error"](
        t(PROTECT_RESULT_KEY[r.status] ?? "v1.simulate.failed"),
      );
      void qc.invalidateQueries({ queryKey: ["v1-notifications"] });
      void qc.invalidateQueries({ queryKey: ["v1-protect"] });
    },
    onError: () => toast.error(t("v1.simulate.failed")),
  });
  const id = `sim-${receiptId}`;
  return (
    <details
      data-testid="v1-test-tools"
      className="rounded-[28px] border-2 border-dashed border-border bg-card p-4"
    >
      <summary className="flex min-h-11 cursor-pointer items-center gap-1 text-sm font-semibold">
        <FlaskConical className="h-4 w-4" />
        {t("v1.tools.title")}
      </summary>
      <DailyTaskTool receiptId={receiptId} />
      {items.length ? (
        <form
          data-testid="v1-simulate"
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            const priceCents = moneyToCents(price);
            const dayOffset = Number(offset);
            if (
              !itemId ||
              priceCents == null ||
              !Number.isInteger(dayOffset) ||
              dayOffset < 0 ||
              dayOffset > SIMULATED_MAX_DAY_OFFSET
            ) {
              toast.error(t("v1.simulate.invalid"));
              return;
            }
            m.mutate({ itemId, priceCents, dayOffset });
          }}
        >
          <p className="text-xs text-muted-foreground">{t("v1.simulate.note")}</p>
          <div className="space-y-1">
            <Label htmlFor={`${id}-item`} className="text-xs">
              {t("v1.tools.item")}
            </Label>
            <select
              id={`${id}-item`}
              value={itemId}
              onChange={(e) => setItemId(e.target.value)}
              className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              {items.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.description}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label htmlFor={`${id}-price`} className="text-xs">
                {t("v1.simulate.price")}
              </Label>
              <Input
                id={`${id}-price`}
                inputMode="decimal"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-day`} className="text-xs">
                {t("v1.simulate.day")}
              </Label>
              <Input
                id={`${id}-day`}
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
          {/* Price Protect simulé (0009) : baisse financée par la marque, pour la ligne choisie. */}
          <div className="border-t border-dashed border-border pt-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="v1-simulate-protect"
              disabled={protect.isPending || !itemId}
              onClick={() => {
                const dayOffset = Number(offset);
                if (
                  !Number.isInteger(dayOffset) ||
                  dayOffset < 0 ||
                  dayOffset > SIMULATED_MAX_DAY_OFFSET
                ) {
                  toast.error(t("v1.simulate.invalid"));
                  return;
                }
                protect.mutate({ itemId, dayOffset });
              }}
            >
              {t("v1.protect.simulate")}
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">{t("v1.protect.simulateNote")}</p>
          </div>
        </form>
      ) : null}
    </details>
  );
}

/** « Lancer la tâche maintenant » : tâche quotidienne SIMULÉE (expiration, prix, baisses, rappels), journalisée. */
/**
 * « Lancer la tâche maintenant » (simulation locale seulement).
 * AVANT LE LANCEMENT : réserver ce bouton à l'admin (vérification côté serveur dans runDailyTaskNowV1),
 * voir « Avant le lancement » dans docs/DEVELOPMENT_STATUS.md. Aujourd'hui, tout compte local peut l'utiliser.
 */
function DailyTaskTool({ receiptId }: { receiptId: string }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const run = useServerFn(runDailyTaskNowV1);
  const [offset, setOffset] = useState("0");
  const m = useMutation({
    mutationFn: (dayOffset: number) => run({ data: { dayOffset } }),
    onSuccess: (r) => {
      if (r.status === "succeeded" || r.status === "failed")
        toast[r.status === "succeeded" ? "success" : "warning"](
          t(r.status === "succeeded" ? "v1.task.done" : "v1.task.doneWithErrors", {
            read: r.counters.pricesRead,
            drops: r.counters.opportunities,
            reminders: r.counters.reminders,
            expired: r.counters.watchesExpired + r.counters.opportunitiesExpired,
          }),
        );
      else
        toast.error(
          t(r.status === "already_running" ? "v1.task.alreadyRunning" : "v1.task.simulationOnly"),
        );
      void qc.invalidateQueries({ queryKey: ["v1-receipt", receiptId] });
      void qc.invalidateQueries({ queryKey: ["v1-receipts"] });
      void qc.invalidateQueries({ queryKey: ["v1-notifications"] });
    },
    onError: () => toast.error(t("v1.simulate.failed")),
  });
  const inputId = `task-${receiptId}`;
  return (
    <div
      className="mt-3 space-y-2 border-b border-dashed border-border pb-3"
      data-testid="v1-daily-task"
    >
      <p className="text-xs text-muted-foreground">{t("v1.task.note")}</p>
      <div className="flex items-end gap-2">
        <div className="w-44 space-y-1">
          <Label htmlFor={inputId} className="text-xs">
            {t("v1.simulate.day")}
          </Label>
          <Input
            id={inputId}
            type="number"
            min={0}
            max={SIMULATED_MAX_DAY_OFFSET}
            value={offset}
            onChange={(e) => setOffset(e.target.value)}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="v1-daily-task-run"
          disabled={m.isPending}
          onClick={() => {
            const d = Number(offset);
            if (!Number.isInteger(d) || d < 0 || d > SIMULATED_MAX_DAY_OFFSET) {
              toast.error(t("v1.simulate.invalid"));
              return;
            }
            m.mutate(d);
          }}
        >
          {t("v1.task.run")}
        </Button>
      </div>
    </div>
  );
}

/** Indicateur « Preuve ajoutée » (déclaration du client avec une preuve ; jamais un versement DealScan). */
export function ProofAddedBadge() {
  const { t } = useLocale();
  return (
    <span data-testid="v1-proof-added" className="ds-chip ds-chip-success mt-1">
      <Paperclip className="h-3 w-3" />
      {t("v1.proof.added")}
    </span>
  );
}
