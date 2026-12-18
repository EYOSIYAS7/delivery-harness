import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/**
 * A builder session runs inside bubblewrap: the whole system is visible read-only, the harness's own folder
 * (`.env`, the database, the checks) and the harness's key folders are replaced by empty ones, and the
 * product's working folder is the only place it can write. Claude Code's own permissions already keep its
 * tools inside the working folder; this keeps a script the builder writes and runs there from reading more.
 */
export interface SandboxOptions {
  /** Folders to show empty: the harness repository (its `.env`, `workdir/`, checks) and key folders. */
  hide: readonly string[];
  /** Keep the network (a Claude Code session needs it; the product's own tests do not). */
  network: boolean;
  /** Further folders put back writable after the hidden ones (a deployed product's store folder). */
  writable?: readonly string[];
}

/** Folders in the developer's home that hold keys, hidden from every builder session. */
export function secretFolders(home = homedir()): string[] {
  return [".config/delivery-harness", ".ssh", ".aws", ".gnupg", ".config/gh", ".netrc"].map((p) => join(home, p)).filter((p) => existsSync(p));
}

/** The `bwrap` arguments (before `--` and the command) for a session whose working folder is `cwd`. */
export function bwrapArgs(workingFolder: string, options: SandboxOptions): string[] {
  // bwrap refuses a relative source path ("workdir/builds/…" when the state folder is the default), so every folder is made absolute.
  const cwd = resolve(workingFolder);
  const hide = options.hide.map((p) => resolve(p));
  const writable = (options.writable ?? []).map((p) => resolve(p));
  return [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    "--tmpfs", "/tmp",
    ...hide.flatMap((path) => ["--tmpfs", path]),
    // After the hidden folders: the working folder sits inside the harness's, and is the one thing put back, writable.
    "--bind", cwd, cwd,
    ...writable.flatMap((path) => ["--bind", path, path]),
    "--chdir", cwd,
    "--die-with-parent",
    "--unshare-pid",
    ...(options.network ? [] : ["--unshare-net"]),
  ];
}

export function bwrapAvailable(): boolean {
  return ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"].some((p) => existsSync(p));
}
