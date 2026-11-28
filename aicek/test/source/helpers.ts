/** Throwaway git repos for source tests: fixed identity, dates and no signing, so commits are reproducible. */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const GIT_ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  LC_ALL: "C",
};

const temps: string[] = [];

/** A fresh temp directory, removed by cleanupTemps(). */
export function tempDir(prefix = "aicek-src-"): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
}

export function cleanupTemps(): void {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function gitc(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  });
}

export function initRepo(): string {
  const dir = tempDir("aicek-repo-");
  gitc(dir, "init", "-q", "-b", "main");
  return dir;
}

export function write(repo: string, files: Record<string, string>): void {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), content);
  }
}

export function remove(repo: string, ...paths: string[]): void {
  for (const p of paths) unlinkSync(join(repo, p));
}

export function makeExecutable(repo: string, path: string): void {
  chmodSync(join(repo, path), 0o755);
}

/** Stage everything and commit; returns the commit sha. */
export function commit(repo: string, message: string): string {
  gitc(repo, "add", "-A");
  gitc(repo, "commit", "-q", "--allow-empty", "-m", message);
  return gitc(repo, "rev-parse", "HEAD").trim();
}
