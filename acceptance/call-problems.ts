// What's wrong with a tool call in a scenario file, by what the server says
// of its tools.
import type { Tool } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { NamedCall } from "./expectations";

/**
 * Why `call` can't be made, or can't return `output`, a line each. An argument
 * the tool hasn't got is wrong too: the server would ignore it, and an
 * expectation that has it would never match a call.
 */
export function callProblems({ call: { tool, args }, made, onlyReads, output }: NamedCall, registered: Tool[]): string[] {
  const found = registered.find(({ name }) => name === tool);
  if (!found) return [`the server has no tool called "${tool}"`];
  return [
    ...(onlyReads && found.annotations?.readOnlyHint !== true ? [`${tool} isn't only for reading, so it can't be used to show the judge something`] : []),
    ...misfits(args, found.inputSchema, made).map((problem) => `${tool}: ${problem}`),
    ...(output && found.outputSchema ? misfits(output, found.outputSchema, false).map((problem) => `${tool} returns: ${problem}`) : []),
  ];
}

/** Where `value` doesn't fit a tool's `schema`. Unless it's `whole`, it may leave out anything. */
function misfits(value: unknown, schema: object, whole: boolean): string[] {
  const { error } = z.fromJSONSchema(closed(schema, whole) as Parameters<typeof z.fromJSONSchema>[0]).safeParse(value);
  return (error?.issues ?? []).map(({ path, message }) => [...path.map(String), message].join(": "));
}

/** A JSON Schema that allows no fields but those it names and, unless it's for a `whole` value, requires none. */
function closed(schema: unknown, whole: boolean): unknown {
  if (Array.isArray(schema)) return schema.map((item) => closed(item, whole));
  if (typeof schema !== "object" || schema === null) return schema;
  const { properties, required, ...rest } = schema as Record<string, unknown>;
  return {
    ...(properties ? { additionalProperties: false } : {}),
    ...closedValues(rest, whole),
    // What's in here are the fields' names, and not the schema's own words.
    ...(properties ? { properties: closedValues(properties, whole) } : {}),
    ...(whole && required ? { required } : {}),
  };
}

const closedValues = (schemas: object, whole: boolean) => Object.fromEntries(Object.entries(schemas).map(([key, value]) => [key, closed(value, whole)]));
