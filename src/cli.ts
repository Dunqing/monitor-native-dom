import { spawnSync } from "node:child_process";

// Command-line helpers shared by the bench scripts, kept free of side effects so
// any script can import them.

/** Splits `--name=value` into its name and value; the value is empty without `=`. */
export function splitOption(arg: string): [string, string] {
  const separator = arg.indexOf("=");
  return separator === -1 ? [arg, ""] : [arg.slice(0, separator), arg.slice(separator + 1)];
}

/** The short commit checked out at root, or null outside a git checkout. */
export function shortCommit(root: string): string | null {
  const result = spawnSync("git", ["rev-parse", "--short", "HEAD"], {
    cwd: root,
    encoding: "utf8"
  });
  return result.status === 0 ? result.stdout.trim() : null;
}
