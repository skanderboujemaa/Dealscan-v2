// Phase 4b V1 : parcours simplifié. Base simulée en mémoire ; aucun réseau.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { policySchema } from "@/lib/policy-schema";
import { notificationKeys, toV1Notification, visibleReasons } from "@/lib/v1/notifications-v1";
import { POLICY_TEXT_EN, POLICY_TEXT_UNTRANSLATED, policyText } from "@/lib/v1/policy-text";
import { boolToMember, memberToBool } from "@/lib/v1/profile-v1";
import { applyMemberStatus } from "@/lib/v1/profile-v1.server";
import type { V1Db } from "@/lib/v1/receipts-v1.server";
import { declareRefund } from "@/lib/v1/wallet-v1.server";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const lib = JSON.parse(readFileSync("data/policies/DealScan_CA_V4.json", "utf8"));
const raw = lib.policies.find((p: { id: string }) => p.id === "DPL-CA-BESTBUY");
const BESTBUY = policySchema.parse(raw);
const read = (p: string) => readFileSync(p, "utf8");

/** Faux client Supabase : enregistre les écritures, renvoie les lignes données pour les lectures. */
function fakeDb(rows: Record<string, unknown[]> = {}, rpc: unknown = "saved") {
  const writes: { table: string; op: string; value: unknown; filters: [string, unknown][] }[] = [];
  const db = {
    from(table: string) {
      const w = { table, op: "select", value: null as unknown, filters: [] as [string, unknown][] };
      const q: Record<string, unknown> = {
        select: () => q,
        update: (v: unknown) => ((w.op = "update"), (w.value = v), q),
        insert: (v: unknown) => {
          writes.push({ ...w, op: "insert", value: v });
          return Promise.resolve({ error: null });
        },
        eq: (c: string, v: unknown) => (w.filters.push([c, v]), q),
        is: (c: string, v: unknown) => (w.filters.push([c, v]), q),
        limit: () => q,
        then: (ok: (r: unknown) => unknown) => {
          if (w.op !== "select") writes.push(w);
          return Promise.resolve(
            w.op === "select" ? { data: rows[table] ?? [], error: null } : { error: null },
          ).then(ok);
        },
      };
      return q;
    },
    rpc: async () => ({ data: rpc, error: null }),
    storage: { from: () => ({ download: async () => ({ data: null, error: new Error("x") }) }) },
  } as unknown as V1Db;
  return { db, writes };
}

describe("policy texts: translated for display only, nothing invented", () => {
  const phrases: string[] = [...BESTBUY.conditions!, ...BESTBUY.exclusions!];
  it("every Best Buy phrase is translated, or listed as untranslated", () => {
    for (const p of phrases)
      expect(
        p in POLICY_TEXT_EN || (POLICY_TEXT_UNTRANSLATED as readonly string[]).includes(p),
        p,
      ).toBe(true);
  });
  it("French is shown unchanged; English uses the table, or the original phrase", () => {
    for (const p of phrases) expect(policyText("fr", p)).toBe(p);
    expect(policyText("en", "Même produit")).toBe("Same product");
    expect(policyText("en", "Boîte ouverte")).toBe("Open box");
    expect(policyText("en", "Best Buy Affaires")).toBe("Best Buy Affaires");
    expect(policyText("en", "Phrase inconnue")).toBe("Phrase inconnue");
  });
  it("the CA V4 file itself is untouched (still French)", () => {
    expect(raw.conditions).toContain("Même produit");
    expect(raw.exclusions).toContain("Boîte ouverte");
  });
});

describe("shorter 'prior refunds unknown', without asking anything", () => {
  it("V1 shows a short text; the frozen engine keeps its own", () => {
    expect(visibleReasons(["prior_refunds_unknown"])).toEqual(["v1.reason.prior_refunds_short"]);
    expect(fr["v1.reason.prior_refunds_short"].length).toBeLessThan(
      fr["reason.prior_refunds_unknown"].length,
    );
    expect(en["v1.reason.prior_refunds_short"].length).toBeLessThan(
      en["reason.prior_refunds_unknown"].length,
    );
    expect(fr["reason.prior_refunds_unknown"]).toBe("Remboursements antérieurs inconnus");
  });
});

describe("refund reminder notification: question, Yes / No", () => {
  const row = {
    id: "n1",
    kind: "refund_reminder",
    params: { potentialCents: 5000 },
    receipt_id: null,
    opportunity_id: "o1",
    read_at: null,
    created_at: "2027-01-12T15:00:00Z",
    watches: { receipt_items: { receipt_id: "r1", raw_description: "TV" } },
  };
  it("keeps the opportunity and the receipt for the Yes answer", () => {
    expect(toV1Notification(row)).toMatchObject({
      kind: "refund_reminder",
      opportunityId: "o1",
      receiptId: "r1",
      item: "TV",
    });
  });
  it("is translated, and asks rather than states", () => {
    const n = toV1Notification(row)!;
    expect(notificationKeys(n)).toEqual({
      title: "v1.notif.refund_reminder.title",
      body: "v1.notif.refund_reminder.body",
    });
    expect(notificationKeys({ ...n, item: null }).body).toBe("v1.notif.refund_reminder.bodyShort");
    expect(fr["v1.notif.refund_reminder.title"]).toMatch(/\?$/);
    expect(en["v1.notif.refund_reminder.title"]).toMatch(/\?$/);
    for (const k of [
      "v1.notif.answerYes",
      "v1.notif.answerRefused",
      "v1.notif.answerNotYet",
    ] as const) {
      expect(fr[k]).toBeTruthy();
      expect(en[k]).toBeTruthy();
    }
  });
  it("Yes opens the prefilled amount on the receipt; nothing is declared for the user", () => {
    const s = read("src/components/v1/notifications-v1.tsx");
    expect(s).toMatch(/search: \{ declare: n\.opportunityId! \}/);
    expect(s).not.toMatch(/declareRefundV1/);
    expect(read("src/routes/tickets_.$receiptId.tsx")).toMatch(/validateSearch/);
  });
  it("is created by the server when the app is opened (no scheduler)", () => {
    expect(read("src/lib/v1/prices-v1.functions.ts")).toMatch(
      /rpc\("v1_refund_reminders", \{ p_user: context\.userId \}\)/,
    );
  });
});

describe("a declaration clears the pending reminder", () => {
  it("after received or refused", async () => {
    for (const status of ["rejected"] as const) {
      const f = fakeDb();
      expect(await declareRefund(f.db, "u1", { opportunityId: "o1", status })).toBe("saved");
      const cleared = f.writes.filter((w) => w.table === "notifications" && w.op === "update");
      if (status === "rejected") {
        expect(cleared).toHaveLength(1);
        expect(cleared[0]!.filters).toEqual(
          expect.arrayContaining([
            ["user_id", "u1"],
            ["opportunity_id", "o1"],
            ["kind", "refund_reminder"],
          ]),
        );
      } else expect(cleared).toEqual([]);
    }
  });
});

describe("membership asked once in the profile, applied to every active watch", () => {
  const watch = (id: string, deadline: string, policy: unknown = raw) => ({
    id,
    purchase_date: "2027-01-07",
    deadline,
    policies: policy ? { data: policy } : null,
  });
  it("maps yes / no / unknown", () => {
    expect([memberToBool("yes"), memberToBool("no"), memberToBool("unknown")]).toEqual([
      true,
      false,
      null,
    ]);
    expect([boolToMember(true), boolToMember(false), boolToMember(null)]).toEqual([
      "yes",
      "no",
      "unknown",
    ]);
  });
  it("no → 30-day window; yes or unknown → 60-day window; unknown policy untouched", async () => {
    const f = fakeDb({
      watches: [watch("w1", "2027-03-08"), watch("w2", "2027-03-08", null)],
    });
    expect(await applyMemberStatus(f.db, "u1", "no")).toEqual({
      member: "no",
      watchesUpdated: 1,
    });
    const profile = f.writes.find((w) => w.table === "profiles");
    expect(profile?.value).toMatchObject({ is_member: false });
    expect(profile?.filters).toEqual([["id", "u1"]]);
    const upd = f.writes.filter((w) => w.table === "watches");
    expect(upd).toEqual([
      expect.objectContaining({ value: { deadline: "2027-02-06" }, filters: [["id", "w1"]] }),
    ]);
    expect(f.writes.find((w) => w.table === "audit_log")?.value).toMatchObject({
      action: "profile.member_status",
      details: { member: "no", watches_updated: 1 },
    });
    for (const c of ["yes", "unknown"] as const) {
      const g = fakeDb({ watches: [watch("w1", "2027-02-06")] });
      await applyMemberStatus(g.db, "u1", c);
      expect(g.writes.find((w) => w.table === "watches")?.value).toEqual({
        deadline: "2027-03-08",
      });
    }
  });
});

describe("wiring of the simpler path", () => {
  it("detail: items (and opportunity) first, conditions folded, one primary refund button", () => {
    const d = read("src/components/v1/receipts-v1.tsx");
    expect(d.indexOf('data-testid="v1-items"')).toBeLessThan(d.indexOf('data-testid="v1-policy"'));
    expect(d).toMatch(/<details data-testid="v1-conditions"/);
    expect(d).toMatch(/policyText\(locale, c\)/);
    const decl = read("src/components/v1/declare-v1.tsx");
    expect(decl).toMatch(/className="w-full"[\s\S]*t\("v1\.declare\.received"\)/);
    expect(decl).toMatch(/variant="link"[\s\S]*secondary\.map/);
    expect(decl).toMatch(/prefillCents \/ 100/);
    expect(fr["v1.declare.received"]).toBe("J'ai été remboursé");
    expect(en["v1.declare.received"]).toBe("I was refunded");
  });
  it("wallet: one main figure, no duplicate cards, steps kept apart", () => {
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w).not.toMatch(/function Stat\(/);
    for (const k of ["groupToConfirm", "groupReceived"]) expect(w).toContain(`v1.wallet.${k}`);
    expect(w).toContain("v1.wallet.withdrawable");
    expect(fr["v1.wallet.withdrawable"]).toBe("Rien à retirer : DealScan ne verse pas d'argent.");
  });
  it("scanner: the new receipt opens directly", () => {
    expect(read("src/components/dealscan/scan-sheet.tsx")).toMatch(
      /navigate\(\{ to: "\/tickets\/\$receiptId", params: \{ receiptId: res\.receiptId \} \}\)/,
    );
  });
  it("profile: membership section only in V1", () => {
    // Phase 5 : le profil V1 (avec le statut membre) remplace l'ancien formulaire en mode V1.
    expect(read("src/routes/profil.tsx")).toMatch(/if \(mode\.dataModel === "v1"\) return <V1ProfilePage \/>/);
    expect(read("src/components/v1/profile-v1.tsx")).toContain("<MemberStatusV1 />");
  });
  it("never says DealScan refunds or that something is eligible", () => {
    const keys = Object.keys(fr).filter((k) =>
      /^v1\.(declare|wallet|notif|profile|tools)\./.test(k),
    );
    for (const k of keys) {
      const f = (fr as Record<string, string>)[k]!;
      const e = (en as Record<string, string>)[k]!;
      expect(f, k).not.toMatch(/\badmissible\b|on récupère|DealScan (vous )?rembourse/i);
      expect(e, k).not.toMatch(/\beligible\b|we get your money|DealScan refunds/i);
    }
  });
});
