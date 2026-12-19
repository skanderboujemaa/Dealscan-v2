import { describe, expect, it } from "vitest";
import { identifyReceiptProducts } from "@/lib/product-identity.server";

describe("doublon certain", () => {
  it("s'arrête avant l'identification, les prix et les surveillances", async () => {
    const tables: string[] = [];
    const admin = {
      from(table: string) {
        tables.push(table);
        if (table !== "receipts") throw new Error(`table ${table} ne doit pas être touchée`);
        const chain = {
          select: () => chain,
          eq: () => chain,
          single: async () => ({ data: { id: "r", user_id: "u", merchant_id: "m", currency: "CAD", duplicate_status: "certain" }, error: null }),
        };
        return chain;
      },
    };
    const fetchImpl = (() => { throw new Error("aucun appel externe attendu"); }) as unknown as typeof fetch;
    const result = await identifyReceiptProducts(admin as never, "r", fetchImpl);
    expect(result).toMatchObject({ skipped: "duplicate" });
    expect(tables).toEqual(["receipts"]);
  });
});
