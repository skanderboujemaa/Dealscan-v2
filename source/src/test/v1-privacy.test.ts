import { describe, expect, it } from "vitest";
import { privacyOfficer, receiptDeleteAfter, signupConsent } from "@/lib/v1/privacy";
import {
  deleteAccount,
  exportUserData,
  processFileDeletions,
  purgeExpiredReceipts,
  type FileDeletion,
  type V1Admin,
} from "@/lib/v1/privacy.server";

/** Faux client « service role » : enregistre l'ordre des opérations, aucun réseau. */
function fakeAdmin(
  opts: {
    queue?: FileDeletion[];
    deleteUserError?: string;
    removeError?: Record<string, string>;
    rpc?: Record<string, unknown>;
  } = {},
) {
  const log: string[] = [];
  let queue = [...(opts.queue ?? [])];
  const updates: Record<string, unknown>[] = [];
  const admin: V1Admin = {
    rpc: async (fn, args) => {
      log.push(`rpc:${fn}:${JSON.stringify(args)}`);
      return fn in (opts.rpc ?? {})
        ? { data: opts.rpc![fn], error: null }
        : { data: null, error: { message: "unknown" } };
    },
    from: () => ({
      select: () => ({
        order: () => ({
          limit: async (n: number) => {
            log.push("queue:read");
            return { data: queue.slice(0, n), error: null };
          },
        }),
      }),
      delete: () => ({
        in: async (_c: string, ids: number[]) => {
          log.push(`queue:delete:${ids.join(",")}`);
          queue = queue.filter((q) => !ids.includes(q.id));
          return { data: null, error: null };
        },
      }),
      update: (values) => ({
        in: async (_c: string, ids: number[]) => {
          log.push(`queue:update:${ids.join(",")}`);
          updates.push(values);
          return { data: null, error: null };
        },
      }),
    }),
    storage: {
      from: (bucket) => ({
        remove: async (paths) => {
          log.push(`storage:${bucket}:${paths.join(",")}`);
          const err = opts.removeError?.[bucket];
          return err ? { data: null, error: { message: err } } : { data: [], error: null };
        },
      }),
    },
    auth: {
      admin: {
        deleteUser: async (id) => {
          log.push(`auth:delete:${id}`);
          return { error: opts.deleteUserError ? { message: opts.deleteUserError } : null };
        },
      },
    },
  };
  return { admin, log, updates, queue: () => queue };
}
const U = "u0000000-0000-4000-8000-000000000001";
const files: FileDeletion[] = [
  { id: 1, bucket: "receipts", path: `${U}/a.png`, attempts: 0 },
  { id: 2, bucket: "proofs", path: `${U}/p.png`, attempts: 0 },
];

describe("privacy officer comes only from the server environment", () => {
  it("null until both variables are filled with a valid email", () => {
    expect(privacyOfficer({})).toBeNull();
    expect(
      privacyOfficer({
        DEALSCAN_PRIVACY_OFFICER_NAME: "Responsable",
        DEALSCAN_PRIVACY_OFFICER_EMAIL: "",
      }),
    ).toBeNull();
    expect(
      privacyOfficer({
        DEALSCAN_PRIVACY_OFFICER_NAME: "Responsable",
        DEALSCAN_PRIVACY_OFFICER_EMAIL: "not-an-email",
      }),
    ).toBeNull();
    expect(
      privacyOfficer({
        DEALSCAN_PRIVACY_OFFICER_NAME: " Responsable ",
        DEALSCAN_PRIVACY_OFFICER_EMAIL: "privacy@example.test",
      }),
    ).toEqual({ name: "Responsable", email: "privacy@example.test" });
  });
});

describe("signup consent", () => {
  it("privacy consent is mandatory, OCR transfer is optional", () => {
    expect(() => signupConsent(false, true, "fr")).toThrow("privacy_consent_required");
    expect(signupConsent(true, false, "en")).toEqual({
      privacy_accepted: true,
      ocr_transfer_accepted: false,
      language: "en",
    });
  });
});

describe("retention: until the latest adjustment deadline, else 30 days after upload", () => {
  it("uses the latest known deadline", () => {
    expect(receiptDeleteAfter(["2026-12-20", null, "2027-01-15"], "2026-12-01")).toBe("2027-01-15");
  });
  it("unknown deadline → 30 days after upload", () => {
    expect(receiptDeleteAfter([], "2026-12-19")).toBe("2027-01-18");
    expect(receiptDeleteAfter([null], "2026-02-01")).toBe("2026-03-03");
  });
});

describe("account deletion order: database first, files after", () => {
  it("deletes the account, then the queued files, then clears the queue", async () => {
    const f = fakeAdmin({ queue: files });
    expect(await deleteAccount(f.admin, U)).toEqual({ status: "deleted", removed: 2, failed: 0 });
    expect(f.log[0]).toBe(`auth:delete:${U}`);
    expect(f.log.indexOf(`storage:receipts:${U}/a.png`)).toBeGreaterThan(0);
    expect(f.queue()).toEqual([]);
  });
  it("if the database refuses, no file is touched", async () => {
    const f = fakeAdmin({ queue: files, deleteUserError: "fk violation" });
    await expect(deleteAccount(f.admin, U)).rejects.toThrow("account_delete_failed");
    expect(f.log).toEqual([`auth:delete:${U}`]);
    expect(f.queue()).toHaveLength(2);
  });
  it("a storage failure keeps the path queued with the error, for a retry", async () => {
    const f = fakeAdmin({ queue: files, removeError: { proofs: "storage down" } });
    expect(await processFileDeletions(f.admin)).toEqual({ removed: 1, failed: 1 });
    expect(f.queue()).toEqual([files[1]]);
    expect(f.updates).toEqual([{ attempts: 1, last_error: "storage down" }]);
  });
});

describe("expired receipts purge and export", () => {
  it("purges in the database, then removes the files", async () => {
    const f = fakeAdmin({ queue: files, rpc: { v1_purge_expired_receipts: 3 } });
    expect(await purgeExpiredReceipts(f.admin, "2027-02-01")).toEqual({
      receipts: 3,
      removed: 2,
      failed: 0,
    });
    expect(f.log[0]).toBe('rpc:v1_purge_expired_receipts:{"p_today":"2027-02-01","p_limit":100}');
  });
  it("a purge error stops before any file deletion", async () => {
    const f = fakeAdmin({ queue: files });
    await expect(purgeExpiredReceipts(f.admin)).rejects.toThrow("purge_failed");
    expect(f.log.some((l) => l.startsWith("storage:"))).toBe(false);
  });
  it("export returns the server snapshot", async () => {
    const f = fakeAdmin({
      rpc: { v1_export_user: { format: "dealscan-v1-export", receipts: [] } },
    });
    expect(await exportUserData(f.admin, U)).toEqual({
      format: "dealscan-v1-export",
      receipts: [],
    });
    await expect(exportUserData(fakeAdmin().admin, U)).rejects.toThrow("export_failed");
  });
});
