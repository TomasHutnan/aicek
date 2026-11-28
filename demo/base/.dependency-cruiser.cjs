/** Layers: the domain (src/orders) must not depend on the entry points. */
module.exports = {
  forbidden: [
    {
      name: "domain-not-to-entry-points",
      severity: "error",
      from: { path: "^src/orders/" },
      to: { path: "^src/(portal|api|batch)\\.ts$" },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
  },
};
