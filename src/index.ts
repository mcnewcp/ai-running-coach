import { withGitHubOAuth } from "./auth";
import { mcpApi } from "./worker";

export default withGitHubOAuth(mcpApi) satisfies ExportedHandler<Env>;
