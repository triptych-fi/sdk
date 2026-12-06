import type { Prepared } from "../intents";
import type { RouterPlan } from "../router";

/** Any SDK value as JSON-safe data: bigints become decimal strings, functions and class instances are left out */
export function toJson(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value !== "object" || value === null) return typeof value === "function" ? undefined : value;
  if (Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, v]) => [key, toJson(v)] as const)
      .filter(([, v]) => v !== undefined),
  );
}

/**
 * A prepared intent as JSON-safe data, to hand back to a model or to log: the preview, the warnings, the approvals
 * still missing, the ETH sent with the call, and the router's encoded actions when there are any
 */
export function preparedToJson(prepared: Prepared<unknown, RouterPlan | undefined>) {
  return {
    preview: toJson(prepared.preview),
    warnings: prepared.warnings,
    approvals: prepared.approvals.map(({ token, spender, amount, allowance }) => ({
      token,
      spender,
      amount: amount.toString(),
      allowance: allowance?.toString(),
    })),
    value: prepared.value.toString(),
    actions: prepared.plan?.encode().actions,
  };
}
