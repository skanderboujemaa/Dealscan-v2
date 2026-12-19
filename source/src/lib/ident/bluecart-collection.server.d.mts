export type CollectionBinding = {status:'dispatched';taskId:string;attempt:1;contextId:string;itemId:string;gtin:string;title:string;variantKey:string;store:string;zoneKey:string;worker:string};
export type CollectionGate = {
 prepare(input:{worker:string;started:string;remaining:number}):Promise<unknown>;
 settle(input:{taskId:string;worker:string;attempt:number;credits:number|null;known:boolean}):Promise<unknown>;
 publish(input:{taskId:string;attempt:number;contextId:string;proof:Record<string,unknown>}):Promise<unknown>;
};
export function isCollectionBinding(t:unknown):t is CollectionBinding;
export function qualifyCollection(t:unknown,body:unknown,fetchedAt:string):{reasons:string[];proof:Record<string,unknown>|null};
export function runBlueCartCollection(options:{enabled?:boolean;apiKey:string;worker:string;gate:CollectionGate;transport:typeof fetch;now?:()=>Date}):Promise<{status:string;credits?:number;reasons?:string[]}>;
