// Copies the aicek-* skills from the repo's .agents/skills (single source of truth) into dist/bundled-skills,
// where `aicek skills install` reads them. In the Docker build, ../.agents/skills is /opt/.agents/skills.
import { cpSync, existsSync, readdirSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkg = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(pkg, "..", ".agents", "skills");
const out = join(pkg, "dist", "bundled-skills");
if (!existsSync(src)) { console.error(`bundle-skills: ${src} not found`); process.exit(1); }
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const names = readdirSync(src, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith("aicek-")).map((e) => e.name).sort();
if (names.length === 0) { console.error("bundle-skills: no aicek-* skills found"); process.exit(1); }
for (const n of names) cpSync(join(src, n), join(out, n), { recursive: true });
console.log(`bundled ${names.length} skills into dist/bundled-skills`);
