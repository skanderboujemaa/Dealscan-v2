import { describe, expect, it } from "vitest";
import { assertActiveSession, ownReceiptPath } from "@/lib/x1-session";
describe("X1 active session and storage scope",()=>{
  it("allows an explicitly active session",async()=>expect(assertActiveSession(async()=>({data:true,error:null}))).resolves.toBeUndefined());
  for(const data of [false,null,undefined,"true",1]) it(`rejects ${String(data)}`,async()=>expect(assertActiveSession(async()=>({data,error:null}))).rejects.toThrow("Unauthorized"));
  it("rejects RPC errors even when data is true",async()=>expect(assertActiveSession(async()=>({data:true,error:new Error("RPC")}))).rejects.toThrow("Unauthorized"));
  it("rejects transport failure",async()=>expect(assertActiveSession(async()=>{throw new Error("network");})).rejects.toThrow("Unauthorized"));
  it("accepts a private file key",()=>expect(ownReceiptPath("owner/receipt.png","owner")).toBe(true));
  for(const path of ["other/receipt.png","owner/../other.png","owner/nested/file.png","owner/%2e%2e","owner/","https://example.test/owner/file.png","owner/abc\\x.png"]) it(`rejects ${path}`,()=>expect(ownReceiptPath(path,"owner")).toBe(false));
});
