// Page Politiques V1 : la bibliothèque CA V4 en lecture seule (FR/EN). Inconnu = affiché comme inconnu.
// DealScan ne dit jamais si un achat donne droit à un ajustement : c'est à confirmer en magasin.
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ArrowLeft, ChevronDown, ChevronRight, ExternalLink, Search } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Input } from "@/components/ui/input";
import { MapleLeaf, StoreBadge } from "@/components/dealscan/brand-d";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { CA_V4, findPolicy, searchPolicies, type V1Policy } from "@/lib/v1/policies-v1";
import { policyText, policyTextUntranslated } from "@/lib/v1/policy-text";

type T = ReturnType<typeof useLocale>["t"];

const statusKey = (s: V1Policy["status"]): MessageKey =>
  s ? `v1.policies.status.${s}` : "v1.policies.status.unknown";
const yesNo = (t: T, v: boolean | null) =>
  t(v === true ? "v1.policies.yes" : v === false ? "v1.policies.no" : "v1.policies.unknown");

function windowText(t: T, p: V1Policy) {
  if (p.days == null) return t("v1.policies.daysUnknown");
  return t("v1.policies.window", {
    days: p.days,
    start: t(p.start ? `v1.policies.start.${p.start}` : "v1.policies.start.unknown"),
  });
}

function StatusBadge({
  status,
  compact = false,
}: {
  status: V1Policy["status"];
  compact?: boolean;
}) {
  const { t } = useLocale();
  if (compact)
    return (
      <span
        className={`text-[11px] font-medium ${status === "confirmed_scope" ? "text-ds-success-text" : "text-muted-foreground"}`}
      >
        {t(statusKey(status))}
      </span>
    );
  const tone = status === "confirmed_scope" ? "ds-chip-success" : "ds-chip-yellow";
  return <span className={`ds-chip ${tone}`}>{t(statusKey(status))}</span>;
}

export function V1PoliciesPage() {
  const { t } = useLocale();
  const [q, setQ] = useState("");
  const list = searchPolicies(CA_V4.policies, q);
  return (
    <AppShell title={t("nav.policies")} accent={t("nav.policies")}>
      <div data-testid="v1-policies" className="space-y-3">
        <p className="-mt-4 pb-1 text-[20px] font-bold leading-tight text-foreground">
          {t("v1.policies.subtitle")}
        </p>
        {/* Pays : la bibliothèque CA V4 ne couvre que le Canada (un seul choix, rien d'autre ne change). */}
        <div className="relative">
          <label htmlFor="v1-policies-country" className="sr-only">
            {t("v1.policies.country")}
          </label>
          <MapleLeaf
            size={22}
            className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2"
          />
          <select
            id="v1-policies-country"
            data-testid="v1-policies-country"
            value="CA"
            onChange={() => undefined}
            className="h-12 w-full appearance-none rounded-[14px] border border-border bg-card pl-[52px] pr-10 text-[17px] font-bold text-foreground shadow-[var(--ds-shadow-step)]"
          >
            <option value="CA">{t("v1.policies.canada")}</option>
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-4 top-1/2 h-5 w-5 -translate-y-1/2 text-foreground"
            strokeWidth={2.4}
            aria-hidden="true"
          />
        </div>
        <div className="relative">
          <Search
            className="absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label={t("v1.policies.search")}
            placeholder={t("v1.policies.search")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="h-12 rounded-[14px] bg-card pl-12 text-[16px]"
          />
        </div>
        {list.length ? (
          <ul className="space-y-2.5">
            {list.map((p) => (
              <li key={p.id}>
                <Link
                  to="/politiques/$policyId"
                  params={{ policyId: p.id }}
                  className="flex items-center gap-3.5 ds-card py-2.5 pl-3.5 pr-3"
                  data-testid="v1-policy-row"
                >
                  <StoreBadge name={p.merchant} size={48} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[18px] font-bold leading-tight">{p.merchant}</p>
                    <p className="text-[15px] leading-tight text-foreground">
                      {t("v1.policies.consult")}
                    </p>
                    <StatusBadge status={p.status} compact />
                  </div>
                  <ChevronRight
                    className="h-5 w-5 text-foreground"
                    strokeWidth={2.6}
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            icon={Search}
            title={t("v1.policies.none")}
            text={t("v1.policies.noneText")}
          />
        )}
        {/* Mentions de la bibliothèque, en petit, sous la liste (la maquette n'en a pas). */}
        <p className="pt-1 text-[11px] leading-snug text-muted-foreground">
          {t("v1.policies.intro")}
        </p>
        <p className="text-[11px] text-muted-foreground" data-testid="v1-policies-count">
          {t("v1.policies.count", { n: list.length, version: CA_V4.version ?? "?" })}
        </p>
      </div>
    </AppShell>
  );
}

function Phrases({ title, items }: { title: MessageKey; items: string[] }) {
  const { t, locale } = useLocale();
  if (!items.length) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">{t(title)}</h3>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm text-muted-foreground">
        {items.map((c) => (
          <li key={c} lang={policyTextUntranslated(locale, c) ? "fr" : undefined}>
            {policyText(locale, c)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({ label, children }: { label: MessageKey; children: React.ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="flex justify-between gap-4 text-sm">
      <span className="text-muted-foreground">{t(label)}</span>
      <span className="text-right font-medium">{children}</span>
    </div>
  );
}

export function V1PolicyDetail({ policyId }: { policyId: string }) {
  const { t, locale, day } = useLocale();
  const p = findPolicy(policyId);
  const back = (
    <Link
      to="/politiques"
      className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground"
    >
      <ArrowLeft className="h-4 w-4" />
      {t("v1.policies.back")}
    </Link>
  );
  if (!p)
    return (
      <AppShell title={t("nav.policies")}>
        {back}
        <p data-testid="v1-policy-missing">{t("v1.policies.notFound")}</p>
      </AppShell>
    );
  const extra: [MessageKey, number | null][] = [
    ["v1.policies.electronicsDays", p.electronicsDays],
    ["v1.policies.salePurchaseDays", p.salePurchaseDays],
    ["v1.policies.competitorDays", p.competitorDays],
  ];
  return (
    <AppShell title={p.merchant}>
      {back}
      <div data-testid="v1-policy-detail" className="space-y-4">
        <section className="space-y-3 ds-card p-5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={p.status} />
            {p.reviewDate ? (
              <span className="text-xs text-muted-foreground">
                {t("v1.policies.reviewDate", { date: day(p.reviewDate) })}
              </span>
            ) : null}
          </div>
          <p className="font-semibold">{windowText(t, p)}</p>
          {p.memberDays != null ? (
            <p className="text-sm">{t("v1.policies.memberDays", { days: p.memberDays })}</p>
          ) : null}
          {extra.map(([k, v]) =>
            v != null ? (
              <p key={k} className="text-sm">
                {t(k, { days: v })}
              </p>
            ) : null,
          )}
          <Row label="v1.policies.channels">
            {p.channels.length
              ? p.channels.map((c) => t(`v1.policies.channel.${c}` as MessageKey)).join(", ")
              : t("v1.policies.unknown")}
          </Row>
          <Row label="v1.policies.ownPrice">{yesNo(t, p.ownPrice)}</Row>
          <Row label="v1.policies.competitorPrice">{yesNo(t, p.competitorPrice)}</Row>
          {p.maxAdjustments != null ? (
            <Row label="v1.policies.maxAdjustments">{p.maxAdjustments}</Row>
          ) : null}
          {p.excludedRegions.length ? (
            <Row label="v1.policies.excludedRegions">{p.excludedRegions.join(", ")}</Row>
          ) : null}
        </section>
        <section className="space-y-3 ds-card p-5">
          <Phrases title="v1.policies.conditions" items={p.conditions} />
          <Phrases title="v1.policies.exclusions" items={p.exclusions} />
          <Phrases title="v1.policies.competitorConditions" items={p.competitorConditions} />
          {p.claim ? (
            <div>
              <h3 className="text-sm font-semibold">{t("v1.policies.claim")}</h3>
              <p
                className="mt-1 text-sm text-muted-foreground"
                lang={policyTextUntranslated(locale, p.claim) ? "fr" : undefined}
              >
                {policyText(locale, p.claim)}
              </p>
            </div>
          ) : null}
          {p.notes ? (
            <div>
              <h3 className="text-sm font-semibold">
                {t("v1.policies.notes")}
                {locale === "en" ? ` ${t("v1.policies.inFrench")}` : ""}
              </h3>
              <p
                className="mt-1 text-sm text-muted-foreground"
                lang="fr"
                data-testid="v1-policy-notes"
              >
                {p.notes}
              </p>
            </div>
          ) : null}
        </section>
        {p.sourceUrls.length ? (
          <section className="space-y-2 ds-card p-5">
            <h3 className="text-sm font-semibold">{t("v1.policies.sources")}</h3>
            {p.sourceUrls.map((u) => (
              <a
                key={u}
                href={u}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 break-all text-xs text-primary underline"
              >
                <ExternalLink className="h-3 w-3 shrink-0" />
                {new URL(u).hostname}
              </a>
            ))}
          </section>
        ) : null}
        <p className="text-xs text-muted-foreground">{t("v1.policies.readOnly")}</p>
      </div>
    </AppShell>
  );
}
