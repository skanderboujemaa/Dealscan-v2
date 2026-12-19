// Déclarations du pont fourni (bridge.server.mjs) : le code livré n'est pas réécrit.
export type IdentCandidate = { itemId: string; title: string | null; exactGtin: boolean };
export type IdentResult = {
  status: string;
  candidates?: IdentCandidate[];
  searchDiagnostics?: {
    rawCount: number | null; inspectedCount: number; acceptedCount: number;
    invalidItemIds: number; acceptedNumericItemIds: number; truncatedCount: number;
  };
  identity?: { gtin: string; itemId: string; title: string; brand: string | null };
  storeMatches?: boolean;
  pricePublishable?: false;
  rejection?: { reasons: string[]; message?: string | null; returned?: { itemId: string | null; productId: string | null; title: string | null; brand: string | null; barcodes: string[]; link: string | null; store: string | null } };
  proofSaved?: boolean;
};
export type IdentRequest = { grantId: string; userId: string; expectedGtin: string; operation: "search" | "detail"; itemId?: string; storeId?: string; searchTerm?: string };
export function runBoundIdentification(args: {
  rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  binding: IdentRequest;
  apiKey: string | undefined;
  transport: typeof fetch;
  enabled?: boolean;
}): Promise<IdentResult>;
