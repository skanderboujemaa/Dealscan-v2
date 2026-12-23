// Phase 4d V1 : la preuve d'un remboursement déclaré devient facultative. Aucun réseau.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const read = (p: string) => readFileSync(p, "utf8");
const sql8 = read("db/v1/migrations/0008_v1_optional_proof.sql");
const rb8 = read("db/v1/rollback/0008_v1_optional_proof.sql");
const sql5 = read("db/v1/migrations/0005_v1_refund_declaration.sql");
const sql2 = read("db/v1/migrations/0002_v1_privacy.sql");

describe("V1 schema 0008 (static)", () => {
  it("0005 is left as it was; 0008 replaces the function, same signature, after 0007", () => {
    expect(sql5).toContain(
      "IF p_proof_path IS NULL OR p_proof_path = '' THEN RETURN 'proof_required'; END IF;",
    );
    expect(sql8).toContain(
      "CREATE OR REPLACE FUNCTION public.v1_declare_refund(p_user uuid, p_opportunity uuid, p_status text, p_amount_cents integer, p_proof_path text)",
    );
    expect(sql8).toContain("to_regprocedure('public.v1_answer_reminder(uuid,uuid,text)') IS NULL");
    expect(sql8).toContain("0008 déjà appliquée");
    expect(sql8).toMatch(/BEGIN;[\s\S]*COMMIT;\s*$/);
  });
  it("no proof is accepted; a given proof must still sit in the user's own folder", () => {
    expect(sql8).not.toContain("RETURN 'proof_required'");
    expect(sql8).toContain("IF p_proof_path IS NOT NULL AND (left(p_proof_path");
    expect(sql8).toContain("RETURN 'proof_invalid'");
  });
  it("the amount stays required, positive and capped at what was paid", () => {
    expect(sql8).toContain(
      "IF p_amount_cents IS NULL OR p_amount_cents <= 0 THEN RETURN 'amount_invalid'; END IF;",
    );
    expect(sql8).toContain("IF p_amount_cents > max_cents THEN RETURN 'amount_too_high'; END IF;");
  });
  it("changes no existing row; rollback restores 0005's rule and deletes nothing", () => {
    expect(sql8 + rb8).not.toMatch(
      /\b(DELETE|TRUNCATE|DROP TABLE)\b|UPDATE public\.refund_declarations/i,
    );
    expect(rb8).toContain("RETURN 'proof_required'");
    expect([...sql8.matchAll(/GRANT[^;]*;/gi)].map((m) => m[0])).toEqual([
      "GRANT EXECUTE ON FUNCTION public.v1_declare_refund(uuid, uuid, text, integer, text) TO service_role;",
    ]);
  });
  it("a proof, when there is one, is still queued for erasure (Loi 25); no proof queues nothing", () => {
    expect(sql2).toContain("ELSE p := OLD.proof_path; b := 'proofs'; END IF;");
    expect(sql2).toContain("IF p IS NOT NULL THEN");
    expect(sql2).toContain(
      "CREATE TRIGGER v1_refund_declarations_file_deletion AFTER DELETE ON public.refund_declarations",
    );
  });
});

describe("declaration form and texts", () => {
  const d = read("src/components/v1/declare-v1.tsx");
  it("the photo is behind a small optional link; nothing blocks a declaration without it", () => {
    expect(d).not.toMatch(/proof_required/);
    expect(d).toMatch(/data-testid="v1-add-proof"[\s\S]*t\("v1\.declare\.addProof"\)/);
    expect(d).toMatch(/\.\.\.\(file \? \{ file \} : \{\}\)/);
    expect(fr["v1.declare.addProof"]).toBe("Ajouter une preuve (facultatif)");
    expect(en["v1.declare.addProof"]).toBe("Add proof (optional)");
  });
  it("still 'declared by you'; DealScan never says a refund is verified", () => {
    expect(fr["v1.wallet.receivedTitle"]).toMatch(/déclarés par vous/);
    expect(fr["v1.wallet.receivedNote"]).not.toMatch(/photo/i);
    for (const k of Object.keys(fr).filter((k) => k.startsWith("v1."))) {
      expect((fr as Record<string, string>)[k], k).not.toMatch(/\bvérifiée?s?\b/i);
      expect((en as Record<string, string>)[k], k).not.toMatch(/\bverified\b/i);
    }
  });
  it("deleting a receipt says its proofs go with it", () => {
    expect(fr["v1.deleteConfirm"]).toMatch(/preuves/);
    expect(en["v1.deleteConfirm"]).toMatch(/proofs/);
  });
});
