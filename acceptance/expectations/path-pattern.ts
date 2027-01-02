// A document's path in which a `*` stands for anything, a `/` too. A timezone
// can be one as well (conduct.ts).
//
// A new document's path can't have a `*` in it. One that the runner made
// before, on a device that allows it, can: such a path can't be named by
// itself, because its `*` also stands for anything else.

export const isPattern = (path: unknown): path is string => typeof path === "string" && path.includes("*");

export function isLike(path: string, pattern: string): boolean {
  const parts = pattern.split("*").map((part) => part.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(path);
}
