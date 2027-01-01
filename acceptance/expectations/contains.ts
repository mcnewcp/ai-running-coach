import { jsonWithoutPrivate } from "../walkthrough/private";

/**
 * Every way in which `found` doesn't contain `expected`, one line each. An
 * object has to have the expected fields with what's expected in them, and may
 * have others. A list has to have as many items, in the same order. Anything
 * else has to be the same.
 */
export function differences(expected: unknown, found: unknown, at = ""): string[] {
  if (Array.isArray(expected) && Array.isArray(found)) {
    if (expected.length !== found.length) return [`${at || "the output"} has ${count(found.length)}, not ${expected.length}`];
    return expected.flatMap((item, index) => differences(item, found[index], `${at}[${index}]`));
  }
  if (isObject(expected) && isObject(found)) {
    return Object.entries(expected).flatMap(([key, value]) => differences(value, found[key], at ? `${at}.${key}` : key));
  }
  if (Object.is(expected, found)) return [];
  return [`${at || "the output"} is ${found === undefined ? "missing" : jsonWithoutPrivate(found)}, not ${jsonWithoutPrivate(expected)}`];
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const count = (items: number) => (items === 1 ? "1 item" : `${items} items`);
