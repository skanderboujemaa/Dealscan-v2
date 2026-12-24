// Phase 5 : page Politiques V1 (CA V4, lecture seule), gel de l'ancien moteur, garde de consentement (Google).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: vi.fn() } } }));
vi.mock("@/components/dealscan/app-shell", () => ({
  AppShell: ({ children, title }: { children: ReactNode; title?: string }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
  EmptyState: ({ title }: { title: string }) => <p>{title}</p>,
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ children, ...p }: { children: ReactNode }) => <a {...(p as object)}>{children}</a>,
  useNavigate: () => vi.fn(),
}));
const accept = vi.fn(async () => ({ status: "accepted" }));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: () => accept,
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LocaleContext } from "@/hooks/use-locale";
import { translate, type Locale } from "@/lib/i18n";
import { fr } from "@/locales/fr";
import { en } from "@/locales/en";
import { LEGACY_FROZEN, legacyFrozen } from "@/lib/legacy-freeze";
import { CA_V4, findPolicy, parseLibrary, searchPolicies, toV1Policy } from "@/lib/v1/policies-v1";
import {
  POLICY_TEXT_EN,
  POLICY_TEXT_UNTRANSLATED,
  policyText,
  policyTextUntranslated,
} from "@/lib/v1/policy-text";
import { acceptPrivacy, CONSENT_REQUIRED, hasPrivacyConsent } from "@/lib/v1/consent-v1.server";
import { V1PoliciesPage, V1PolicyDetail } from "@/components/v1/policies-v1";
import { V1ConsentGate } from "@/components/v1/consent-v1";
import { GOOGLE_CONSENT_KEY } from "@/lib/v1/privacy";

const read = (p: string) => readFileSync(p, "utf8");
const LIB = "data/policies/DealScan_CA_V4.json";
afterEach(cleanup);

function wrap(node: ReactNode, locale: Locale = "fr") {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>
    </QueryClientProvider>,
  );
}

describe("CA V4 stays untouched", () => {
  it("the library file is byte-for-byte the reviewed one", () => {
    expect(createHash("sha256").update(readFileSync(LIB)).digest("hex")).toBe(
      "8de27ead97fd95bbb1ef22fe3bf7799b58665ea7238b5cfe544ee97f0887d1f7",
    );
  });
  it("the V1 page reads the file as text and never writes it", () => {
    const src = read("src/lib/v1/policies-v1.ts");
    expect(src).toContain('DealScan_CA_V4.json?raw"');
    expect(src).not.toMatch(/writeFile|fs\./);
  });
});

describe("V1 policies from CA V4", () => {
  const lib = JSON.parse(read(LIB)) as { policies: Record<string, unknown>[] };
  it("loads every Canadian policy, sorted by retailer", () => {
    expect(CA_V4.version).toBe("4.0");
    expect(CA_V4.policies).toHaveLength(lib.policies.length);
    expect(CA_V4.policies).toHaveLength(43);
    const names = CA_V4.policies.map((p) => p.merchant);
    expect([...names].sort((a, b) => a.localeCompare(b, "fr"))).toEqual(names);
  });
  it("keeps the two reviewed statuses, and counts match the file", () => {
    const scope = CA_V4.policies.filter((p) => p.status === "confirmed_scope").length;
    const review = CA_V4.policies.filter((p) => p.status === "confirmed_with_review").length;
    expect([scope, review]).toEqual([13, 30]);
  });
  it("turns missing or odd values into null (unknown), never into false or 0", () => {
    const p = toV1Policy({
      id: "X",
      merchant: "Test",
      country: "CA",
      days: "14",
      own_price: null,
      start: "later",
      source_urls: ["http://x.test", "https://ok.test/a"],
    });
    expect(p).toMatchObject({
      days: null,
      ownPrice: null,
      start: null,
      status: null,
      channels: [],
      sourceUrls: ["https://ok.test/a"],
    });
    expect(toV1Policy({ id: "X", merchant: "Test", country: "US" })).toBeNull();
    expect(
      parseLibrary('{"policies":[null,{"id":"A","merchant":"B","country":"CA"}]}').policies,
    ).toHaveLength(1);
  });
  it("searches retailers without accents or case", () => {
    expect(searchPolicies(CA_V4.policies, "BEST").map((p) => p.id)).toContain("DPL-CA-BESTBUY");
    expect(searchPolicies(CA_V4.policies, "")).toHaveLength(43);
    expect(searchPolicies(CA_V4.policies, "zzzz")).toHaveLength(0);
  });
  it("translates every short phrase to English, except named programs (shown in French)", () => {
    const phrases = new Set<string>();
    for (const p of CA_V4.policies) {
      [...p.conditions, ...p.exclusions, ...p.competitorConditions].forEach((c) => phrases.add(c));
      if (p.claim) phrases.add(p.claim);
    }
    const untranslated = [...phrases].filter((x) => policyTextUntranslated("en", x)).sort();
    expect(untranslated).toEqual([...POLICY_TEXT_UNTRANSLATED].sort());
    expect(policyText("fr", "Reçu original")).toBe("Reçu original");
    expect(policyText("en", "Reçu original")).toBe("Original receipt");
    expect(policyText("en", "Best Buy Affaires")).toBe("Best Buy Affaires");
  });
  it("English phrases never promise a refund", () => {
    for (const v of Object.values(POLICY_TEXT_EN))
      expect(v).not.toMatch(/guarantee|refunded|we get your money/i);
  });
});

describe("V1 policies page (FR/EN)", () => {
  it("lists all policies with their status, in French", () => {
    wrap(<V1PoliciesPage />);
    expect(screen.getByTestId("v1-policies-count").textContent).toBe(
      "Résultats : 43 · bibliothèque CA V4.0",
    );
    expect(screen.getAllByText("À confirmer en magasin").length).toBe(30);
    expect(screen.getAllByText("Portée confirmée").length).toBe(13);
    fireEvent.change(screen.getByLabelText("Rechercher une enseigne"), {
      target: { value: "best buy" },
    });
    expect(screen.getByTestId("v1-policies-count").textContent).toContain("Résultats : 1");
  });
  it("lists in English", () => {
    wrap(<V1PoliciesPage />, "en");
    expect(screen.getAllByText("To confirm in store").length).toBe(30);
    expect(screen.getByText("Best Buy")).toBeTruthy();
  });
  it("detail shows unknown as unknown, never as no", () => {
    const withNull = CA_V4.policies.find((p) => p.ownPrice === null || p.competitorPrice === null);
    if (withNull) {
      wrap(<V1PolicyDetail policyId={withNull.id} />);
      expect(screen.getAllByText("Inconnu").length).toBeGreaterThan(0);
    }
    cleanup();
    const p = findPolicy("DPL-CA-BESTBUY")!;
    wrap(<V1PolicyDetail policyId={p.id} />, "en");
    expect(screen.getByTestId("v1-policy-detail").textContent).toContain(`${p.days} days from:`);
    expect(screen.getByText("Official sources")).toBeTruthy();
  });
  it("English detail translates phrases, and labels the notes as French", () => {
    const p = CA_V4.policies.find((x) => x.notes && x.conditions.length)!;
    wrap(<V1PolicyDetail policyId={p.id} />, "en");
    expect(screen.getByText("Notes (in French)")).toBeTruthy();
    expect(screen.getByTestId("v1-policy-notes").getAttribute("lang")).toBe("fr");
    expect(screen.getByText(policyText("en", p.conditions[0]!))).toBeTruthy();
  });
  it("source links are https and open outside", () => {
    const p = CA_V4.policies.find((x) => x.sourceUrls.length)!;
    wrap(<V1PolicyDetail policyId={p.id} />);
    for (const a of screen
      .getAllByRole("link")
      .filter((l) => l.getAttribute("target") === "_blank")) {
      expect(a.getAttribute("href")).toMatch(/^https:\/\//);
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
  });
  it("an unknown policy id shows not found", () => {
    wrap(<V1PolicyDetail policyId="DPL-CA-NOPE" />);
    expect(screen.getByTestId("v1-policy-missing")).toBeTruthy();
  });
  it("routes switch on the data model and skip the legacy query in V1", () => {
    const list = read("src/routes/politiques.index.tsx");
    expect(list).toMatch(
      /dataModel !== "v1"\) await context\.queryClient\.ensureQueryData\(policiesQuery\)/,
    );
    expect(list).toContain('mode.dataModel === "v1" ? <V1PoliciesPage /> : <PoliciesPage />');
    const detail = read("src/routes/politiques.$policyId.tsx");
    expect(detail).toContain("findPolicy(params.policyId)");
    expect(detail).toContain("<V1PolicyDetail policyId={policyId} />");
  });
});

describe("legacy engine frozen in V1 (nothing deleted)", () => {
  const LEGACY = [
    "account",
    "cost",
    "home",
    "monitoring-pilot",
    "opportunities",
    "pe10",
    "receipts",
    "wallet",
  ];
  it("the freeze follows DEALSCAN_DATA_MODEL", () => {
    expect(legacyFrozen({ DEALSCAN_DATA_MODEL: "v1" })).toBe(true);
    expect(legacyFrozen({})).toBe(false);
    expect(legacyFrozen({ DEALSCAN_DATA_MODEL: "legacy" })).toBe(false);
    expect(LEGACY_FROZEN).toBe("legacy_frozen");
  });
  it("every legacy server function goes through the freeze first", () => {
    let total = 0;
    for (const f of LEGACY) {
      const src = read(`src/lib/${f}.functions.ts`);
      const fns = src.match(/createServerFn\(/g)?.length ?? 0;
      const frozen = src.match(/\.middleware\(\[legacyOnly, requireSupabaseAuth\]\)/g)?.length ?? 0;
      expect(frozen, f).toBe(fns);
      total += fns;
    }
    expect(total).toBe(25);
  });
  it("the three worker routes answer 503 in V1 before anything else", () => {
    for (const f of ["launch-pilot", "identify-pilot", "process-receipts"]) {
      const src = read(`src/routes/api/public/jobs/${f}.ts`);
      const i = src.indexOf("POST: async ({ request }) => {");
      expect(src.slice(i, i + 140), f).toContain(
        "const frozen = legacyFrozenResponse(); if (frozen) return frozen;",
      );
    }
  });
  it("legacy-only pages show a frozen notice in V1", () => {
    for (const [f, c] of [
      ["remboursements.$opportunityId", "RefundPage"],
      ["admin.couts", "CostPage"],
    ] as const)
      expect(read(`src/routes/${f}.tsx`)).toContain(
        `mode.dataModel === "v1" ? <V1FrozenPage /> : <${c} />`,
      );
  });
  it("no legacy file was removed", () => {
    for (const f of LEGACY) expect(read(`src/lib/${f}.functions.ts`).length).toBeGreaterThan(100);
  });
  it("the V1 profile no longer calls legacy export or delete", () => {
    const src = read("src/components/v1/profile-v1.tsx");
    expect(src).toContain("exportMyDataV1");
    expect(src).toContain("deleteMyAccountV1");
    expect(src).not.toMatch(/account\.functions|from\("profiles"\)/);
  });
});

describe("consent guard", () => {
  type Row = { privacy_accepted_at: string | null } | null;
  function fakeDb(row: Row, updated = 1) {
    const audit: unknown[] = [];
    const chain = {
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      maybeSingle: async () => ({ data: row, error: null }),
      update: () => ({
        eq: () => ({
          is: () => ({
            select: async () => ({ data: Array(updated).fill({ id: "u" }), error: null }),
          }),
        }),
      }),
      insert: async (r: unknown) => {
        audit.push(r);
        return { error: null };
      },
    };
    return { db: { from: () => chain } as never, audit };
  }
  it("no profile or no date means no consent", async () => {
    expect(await hasPrivacyConsent(fakeDb(null).db, "u")).toBe(false);
    expect(await hasPrivacyConsent(fakeDb({ privacy_accepted_at: null }).db, "u")).toBe(false);
    expect(
      await hasPrivacyConsent(fakeDb({ privacy_accepted_at: "2026-01-01T00:00:00Z" }).db, "u"),
    ).toBe(true);
  });
  it("accepting records once, with an audit line; a second time changes nothing", async () => {
    const a = fakeDb({ privacy_accepted_at: null });
    expect(await acceptPrivacy(a.db, "u")).toEqual({ status: "accepted" });
    expect(a.audit).toHaveLength(1);
    const b = fakeDb({ privacy_accepted_at: "x" }, 0);
    expect(await acceptPrivacy(b.db, "u")).toEqual({ status: "already" });
    expect(b.audit).toHaveLength(0);
  });
  it("every V1 data function requires a recorded consent; only consent, export and delete are exempt", () => {
    const files = ["receipts-v1", "prices-v1", "wallet-v1", "profile-v1", "privacy", "admin-v1"];
    const exempt: string[] = [];
    let guarded = 0;
    for (const f of files) {
      const src = read(`src/lib/v1/${f}.functions.ts`);
      for (const m of src.matchAll(
        /export const (\w+) = createServerFn\([^)]*\)\s*(\.middleware\(\[(\w+)\]\))?/g,
      )) {
        if (m[3] === "requireV1Consent") guarded++;
        else exempt.push(m[1]!);
      }
    }
    // 18 en phase 5 ; +2 en phase 6a (correction d'un champ, réponses OCR enregistrées de l'outil de test) ;
    // phase 8 : la correction utilisateur est retirée (-1) ; file admin (+4 : rôle, file, ticket, valider) ;
    // outil de test « Lancer la tâche maintenant » (+1).
    expect(guarded).toBe(24);
    expect(exempt.sort()).toEqual(
      [
        "acceptPrivacyV1",
        "deleteMyAccountV1",
        "exportMyDataV1",
        "getAppMode",
        "getMyConsentV1",
        "getPrivacyOfficer",
      ].sort(),
    );
    expect(read("src/lib/v1/consent-middleware.ts")).toContain("throw new Error(CONSENT_REQUIRED)");
    expect(CONSENT_REQUIRED).toBe("consent_required");
  });
  it("the Google button stays disabled until the privacy box is checked", () => {
    const src = read("src/routes/auth.tsx");
    expect(src).toContain("disabled={!googleOk}");
    expect(src).toMatch(
      /if \(!googleOk\) \{ toast\.error\(t\("auth\.googleConsentRequired"\)\); return; \}/,
    );
    expect(src.indexOf("GOOGLE_CONSENT_KEY")).toBeLessThan(
      src.indexOf("lovable.auth.signInWithOAuth"),
    );
  });
  it("the app shell shows only the consent screen while consent is missing", () => {
    const src = read("src/components/dealscan/app-shell.tsx");
    expect(src).toContain("v1 && !consentOk ?");
    expect(src).toContain("enabled: !!user && mode.ready && consentOk");
  });
  it("the consent screen: accept stays disabled until checked", async () => {
    accept.mockClear();
    wrap(<V1ConsentGate />);
    const btn = screen.getByRole("button", {
      name: "J'accepte et je continue",
    }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(btn.disabled).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Je refuse : supprimer mon compte" }));
    expect(screen.getByText(/seront supprimés/)).toBeTruthy();
  });
  it("back from Google with the box checked, consent is recorded once and the mark erased", async () => {
    accept.mockClear();
    window.sessionStorage.setItem(GOOGLE_CONSENT_KEY, "1");
    wrap(<V1ConsentGate />, "en");
    await vi.waitFor(() => expect(accept).toHaveBeenCalledTimes(1));
    expect(window.sessionStorage.getItem(GOOGLE_CONSENT_KEY)).toBeNull();
    expect(screen.getByText("I accept and continue")).toBeTruthy();
  });
});

describe("phase 5 texts", () => {
  const keys = Object.keys(fr).filter((k) =>
    /^v1\.(policies|consent|frozen)\.|^auth\.googleConsent/.test(k),
  );
  it("exist in French and English", () => {
    expect(keys.length).toBeGreaterThan(50);
    for (const k of keys) expect((en as Record<string, string>)[k], k).toBeTruthy();
  });
  it("never say DealScan refunds or decides eligibility", () => {
    for (const k of keys) {
      const all = `${translate("fr", k as never)} ${translate("en", k as never)}`;
      expect(all, k).not.toMatch(/rembours[ée]|admissible|refunded|eligible|on récupère/i);
    }
  });
});
