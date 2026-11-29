/** Keeps LLM-capable code (patch, reconfig) out of the deterministic verify path (determinism.md). */
module.exports = {
  forbidden: [
    {
      name: "verify-path-no-llm-modules",
      comment: "Only src/cli.ts may import src/patch or src/reconfig; nothing else on the verify path.",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/(cli\\.ts$|patch/|reconfig/)" },
      to: { path: "^src/(patch|reconfig)/" },
    },
    {
      name: "verify-path-no-tui",
      comment: "Ink and React are for the interactive mode only: nothing outside src/tui/ may import them, and only src/cli.ts may import src/tui/ (lazily, with await import()).",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/(cli\\.ts$|tui/)" },
      to: { path: "^(src/tui/|node_modules/(ink|react|react-dom|ink-testing-library)(/|$))" },
    },
    {
      name: "tui-lazy-import-only",
      comment: "cli.ts reaches the TUI only through a dynamic import(), so verify/patch/CI never load React.",
      severity: "error",
      from: { path: "^src/cli\\.ts$" },
      to: { path: "^src/tui/", dependencyTypesNot: ["dynamic-import"] },
    },
    {
      name: "tui-no-llm-modules",
      comment: "The TUI gets patch/engine through injected callbacks from cli.ts; it never imports them.",
      severity: "error",
      from: { path: "^src/tui/" },
      to: { path: "^src/(patch|reconfig|engine\\.ts)" , dependencyTypesNot: ["type-only"] },
    },
    {
      name: "skills-cli-only",
      comment: "`aicek skills` copies files; only src/cli.ts (lazily) may import it, so it can never sit on the verify path.",
      severity: "error",
      from: { path: "^src/", pathNot: "^src/(cli\\.ts$|skills/)" },
      to: { path: "^src/skills/" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: { extensions: [".ts", ".tsx", ".js"] },
  },
};
