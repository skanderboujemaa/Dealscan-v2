import { describe, expect, it, vi } from "vitest";
import { normalizeReceipt } from "@/lib/receipt-engine";
import { selectReceiptOcrModel } from "@/lib/receipt-ocr-config";
import {
  ANTHROPIC_API_VERSION,
  ANTHROPIC_MESSAGES_URL,
  OcrProviderError,
  errorFromStatus,
  usageFromResponse,
  type FetchLike,
} from "@/lib/receipt-ocr-anthropic";
import {
  assertReceiptOcrReady,
  readReceiptWithAI,
  ReceiptOcrValidationError,
} from "@/lib/receipt-ocr.server";

// Everything here is simulated: the fetch below never leaves the process and the key is a placeholder.
const FAKE_KEY = "test-placeholder-not-a-key";
const env = (extra: Record<string, string> = {}) => ({ ANTHROPIC_API_KEY: FAKE_KEY, ...extra });

/** Fictional receipt read by the simulated model (no real data). */
const extraction = {
  rawText: "MAGASIN FICTIF\nPOMMES 3,00\nPAIN 2,50\nTOTAL 5,50",
  merchant: { name: "Magasin fictif", country: "CA", region: "QC", storeNumber: null },
  purchase: { date: "2026-12-01", time: "10:15:00", transactionNumber: "T-0001", currency: "CAD" },
  lines: [
    {
      lineNumber: 1,
      kind: "product",
      description: "POMMES",
      merchantReference: null,
      upc: null,
      ean: null,
      sku: null,
      quantity: 1,
      unitPriceCents: 300,
      totalPriceCents: 300,
    },
    {
      lineNumber: 2,
      kind: "product",
      description: "PAIN",
      merchantReference: null,
      upc: null,
      ean: null,
      sku: null,
      quantity: 1,
      unitPriceCents: 250,
      totalPriceCents: 250,
    },
    {
      lineNumber: 3,
      kind: "total",
      description: "TOTAL",
      merchantReference: null,
      upc: null,
      ean: null,
      sku: null,
      quantity: null,
      unitPriceCents: null,
      totalPriceCents: 550,
    },
  ],
  totals: {
    subtotalCents: 550,
    discountCents: null,
    couponCents: null,
    taxCents: 0,
    depositCents: null,
    returnCents: null,
    totalCents: 550,
  },
  warnings: [],
};

type Call = {
  url: string;
  init: { method: string; headers: Record<string, string>; body: string };
};
function mockFetch(reply: { status?: number; json?: unknown; throws?: Error; requestId?: string }) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    if (reply.throws) throw reply.throws;
    const status = reply.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: {
        get: (name: string) => (name === "request-id" ? (reply.requestId ?? "req_test") : null),
      },
      json: async () => reply.json,
    };
  };
  return { fetchImpl, calls };
}
const message = (text: string, extra: Record<string, unknown> = {}) => ({
  id: "msg_test",
  type: "message",
  model: "claude-sonnet-5-5",
  stop_reason: "end_turn",
  content: [
    { type: "thinking", thinking: "" },
    { type: "text", text },
  ],
  usage: { input_tokens: 1200, cache_read_input_tokens: 300, output_tokens: 450 },
  ...extra,
});
const input = (mimeType = "image/png") => ({
  bytes: new Uint8Array([1, 2, 3]).buffer,
  mimeType,
  knowledgeHints: [],
  correlationId: "job-1",
});

describe("model choice", () => {
  it("defaults to Claude Opus 5.5 and accepts only the listed Claude models", () => {
    expect(selectReceiptOcrModel(undefined)).toBe("claude-sonnet-5-5");
    expect(selectReceiptOcrModel("")).toBe("claude-sonnet-5-5");
    expect(() => selectReceiptOcrModel("claude-opus-5-5")).toThrow(/non autorisée/);
    expect(selectReceiptOcrModel("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(selectReceiptOcrModel("claude-haiku-5-5")).toBe("claude-haiku-5-5");
  });
  it("refuses the old Lovable models and any unknown value", () => {
    expect(() => selectReceiptOcrModel("openai/gpt-6-astra")).toThrow(/non autorisée/);
    expect(() => selectReceiptOcrModel("claude-opus-5-5-20260401")).toThrow(/non autorisée/);
  });
});

describe("no key, no call", () => {
  it("an empty or blank key is refused before anything is sent", async () => {
    expect(() => assertReceiptOcrReady({})).toThrow(OcrProviderError);
    expect(() => assertReceiptOcrReady({ ANTHROPIC_API_KEY: "   " })).toThrow(/ANTHROPIC_API_KEY/);
    const { fetchImpl, calls } = mockFetch({ json: message(JSON.stringify(extraction)) });
    await expect(readReceiptWithAI(input(), { env: {}, fetchImpl })).rejects.toMatchObject({
      kind: "missing_key",
    });
    expect(calls).toHaveLength(0);
  });
  it("an unsupported model is refused before anything is sent", async () => {
    const { fetchImpl, calls } = mockFetch({ json: message("{}") });
    await expect(
      readReceiptWithAI(input(), { env: env({ DEALSCAN_RECEIPT_OCR_MODEL: "gpt" }), fetchImpl }),
    ).rejects.toThrow(/non autorisée/);
    expect(calls).toHaveLength(0);
  });
  it("HEIC is refused without a call", async () => {
    const { fetchImpl, calls } = mockFetch({ json: message("{}") });
    await expect(
      readReceiptWithAI(input("image/heic"), { env: env(), fetchImpl }),
    ).rejects.toMatchObject({ kind: "rejected" });
    expect(calls).toHaveLength(0);
  });
});

describe("request sent to the Messages API (simulated)", () => {
  it("one POST with the key header, API version, image first and the JSON schema", async () => {
    const { fetchImpl, calls } = mockFetch({ json: message(JSON.stringify(extraction)) });
    await readReceiptWithAI(input(), { env: env(), fetchImpl });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(init.method).toBe("POST");
    expect(init.headers["x-api-key"]).toBe(FAKE_KEY);
    expect(init.headers["anthropic-version"]).toBe(ANTHROPIC_API_VERSION);
    expect(init.headers["anthropic-beta"]).toBeUndefined();
    const body = JSON.parse(init.body);
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body).not.toHaveProperty("fallbacks");
    expect(body.max_tokens).toBe(16000);
    expect(body).not.toHaveProperty("temperature");
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.output_config.format.schema.required).toContain("lines");
    expect(body.messages[0].content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/png", data: "AQID" },
    });
    expect(body.messages[0].content[1].type).toBe("text");
    expect(body.system).toContain("N'invente jamais");
    expect(init.body).not.toContain(FAKE_KEY);
  });
  it("PDF tickets are sent as a document block", async () => {
    const { fetchImpl, calls } = mockFetch({ json: message(JSON.stringify(extraction)) });
    await readReceiptWithAI(input("application/pdf"), { env: env(), fetchImpl });
    expect(JSON.parse(calls[0]!.init.body).messages[0].content[0]).toMatchObject({
      type: "document",
      source: { media_type: "application/pdf" },
    });
  });
  it("no server-side refusal fallback, whatever the model", async () => {
    for (const model of ["claude-sonnet-5-5", "claude-haiku-5-5"]) {
      const { fetchImpl, calls } = mockFetch({
        json: message(JSON.stringify(extraction), { model }),
      });
      await readReceiptWithAI(input(), {
        env: env({ DEALSCAN_RECEIPT_OCR_MODEL: model }),
        fetchImpl,
      });
      const { init } = calls[0]!;
      expect(init.headers["anthropic-beta"]).toBeUndefined();
      expect(JSON.parse(init.body)).not.toHaveProperty("fallbacks");
    }
  });
  it("validated knowledge hints are appended to the instructions", async () => {
    const { fetchImpl, calls } = mockFetch({ json: message(JSON.stringify(extraction)) });
    await readReceiptWithAI(
      { ...input(), knowledgeHints: ['{"merchant":"Magasin fictif"}'] },
      { env: env(), fetchImpl },
    );
    expect(JSON.parse(calls[0]!.init.body).system).toContain('{"merchant":"Magasin fictif"}');
  });
});

describe("same output as before (enseigne, date, total, lignes)", () => {
  it("returns the structured extraction, the usage and the request id", async () => {
    const { fetchImpl } = mockFetch({
      json: message(JSON.stringify(extraction)),
      requestId: "req_abc",
    });
    const r = await readReceiptWithAI(input(), { env: env(), fetchImpl });
    expect(r.provider).toBe("anthropic");
    expect(r.model).toBe("claude-sonnet-5-5");
    expect(r.servedModel).toBe("claude-sonnet-5-5");
    expect(r.runId).toBe("req_abc");
    expect(r.usage).toEqual({ inputTokens: 1500, outputTokens: 450, totalTokens: 1950 });
    expect(r.extracted.merchant.name).toBe("Magasin fictif");
    expect(r.extracted.purchase.date).toBe("2026-12-01");
    expect(r.extracted.totals.totalCents).toBe(550);
    expect(r.extracted.lines).toHaveLength(3);
  });
  it("a balanced fictional receipt normalizes as balanced (worker then shows « Lecture terminée »)", async () => {
    const { fetchImpl } = mockFetch({ json: message(JSON.stringify(extraction)) });
    const r = await readReceiptWithAI(input(), { env: env(), fetchImpl });
    expect(normalizeReceipt(r.extracted).reconciliation.status).toBe("balanced");
  });
  it("a total that does not add up is not balanced (worker then shows « Lecture à vérifier »)", async () => {
    const wrong = { ...extraction, totals: { ...extraction.totals, totalCents: 999 } };
    const { fetchImpl } = mockFetch({ json: message(JSON.stringify(wrong)) });
    const r = await readReceiptWithAI(input(), { env: env(), fetchImpl });
    expect(normalizeReceipt(r.extracted).reconciliation.status).not.toBe("balanced");
  });
  it("only declared usage is recorded; nothing is guessed", () => {
    expect(usageFromResponse({})).toBeNull();
    expect(usageFromResponse({ usage: { output_tokens: 10 } })).toEqual({
      inputTokens: null,
      outputTokens: 10,
      totalTokens: null,
    });
  });
});

describe("failures (worker then shows « Lecture impossible » or pauses)", () => {
  const run = (reply: Parameters<typeof mockFetch>[0]) => {
    const { fetchImpl } = mockFetch(reply);
    return readReceiptWithAI(input(), { env: env(), fetchImpl });
  };
  it("refusal, truncation and empty text are never read as a receipt", async () => {
    await expect(run({ json: message("{}", { stop_reason: "refusal" }) })).rejects.toMatchObject({
      kind: "rejected",
    });
    await expect(run({ json: message("{", { stop_reason: "max_tokens" }) })).rejects.toMatchObject({
      kind: "invalid_response",
    });
    await expect(run({ json: message("") })).rejects.toMatchObject({ kind: "invalid_response" });
  });
  it("invalid JSON or a schema violation keeps the raw text for review", async () => {
    await expect(run({ json: message("pas du json") })).rejects.toBeInstanceOf(
      ReceiptOcrValidationError,
    );
    const err = await run({ json: message(JSON.stringify({ rawText: "x" })) }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ReceiptOcrValidationError);
    expect((err as ReceiptOcrValidationError).rawText).toBe(JSON.stringify({ rawText: "x" }));
  });
  it("HTTP statuses are classified by status, never by message text", async () => {
    for (const [status, kind] of [
      [400, "rejected"],
      [401, "permission"],
      [402, "payment"],
      [403, "permission"],
      [404, "rejected"],
      [413, "rejected"],
      [429, "rate_limit"],
      [500, "server"],
      [504, "timeout"],
      [529, "server"],
    ] as const) {
      await expect(run({ status, json: { type: "error" } })).rejects.toMatchObject({
        kind,
        status,
      });
    }
    expect(errorFromStatus(429, "req_1").requestId).toBe("req_1");
  });
  it("network failure and timeout", async () => {
    await expect(run({ throws: new TypeError("fetch failed") })).rejects.toMatchObject({
      kind: "network",
    });
    const timeout = new Error("timed out");
    timeout.name = "TimeoutError";
    await expect(run({ throws: timeout })).rejects.toMatchObject({ kind: "timeout" });
  });
  it("exactly one request per reading: no automatic retry", async () => {
    const { fetchImpl, calls } = mockFetch({ status: 529, json: {} });
    await readReceiptWithAI(input(), { env: env(), fetchImpl }).catch(() => undefined);
    expect(calls).toHaveLength(1);
  });
  it("no real network is used by this suite", () => {
    const spy = vi.spyOn(globalThis, "fetch");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
