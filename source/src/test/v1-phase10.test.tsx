// Phase 10 — refonte visuelle selon les maquettes du fondateur : apparence seulement. Ces tests couvrent les
// nouveaux composants (D dessiné en code, en-tête, barre du bas, pastilles) et les nouveaux écrans, sans
// toucher aux règles : potentiel ≠ reçu, reçu = déclaré par vous, null = inconnu, aucun appel externe.
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

const fns = vi.hoisted(() => ({ receipts: vi.fn(), wallet: vi.fn() }));
vi.mock("@/lib/v1/receipts-v1.functions", () => ({
  listMyReceiptsV1: fns.receipts,
  analyzeMyReceiptV1: vi.fn(),
  deleteMyReceiptV1: vi.fn(),
  getMyReceiptV1: vi.fn(),
}));
vi.mock("@/lib/v1/wallet-v1.functions", () => ({ getMyWalletV1: fns.wallet }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { id: "owner" }, loading: false }) }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (f: unknown) => f,
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleContext } from "@/hooks/use-locale";
import type { Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import {
  DMark,
  LogoGlyph,
  LogoSquare,
  MapleLeaf,
  ProductThumb,
  StoreBadge,
  TabIcon,
} from "@/components/dealscan/brand-d";
import { firstName, initials, slugify } from "@/lib/display-name";
import { V1TicketList } from "@/components/v1/receipts-v1";

const read = (f: string) => readFileSync(f, "utf8");
const L = (l: Record<string, string>, k: string) => l[k] ?? "";
function wrap(node: ReactNode, locale: Locale = "fr") {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>
    </QueryClientProvider>,
  );
}
afterEach(cleanup);

describe("first name, initials and local file names (display only)", () => {
  it("reads the sign-in profile only; unknown name → no first name", () => {
    expect(firstName({ user_metadata: { given_name: "Ana", family_name: "Roy" } })).toBe("Ana");
    expect(firstName({ user_metadata: { full_name: "Léa Tremblay" } })).toBe("Léa");
    expect(firstName({ email: "demo@example.test", user_metadata: {} })).toBeNull();
    expect(firstName(null)).toBeNull();
  });
  it("initials: two letters from the name, else the first letter of the email", () => {
    expect(initials({ user_metadata: { full_name: "léa marie tremblay" } })).toBe("LT");
    expect(initials({ user_metadata: { given_name: "Ana" } })).toBe("A");
    expect(initials({ email: "demo.fr@example.test" })).toBe("D");
    expect(initials({})).toBeNull();
  });
  it("slug: lower case, no accents, dashes", () => {
    expect(slugify("Dépanneur du Coin Fictif")).toBe("depanneur-du-coin-fictif");
    expect(slugify("A & B  ")).toBe("a-et-b");
  });
});

describe("the « D » drawn in code", () => {
  it("is decorative SVG with an animated light line that reduced motion stops", () => {
    const { container } = wrap(<DMark />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector("image, img")).toBeNull();
    expect(screen.getByTestId("d-mark-light").getAttribute("class")).toContain("ds-scanline");
    const css = read("src/styles.css");
    expect(css).toMatch(/@keyframes ds-scanline/);
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.ds-scanline \{\s*animation: none !important;/,
    );
  });
  it("without light: no animated line; two instances do not share gradient ids", () => {
    const { container } = wrap(
      <>
        <DMark light={false} />
        <DMark />
      </>,
    );
    expect(screen.getAllByTestId("d-mark-light")).toHaveLength(1);
    const ids = [...container.querySelectorAll("linearGradient")].map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("logo square and maple leaf are decorative", () => {
    const { container } = wrap(
      <>
        <LogoSquare />
        <MapleLeaf />
      </>,
    );
    for (const s of container.querySelectorAll("svg[aria-hidden]"))
      expect(s.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByTestId("maple-leaf")).toBeTruthy();
  });
});

describe("store badge and product photo: local file if present, else a neutral fallback", () => {
  it("tries stores/<slug>.png, then .svg, then the first letter", () => {
    wrap(<StoreBadge name="Épicerie Fictive" />);
    const img = screen.getByTestId("store-badge-image") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/brands-local/stores/epicerie-fictive.png");
    fireEvent.error(img);
    expect(screen.getByTestId("store-badge-image").getAttribute("src")).toBe(
      "/brands-local/stores/epicerie-fictive.svg",
    );
    fireEvent.error(screen.getByTestId("store-badge-image"));
    expect(screen.getByTestId("store-badge-letter").textContent).toBe("É");
  });
  it("a missing file is not asked for again", () => {
    wrap(<StoreBadge name="Épicerie Fictive" />);
    expect(screen.getByTestId("store-badge-letter")).toBeTruthy();
  });
  it("unknown store: a letter placeholder, never a request", () => {
    wrap(<StoreBadge name={null} />);
    expect(screen.getByTestId("store-badge-letter").textContent).toBe("?");
  });
  it("product photo falls back to a neutral icon", () => {
    wrap(<ProductThumb name="CASQUE DEMO" />);
    const img = screen.getByTestId("product-thumb-image");
    expect(img.getAttribute("src")).toBe("/brands-local/products/casque-demo.png");
    fireEvent.error(img);
    fireEvent.error(screen.getByTestId("product-thumb-image"));
    expect(screen.getByTestId("product-thumb-neutral")).toBeTruthy();
  });
  it("only local paths: the repo holds no store logo", () => {
    const kit = read("src/components/dealscan/brand-d.tsx");
    expect(kit).not.toMatch(/https?:\/\//);
    expect(read("../.gitignore")).toContain("docs/design-reference/");
    expect(read(".gitignore")).toContain("public/brands-local/*");
  });
});

describe("header and bottom bar", () => {
  const shell = read("src/components/dealscan/app-shell.tsx");
  it("5 tabs in the mock-up order, labels always visible, 44 px targets", () => {
    const order = [...shell.matchAll(/\{ to: "([^"]+)", label: "(nav\.[a-z]+)"/g)].map((m) => m[2]);
    expect(order).toEqual(["nav.home", "nav.scanner", "nav.tickets", "nav.wallet", "nav.policies"]);
    const nav = shell.slice(shell.indexOf("<nav"), shell.indexOf("</nav>"));
    expect(nav).not.toContain("sr-only");
    expect(nav).toContain("min-h-11 min-w-11");
    expect(nav).toContain("data-[status=active]:text-primary");
    expect(nav).toContain("<TabIcon name={icon} active={isActive} />");
  });
  it("active tab icon is filled, inactive is an outline", () => {
    const { container } = wrap(
      <>
        <TabIcon name="home" active />
        <TabIcon name="home" active={false} />
      </>,
    );
    const [on, off] = [...container.querySelectorAll("svg")];
    expect(on!.getAttribute("fill")).toBe("currentColor");
    expect(off!.getAttribute("fill")).toBe("none");
  });
  it("header: D square, DealScan, maple leaf, bell with dot, initials", () => {
    const logo = read("src/components/dealscan/logo.tsx");
    expect(logo).toMatch(/<LogoSquare[\s\S]*DealScan[\s\S]*<MapleLeaf/);
    expect(shell).toContain('data-testid="unread-dot"');
    expect(shell).toContain('data-testid="nav-avatar"');
    expect(shell).toContain("const who = initials(user);");
  });
});

describe("screens", () => {
  it("user screens: no mascot, stars, coins or confetti any more", () => {
    for (const f of [
      "src/components/dealscan/app-shell.tsx",
      "src/components/v1/wallet-v1.tsx",
      "src/components/v1/protect-v1.tsx",
      "src/components/v1/receipts-v1.tsx",
      "src/components/v1/price-v1.tsx",
      "src/components/v1/policies-v1.tsx",
      "src/routes/index.tsx",
      "src/routes/auth.tsx",
    ])
      expect(read(f), f).not.toMatch(
        /<Tiki|<StarBadge|<Confetti|<FloatingCoins|<DollarBadge|<Squiggle/,
      );
  });
  it("home: « Hello » + first name, the big D is a labelled button to the Scan tab", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toMatch(/t\("home\.hello"\)\}\s*\{name \?/);
    expect(w).toMatch(
      /<button\s+type="button"\s+data-testid="v1-home-scan"\s+aria-label=\{t\("home\.scanAria"\)\}\s+onClick=\{\(\) => void navigate\(\{ to: "\/" \}\)\}/,
    );
    // Section masquée s'il n'y a rien à confirmer.
    expect(w).toMatch(/\{data\.toConfirm\.length \? \(\s*<section/);
    expect(fr["home.tapToScan"]).toBe("Appuyez pour scanner un ticket");
    expect(fr["v1.home.before"]).toBe("Avant le {date}");
  });
  it("scanner: email import is disabled and does nothing", () => {
    const s = read("src/routes/index.tsx");
    const email = s.slice(s.indexOf('data-testid="scanner-email"') - 80, s.indexOf("scanner.soon"));
    expect(email).toContain("disabled");
    expect(email).not.toContain("onClick");
    expect(fr["scanner.soon"]).toBe("À venir");
    expect(fr["scanner.intro"]).toBe("Scannez un ticket pour vérifier les ajustements de prix.");
  });
  it("wallet: received = declared by you, remaining potential kept apart", () => {
    expect(fr["v1.wallet.receivedTitle"]).toContain("déclarés par vous");
    expect(fr["v1.wallet.refundsNote"]).toContain("Déclarés par vous");
    expect(en["v1.wallet.refundsNote"]).toContain("Declared by you");
    expect(fr["v1.wallet.remainingNote"]).toContain("un potentiel n'est pas un remboursement reçu");
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toContain('data-testid="v1-wallet-remaining"');
    expect(w).toContain('<section id="coupons"');
  });
  it("policies: subtitle, a single country (Canada), search, « See the policy »", () => {
    const p = read("src/components/v1/policies-v1.tsx");
    expect(p.match(/<option /g)).toHaveLength(1);
    expect(fr["v1.policies.subtitle"]).toBe("Ajustements de prix par enseigne");
    expect(fr["v1.policies.consult"]).toBe("Consulter la politique");
  });
  it("new texts exist in FR and EN and promise nothing", () => {
    const keys = [
      "home.hello",
      "home.tapToScan",
      "home.scanAria",
      "v1.home.toConfirmShort",
      "v1.home.potentialAria",
      "scanner.title",
      "scanner.intro",
      "scanner.takePhoto",
      "scanner.importFile",
      "scanner.importEmail",
      "v1.tickets.filterAll",
      "v1.tickets.filterWatched",
      "v1.tickets.filterToConfirm",
      "v1.tickets.potentialLabel",
      "v1.wallet.remaining",
      "v1.wallet.refundsTitle",
      "v1.wallet.refundLine",
      "v1.policies.subtitle",
      "v1.policies.consult",
    ];
    for (const k of keys) {
      expect(L(fr, k), k).toBeTruthy();
      expect(L(en, k), k).toBeTruthy();
      expect(`${L(fr, k)} ${L(en, k)}`, k).not.toMatch(/admissible|eligible|on récupère|garanti/i);
    }
  });
});

describe("Mes tickets: filters (display only, from the server's own figures)", () => {
  const receipts = [
    {
      id: "r1",
      status: "completed",
      failureCode: null,
      merchant: "Épicerie Fictive",
      merchantRaw: null,
      purchaseDate: "2026-12-15",
      createdAt: "2026-12-15T10:00:00Z",
      totalCents: 10645,
      currency: "CAD",
      lines: 3,
      watched: 2,
      simulated: true,
    },
    {
      id: "r2",
      status: "completed",
      failureCode: null,
      merchant: "Quincaillerie Test",
      merchantRaw: null,
      purchaseDate: "2026-12-14",
      createdAt: "2026-12-14T10:00:00Z",
      totalCents: 21361,
      currency: "CAD",
      lines: 2,
      watched: 1,
      simulated: true,
    },
    {
      id: "r3",
      status: "failed",
      failureCode: "ocr_invalid_response",
      merchant: null,
      merchantRaw: null,
      purchaseDate: null,
      createdAt: "2026-12-13T10:00:00Z",
      totalCents: null,
      currency: "CAD",
      lines: 0,
      watched: 0,
      simulated: true,
    },
  ];
  const wallet = {
    totals: { receivedCents: 0, potentialCents: 67 },
    lines: [
      {
        id: "o1",
        status: "to_confirm",
        potentialCents: 67,
        item: "X",
        receiptId: "r2",
        deadline: null,
        declaredCents: null,
        declaredAt: null,
        proofAdded: false,
      },
      {
        id: "o2",
        status: "refund_received",
        potentialCents: 150,
        item: "Y",
        receiptId: "r1",
        deadline: null,
        declaredCents: 150,
        declaredAt: "2026-12-16T10:00:00Z",
        proofAdded: false,
      },
    ],
  };
  it("All / Being watched / To confirm, with the store, total, pill and potential line", async () => {
    fns.receipts.mockResolvedValue(receipts);
    fns.wallet.mockResolvedValue(wallet);
    wrap(<V1TicketList />);
    await waitFor(() => expect(screen.getAllByTestId("v1-ticket-card")).toHaveLength(3));
    expect(screen.getByText("106,45 $")).toBeTruthy();
    // La ligne de potentiel ne vient que d'une baisse possible : un remboursement déclaré n'en est pas une.
    await waitFor(() => expect(screen.getAllByTestId("v1-ticket-potential")).toHaveLength(1));
    expect(screen.getByTestId("v1-ticket-potential").textContent).toMatch(/^\+0,67\s\$/);
    expect(screen.getByTestId("v1-receipt-chip-to-confirm").textContent).toBe(
      "À confirmer en magasin",
    );
    expect(screen.getByTestId("v1-receipt-chip-watched").textContent).toBe("En surveillance");
    // Sans surveillance ni baisse possible, le statut de lecture reste affiché.
    expect(screen.getByTestId("v1-receipt-status").textContent).toBeTruthy();
    fireEvent.click(screen.getByTestId("v1-ticket-filter-watched"));
    expect(screen.getAllByTestId("v1-ticket-card")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("v1-ticket-filter-toConfirm"));
    expect(screen.getAllByTestId("v1-ticket-card")).toHaveLength(1);
    expect(screen.getByTestId("v1-ticket-filter-toConfirm").getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(screen.getByTestId("v1-ticket-filter-all"));
    expect(screen.getAllByTestId("v1-ticket-card")).toHaveLength(3);
  });
  it("in English", async () => {
    fns.receipts.mockResolvedValue(receipts);
    fns.wallet.mockResolvedValue(wallet);
    wrap(<V1TicketList />, "en");
    await waitFor(() =>
      expect(screen.getByText("Being watched", { selector: "button" })).toBeTruthy(),
    );
    expect(screen.getByText("To confirm", { selector: "button" })).toBeTruthy();
  });
});

// Phase 10b — passe de fidélité aux maquettes (apparence seulement).
describe("phase 10b — fidélité aux maquettes", () => {
  it("la carte violette du Wallet porte le D avec son faisceau (même animation, pas light={false})", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    const card = w.slice(
      w.indexOf('data-testid="v1-wallet-card"'),
      w.indexOf('data-testid="v1-wallet-received"'),
    );
    expect(card).toMatch(/<DMark size=\{\d+\} tone="card" \/>/);
    expect(card).not.toContain("light={false}");
    expect(card).toContain("<LogoGlyph />");
  });
  it("le D « card » a son faisceau et des couleurs plus claires ; le faisceau dépasse de chaque côté", () => {
    render(<DMark tone="card" />);
    const light = screen.getByTestId("d-mark-light");
    expect(light.getAttribute("class")).toContain("ds-scanline");
    const beam = light.querySelector("rect")!;
    const x = Number(beam.getAttribute("x"));
    const width = Number(beam.getAttribute("width"));
    expect(x).toBeLessThan(20); // bord gauche du D
    expect(x + width).toBeGreaterThan(108); // bord droit du D
  });
  it("LogoGlyph est décoratif et sans image", () => {
    const { container } = render(<LogoGlyph />);
    expect(container.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector("img")).toBeNull();
  });
  it("barre du bas : 5 colonnes égales ; l'onglet Scanner actif reste en contour", () => {
    const shell = read("src/components/dealscan/app-shell.tsx");
    expect(shell).toContain("grid-cols-5");
    const { container } = render(<TabIcon name="scan" active />);
    expect(container.querySelector("rect")).toBeNull();
    expect(container.querySelector("svg")!.getAttribute("fill")).toBe("none");
  });
  it("couleurs relevées sur les maquettes dans les variables existantes", () => {
    const css = read("src/styles.css");
    for (const v of [
      "--ds-bg: #f7f0fe",
      "--ds-ink: #150a5a",
      "--ds-violet: #7c10fb",
      "--ds-surface: #fbf8fd",
      "--ds-yellow-soft: #eddcfd",
      "--ds-success-soft: #e5f4e9",
    ])
      expect(css).toContain(v);
  });
  it("les mentions obligatoires restent, en petit", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toMatch(/text-\[11px\][^"]*">\s*\{t\("v1\.wallet\.receivedTitle"\)\}/);
    expect(w).toMatch(/data-testid="v1-wallet-notes"/);
    const p = read("src/components/v1/policies-v1.tsx");
    expect(p).toContain("<StatusBadge status={p.status} compact />");
    expect(p).toContain('data-testid="v1-policies-count"');
    const r = read("src/components/v1/receipts-v1.tsx");
    expect(r).toContain("<SimulatedBadge compact />");
  });
  it("dates courtes des maquettes (« 13 déc. », « 15 déc. 2026 »)", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).toContain('{ day: "numeric", month: "short" }');
    expect(w).toMatch(
      /SHORT_DATE[^=]*= \{\s*day: "numeric",\s*month: "short",\s*year: "numeric",?\s*\}/,
    );
  });
});
