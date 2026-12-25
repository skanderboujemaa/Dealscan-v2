import { Link, Navigate } from "@tanstack/react-router";
import { Bell, FileText, Home, ScanLine, ScrollText, UserRound, Wallet } from "lucide-react";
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
import { Tiki } from "./design-b";
import { Logo } from "./logo";

const TABS = [
  // Phase 9 : le Scanner est au centre (ordre du clavier = ordre visuel).
  { to: "/accueil", label: "nav.home", icon: Home },
  { to: "/tickets", label: "nav.tickets", icon: FileText },
  { to: "/", label: "nav.scanner", icon: ScanLine },
  { to: "/wallet", label: "nav.wallet", icon: Wallet },
  { to: "/politiques", label: "nav.policies", icon: ScrollText },
] as const satisfies readonly { to: string; label: MessageKey; icon: unknown }[];

/** wide : page dense (admin) sur ordinateur ; sinon colonne mobile centrée. */
export function AppShell({ children, title, wide = false }: { children: ReactNode; title?: string; wide?: boolean }) {
  const { user, loading } = useAuth();
  const { t, tn } = useLocale();
  const mode = useAppMode();
  const v1 = mode.dataModel === "v1";
  const fetchNotifications = useServerFn(getMyNotifications);
  const fetchV1Notifications = useServerFn(listMyNotificationsV1);
  // V1 : garde de consentement. Sans accord enregistré, seul l'écran de consentement s'affiche.
  const fetchConsent = useServerFn(getMyConsentV1);
  const consent = useQuery({ queryKey: ["v1-consent", user?.id], enabled: !!user && v1, queryFn: () => fetchConsent() });
  const consentOk = !v1 || consent.data?.privacyAccepted === true;
  // V1 : même clé que la page Notifications, pour que la pastille suive la lecture.
  const notifications = useQuery({ queryKey: v1 ? ["v1-notifications", user?.id] : ["notifications"], enabled: !!user && mode.ready && consentOk, queryFn: (): Promise<{ unread: number }> => (v1 ? fetchV1Notifications() : fetchNotifications()), staleTime: 60_000 });
  const unread = notifications.data?.unread ?? 0;
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-primary/20 border-t-primary" />
      </div>
    );
  }
  if (!user) return <Navigate to="/auth" />;

  return (
    <div className={wide ? "min-h-screen" : "ds-blobs min-h-screen"}>
    <div className={`mx-auto flex min-h-screen flex-col ${wide ? "max-w-6xl" : "max-w-lg"}`}>
      <header className="sticky top-0 z-20 flex items-center justify-between bg-background/85 px-4 py-3 backdrop-blur-md">
        <Link to="/" aria-label="DealScan" className="flex min-h-11 items-center rounded-2xl">
          <Logo />
        </Link>
        <div className="flex items-center gap-2">
          <Link to="/notifications" aria-label={unread > 0 ? tn("nav.notificationsUnread", unread) : t("nav.notifications")} className="relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-border bg-card text-foreground transition-colors hover:bg-accent">
            <Bell className="h-5 w-5" aria-hidden="true" />
            {unread > 0 ? <span aria-hidden="true" className="absolute right-2 top-2 h-3 w-3 rounded-full border-2 border-card bg-ds-pink" /> : null}
          </Link>
          <Link to="/profil" aria-label={t("nav.profile")} className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-border bg-card text-foreground transition-colors hover:bg-accent">
            <UserRound className="h-5 w-5" aria-hidden="true" />
          </Link>
        </div>
      </header>
      <main className="flex-1 px-4 pb-36 pt-4">
        {v1 && !consentOk ? (
          consent.data ? <V1ConsentGate /> : consent.isError ? <p role="alert" className="text-sm text-destructive">{t("common.error")}</p> : null
        ) : (
          <>
            {title ? <h1 className="mb-5 text-[28px] leading-tight">{title}</h1> : null}
            {children}
          </>
        )}
      </main>
      {/* Barre du bas : pilule flottante (h 70, marges 16/16/22) ; Scanner = gros bouton rond jaune surélevé. */}
      <nav aria-label={t("nav.main")} className="fixed inset-x-4 bottom-[calc(22px+env(safe-area-inset-bottom))] z-30 mx-auto max-w-[calc(32rem-2rem)]">
        <ul className="flex h-[70px] items-center justify-between gap-1 rounded-full border-2 border-border bg-card px-2.5 shadow-[0_6px_0_var(--ds-step)]">
          {TABS.map(({ to, label, icon: Icon }) => (
            <li key={to} className="flex shrink-0 justify-center">
              {to === "/" ? (
                <Link
                  to={to}
                  activeOptions={{ exact: true }}
                  data-testid="nav-scanner"
                  className="group -mt-10 flex h-[68px] w-[68px] flex-col items-center justify-center rounded-full border-[3px] border-ds-ink bg-ds-yellow text-ds-ink shadow-[0_6px_0_var(--ds-yellow-dark)] transition-transform hover:-translate-y-0.5 data-[status=active]:outline-3 data-[status=active]:outline-offset-2 data-[status=active]:outline-ds-violet"
                >
                  <Icon className="h-7 w-7" aria-hidden="true" />
                  <span className="sr-only">{t(label)}</span>
                </Link>
              ) : (
                <Link
                  to={to}
                  className="group flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full px-2.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground data-[status=active]:bg-primary data-[status=active]:px-3 data-[status=active]:text-primary-foreground"
                >
                  <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span className="sr-only group-data-[status=active]:not-sr-only group-data-[status=active]:whitespace-nowrap">{t(label)}</span>
                </Link>
              )}
            </li>
          ))}
        </ul>
      </nav>
    </div>
    </div>
  );
}

/** État vide ; mascot : Tiki remplace l'icône (jamais dans l'admin ni sur un écran d'erreur). */
export function EmptyState({ icon: Icon, title, text, children, mascot = false }: { icon: typeof Home; title: string; text: string; children?: ReactNode; mascot?: boolean }) {
  return (
    <div className="ds-card flex flex-col items-center border-dashed px-6 py-10 text-center">
      {mascot ? (
        <Tiki size={88} className="mb-3" />
      ) : (
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground">
          <Icon className="h-7 w-7" aria-hidden="true" />
        </div>
      )}
      <p className="font-display text-lg">{title}</p>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}
