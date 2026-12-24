import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Agent worktrees live under .claude/worktrees, and .scratch/ is for anything; their tests aren't ours.
    exclude: [...configDefaults.exclude, ".claude/**", ".scratch/**"],
    // Some tests start the server or the import as a process, which is slow on a busy machine.
    testTimeout: 20_000,
  },
});
