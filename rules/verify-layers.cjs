/** aicek's own architecture, checked by aicek on every PR: the deterministic verify path never imports
 *  LLM-capable code (knowledge-base/determinism.md), and no import cycles. Mirrors aicek/.dependency-cruiser.cjs
 *  with repo-root paths. */
module.exports = {
  forbidden: [
    {
      name: "verify-path-no-llm-modules",
      comment: "Only aicek/src/cli.ts may import aicek/src/patch or aicek/src/reconfig; nothing else on the verify path.",
      severity: "error",
      from: { path: "^aicek/src/", pathNot: "^aicek/src/(cli\\.ts$|patch/|reconfig/)" },
      to: { path: "^aicek/src/(patch|reconfig)/" },
    },
    { name: "no-circular", severity: "error", from: { path: "^aicek/src/" }, to: { circular: true } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "aicek/tsconfig.json" },
    enhancedResolveOptions: { extensions: [".ts", ".js"] },
  },
};
