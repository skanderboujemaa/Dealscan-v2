import { describe, expect, it } from "vitest";
import { allUuidPages, chunks, uuidPages } from "../lib/x1-pagination";
const rows = Array.from({length: 1205}, (_,i) => ({ id: String(i).padStart(6,"0") }));
describe("X1 0024 keyset", () => {
  it("passes 1000 and respects smaller server cap", async () => {
    let calls = 0;
    const actual = await allUuidPages(async after => { calls++; return {data: rows.filter(r => after===null || r.id>after).slice(0,73),error:null}; });
    expect(actual).toEqual(rows); expect(calls).toBe(18);
  });
  it("fails closed on a database error", async () => {
    await expect(allUuidPages(async after => after===null ? {data:[{id:"a"}],error:null} : {data:null,error:new Error("db")})).rejects.toThrow("db");
  });
  it("rejects repeated cursor", async () => {
    await expect(allUuidPages(async () => ({data:[{id:"a"}],error:null}))).rejects.toThrow("x1_invalid_keyset_order");
  });
  it("rejects unordered rows", async () => {
    await expect(allUuidPages(async () => ({data:[{id:"b"},{id:"a"}],error:null}))).rejects.toThrow("x1_invalid_keyset_order");
  });
  it("streams empty dataset", async () => { let n=0; for await (const p of uuidPages(async () => ({data:[],error:null}))) n+=p.length; expect(n).toBe(0); });
  it("preserves all batch entries", () => { const b=chunks(rows); expect(b.map(p=>p.length)).toEqual([200,200,200,200,200,200,5]); expect(b.flat()).toEqual(rows); });
  it("rejects invalid chunk size", () => expect(() => chunks(rows,0)).toThrow());
});
