import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, statSync } from "node:fs";
import { dirname } from "node:path";

const MAX_POLICY_BYTES = 1024 * 1024;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

// A dangling path (or ENOTDIR, EACCES or indeterminate metadata) is not absence.
function verifyAbsent(path: string): void {
  for (let current = path; ; current = dirname(current)) {
    try {
      lstatSync(current);
    } catch (error) {
      if (missing(error) && dirname(current) !== current) continue;
      throw error;
    }
    if (current === path || !statSync(current).isDirectory())
      throw new Error("Rebase policy path changed or is not a directory");
    return;
  }
}

export function readRebasePolicyFile(path: string): string;
export function readRebasePolicyFile(path: string, optional: boolean): string | undefined;
export function readRebasePolicyFile(path: string, optional = false): string | undefined {
  let fd: number;
  try {
    // The metadata check also avoids opening known special device files. Keep
    // O_NONBLOCK and fstat in case the entry is replaced between stat and open.
    const candidate = statSync(path, { bigint: true });
    if (!candidate.isFile() || candidate.size > BigInt(MAX_POLICY_BYTES))
      throw new Error("Rebase policy is not a bounded regular file");
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if (!optional || !missing(error)) throw error;
    verifyAbsent(path);
    return;
  }
  try {
    const before = fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_POLICY_BYTES))
      throw new Error("Rebase policy is not a bounded regular file");
    const bytes = Buffer.alloc(Number(before.size) + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const current = statSync(path, { bigint: true });
    if (
      BigInt(length) !== before.size ||
      current.dev !== before.dev ||
      current.ino !== before.ino ||
      current.size !== before.size ||
      current.mtimeNs !== before.mtimeNs ||
      current.ctimeNs !== before.ctimeNs
    )
      throw new Error("Rebase policy changed while being read");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, length),
    );
  } finally {
    closeSync(fd);
  }
}
