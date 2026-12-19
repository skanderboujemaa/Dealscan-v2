import { createFileRoute } from "@tanstack/react-router";
import { Megaphone, Newspaper, Sparkles, TrendingDown } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";

export const Route = createFileRoute("/accueil")({
  head: () => ({
    meta: [
      { title: "Accueil — DealScan" },
      { name: "description", content: "Nouveautés, actualités et baisses de prix de la semaine sur DealScan." },
      { property: "og:title", content: "Accueil — DealScan" },
      { property: "og:description", content: "Nouveautés et actualités DealScan." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: HomePage,
});

const SECTIONS = [
  { icon: Sparkles, title: "Nouveautés", text: "Les nouvelles fonctions de DealScan apparaîtront ici." },
  { icon: Newspaper, title: "Actualités", text: "Les changements de politiques des enseignes seront annoncés ici." },
  { icon: TrendingDown, title: "Baisses de la semaine", text: "Les baisses vérifiées s'afficheront dès que la surveillance des prix sera active." },
  { icon: Megaphone, title: "Offres partenaires", text: "Aucune offre partenaire pour le moment." },
];

function HomePage() {
  return (
    <AppShell title="Accueil">
      <div className="space-y-3">
        {SECTIONS.map(({ icon: Icon, title, text }) => (
          <section key={title} className="flex gap-4 rounded-3xl border border-border bg-card p-5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-secondary text-secondary-foreground"><Icon className="h-5 w-5" /></span>
            <div className="min-w-0">
              <h2 className="font-bold">{title}</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">{text}</p>
            </div>
          </section>
        ))}
      </div>
    </AppShell>
  );
}
