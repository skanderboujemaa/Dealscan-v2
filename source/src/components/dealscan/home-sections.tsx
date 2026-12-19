import { Link } from "@tanstack/react-router";
import { ChevronRight, Eye, FileText, ScanLine, Wallet as WalletIcon } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/dealscan/app-shell";
import { useLocale } from "@/hooks/use-locale";
import type { HomeData } from "@/lib/home";

/** Home tab sections. Real data only; a null section is unavailable, never shown as zero. */
function Section({ title, icon: Icon, action, children }: { title: string; icon: typeof FileText; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-3xl border border-border bg-card p-5" aria-label={title}>
      <div className="mb-3 flex items-center gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-secondary text-secondary-foreground"><Icon className="h-4 w-4" /></span>
        <h2 className="flex-1 font-bold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Unavailable() {
  const { t } = useLocale();
  return <p className="text-sm italic text-muted-foreground">{t("home.unavailable")}</p>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string | undefined }) {
  return (
    <div className="rounded-2xl bg-muted/60 p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-0.5 font-bold ${tone ?? ""}`}>{value}</p>
    </div>
  );
}

function ReceiptsSection({ data }: { data: HomeData["receipts"] }) {
  const { t, tn, money, day, code } = useLocale();
  const title = t("home.receiptsTitle");
  if (!data) return <Section title={title} icon={FileText}><Unavailable /></Section>;
  if (data.total === 0) {
    return (
      <EmptyState icon={FileText} title={t("home.noReceiptsTitle")} text={t("home.noReceiptsText")}>
        <Link to="/" className="mt-4 inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"><ScanLine className="h-4 w-4" />{t("home.scan")}</Link>
      </EmptyState>
    );
  }
  return (
    <Section title={title} icon={FileText} action={<Link to="/tickets" className="text-sm font-medium text-primary">{t("home.seeAll")}</Link>}>
      <p className="text-sm font-semibold">{tn("home.receiptsCount", data.total)}</p>
      {data.processing > 0 || data.needsAction > 0 ? (
        <p className="mt-0.5 text-sm text-muted-foreground">
          {[data.processing > 0 ? t("home.processing", { n: data.processing }) : null, data.needsAction > 0 ? t("home.needsAction", { n: data.needsAction }) : null].filter(Boolean).join(" · ")}
        </p>
      ) : null}
      <ul className="mt-3 divide-y divide-border">
        {data.recent.map((r) => (
          <li key={r.id}>
            <Link to="/tickets/$receiptId" params={{ receiptId: r.id }} className="flex items-center gap-3 py-2.5">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{r.merchant ?? t("home.unknownMerchant")}</span>
                <span className="block truncate text-xs text-muted-foreground">{[day(r.date, { dateStyle: "medium" }), code("receiptStatus", r.status)].join(" · ")}</span>
              </span>
              {r.totalCents != null ? <span className="text-sm font-semibold">{money(r.totalCents, r.currency)}</span> : null}
              <ChevronRight className="h-4 w-4 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function PotentialSection({ data }: { data: HomeData["potential"] }) {
  const { t, money } = useLocale();
  const title = t("home.potentialTitle");
  if (!data) return <Section title={title} icon={WalletIcon}><Unavailable /></Section>;
  if (data.potentialCents === 0 && data.receivedCents === 0) {
    return <EmptyState icon={WalletIcon} title={t("home.noPotentialTitle")} text={t("home.noPotentialText")} />;
  }
  return (
    <Section title={title} icon={WalletIcon} action={<Link to="/wallet" className="text-sm font-medium text-primary">{t("home.openWallet")}</Link>}>
      <p className="text-xs text-muted-foreground">{t("home.potentialTotal")}</p>
      <p className="text-3xl font-extrabold tracking-tight">{money(data.potentialCents)}</p>
      <p className="mt-1 text-xs text-muted-foreground">{t("home.potentialNote")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Stat label={t("home.toConfirm")} value={money(data.toConfirmCents)} tone="text-warning" />
        <Stat label={t("home.eligible")} value={money(data.eligibleCents)} />
        <Stat label={t("home.claimInProgress")} value={money(data.claimInProgressCents)} />
        <Stat label={t("home.received")} value={money(data.receivedCents)} tone="text-success" />
      </div>
    </Section>
  );
}

function MonitoringSection({ data }: { data: HomeData["monitoring"] }) {
  const { t, tn, dateTime } = useLocale();
  const title = t("home.monitoringTitle");
  if (!data) return <Section title={title} icon={Eye}><Unavailable /></Section>;
  if (data.watched + data.identifying + data.suspended + data.problems === 0) {
    return <EmptyState icon={Eye} title={t("home.noMonitoringTitle")} text={t("home.noMonitoringText")} />;
  }
  return (
    <Section title={title} icon={Eye}>
      <p className="text-sm font-semibold">{tn("home.watched", data.watched)}</p>
      {data.drops > 0 ? <p className="mt-0.5 text-sm font-medium text-success">{tn("home.drops", data.drops)}</p> : null}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <Stat label={t("home.identifying")} value={String(data.identifying)} />
        <Stat label={t("home.suspended")} value={String(data.suspended)} tone={data.suspended ? "text-warning" : undefined} />
        <Stat label={t("home.problems")} value={String(data.problems)} tone={data.problems ? "text-warning" : undefined} />
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{data.nextCheckAt ? t("home.nextCheck", { date: dateTime(data.nextCheckAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("home.noNextCheck")}</p>
    </Section>
  );
}

export function HomeSections({ data }: { data: HomeData }) {
  return (
    <div className="space-y-3">
      <ReceiptsSection data={data.receipts} />
      <PotentialSection data={data.potential} />
      <MonitoringSection data={data.monitoring} />
    </div>
  );
}
