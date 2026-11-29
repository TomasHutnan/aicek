import { describe, expect, it } from "vitest";
import { configSchema } from "../../src/config/schema.js";
import { checkedSet, configTargetFiles } from "../../src/source/checked.js";
import type { ImportFact } from "../../src/types.js";

const config = configSchema.parse({
  version: 1,
  requires: "aicek 0.2.0",
  language: "typescript",
  source: ["src/**/*.ts"],
  tests: ["tests/**/*.spec.ts"],
  policies: {
    canDispatch: {
      file: "src/orders/policy.ts",
      used_by: { portal: "src/portal.ts#portalDispatch", api: "src/api.ts#apiDispatch", batch: "src/batch.ts#batchDispatch" },
    },
    canRefund: { file: "src/payments/policy.ts", used_by: ["src/payments/**/*.ts#*Refund", "src/legacy/refund.ts#oldRefund"] },
  },
});

const files = [
  "src/api.ts",
  "src/batch.ts",
  "src/orders/policy.ts",
  "src/orders/types.ts",
  "src/payments/card/refund.ts",
  "src/payments/policy.ts",
  "src/payments/wire.ts",
  "src/portal.ts",
  "src/util/format.ts",
  "src/util/money.ts",
  "tests/a.spec.ts",
];

const imp = (file: string, resolved: string | null): ImportFact => ({ file, specifier: "x", resolved, typeOnly: false, names: [] });

describe("configTargetFiles", () => {
  it("includes policy files, literal handlers (even missing) and expands # globs on the file part", () => {
    expect(configTargetFiles(config, files)).toEqual([
      "src/api.ts",
      "src/batch.ts",
      "src/legacy/refund.ts",
      "src/orders/policy.ts",
      "src/payments/card/refund.ts",
      "src/payments/policy.ts",
      "src/payments/wire.ts",
      "src/portal.ts",
    ]);
  });
});

describe("checkedSet", () => {
  it("is changed ∪ direct reverse importers ∪ config targets, sorted and unique", () => {
    const diff = [
      { path: "src/util/money.ts", status: "modified" as const },
      { path: "src/util/format.ts", status: "renamed" as const, oldPath: "src/util/fmt.ts" },
      { path: "src/old.ts", status: "deleted" as const },
    ];
    const imports = [
      imp("tests/a.spec.ts", "src/util/money.ts"),   // importer of a changed file
      imp("src/orders/types.ts", "src/util/format.ts"),
      imp("src/api.ts", "src/util/money.ts"),        // also a config target: no duplicate
      imp("src/portal.ts", null),                    // package import
      imp("src/util/money.ts", "src/orders/types.ts"), // forward edge only: types.ts not added for this
    ];
    const baseImports = [
      imp("src/payments/wire.ts", "src/old.ts"),     // importer of a deleted file, still at head
      imp("src/removed.ts", "src/util/fmt.ts"),      // gone at head: ignored
    ];
    const checked = checkedSet({ diff, imports, baseImports, config, files });
    expect(checked).toEqual([
      "src/api.ts",
      "src/batch.ts",
      "src/legacy/refund.ts",
      "src/old.ts",
      "src/orders/policy.ts",
      "src/orders/types.ts",
      "src/payments/card/refund.ts",
      "src/payments/policy.ts",
      "src/payments/wire.ts",
      "src/portal.ts",
      "src/util/format.ts",
      "src/util/money.ts",
      "tests/a.spec.ts",
    ]);
  });

  it("always contains the policy and handler files, even for an unrelated diff", () => {
    const checked = checkedSet({ diff: [{ path: "README.md", status: "modified" }], imports: [], config, files });
    expect(checked).toContain("src/orders/policy.ts");
    expect(checked).toContain("src/batch.ts");
    expect(checked[0]).toBe("README.md");
  });
});
