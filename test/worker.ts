// The harness for the Worker's entry point, with OAuth in front of the MCP API.
// Only test/oauth.test.ts needs it: everything else tests behind OAuth, through
// test/mcp.ts.
import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import worker from "../src/index";

/** Calls the Worker's entry point, optionally with different settings. */
export async function callWorker(
  request: Request,
  overrides: { ALLOWED_GITHUB_USERS?: string } = {},
): Promise<Response> {
  // Real incoming requests always carry Host; the MCP handler checks it.
  request.headers.set("Host", new URL(request.url).host);
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    request as Request<unknown, IncomingRequestCfProperties>,
    { ...env, ...overrides } as Env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

/** Fetches from the Worker as deployed: through its default export, as the runtime calls it. */
export function fetchDeployed(url: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(url, init);
}
