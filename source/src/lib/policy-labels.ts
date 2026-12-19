import type { MessageKey } from "./i18n";

const START_KEYS: Record<string, MessageKey> = {
  purchase: "policy.startPurchase",
  delivery: "policy.startDelivery",
  receipt_of_goods: "policy.startReceipt",
  order: "policy.startOrder",
  delivery_or_pickup: "policy.startDeliveryOrPickup",
};

/** A missing start is unknown, never assumed to be the purchase date. */
export function policyStartLabel(t: (key: MessageKey, vars?: Record<string, string | number>) => string, start: string | null | undefined): string {
  if (!start) return t("policy.startUnknown");
  const key = START_KEYS[start];
  return key ? t(key) : t("policy.startOther", { start });
}
