import { createFileRoute, Link, type ErrorComponentProps } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ChevronRight, Search } from "lucide-react";
import { AppShell, EmptyState } from "@/components/dealscan/app-shell";
import { Input } from "@/components/ui/input";
import { policiesQuery } from "@/lib/policies.queries";
import { CHANNEL_LABELS, POLICY_STATUS_LABELS } from "@/lib/policy-schema";

const search = z.object({
  q: z.string().optional(),
  channel: z.string().optional(),
  status: z.string().optional(),
});

export const Route = createFileRoute("/politiques/")({
  validateSearch: search,
  loader: ({ context }) => context.queryClient.ensureQueryData(policiesQuery),
  head: () => ({
    meta: [
      { title: "Politiques d'ajustement de prix — DealScan" },
      { name: "description", content: "Consultez les politiques d'ajustement de prix des enseignes canadiennes : délais, conditions, exclusions et sources officielles." },
      { property: "og:title", content: "Politiques d'ajustement de prix — DealScan" },
      { property: "og:description", content: "Délais, conditions et exclusions des enseignes canadiennes." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  errorComponent: ({ error }: ErrorComponentProps) => (
    <AppShell title="Politiques"><p className="text-sm text-destructive">{error instanceof Error ? "Impossible de charger les politiques." : ""}</p></AppShell>
  ),
  notFoundComponent: () => <AppShell title="Politiques"><p>Introuvable.</p></AppShell>,
  component: PoliciesPage,
});

function Chip({ active, children, onClick }: { active: boolean; children: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-muted-foreground hover:text-foreground"}`}>
      {children}
    </button>
  );
}

function PoliciesPage() {
  const { data } = useSuspenseQuery(policiesQuery);
  const { q = "", channel, status } = Route.useSearch();
  const navigate = Route.useNavigate();
  const set = (patch: Partial<z.infer<typeof search>>) => void navigate({ to: ".", search: (prev) => ({ ...prev, ...patch }), replace: true });

  const term = q.trim().toLocaleLowerCase("fr");
  const list = data.filter((p) =>
    (!term || p.merchant.toLocaleLowerCase("fr").includes(term)) &&
    (!channel || (p.data.channels ?? []).includes(channel)) &&
    (!status || p.status === status),
  );

  return (
    <AppShell title="Politiques">
      <p className="-mt-3 mb-4 text-sm text-muted-foreground">{data.length} enseignes documentées au Canada</p>
      <div className="relative">
        <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => set({ q: e.target.value || undefined })} placeholder="Rechercher une enseigne" aria-label="Rechercher une enseigne" className="h-12 rounded-2xl pl-10" />
      </div>
      <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
        <Chip active={!channel && !status} onClick={() => set({ channel: undefined, status: undefined })}>Toutes</Chip>
        <Chip active={channel === "store"} onClick={() => set({ channel: channel === "store" ? undefined : "store" })}>Magasin</Chip>
        <Chip active={channel === "online"} onClick={() => set({ channel: channel === "online" ? undefined : "online" })}>En ligne</Chip>
        <Chip active={status === "confirmed_scope"} onClick={() => set({ status: status === "confirmed_scope" ? undefined : "confirmed_scope" })}>Confirmées</Chip>
        <Chip active={status === "confirmed_with_review"} onClick={() => set({ status: status === "confirmed_with_review" ? undefined : "confirmed_with_review" })}>À confirmer</Chip>
      </div>
      {list.length === 0 ? (
        <div className="mt-5"><EmptyState icon={Search} title="Aucune enseigne trouvée" text="Essayez un autre nom ou retirez les filtres." /></div>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {list.map((p) => {
            const st = POLICY_STATUS_LABELS[p.status];
            return (
              <li key={p.id}>
                <Link to="/politiques/$policyId" params={{ policyId: p.id }} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-border bg-card p-4 transition-shadow hover:shadow-elegant">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-secondary text-base font-extrabold text-secondary-foreground">{p.merchant.slice(0, 1)}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{p.merchant}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {p.data.days != null ? `${p.data.days} jours` : "Délai inconnu"}
                      {" · "}
                      {(p.data.channels ?? []).length > 0 ? (p.data.channels ?? []).map((c) => CHANNEL_LABELS[c] ?? c).join(", ") : "Canaux inconnus"}
                    </span>
                  </span>
                  <span className="flex items-center gap-1">
                    {st ? <span className={`hidden rounded-full px-2 py-0.5 text-[11px] font-semibold sm:inline ${st.tone === "success" ? "bg-success/15 text-success" : "bg-warning/15 text-warning"}`}>{st.label}</span> : null}
                    {st?.tone === "warning" ? <span className="h-2 w-2 rounded-full bg-warning sm:hidden" aria-label="À confirmer" /> : null}
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </AppShell>
  );
}
