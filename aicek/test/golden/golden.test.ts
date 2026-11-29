import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/load.js";
import { usedByEntries } from "../../src/config/schema.js";
import type { Report } from "../../src/types.js";
import {
  PLACEHOLDER_PATHS,
  assertMatchesGolden,
  checkConsistency,
  loadGolden,
  placeholderPaths,
  reportSchema,
} from "./compare.js";

const here = (p: string) => new URL(p, import.meta.url);
const demo = (p: string) => readFileSync(here(`../../../demo/${p}`), "utf8");

// Head configs: every branch except edit-config keeps main's aicek.yml; edit-config drops the batch line (demo/patches/edit-config.diff).
const BASE_YML = demo("base/aicek.yml");
const BATCH_LINE = "      batch:  src/batch.ts#batchDispatch\n";
const EDIT_YML = BASE_YML.replace(BATCH_LINE, "");

const CASES = [
  { name: "patch-a", yml: BASE_YML },
  { name: "patch-b", yml: BASE_YML },
  { name: "patch-b-restyled", yml: BASE_YML },
  { name: "patch-c", yml: BASE_YML },
  { name: "edit-config", yml: EDIT_YML },
  { name: "tests-weakened", yml: BASE_YML },
  { name: "guard-bypass", yml: BASE_YML },
  { name: "architecture-drift", yml: BASE_YML },
] as const;

const goldenUrl = (name: string) => here(`./${name}.report.json`);

/** CRAP(m) × (1 + dup) × sites, score.md. */
const risk = (comp: number, cov: number, dup: 0 | 1, sites: number) =>
  (comp ** 2 * (1 - cov / 100) ** 3 + comp) * (1 + dup) * sites;

describe("golden reports", () => {
  it("edit-config head config is main's minus exactly the batch handler", () => {
    expect(BASE_YML.split(BATCH_LINE).length).toBe(2);
    expect(demo("patches/edit-config.diff")).toContain(`-${BATCH_LINE}`);
  });

  for (const { name, yml } of CASES) {
    describe(name, () => {
      const raw: unknown = JSON.parse(readFileSync(goldenUrl(name), "utf8"));
      const { config } = loadConfig("aicek.yml", { content: yml });
      const columns = Object.fromEntries(
        Object.entries(config.policies)
          .filter(([, p]) => p.probe)
          .map(([k, p]) => [k, usedByEntries(p).map((e) => e.label ?? e.symbol)]),
      );

      it("conforms to the Report schema", () => {
        expect(() => reportSchema.parse(raw)).not.toThrow();
      });

      it("uses placeholders only in hash fields", () => {
        for (const [path, generic] of placeholderPaths(raw)) {
          expect(PLACEHOLDER_PATHS, `placeholder at ${path}`).toContain(generic);
        }
      });

      it("is internally consistent", () => {
        expect(checkConsistency(loadGolden(goldenUrl(name)), { failOn: config.gate.fail_on, columns })).toEqual([]);
      });
    });
  }

  it("scores match the formula on the demo shapes (score.md)", () => {
    const a = loadGolden(goldenUrl("patch-a")).score;
    const b = loadGolden(goldenUrl("patch-b")).score;
    const e = loadGolden(goldenUrl("edit-config")).score;
    // apiDispatch + batchDispatch, full line coverage; A: comp 2 (if), B: comp 3 (if, ||), dup, 3 sites.
    expect(a).toMatchObject({ base: 0, head: 2 * risk(2, 100, 0, 1) });
    expect(b).toMatchObject({ base: 0, head: 2 * risk(3, 100, 1, 3) });
    expect([a.head, b.head, e.head]).toEqual([4, 36, 0]);
    // patch-b-restyled: other shapes and 4x the lines, but the same complexity per handler, so the same score and terms.
    const br = loadGolden(goldenUrl("patch-b-restyled")).score;
    expect(br).toMatchObject({ base: 0, head: 2 * risk(3, 100, 1, 3) });
    expect(br.terms.map((t) => ({ ...t, line: 0 }))).toEqual(b.terms.map((t) => ({ ...t, line: 0 })));
    // patch-c: the drifted copy is an edit site, so apiDispatch is CRAP 2 × (1 + 1) × 2 sites; batchDispatch delegates.
    expect(loadGolden(goldenUrl("patch-c")).score).toMatchObject({ base: 0, head: risk(2, 100, 1, 2) + risk(2, 100, 0, 1) });
  });
});

describe("assertMatchesGolden", () => {
  const golden = loadGolden(goldenUrl("patch-b"));
  const hex = (n: number, c: string) => c.repeat(n);
  // A plausible engine output: placeholders filled with real-looking values.
  const filled = (): Report => {
    const r = structuredClone(golden);
    r.config.hash = hex(64, "a");
    r.decisionHash = hex(64, "b");
    r.coverage.head.lcovHash = hex(64, "c");
    if (r.coverage.base) r.coverage.base.lcovHash = hex(64, "d");
    r.input.base = hex(40, "1");
    r.input.head = hex(40, "2");
    r.input.treeHash = hex(40, "3");
    r.findings.forEach((f, i) => (f.fingerprint = hex(64, String(i + 4))));
    return r;
  };

  it("accepts a report that differs only in masked fields", () => {
    expect(() => assertMatchesGolden(filled(), goldenUrl("patch-b"))).not.toThrow();
  });

  it("reports each difference with its path", () => {
    const r = filled();
    r.findings[0]!.line = 4;
    r.score.head = 35;
    r.decisionHash = "not-a-hash";
    let msg = "";
    try {
      assertMatchesGolden(r, goldenUrl("patch-b"));
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain("3 differences");
    expect(msg).toContain("$.findings[0].line: expected 5, got 4");
    expect(msg).toContain("$.score.head: expected 36, got 35");
    expect(msg).toContain('$.decisionHash: expected "<hash>", got "not-a-hash"');
  });

  it("does not mask a field the golden pins", () => {
    const r = filled();
    r.findings[0]!.symbol = hex(64, "e");
    expect(() => assertMatchesGolden(r, goldenUrl("patch-b"))).toThrow(/symbol/);
  });
});
