/** Layers: the domain (src/orders) must not depend on the entry points; entry points reach storage only through the domain. */
module.exports = {
  forbidden: [
    {
      name: "domain-not-to-entry-points",
      severity: "error",
      from: { path: "^src/orders/" },
      to: { path: "^src/(portal|api|batch)\\.ts$" },
    },
    {
      name: "entry-points-not-to-infra",
      severity: "error",
      from: { path: "^src/(portal|api|batch)\\.ts$" },
      to: { path: "^src/infra/" },
    },
  ],
  options: {
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
  },
};
