// Phase 4 V1 : déclaration du client (avec preuve), Wallet et Accueil. Base et stockage simulés en mémoire.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@/lib/receipt-file";
import type { V1Db } from "@/lib/v1/receipts-v1.server";
import {
  canDeclare,
  DECLARABLE_STATUSES,
  DECLARE_RESULTS,
  parseWallet,
  proofStoragePath,
} from "@/lib/v1/wallet-v1";
import { declareRefund, proofFileOk } from "@/lib/v1/wallet-v1.server";
import { en } from "@/locales/en";
import { fr } from "@/locales/fr";

const U = "d0000000-0000-4000-8000-0000000000f1";
const O = "0a000000-0000-4000-8000-000000000001";
const bytes = new TextEncoder().encode("recu-remboursement-fictif").buffer;

function fakeAdmin(opts: { file?: ArrayBuffer | null; rpc?: unknown } = {}) {
  const calls: { rpc: [string, unknown][]; download: string[]; updates: [string, unknown][] } = {
    rpc: [],
    download: [],
    updates: [],
  };
  const admin = {
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          calls.download.push(`${bucket}:${path}`);
          return opts.file
            ? { data: { arrayBuffer: async () => opts.file! }, error: null }
            : { data: null, error: new Error("not found") };
        },
      }),
    },
    // Mise à jour des rappels (« Avez-vous obtenu votre remboursement ? ») après une déclaration.
    from: (table: string) => {
      const q = {
        update: (v: unknown) => {
          calls.updates.push([table, v]);
          return q;
        },
        eq: () => q,
        is: () => Promise.resolve({ error: null }),
      };
      return q;
    },
    rpc: async (name: string, args: unknown) => {
      calls.rpc.push([name, args]);
      return { data: opts.rpc ?? "saved", error: null };
    },
  } as unknown as V1Db;
  return { admin, calls };
}

describe("proof path and file rules", () => {
  it("the server picks the path: user folder, then opportunity, then fingerprint", () => {
    const p = proofStoragePath(U, O, "a".repeat(64), "image/png");
    expect(p).toBe(`${U}/${O}/${"a".repeat(64)}.png`);
    // Même forme que celle exigée par la base (0005).
    expect(p).toMatch(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[a-f0-9]{64}\.(jpg|png|webp|pdf)$/);
    expect(proofStoragePath(U, O, "b".repeat(64), "application/pdf").endsWith(".pdf")).toBe(true);
  });
  it("accepts JPEG, PNG, WebP and PDF only, never empty or over 15 MB", () => {
    for (const m of ["image/jpeg", "image/png", "image/webp", "application/pdf"])
      expect(proofFileOk(m, 1000)).toBe(true);
    expect(proofFileOk("image/heic", 1000)).toBe(false);
    expect(proofFileOk("text/html", 1000)).toBe(false);
    expect(proofFileOk("image/png", 0)).toBe(false);
    expect(proofFileOk("image/png", 16 * 1024 * 1024)).toBe(false);
  });
  it("a declaration is possible from open statuses only", () => {
    expect(
      ["to_confirm", "claim_in_progress", "refund_received", "rejected"].every(canDeclare),
    ).toBe(true);
    expect(canDeclare("expired")).toBe(false);
    expect(canDeclare("not_eligible")).toBe(false);
  });
});

describe("declareRefund (server)", () => {
  it("received without proof (optional, 0008): no file is read, no path is sent", async () => {
    const f = fakeAdmin();
    expect(
      await declareRefund(f.admin, U, {
        opportunityId: O,
        status: "refund_received",
        amountCents: 5000,
      }),
    ).toBe("saved");
    expect(f.calls.download).toEqual([]);
    expect(f.calls.rpc[0]?.[1]).toMatchObject({ p_amount_cents: 5000, p_proof_path: null });
  });

  it("refuses a proof that is missing, of the wrong type, or different from what was announced", async () => {
    const hash = await sha256Hex(bytes);
    const base = { opportunityId: O, status: "refund_received" as const, amountCents: 5000 };
    const missing = fakeAdmin({ file: null });
    expect(
      await declareRefund(missing.admin, U, {
        ...base,
        proof: { hash, mime: "image/png", size: bytes.byteLength },
      }),
    ).toBe("proof_invalid");
    const wrongType = fakeAdmin({ file: bytes });
    expect(
      await declareRefund(wrongType.admin, U, {
        ...base,
        proof: { hash, mime: "text/html", size: bytes.byteLength },
      }),
    ).toBe("proof_invalid");
    const other = fakeAdmin({ file: bytes });
    expect(
      await declareRefund(other.admin, U, {
        ...base,
        proof: { hash: "c".repeat(64), mime: "image/png", size: bytes.byteLength },
      }),
    ).toBe("proof_invalid");
    for (const f of [missing, wrongType, other]) expect(f.calls.rpc).toEqual([]);
  });

  it("a verified proof goes to the database with the server-chosen path", async () => {
    const hash = await sha256Hex(bytes);
    const f = fakeAdmin({ file: bytes });
    expect(
      await declareRefund(f.admin, U, {
        opportunityId: O,
        status: "refund_received",
        amountCents: 5000,
        proof: { hash, mime: "image/png", size: bytes.byteLength },
      }),
    ).toBe("saved");
    const path = `${U}/${O}/${hash}.png`;
    expect(f.calls.download).toEqual([`proofs:${path}`]);
    expect(f.calls.rpc).toEqual([
      [
        "v1_declare_refund",
        {
          p_user: U,
          p_opportunity: O,
          p_status: "refund_received",
          p_amount_cents: 5000,
          p_proof_path: path,
        },
      ],
    ]);
  });

  it("a refusal carries no amount and no proof", async () => {
    for (const status of ["rejected"] as const) {
      const f = fakeAdmin();
      await declareRefund(f.admin, U, {
        opportunityId: O,
        status,
        amountCents: 999,
        proof: { hash: "a".repeat(64), mime: "image/png", size: 1 },
      });
      expect(f.calls.download).toEqual([]);
      expect(f.calls.rpc[0]?.[1]).toMatchObject({ p_amount_cents: null, p_proof_path: null });
    }
  });

  it("an unexpected database answer is an error, never a success", async () => {
    const f = fakeAdmin({ rpc: "paid" });
    await expect(
      declareRefund(f.admin, U, { opportunityId: O, status: "rejected" }),
    ).rejects.toThrow("declaration_failed");
  });

  it("store-only: a 'request made' is refused by the server, before the database", async () => {
    const f = fakeAdmin();
    expect(
      await declareRefund(f.admin, U, { opportunityId: O, status: "claim_in_progress" as never }),
    ).toBe("invalid_status");
    expect(f.calls.rpc).toEqual([]);
  });
});

describe("wallet: received = declared by you, potential never received, nothing to withdraw", () => {
  it("reads the server totals prudently", () => {
    expect(
      parseWallet({
        toConfirmCents: 5000,
        eligibleCents: 0,
        claimInProgressCents: 2500,
        receivedCents: 4000,
        potentialCents: 999999,
        withdrawableCents: 4000,
      }),
    ).toEqual({
      toConfirmCents: 5000,
      eligibleCents: 0,
      claimInProgressCents: 2500,
      receivedCents: 4000,
      potentialCents: 7500,
      withdrawableCents: 0,
      declaredOnly: true,
    });
    expect(parseWallet(null)).toMatchObject({ receivedCents: 0, potentialCents: 0 });
    expect(parseWallet({ receivedCents: -5, toConfirmCents: 1.5 })).toMatchObject({
      receivedCents: 0,
      toConfirmCents: 0,
    });
  });

  it("every result and status is translated in French and English", () => {
    const keys = [
      ...DECLARE_RESULTS.map((r) => `v1.declare.result.${r}`),
      ...[...DECLARABLE_STATUSES, "to_confirm", "eligible", "expired", "not_eligible"].map(
        (s) => `v1.status.${s}`,
      ),
    ];
    for (const k of keys) {
      expect((fr as Record<string, string>)[k], k).toBeTruthy();
      expect((en as Record<string, string>)[k], k).toBeTruthy();
    }
  });

  it("says 'declared by you' and never promises money from DealScan", () => {
    for (const k of [
      "v1.wallet.received",
      "v1.wallet.receivedTitle",
      "v1.status.refund_received",
      "v1.home.received",
    ] as const) {
      expect(fr[k]).toMatch(/déclaré(e)?s? par vous/);
      expect(en[k]).toMatch(/declared by you/);
    }
    expect(fr["v1.declare.note"]).toMatch(/DealScan ne verse rien/);
    expect(en["v1.declare.note"]).toMatch(/DealScan pays nothing/);
    expect(fr["v1.wallet.potentialNote"]).toMatch(/n'est pas un remboursement reçu/);
    expect(fr["v1.wallet.withdrawable"]).toMatch(/Rien à retirer/);
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("Wallet and Home pick V1 only when the server says so", () => {
    expect(read("src/routes/wallet.tsx")).toMatch(
      /mode\.dataModel === "v1" \? <V1WalletPage \/> : <WalletPage \/>/,
    );
    expect(read("src/routes/accueil.tsx")).toMatch(
      /mode\.dataModel === "v1" \? <V1HomePage \/> : <HomePage \/>/,
    );
  });
  it("the browser uploads the proof without overwriting, and the server re-checks it", () => {
    expect(read("src/components/v1/declare-v1.tsx")).toMatch(
      /from\("proofs"\)[\s\S]*upsert: false/,
    );
    expect(read("src/lib/v1/wallet-v1.server.ts")).toMatch(
      /sha256Hex\(bytes\)\) !== input\.proof\.hash/,
    );
  });
});
