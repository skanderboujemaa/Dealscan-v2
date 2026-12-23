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
import { Logo } from "./logo";

const TABS = [
  { to: "/accueil", label: "nav.home", icon: Home },
  { to: "/", label: "nav.scanner", icon: ScanLine },
  { to: "/tickets", label: "nav.tickets", icon: FileText },
  { to: "/wallet", label: "nav.wallet", icon: Wallet },
  { to: "/politiques", label: "nav.policies", icon: ScrollText },
] as const satisfies readonly { to: string; label: MessageKey; icon: unknown }[];

export function AppShell({ children, title }: { children: ReactNode; title?: string }) {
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
    <div className="mx-auto flex min-h-screen max-w-lg flex-col bg-background">
      <header className="sticky top-0 z-20 flex items-center justify-between border-b border-border/60 bg-background/85 px-4 py-3 backdrop-blur-md">
        <Link to="/" aria-label="DealScan">
          <Logo />
        </Link>
        <div className="flex items-center gap-1">
          <Link to="/notifications" aria-label={unread > 0 ? tn("nav.notificationsUnread", unread) : t("nav.notifications")} className="relative rounded-full p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
            <Bell className="h-5 w-5" />
            {unread > 0 ? <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-destructive" /> : null}
          </Link>
          <Link to="/profil" aria-label={t("nav.profile")} className="rounded-full p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground">
            <UserRound className="h-5 w-5" />
          </Link>
        </div>
      </header>
      <main className="flex-1 px-4 pb-28 pt-5">
        {v1 && !consentOk ? (
          consent.data ? <V1ConsentGate /> : consent.isError ? <p role="alert" className="text-sm text-destructive">{t("common.error")}</p> : null
        ) : (
          <>
            {title ? <h1 className="mb-5 text-2xl font-extrabold tracking-tight">{title}</h1> : null}
            {children}
          </>
        )}
      </main>
      <nav aria-label={t("nav.main")} className="fixed inset-x-0 bottom-0 z-30 mx-auto max-w-lg border-t border-border/60 bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md">
        <ul className="grid grid-cols-5">
          {TABS.map(({ to, label, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                activeOptions={{ exact: to === "/" }}
                className="group flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium text-muted-foreground transition-colors data-[status=active]:text-primary"
              >
                <Icon className="h-5 w-5 transition-transform group-data-[status=active]:scale-110" />
                {t(label)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text, children }: { icon: typeof Home; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-3xl border border-dashed border-border bg-card px-6 py-12 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground">
        <Icon className="h-7 w-7" />
      </div>
      <p className="font-semibold">{title}</p>
      <p className="mt-1 max-w-xs text-sm text-muted-foreground">{text}</p>
      {children}
    </div>
  );
}
