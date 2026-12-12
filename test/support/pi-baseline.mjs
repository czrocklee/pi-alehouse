/** The Pi SDK baseline this repository is verified against.
 *
 * The root `package.json` devDependency on `@earendil-works/pi-coding-agent`
 * is the single pin: version-asserting tests derive from it, product peers
 * and gate pins are held equal to it, and
 * `test/repo/packaging/version-labels.test.mjs` holds every other version
 * label in the repository to it. */
import { readFileSync } from "node:fs";

export const piVersion = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).devDependencies["@earendil-works/pi-coding-agent"];
