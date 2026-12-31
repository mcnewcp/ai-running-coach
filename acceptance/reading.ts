import type { Tools } from "./throwaway";

/** What a call of one of the server's reading tools returned, or an error if it failed. */
export async function reading<T>(tools: Tools, tool: string, args: Record<string, unknown>): Promise<T> {
  const { failed, output } = await tools.call({ tool, args });
  if (failed) throw new Error(`The Athlete Record couldn't be read. ${tool}: ${output}`);
  return output as T;
}

/** The paths of all the documents there are, sorted. */
export async function documentPaths(tools: Tools): Promise<string[]> {
  const { documents } = await reading<{ documents: { path: string }[] }>(tools, "list_documents", {});
  return documents.map(({ path }) => path);
}

export async function documentText(tools: Tools, path: string): Promise<string> {
  return (await reading<{ content: string }>(tools, "read_document", { path })).content;
}
