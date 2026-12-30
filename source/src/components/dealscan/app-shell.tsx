import { Link, Navigate } from "@tanstack/react-router";
import { Bell, Home, UserRound } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { ReactNode } from "react";
import { getMyNotifications } from "@/lib/opportunities.functions";
import { listMyNotificationsV1 } from "@/lib/v1/prices-v1.functions";
import { getMyConsentV1 } from "@/lib/v1/privacy.functions";
import { V1ConsentGate } from "@/components/v1/consent-v1";
import { useAppMode } from "@/hooks/use-app-mode";
import { useAuth } from "@/hooks/use-auth";
import { useLocale } from "@/hooks/use-locale";
import type { MessageKey } from "@/lib/i18n";
import { initials } from "@/lib/display-name";
import { DMark, TabIcon } from "./brand-d";
import { Logo } from "./logo";

const TABS = [
  // Phase 10 : ordre des maquettes. Libellés toujours visibles ; onglet actif = icône pleine et libellé violets.
  { to: "/accueil", label: "nav.home", icon: "home" },
  { to: "/", label: "nav.scanner", icon: "scan" },
  { to: "/tickets", label: "nav.tickets", icon: "tickets" },
  { to: "/wallet", label: "nav.wallet", icon: "wallet" },
  { to: "/politiques", label: "nav.policies", icon: "policies" },
] as const satisfies readonly { to: string; label: MessageKey; icon: string }[];

/** Titre de page : la partie « accent » (si elle est dans le titre) est en violet, comme sur les maquettes. */
function PageTitle({ title, accent }: { title: string; accent?: string | undefined }) {
  const i = accent ? title.lastIndexOf(accent) : -1;
  return (
    <h1
      className={`mb-4 text-[34px] leading-tight tracking-tight ${accent && accent === title ? "font-bold text-primary" : "font-medium"}`}
    >
      {i >= 0 && accent ? (
        <>
          {title.slice(0, i)}
          <span className="font-bold text-primary">{accent}</span>
          {title.slice(i + accent.length)}
        </>
      ) : (
        title
      )}
    </h1>
  );
}

/** wide : page dense (admin) sur ordinateur ; sinon colonne mobile centrée. */
export function AppShell({
  children,
  title,
  accent,
  wide = false,
}: {
  children: ReactNode;
  title?: string | undefined;
  accent?: string | undefined;
  wide?: boolean;
}) {
  const { user, loading } = useAuth();
  const { t, tn } = useLocale();
  const mode = useAppMode();
  const v1 = mode.dataModel === "v1";
  const fetchNotifications = useServerFn(getMyNotifications);
  const fetchV1Notifications = useServerFn(listMyNotificationsV1);
  // V1 : garde de consentement. Sans accord enregistré, seul l'écran de consentement s'affiche.
  const fetchConsent = useServerFn(getMyConsentV1);
  const consent = useQuery({
    queryKey: ["v1-consent", user?.id],
    enabled: !!user && v1,
    queryFn: () => fetchConsent(),
  });
  const consentOk = !v1 || consent.data?.privacyAccepted === true;
  // V1 : même clé que la page Notifications, pour que la pastille suive la lecture.
  const notifications = useQuery({
    queryKey: v1 ? ["v1-notifications", user?.id] : ["notifications"],
    enabled: !!user && mode.ready && consentOk,
    queryFn: (): Promise<{ unread: number }> =>
      v1 ? fetchV1Notifications() : fetchNotifications(),
    staleTime: 60_000,
  });
  const unread = notifications.data?.unread ?? 0;
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary/20 border-t-primary" />
      </div>
    );
  }
  if (!user) return <Navigate to="/auth" />;

  const who = initials(user);
  return (
    <div className="min-h-screen bg-background">
      <div className={`mx-auto flex min-h-screen flex-col ${wide ? "max-w-6xl" : "max-w-lg"}`}>
        <header className="sticky top-0 z-20 flex h-[68px] items-center justify-between bg-background/90 px-4 backdrop-blur-md">
          <Link
            to="/accueil"
            aria-label="DealScan"
            className="flex min-h-11 items-center rounded-2xl"
          >
            <Logo />
          </Link>
          <div className="flex items-center gap-2">
            <Link
              to="/notifications"
              aria-label={
                unread > 0 ? tn("nav.notificationsUnread", unread) : t("nav.notifications")
              }
              className="relative flex h-11 w-11 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent"
            >
              <Bell className="h-[26px] w-[26px]" strokeWidth={1.9} aria-hidden="true" />
              {unread > 0 ? (
                <span
                  aria-hidden="true"
                  data-testid="unread-dot"
                  className="absolute right-[7px] top-[6px] h-[11px] w-[11px] rounded-full bg-ds-pink"
                />
              ) : null}
            </Link>
            <Link
              to="/profil"
              aria-label={t("nav.profile")}
              data-testid="nav-avatar"
              className="ml-2 flex h-12 w-12 items-center justify-center rounded-full bg-white text-base font-bold text-foreground shadow-[0_2px_10px_rgba(74,11,168,0.08)] transition-colors hover:bg-accent"
            >
              {who ? (
                <span aria-hidden="true">{who}</span>
              ) : (
                <UserRound className="h-5 w-5" aria-hidden="true" />
              )}
            </Link>
          </div>
        </header>
        <main className="flex-1 px-4 pb-32 pt-0">
          {v1 && !consentOk ? (
            consent.data ? (
              <V1ConsentGate />
            ) : consent.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {t("common.error")}
              </p>
            ) : null
          ) : (
            <>
              {title ? <PageTitle title={title} accent={accent} /> : null}
              {children}
            </>
          )}
        </main>
        {/* Barre du bas : 5 onglets, libellés toujours visibles, cibles ≥ 44 px. */}
        <nav
          aria-label={t("nav.main")}
          className="fixed inset-x-0 bottom-0 z-30 bg-background/95 pb-[calc(10px+env(safe-area-inset-bottom))] backdrop-blur-md"
        >
          <ul className="mx-auto grid h-[64px] max-w-lg grid-cols-5 items-stretch px-1">
            {TABS.map(({ to, label, icon }) => (
              <li key={to} className="flex justify-center">
                <Link
                  to={to}
                  activeOptions={{ exact: to === "/" }}
                  data-testid={to === "/" ? "nav-scanner" : undefined}
                  className="group flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-1 rounded-xl px-0.5 text-center text-[13px] font-medium tracking-tight text-foreground transition-colors hover:text-primary data-[status=active]:font-bold data-[status=active]:text-primary"
                >
                  {({ isActive }: { isActive: boolean }) => (
                    <>
                      <TabIcon name={icon} active={isActive} />
                      <span className="whitespace-nowrap">{t(label)}</span>
                    </>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

/** État vide ; mascot : le petit « D » (sans animation) remplace l'icône. Plus de mascotte (phase 10). */
export function EmptyState({
  icon: Icon,
  title,
  text,
  children,
  mascot = false,
}: {
  icon: typeof Home;
  title: string;
  text: string;
  children?: ReactNode;
  mascot?: boolean;
}) {
  return (
    <div className="ds-card flex flex-col items-center px-6 py-10 text-center">
      {mascot ? (
        <DMark size={44} light={false} className="mb-3" />
      ) : (
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground">
          <Icon className="h-7 w-7" aria-hidden="true" />
        </div>
      )}
      <p className="text-lg font-semibold">{title}</p>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}
