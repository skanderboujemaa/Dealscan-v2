import { beforeEach, describe, expect, it, vi } from "vitest";
import { runIdentityQueue } from "@/lib/identity-queue.server";
import { createIdentityClient } from "@/lib/identity-client.server";
import { identifyReceiptProducts } from "@/lib/product-identity.server";
vi.mock("@/lib/identity-client.server", () => ({ createIdentityClient: vi.fn() }));
vi.mock("@/lib/product-identity.server", () => ({ identifyReceiptProducts: vi.fn() }));
const job = { id:"job", lease_token:"lease", receipt_id:"receipt", analysis_id:"analysis", reference:"code", execution_mode:"parallel_local" };
function setup(overrides: Record<string, unknown> = {}, scopedValue: unknown = true) {
 const log: string[]=[];
 const rpc=vi.fn(async (n:string,_args:unknown) => { log.push(n); return {data: n in overrides ? overrides[n] : n === "ds_x1_identity_claim" ? job : true, error:null}; });
 const scoped={rpc:vi.fn(async () => ({data:scopedValue,error:null}))};
 vi.mocked(createIdentityClient).mockReturnValue(scoped as never);
 vi.mocked(identifyReceiptProducts).mockResolvedValue({metrics:{lines:1}} as never);
 return {admin:{rpc} as never,rpc,scoped,log};
}
beforeEach(()=>vi.resetAllMocks());
describe("X1 0023 identity worker protocol",()=>{
 it("unauthorized wake never claims or writes",async()=>{const t=setup({ds_identity_consume_wake:false});expect((await runIdentityQueue(t.admin,"wake",false,true)).status).toBe(401);expect(t.log).toEqual(["ds_identity_consume_wake"]);expect(identifyReceiptProducts).not.toHaveBeenCalled();});
 it("idle relays recovery",async()=>{const t=setup({ds_x1_identity_claim:null});expect(await (await runIdentityQueue(t.admin,"wake",false,true)).json()).toEqual({status:"idle"});expect(t.log.at(-1)).toBe("ds_identity_wake");});
 it("parallel uses only scoped local work and never wakes paid path",async()=>{const t=setup();expect(await (await runIdentityQueue(t.admin,"wake",false,true)).json()).toEqual({status:"done"});expect(createIdentityClient).toHaveBeenCalledWith("job","lease");expect(t.scoped.rpc).toHaveBeenCalledWith("ds_x1_identity_check_request",{p_id:"job",p_token:"lease"});expect(identifyReceiptProducts).toHaveBeenCalledWith(t.scoped,"receipt",fetch,expect.objectContaining({localOnly:true,openLookups:false,queueFenced:true,deferLearning:true}));expect(t.log).not.toContain("wake_ident");});
 it("missing transport fence fails before business writes",async()=>{const t=setup({},false);expect(await (await runIdentityQueue(t.admin,"wake",false,true)).json()).toEqual({status:"retry_or_dead"});expect(identifyReceiptProducts).not.toHaveBeenCalled();expect(t.rpc).toHaveBeenCalledWith("ds_identity_finish",expect.objectContaining({p_ok:false}));expect(t.log.at(-1)).toBe("ds_identity_wake");});
 it("rejected finish is never reported as completed",async()=>{const t=setup({ds_identity_finish:false});expect(await (await runIdentityQueue(t.admin,"wake",false,true)).json()).toEqual({status:"lease_lost"});expect(t.log).not.toContain("wake_ident");});
 it("serial keeps existing authorized wake only outside preview",async()=>{const t=setup({ds_x1_identity_claim:{...job,execution_mode:"serial"}});await runIdentityQueue(t.admin,"wake",true,false);expect(t.log).not.toContain("wake_ident");const t2=setup({ds_x1_identity_claim:{...job,execution_mode:"serial"}});await runIdentityQueue(t2.admin,"wake",false,false);expect(t2.log).toContain("wake_ident");});
 it("identification failure records retry and relays",async()=>{const t=setup();vi.mocked(identifyReceiptProducts).mockRejectedValue(new Error("simulated"));expect(await (await runIdentityQueue(t.admin,"wake",false,true)).json()).toEqual({status:"retry_or_dead"});expect(t.log.at(-1)).toBe("ds_identity_wake");});
});
