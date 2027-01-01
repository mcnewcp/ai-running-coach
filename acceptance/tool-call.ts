import { z } from "zod";

/** A call of one of the server's tools. */
export type ToolCall = { tool: string; args: Record<string, unknown> };

/** How a file writes one: the tool's name with its arguments under it, e.g. `add_shoe: { id: trainer-blue }`. */
export const toolCallSchema = z
  .record(z.string(), z.record(z.string(), z.unknown()).nullable())
  .refine((call) => Object.keys(call).length === 1, "a tool call is one tool's name with its arguments under it")
  .transform((call): ToolCall => {
    const [tool, args] = Object.entries(call)[0]!;
    return { tool, args: args ?? {} };
  });
