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
    enhancedResolveOptions: { extensions: [".ts", ".js"] },
  },
};
