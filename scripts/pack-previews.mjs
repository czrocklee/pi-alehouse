// Pack local previews from private staging directories; leave the checkout untouched.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { offlineNpmOptions, previewEnvironment } from "./preview-workspace.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const version = "0.1.0-preview.0";
const products = ["hearth", "joinery", "lantern", "steward"];

function run(label, command, args, cwd, env) {
  const { status, signal, error, stdout, stderr } = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
  });
  if (status !== 0 || error) {
    const details = [error?.message ?? signal ?? `exit ${status}`, stdout, stderr]
      .filter(Boolean)
      .join("\n");
    throw new Error(`${label} failed: ${details.trimEnd()}`);
  }
  return stdout;
}

function pack(destination) {
  // Check before resolve() can erase a symlink or missing directory followed by '..'.
  // Allow an absolute path, a leading './' (e.g. './-name') and a final slash.
  const parts = destination.split(sep);
  if (parts[0] === "" || parts[0] === ".") parts.shift();
  if (parts.at(-1) === "") parts.pop();
  if (parts.some((part) => !part || part === "." || part === ".."))
    throw new Error(`Output path must be canonical: ${destination}`);
  const output = resolve(destination);
  if (lstatSync(output, { throwIfNoEntry: false }))
    throw new Error(`Output path already exists: ${output}`);
  const parent = dirname(output);
  if (!statSync(parent).isDirectory())
    throw new Error(`Output parent is not a directory: ${parent}`);
  if (realpathSync(parent) !== parent)
    throw new Error(`Output path must not pass through a symlink: ${output}`);

  const scratch = mkdtempSync(resolve(tmpdir(), "alehouse-previews-"));
  try {
    const env = previewEnvironment(scratch);
    const archives = join(scratch, "archives");
    for (const dir of [env.HOME, env.TMPDIR, archives]) mkdirSync(dir);
    const npmOptions = offlineNpmOptions(scratch);

    for (const product of products) {
      run(
        `Staging ${product}`,
        process.execPath,
        [join(root, "scripts/stage-package.mjs"), product, join(scratch, product)],
        root,
        env,
      );
    }

    // The explicit fresh prefix prevents npm from looking up a project or its
    // .npmrc, even when TMPDIR is inside a checkout or workspace.
    const packed = JSON.parse(
      run(
        "npm pack",
        "npm",
        [
          "pack",
          "--json",
          ...npmOptions,
          "--prefix",
          scratch,
          "--pack-destination",
          archives,
          ...products.map((product) => `./${product}`),
        ],
        scratch,
        env,
      ),
    );

    const filenames = products.map((product) => `pi-alehouse-${product}-${version}.tgz`);
    if (!Array.isArray(packed) || packed.length !== products.length)
      throw new Error(`npm pack did not report exactly ${products.length} tarballs`);
    const summary = products
      .map((product, index) => {
        const name = `@pi-alehouse/${product}`;
        const filename = filenames[index];
        if (
          !packed.some(
            (entry) =>
              entry.name === name && entry.version === version && entry.filename === filename,
          )
        )
          throw new Error(`npm pack did not report ${filename}`);
        const archive = join(archives, filename);
        const file = lstatSync(archive);
        if (!file.isFile() || file.size === 0) throw new Error(`Invalid tarball: ${filename}`);
        const sha256 = createHash("sha256").update(readFileSync(archive)).digest("hex");
        return `${sha256}  ${filename}\n`;
      })
      .join("");

    // Claim the output only after all packs succeed. mkdir and exclusive
    // copies refuse concurrent occupants; never recursively clean this path.
    mkdirSync(output);
    try {
      for (const filename of filenames)
        copyFileSync(join(archives, filename), join(output, filename), constants.COPYFILE_EXCL);
      writeFileSync(join(output, "SHA256SUMS"), summary, { flag: "wx" });
    } catch (cause) {
      throw new Error(`Output may be incomplete at ${output}: ${cause.message}`, { cause });
    }
    return summary;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  if (process.argv.length !== 3 || !process.argv[2] || process.argv[2].startsWith("-"))
    throw new Error("Usage: node scripts/pack-previews.mjs <new-output-directory>");
  process.stdout.write(pack(process.argv[2]));
} catch (error) {
  console.error(`pack-previews: ${error.message}`);
  process.exitCode = 1;
}
