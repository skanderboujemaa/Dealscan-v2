// Phase 4c V1 : remboursement en magasin uniquement. Base simulée en mémoire ; aucun réseau.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { V1Db } from "@/lib/v1/receipts-v1.server";
import { DECLARABLE_STATUSES, isPossible, POSSIBLE_STATUSES } from "@/lib/v1/wallet-v1";
import { answerReminder } from "@/lib/v1/wallet-v1.server";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const read = (p: string) => readFileSync(p, "utf8");
const sql7 = read("db/v1/migrations/0007_v1_store_only_reminder.sql");
const rb7 = read("db/v1/rollback/0007_v1_store_only_reminder.sql");

function fakeDb(answer: unknown = "saved", declare: unknown = "saved") {
  const rpc: [string, Record<string, unknown>][] = [];
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      rpc.push([name, args]);
      return { data: name === "v1_answer_reminder" ? answer : declare, error: null };
    },
    from: () => {
      const q: Record<string, unknown> = {
        select: () => q,
        update: () => q,
        eq: () => q,
        is: () => Promise.resolve({ error: null }),
        maybeSingle: async () => ({ data: { opportunity_id: "o1" }, error: null }),
      };
      return q;
    },
  } as unknown as V1Db;
  return { db, rpc };
}

describe("store-only rules", () => {
  it("only 'refunded' and 'refused' can be declared; old requests stay a possible drop", () => {
    expect([...DECLARABLE_STATUSES]).toEqual(["refund_received", "rejected"]);
    expect([...POSSIBLE_STATUSES]).toEqual(["to_confirm", "eligible", "claim_in_progress"]);
    expect(isPossible("claim_in_progress")).toBe(true);
    expect(isPossible("refund_received")).toBe(false);
  });
  it("no 'request made' text is left in the V1 screens (FR and EN)", () => {
    const keys = Object.keys(fr).filter((k) => k.startsWith("v1."));
    for (const k of keys) {
      expect((fr as Record<string, string>)[k], k).not.toMatch(
        /demandes? faites?|fait la demande/i,
      );
      expect((en as Record<string, string>)[k], k).not.toMatch(/requests? made|made the request/i);
    }
    for (const k of ["v1.status.claim_in_progress", "v1.declare.claim", "v1.declare.reclaim"])
      expect(k in fr || k in en, k).toBe(false);
  });
  it("the reminder asks, with three answers", () => {
    expect(fr["v1.notif.refund_reminder.title"]).toBe(
      "Êtes-vous allé en magasin ? Avez-vous obtenu votre remboursement ?",
    );
    expect(en["v1.notif.refund_reminder.title"]).toBe(
      "Did you go to the store? Did you get your refund?",
    );
    expect([
      fr["v1.notif.answerYes"],
      fr["v1.notif.answerRefused"],
      fr["v1.notif.answerNotYet"],
    ]).toEqual(["Oui, remboursé", "Le magasin a refusé", "Pas encore"]);
    expect([
      en["v1.notif.answerYes"],
      en["v1.notif.answerRefused"],
      en["v1.notif.answerNotYet"],
    ]).toEqual(["Yes, refunded", "The store refused", "Not yet"]);
  });
  it("wallet: two states only", () => {
    expect(fr["v1.wallet.groupToConfirm"]).toBe("Baisse possible, à confirmer en magasin");
    expect(fr["v1.wallet.groupReceived"]).toBe("Remboursement déclaré par vous");
    const w = read("src/components/v1/wallet-v1.tsx");
    expect(w.match(/key: "v1\.wallet\.group/g)).toHaveLength(2);
  });
  it("detail: one primary button, one secondary link (refused)", () => {
    const d = read("src/components/v1/declare-v1.tsx");
    expect(d.match(/secondary\.push/g)).toHaveLength(1);
    expect(d).toMatch(
      /secondary\.push\(\{ status: "rejected", label: "v1\.declare\.rejected" \}\)/,
    );
    expect(d).not.toMatch(/claim_in_progress/);
  });
});

describe("answering a reminder (server)", () => {
  it("'not yet' and 'yes' only record the answer; nothing is declared for the user", async () => {
    for (const answer of ["not_yet", "yes"] as const) {
      const f = fakeDb();
      expect(await answerReminder(f.db, "u1", { notificationId: "n1", answer })).toEqual({
        status: "saved",
      });
      expect(f.rpc).toEqual([
        ["v1_answer_reminder", { p_user: "u1", p_notification: "n1", p_answer: answer }],
      ]);
    }
  });
  it("'the store refused' is the user's refusal, with no amount and no proof", async () => {
    const f = fakeDb();
    expect(await answerReminder(f.db, "u1", { notificationId: "n1", answer: "refused" })).toEqual({
      status: "saved",
      declared: "saved",
    });
    expect(f.rpc[1]).toEqual([
      "v1_declare_refund",
      {
        p_user: "u1",
        p_opportunity: "o1",
        p_status: "rejected",
        p_amount_cents: null,
        p_proof_path: null,
      },
    ]);
  });
  it("an answer given twice declares nothing more; a strange answer is refused", async () => {
    const f = fakeDb("already_answered");
    expect(await answerReminder(f.db, "u1", { notificationId: "n1", answer: "refused" })).toEqual({
      status: "already_answered",
    });
    expect(f.rpc).toHaveLength(1);
    const g = fakeDb();
    expect(
      await answerReminder(g.db, "u1", { notificationId: "n1", answer: "paid" as never }),
    ).toEqual({ status: "invalid_answer" });
    expect(g.rpc).toEqual([]);
    await expect(
      answerReminder(fakeDb("weird").db, "u1", { notificationId: "n1", answer: "yes" }),
    ).rejects.toThrow("answer_failed");
  });
});

describe("V1 schema 0007 (static)", () => {
  it("needs 0006, refuses a second install, one transaction, rollback deletes no row", () => {
    expect(sql7).toContain("to_regprocedure('public.v1_refund_reminders(uuid)') IS NULL");
    expect(sql7).toContain("0007 déjà appliquée");
    expect(sql7).toMatch(/BEGIN;[\s\S]*COMMIT;\s*$/);
    expect(rb7).toContain("DROP FUNCTION IF EXISTS public.v1_answer_reminder(uuid, uuid, text)");
    expect(rb7).toContain(
      "o.status = 'claim_in_progress' AND o.updated_at <= now() - interval '1 day'",
    );
    expect(sql7 + rb7).not.toMatch(/DELETE|DROP TABLE|TRUNCATE/i);
    expect(sql7).not.toMatch(/UPDATE public\.opportunities/);
  });
  it("1 day after the possible-drop notice, only without any declaration; at most two reminders", () => {
    expect(sql7).toContain("a.kind = 'opportunity'");
    expect(sql7).toContain("a.created_at <= now() - interval '1 day'");
    expect(sql7.match(/NOT EXISTS \(SELECT 1 FROM public\.refund_declarations d/g)).toHaveLength(2);
    expect(sql7).toContain("r.params->>'answer' = 'not_yet'");
    expect(sql7).toContain("<= now() - interval '3 days'");
    expect(sql7).toContain("= 1\n");
    expect(sql7).not.toMatch(/cron|pg_net|http/i);
  });
  it("server only", () => {
    expect([...sql7.matchAll(/GRANT[^;]*;/gi)].map((m) => m[0])).toEqual([
      "GRANT EXECUTE ON FUNCTION public.v1_refund_reminders(uuid) TO service_role;",
      "GRANT EXECUTE ON FUNCTION public.v1_answer_reminder(uuid, uuid, text) TO service_role;",
    ]);
  });
});
