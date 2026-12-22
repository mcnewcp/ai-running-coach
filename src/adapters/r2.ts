import type { DocumentStore, StoredDocument } from "../core/stores";

/** The most keys R2 deletes in one call. */
const DELETE_LIMIT = 1000;

/**
 * The core's document store on Cloudflare R2. A document's path is its key,
 * and its version is the ETag, the content's MD5.
 */
export function r2DocumentStore(bucket: R2Bucket): DocumentStore {
  const read = async (path: string): Promise<StoredDocument | null> => {
    const object = await bucket.get(path);
    if (object === null) return null;
    // Not object.text(), which drops a byte order mark.
    const content = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(await object.arrayBuffer());
    return { content, version: object.etag };
  };

  return {
    async list(prefix) {
      const files: { path: string; version: string }[] = [];
      let cursor: string | undefined;
      do {
        const page = await bucket.list({ prefix, cursor });
        files.push(...page.objects.map((object) => ({ path: object.key, version: object.etag })));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor !== undefined);
      return files;
    },
    read,
    async write(path, content, condition) {
      const object = await bucket.put(path, content, {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        // R2 checks the condition and writes atomically, so an edit synced
        // from Obsidian between the check and the write can't be lost.
        onlyIf: "createOnly" in condition ? { etagDoesNotMatch: "*" } : { etagMatches: condition.expectedVersion },
      });
      if (object !== null) return { status: "written", version: object.etag };
      return { status: "conflict", current: await read(path) };
    },
    async delete(paths) {
      for (let i = 0; i < paths.length; i += DELETE_LIMIT) {
        await bucket.delete(paths.slice(i, i + DELETE_LIMIT));
      }
    },
  };
}
