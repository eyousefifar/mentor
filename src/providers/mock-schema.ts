import { z } from "zod";
import { SchemaViolationError } from "./types";

/**
 * Deterministic zod-schema instance generator for the scripted mock provider.
 * Uses zod 4's toJSONSchema and walks a small deterministic subset: first
 * enum option, min-bound numbers, min-length strings, minItems arrays.
 * The result is re-validated against the original schema so the mock fails
 * loudly instead of returning garbage for constraints it cannot satisfy.
 */

interface JsonSchemaNode {
  $ref?: string;
  $defs?: Record<string, JsonSchemaNode>;
  type?: string | string[];
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  additionalProperties?: boolean | JsonSchemaNode;
  items?: JsonSchemaNode;
  prefixItems?: JsonSchemaNode[];
  minItems?: number;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  anyOf?: JsonSchemaNode[];
  oneOf?: JsonSchemaNode[];
  allOf?: JsonSchemaNode[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  format?: string;
}

const MAX_DEPTH = 8;

function walk(node: JsonSchemaNode, root: JsonSchemaNode, depth: number): unknown {
  if (depth > MAX_DEPTH) return null;

  if (typeof node.$ref === "string") {
    const name = node.$ref.replace(/^#\/*(?:\$defs\/)?/, "");
    const target = root.$defs?.[name];
    return target ? walk(target, root, depth + 1) : null;
  }

  if (node.const !== undefined) return node.const;
  if (node.default !== undefined) return node.default;
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0];

  const branch = node.anyOf ?? node.oneOf;
  if (branch && branch.length > 0) return walk(branch[0], root, depth + 1);
  if (node.allOf && node.allOf.length > 0) return walk(node.allOf[0], root, depth + 1);

  if (node.prefixItems) return node.prefixItems.map((item) => walk(item, root, depth + 1));

  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  switch (type) {
    case "object": {
      const obj: Record<string, unknown> = {};
      for (const [key, prop] of Object.entries(node.properties ?? {})) {
        obj[key] = walk(prop, root, depth + 1);
      }
      return obj;
    }
    case "array": {
      const count = node.minItems ?? (node.items ? 1 : 0);
      return Array.from({ length: count }, () =>
        node.items ? walk(node.items, root, depth + 1) : null,
      );
    }
    case "string": {
      if (node.format === "date-time") return "2026-01-01T00:00:00.000Z";
      if (node.format === "date") return "2026-01-01";
      const min = node.minLength ?? 0;
      const base = "mock".repeat(Math.ceil(Math.max(min, 1) / 4)).slice(0, Math.max(min, 4));
      return node.maxLength !== undefined
        ? base.slice(0, Math.min(base.length, node.maxLength))
        : base;
    }
    case "number":
    case "integer": {
      const min =
        node.minimum ?? (node.exclusiveMinimum !== undefined ? node.exclusiveMinimum + 1 : 0);
      const max = node.maximum ?? Number.MAX_SAFE_INTEGER;
      const value = Math.min(min, max);
      return type === "integer" ? Math.ceil(value) : value;
    }
    case "boolean":
      return false;
    case "null":
      return null;
    default:
      // No type constraint (z.unknown(), unrepresentable "any"): null.
      return null;
  }
}

/**
 * Produce a deterministic instance of the schema. Throws SchemaViolationError
 * when the generated instance does not validate (e.g. pattern-only string
 * constraints the walker cannot satisfy).
 */
export function instanceFromSchema<T>(schema: z.ZodType<T>): T {
  const jsonSchema = z.toJSONSchema(schema, {
    io: "output",
    unrepresentable: "any",
  }) as JsonSchemaNode;
  const instance = walk(jsonSchema, jsonSchema, 0);
  const parsed = schema.safeParse(instance);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new SchemaViolationError(
      `mock cannot produce a schema-valid instance (${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"})`,
    );
  }
  return parsed.data;
}
