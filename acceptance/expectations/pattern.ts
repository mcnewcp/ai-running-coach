// A pattern: a document's path or a timezone in which a `*` stands for
// anything, a `/` too. conduct.ts says which arguments of a call can be one.
//
// A new document's path can't have a `*` in it. One that the runner made
// before, on a device that allows it, can: such a path can't be named by
// itself, because its `*` also stands for anything else.

export const isPattern = (value: unknown): value is string => typeof value === "string" && value.includes("*");

export function isLike(value: string, pattern: string): boolean {
  const parts = pattern.split("*").map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(value);
}
