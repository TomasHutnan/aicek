/**
 * Safe access to the shared cache directory (`$TMPDIR/aicek`) for the facts and coverage caches.
 * A shared TMPDIR lets another user pre-create `<cacheRoot>` or `<cacheRoot>/<treeHash>` as a symlink,
 * or an entry as a FIFO or a huge file. So: the root is created 0700; the root and the per-tree
 * directory must be real directories owned by this user with no group/other write; entries are opened
 * with O_NOFOLLOW | O_NONBLOCK and must be regular files under MAX_ENTRY_BYTES. Anything else is a
 * cache miss and nothing is written there; callers never fail because of it.
 */
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** True for a real directory (not a symlink) owned by this user with no group/other write. */
export function trustedDir(path: string): boolean {
  try {
    const st = lstatSync(path);
    if (!st.isDirectory()) return false;                       // lstat: a symlink is not a directory here
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return false;
    return (st.mode & 0o022) === 0;
  } catch {
    return false;
  }
}

/** The cache root itself, created 0700 and verified, or null when it can't be trusted. */
export function trustedCacheRoot(cacheRoot: string): string | null {
  try {
    mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
    return trustedDir(cacheRoot) ? cacheRoot : null;
  } catch {
    return null;
  }
}

/** `<cacheRoot>/<name>` created (0700) and verified, or null when it can't be trusted. */
export function trustedCacheDir(cacheRoot: string, name: string): string | null {
  try {
    mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
    if (!trustedDir(cacheRoot)) return null;
    const dir = join(cacheRoot, name);
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") return null;
    }
    return trustedDir(dir) ? dir : null;
  } catch {
    return null;
  }
}

/** Text of a regular, non-symlink, size-capped file, or null. Never blocks on a FIFO. */
export function readCacheFile(path: string): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > MAX_ENTRY_BYTES) return null;
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  }
  finally {
    if (fd !== undefined) closeSync(fd);
  }
}
