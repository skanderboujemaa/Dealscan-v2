import { createFileRoute, Link, notFound, type ErrorComponentProps } from "@tanstack/react-router";
import { V1PolicyDetail } from "@/components/v1/policies-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { findPolicy } from "@/lib/v1/policies-v1";
import { getAppMode } from "@/lib/v1/receipts-v1.functions";
import { useSuspenseQuery } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell } from "@/components/dealscan/app-shell";
import { policiesQuery } from "@/lib/policies.queries";
import { POLICY_STATUS_LABELS } from "@/lib/policy-schema";
import { useLocale } from "@/hooks/use-locale";
import { intlLocale, translate } from "@/lib/i18n";
import { policyStartLabel } from "@/lib/policy-labels";

export const Route = createFileRoute("/politiques/$policyId")({
  loader: async ({ context, params }) => {
    // V1 : politique lue dans CA V4 (identifiant DPL-CA-…), sans requête de l'ancien moteur.
    if ((await getAppMode()).dataModel === "v1") {
      const v1 = findPolicy(params.policyId);
      if (!v1) throw notFound();
      return { merchant: v1.merchant };
    }
    const all = await context.queryClient.ensureQueryData(policiesQuery);
    const p = all.find((x) => x.id === params.policyId);
    if (!p) throw notFound();
    return { merchant: p.merchant };
  },
  head: ({
    loaderData,
    match: {
      context: { locale },
    },
  }) => ({
    meta: loaderData
      ? [
          {
            title: `${translate(locale, "policy.metaTitle", { merchant: loaderData.merchant })} — DealScan`,
          },
          {
            name: "description",
            content: translate(locale, "policy.metaDescription", { merchant: loaderData.merchant }),
          },
          {
            property: "og:title",
            content: `${translate(locale, "policy.ogTitle", { merchant: loaderData.merchant })} — DealScan`,
          },
          {
            property: "og:description",
            content: translate(locale, "policy.ogDescription", { merchant: loaderData.merchant }),
          },
          { property: "og:type", content: "article" },
          { name: "twitter:card", content: "summary_large_image" },
        ]
      : [
          { title: `${translate(locale, "policy.fallbackTitle")} — DealScan` },
          { name: "robots", content: "noindex" },
        ],
  }),
  errorComponent: PolicyError,
  notFoundComponent: PolicyNotFound,
  component: PolicyDetailRoute,
});

function PolicyDetailRoute() {
  const mode = useAppMode();
  const { policyId } = Route.useParams();
  if (!mode.ready) return null;
  return mode.dataModel === "v1" ? <V1PolicyDetail policyId={policyId} /> : <PolicyDetail />;
}

function PolicyError({ error }: ErrorComponentProps) {
  const { t } = useLocale();
  return (
    <AppShell>
      <p className="text-sm text-destructive">
        {error instanceof Error ? t("policy.loadFailed") : ""}
      </p>
    </AppShell>
  );
}

function PolicyNotFound() {
  const { t } = useLocale();
  return (
    <AppShell>
      <p>{t("policy.notFound")}</p>
      <Link to="/politiques" className="text-primary">
        {t("policy.back")}
      </Link>
    </AppShell>
  );
}

/** Null means unknown: shown as unknown, never as "none" or "no". */
function Unknown() {
  const { t } = useLocale();
  return <span className="italic text-muted-foreground">{t("common.unknown")}</span>;
}

function YesNo({ value }: { value: boolean | null | undefined }) {
  const { t } = useLocale();
  if (value == null) return <Unknown />;
  return <>{value ? t("common.yes") : t("common.no")}</>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-3 py-3 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function List({ items, empty }: { items: string[] | null | undefined; empty: string }) {
  const { t } = useLocale();
  if (items == null) return <p className="text-sm italic text-muted-foreground">{empty}</p>;
  if (items.length === 0)
    return <p className="text-sm text-muted-foreground">{t("policy.noneListed")}</p>;
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map((i) => (
        <li key={i} className="flex gap-2">
          <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />
          {i}
        </li>
      ))}
    </ul>
  );
}

function PolicyDetail() {
  const { policyId } = Route.useParams();
  const { data } = useSuspenseQuery(policiesQuery);
  const { t, tn, locale, code, day } = useLocale();
  const p = data.find((x) => x.id === policyId);
  if (!p) return null;
  const d = p.data;
  const st = POLICY_STATUS_LABELS[p.status];
  const warn = st?.tone !== "success";
  const startLabel = policyStartLabel(t, d.start);
  const pct = new Intl.NumberFormat(intlLocale(locale), {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const hasCompetitorRule =
    d.competitor_days != null ||
    d.competitor_window != null ||
    d.competitor_bonus_fraction != null ||
    d.competitor_conditions != null;
  const hasOtherRules =
    d.max_adjustments != null ||
    d.member_days != null ||
    d.electronics_days != null ||
    d.sale_purchase_days != null ||
    (d.excluded_regions ?? []).length > 0;
  const UNKNOWN = <Unknown />;

  return (
    <AppShell>
      <Link
        to="/politiques"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        {t("nav.policies")}
      </Link>
      <h1 className="text-2xl font-extrabold tracking-tight">{p.merchant}</h1>
      <div
        className={`mt-3 flex gap-2 rounded-2xl p-3 text-sm ${warn ? "bg-warning/12 text-foreground" : "bg-success/12"}`}
      >
        {warn ? (
          <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
        ) : (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
        )}
        <span>{warn ? t("policy.warn") : t("policy.ok")}</span>
      </div>
      {locale !== "fr" ? (
        <p className="mt-2 text-xs text-muted-foreground">{t("policy.sourceLanguage")}</p>
      ) : null}

      <section className="mt-5 ds-card px-5">
        <dl className="divide-y divide-border">
          <Row label={t("policy.postPurchase")}>
            <YesNo value={d.post_purchase} />
          </Row>
          <Row label={t("policy.delay")}>
            {d.days != null ? `${tn("policies.days", d.days)} ${startLabel}` : UNKNOWN}
          </Row>
          <Row label={t("policy.channels")}>
            {d.channels && d.channels.length > 0
              ? d.channels.map((c) => code("channel", c)).join(", ")
              : UNKNOWN}
          </Row>
          <Row label={t("policy.ownPrice")}>
            <YesNo value={d.own_price} />
          </Row>
          <Row label={t("policy.competitor")}>
            <YesNo value={d.competitor_price} />
          </Row>
          <Row label={t("policy.perishables")}>
            <YesNo value={d.perishables} />
          </Row>
          <Row label={t("policy.refundMethod")}>{d.refund_method ?? UNKNOWN}</Row>
          <Row label={t("policy.claim")}>{d.claim ?? UNKNOWN}</Row>
          <Row label={t("policy.reviewDate")}>
            {p.reviewDate ? day(p.reviewDate, { dateStyle: "long" }) : UNKNOWN}
          </Row>
        </dl>
      </section>

      <section className="mt-4 ds-card p-5">
        <h2 className="mb-3 font-bold">{t("policy.conditions")}</h2>
        <List items={d.conditions} empty={t("policy.conditionsUnknown")} />
      </section>
      <section className="mt-4 ds-card p-5">
        <h2 className="mb-3 font-bold text-destructive">{t("policy.exclusions")}</h2>
        <List items={d.exclusions} empty={t("policy.exclusionsUnknown")} />
      </section>
      {hasOtherRules ? (
        <section className="mt-4 ds-card px-5" aria-label={t("policy.otherRules")}>
          <h2 className="pt-5 font-bold">{t("policy.otherRules")}</h2>
          <dl className="divide-y divide-border">
            {d.max_adjustments != null ? (
              <Row label={t("policy.maxAdjustments")}>{d.max_adjustments}</Row>
            ) : null}
            {d.member_days != null ? (
              <Row label={t("policy.memberDays")}>{tn("policies.days", d.member_days)}</Row>
            ) : null}
            {d.electronics_days != null ? (
              <Row label={t("policy.electronicsDays")}>
                {tn("policies.days", d.electronics_days)}
              </Row>
            ) : null}
            {d.sale_purchase_days != null ? (
              <Row label={t("policy.salePurchaseDays")}>
                {tn("policies.days", d.sale_purchase_days)}
              </Row>
            ) : null}
            {(d.excluded_regions ?? []).length > 0 ? (
              <Row label={t("policy.excludedRegions")}>{(d.excluded_regions ?? []).join(", ")}</Row>
            ) : null}
          </dl>
        </section>
      ) : null}
      {hasCompetitorRule ? (
        <section className="mt-4 ds-card p-5" aria-label={t("policy.competitorRule")}>
          <h2 className="font-bold">{t("policy.competitorRule")}</h2>
          <p className="mt-1 text-xs text-muted-foreground">{t("policy.competitorRuleNote")}</p>
          <dl className="divide-y divide-border">
            <Row label={t("policy.competitorDays")}>
              {d.competitor_days != null ? tn("policies.days", d.competitor_days) : UNKNOWN}
              {d.competitor_window ? ` · ${code("policy.window", d.competitor_window)}` : ""}
            </Row>
            {d.competitor_bonus_fraction != null ? (
              <Row label={t("policy.competitorBonus")}>
                {pct.format(d.competitor_bonus_fraction)}
              </Row>
            ) : null}
          </dl>
          <h3 className="mb-2 mt-3 text-sm font-semibold">{t("policy.competitorConditions")}</h3>
          <List items={d.competitor_conditions} empty={t("policy.conditionsUnknown")} />
        </section>
      ) : null}
      {d.notes ? (
        <section className="mt-4 rounded-[20px] border border-border bg-ds-yellow-soft p-5 text-sm text-ds-ink">
          <h2 className="mb-1 font-bold">{t("policy.notes")}</h2>
          {d.notes}
        </section>
      ) : null}
      <section className="mt-4 ds-card p-5">
        <h2 className="mb-3 font-bold">{t("policy.sources")}</h2>
        {(d.source_urls ?? []).length === 0 ? (
          UNKNOWN
        ) : (
          <ul className="space-y-2 text-sm">
            {(d.source_urls ?? []).map((u) => (
              <li key={u}>
                <a
                  href={u}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 break-all text-primary hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                  {new URL(u).hostname}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </AppShell>
  );
}
