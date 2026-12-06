import { TriptychError } from "../errors";
import type { JsonSchema } from "./schema";

const isBigIntInput = (value: unknown): value is string | number =>
  (typeof value === "string" && /^[0-9]+$/.test(value)) ||
  (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

function fits(schema: JsonSchema, value: unknown): boolean {
  if (schema.const !== undefined) return value === schema.const;
  if (schema.enum) return typeof value === "string" && schema.enum.includes(value);
  if (schema.format === "bigint") return isBigIntInput(value);
  if (schema.type === "array") return Array.isArray(value);
  if (schema.type === "object")
    return (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      (schema.required ?? []).every((key) => key in value)
    );
  if (schema.type === "integer") return typeof value === "number" && Number.isInteger(value);
  if (schema.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (schema.type === "string")
    return typeof value === "string" && (!schema.pattern || new RegExp(schema.pattern).test(value));
  if (schema.type === "boolean") return typeof value === "boolean";
  return true;
}

/** JSON arguments checked against `schema` and converted for the intent: every `format: "bigint"` becomes a bigint */
export function fromJson(schema: JsonSchema, value: unknown, path: string): unknown {
  if (value === undefined || value === null) return undefined;
  if (schema.oneOf) {
    const option = schema.oneOf.find((o) => fits(o, value));
    if (!option)
      throw new TriptychError("INVALID_INPUT", `${path} matches none of the shapes its schema allows`, { path });
    return fromJson(option, value, path);
  }
  if (schema.format === "bigint") {
    if (!isBigIntInput(value))
      throw new TriptychError("INVALID_INPUT", `${path} must be a whole number, sent as a decimal string`, { path });
    const n = BigInt(value);
    if (schema.minimum !== undefined && n < BigInt(schema.minimum))
      throw new TriptychError("INVALID_INPUT", `${path} must be at least ${schema.minimum}`, { path });
    if (schema.maximum !== undefined && n > BigInt(schema.maximum))
      throw new TriptychError("INVALID_INPUT", `${path} must be at most ${schema.maximum}`, { path });
    if (schema.exclusiveMinimum !== undefined && n <= BigInt(schema.exclusiveMinimum))
      throw new TriptychError("INVALID_INPUT", `${path} must be greater than ${schema.exclusiveMinimum}`, { path });
    return n;
  }
  if (schema.const !== undefined) {
    if (value !== schema.const) throw new TriptychError("INVALID_INPUT", `${path} must be "${schema.const}"`, { path });
    return value;
  }
  if (schema.enum) {
    if (typeof value !== "string" || !schema.enum.includes(value))
      throw new TriptychError("INVALID_INPUT", `${path} must be one of ${schema.enum.join(", ")}`, { path });
    return value;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) throw new TriptychError("INVALID_INPUT", `${path} must be a list`, { path });
    return value.map((item, i) => {
      if (item === undefined || item === null)
        throw new TriptychError("INVALID_INPUT", `${path}[${i}] is required`, { path: `${path}[${i}]` });
      return fromJson(schema.items ?? {}, item, `${path}[${i}]`);
    });
  }
  if (schema.type === "object") {
    if (typeof value !== "object" || Array.isArray(value))
      throw new TriptychError("INVALID_INPUT", `${path} must be an object`, { path });
    const given = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(given)) {
        if (!Object.hasOwn(props, key))
          throw new TriptychError("INVALID_INPUT", `${path}.${key} is not an allowed property`, {
            path: `${path}.${key}`,
          });
      }
    }
    for (const key of schema.required ?? []) {
      if (given[key] === undefined || given[key] === null)
        throw new TriptychError("INVALID_INPUT", `${path}.${key} is required`, { path: `${path}.${key}` });
    }
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(given)) {
      if (v === undefined || v === null) continue;
      const prop = Object.hasOwn(props, key) ? props[key] : undefined;
      out[key] = prop ? fromJson(prop, v, `${path}.${key}`) : v;
    }
    return out;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") throw new TriptychError("INVALID_INPUT", `${path} must be a string`, { path });
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      const expected =
        schema.pattern === "^0x[0-9a-fA-F]{40}$" ? "an 0x address (40 hex characters)" : `pattern ${schema.pattern}`;
      throw new TriptychError("INVALID_INPUT", `${path} must match ${expected}`, { path, pattern: schema.pattern });
    }
    return value;
  }
  if (schema.type === "boolean") {
    if (typeof value !== "boolean") throw new TriptychError("INVALID_INPUT", `${path} must be a boolean`, { path });
    return value;
  }
  if (schema.type === "integer" || schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new TriptychError("INVALID_INPUT", `${path} must be a number`, { path });
    if (schema.type === "integer" && !Number.isInteger(value))
      throw new TriptychError("INVALID_INPUT", `${path} must be an integer`, { path });
    if (schema.minimum !== undefined && value < schema.minimum)
      throw new TriptychError("INVALID_INPUT", `${path} must be at least ${schema.minimum}`, { path });
    if (schema.maximum !== undefined && value > schema.maximum)
      throw new TriptychError("INVALID_INPUT", `${path} must be at most ${schema.maximum}`, { path });
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum)
      throw new TriptychError("INVALID_INPUT", `${path} must be greater than ${schema.exclusiveMinimum}`, { path });
    return value;
  }
  return value;
}
