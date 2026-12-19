import { describe, expect, it } from "vitest";
import { MESSAGES, formatDayFor, hasMessage, translate, translateCode } from "@/lib/i18n";
import { RECEIPT_STATUS_LABELS } from "@/lib/receipt-file";
import { MONITOR_LABELS } from "@/lib/watch-status";
import { OPPORTUNITY_TITLE, REASON_LABELS } from "@/lib/refund-opportunity";
import { CHANNEL_LABELS, POLICY_STATUS_LABELS } from "@/lib/policy-schema";
import { pilotButton, type PilotState } from "@/lib/monitoring-pilot";

// The server keeps its French labels; the UI must show the same French text and have an English one.
const tables: [string, Record<string, string>][] = [
  ["receiptStatus", RECEIPT_STATUS_LABELS],
  ["monitor", MONITOR_LABELS],
  ["reason", REASON_LABELS],
  ["channel", CHANNEL_LABELS],
  [
    "policyStatus",
    Object.fromEntries(Object.entries(POLICY_STATUS_LABELS).map(([k, v]) => [k, v.label])),
  ],
];

describe("server codes are translated", () => {
  for (const [prefix, table] of tables) {
    it(`${prefix}: same French wording as the server, English present`, () => {
      for (const [code, french] of Object.entries(table)) {
        expect(hasMessage(`${prefix}.${code}`), `${prefix}.${code}`).toBe(true);
        expect(translateCode("fr", prefix, code)).toBe(french);
        expect(translateCode("en", prefix, code)).not.toBe(french);
      }
    });
  }
  it("keeps the opportunity title in sync with the server notification", () => {
    expect(translate("fr", "opportunity.title")).toBe(OPPORTUNITY_TITLE);
    expect(translate("en", "opportunity.title")).toBe("Potential refund — To confirm in store");
  });
  it("covers every receipt checkpoint, line kind, identification, eligibility and history event", () => {
    const codes: Record<string, string[]> = {
      checkpoint: [
        "received",
        "knowledge_checked",
        "ocr_completed",
        "extraction_validated",
        "normalized",
        "duplicate_checked",
        "completed",
        "failed",
      ],
      kind: [
        "product",
        "subtotal",
        "tax",
        "total",
        "payment",
        "change",
        "deposit",
        "discount",
        "other",
        "fee",
      ],
      idStatus: ["confirmed", "candidate", "not_identified", "pending"],
      eligibility: ["eligible", "to_confirm", "not_eligible", "policy_unknown"],
      history: ["opened", "price_changed", "ended", "reopened", "refunded", "corrected"],
      monitorSummary: Object.keys(MONITOR_LABELS),
    };
    for (const [prefix, list] of Object.entries(codes))
      for (const code of list)
        expect(hasMessage(`${prefix}.${code}`), `${prefix}.${code}`).toBe(true);
  });
  it("shows an unknown server code as is, never a guessed label", () => {
    expect(translateCode("en", "receiptStatus", "brand_new_status")).toBe("brand_new_status");
    expect(translateCode("fr", "reason", "")).toBe("");
  });
  it("labels null policy values as unknown in both languages", () => {
    expect(MESSAGES.fr["common.unknown"]).toBe("Inconnu");
    expect(MESSAGES.en["common.unknown"]).toBe("Unknown");
    expect(translate("en", "policy.exclusionsUnknown")).toMatch(/doesn't mean there are none/);
  });
});

describe("pilot buttons expose translatable codes", () => {
  const state = (over: Partial<PilotState>): PilotState =>
    ({ enabled: true, remaining: 3, granted: 5, candidates: [], ...over }) as PilotState;
  it("returns a code for every state, each with FR and EN labels", () => {
    const cases = [
      pilotButton(
        state({
          candidates: [
            { itemId: "a", watchId: "w", authorized: true, reserved: true, selectable: true },
          ] as PilotState["candidates"],
        }),
        "a",
        false,
      ),
      pilotButton(
        state({
          candidates: [
            { itemId: "a", watchId: "w", authorized: false, reserved: true, selectable: true },
          ] as PilotState["candidates"],
        }),
        "a",
        true,
      ),
      pilotButton(
        state({
          candidates: [
            { itemId: "a", watchId: "w", authorized: null, reserved: true, selectable: false },
          ] as unknown as PilotState["candidates"],
        }),
        "a",
        false,
      ),
      pilotButton(state({}), "missing", false),
      pilotButton(
        state({
          remaining: null,
          candidates: [{ itemId: "a", watchId: "w", selectable: true }] as PilotState["candidates"],
        }),
        "a",
        false,
      ),
      pilotButton(
        state({
          remaining: 0,
          candidates: [{ itemId: "a", watchId: "w", selectable: true }] as PilotState["candidates"],
        }),
        "a",
        false,
      ),
      pilotButton(
        state({
          candidates: [{ itemId: "a", watchId: "w", selectable: true }] as PilotState["candidates"],
        }),
        "a",
        false,
      ),
    ];
    expect(cases.map((c) => c?.code)).toEqual([
      "authorized",
      "checking",
      "selected",
      "unavailable",
      "notConfigured",
      "exhausted",
      "watch",
    ]);
    for (const c of cases) {
      expect(translate("fr", `pilot.${c!.code}`)).toBe(c!.label);
      expect(translate("en", `pilot.${c!.code}`)).not.toBe(c!.label);
    }
    expect(pilotButton(state({ enabled: false }), "a", false)).toBeNull();
  });
});

describe("calendar dates", () => {
  it("never shifts a purchase date to the previous day", () => {
    expect(formatDayFor("en", "2026-01-01")).toMatch(/January 1, 2026/);
    expect(formatDayFor("fr", "2026-01-01")).toMatch(/^1(er)? janvier 2026$/);
  });
});
