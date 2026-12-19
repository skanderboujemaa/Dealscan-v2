import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { ScanLine, ShieldCheck, TrendingDown, Wallet } from "lucide-react";
import { AppShell } from "@/components/dealscan/app-shell";
import { LogoMark } from "@/components/dealscan/logo";
import { ScanSheet } from "@/components/dealscan/scan-sheet";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Scanner un ticket — DealScan" },
      { name: "description", content: "Scannez votre ticket de caisse et DealScan surveille les baisses de prix pour vous." },
      { property: "og:title", content: "Scanner un ticket — DealScan" },
      { property: "og:description", content: "Un ticket scanné, des dollars à la clé." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ScannerPage,
});

function ScannerPage() {
  const [open, setOpen] = useState(false);
  return (
    <AppShell>
      <section className="flex min-h-[68vh] flex-col items-center justify-center text-center">
        <div className="relative mb-8">
          <div className="absolute inset-0 -z-10 scale-150 rounded-full bg-gradient-primary opacity-20 blur-3xl" />
          <LogoMark className="h-24 w-24 drop-shadow-xl" />
        </div>
        <h1 className="max-w-xs text-3xl font-extrabold leading-tight tracking-tight">
          Un ticket scanné, <span className="text-primary">des dollars à la clé.</span>
        </h1>
        <p className="mt-3 max-w-xs text-muted-foreground">
          Nous surveillons les prix après votre achat et vous aidons à récupérer la différence.
        </p>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-10 inline-flex items-center gap-3 rounded-full bg-gradient-primary px-9 py-4 text-lg font-bold text-primary-foreground shadow-elegant transition-transform hover:scale-[1.03] active:scale-[0.98]"
        >
          <ScanLine className="h-6 w-6" />
          Scanner un ticket
        </button>
        <ul className="mt-12 grid w-full grid-cols-3 gap-3 text-xs text-muted-foreground">
          <li className="flex flex-col items-center gap-1.5"><TrendingDown className="h-5 w-5 text-primary" />Baisses de prix surveillées</li>
          <li className="flex flex-col items-center gap-1.5"><ShieldCheck className="h-5 w-5 text-primary" />Politiques vérifiées</li>
          <li className="flex flex-col items-center gap-1.5"><Wallet className="h-5 w-5 text-primary" />Remboursements suivis</li>
        </ul>
      </section>
      <ScanSheet open={open} onOpenChange={setOpen} />
    </AppShell>
  );
}
