#!/usr/bin/env node
// Cold fact extraction only: node bench/facts.mjs <dir> [globRoot...]; prints wall ms and a hash of the facts.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { extractFacts } from "../dist/facts/extract.js";
const dir = process.argv[2];
const files = execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.endsWith(".d.ts"));
const t = performance.now();
const f = extractFacts(dir, files, { ref: "x", treeHash: "t" });
const ms = performance.now() - t;
console.log(`${ms.toFixed(0)} ms  ${f.files.length} files  ${f.functions.length} fns  sha ${createHash("sha256").update(JSON.stringify(f)).digest("hex").slice(0, 12)}`);
