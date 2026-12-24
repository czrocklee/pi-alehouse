import { rmSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

// Call before importing the SDK: pi-tui reads configuration at module initialization.
export async function isolateHome(prefix) {
  const home = await mkdtemp(join(tmpdir(), prefix));
  process.once("exit", () => rmSync(home, { recursive: true, force: true }));
  const tmp = join(home, "tmp");
  const paths = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_RUNTIME_DIR: join(home, "runtime"),
    PI_CODING_AGENT_DIR: join(home, "agent"),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
  };
  for (const path of new Set(Object.values(paths))) await mkdir(path, { recursive: true });
  const previous = Object.keys(paths).map((key) => [key, process.env[key]]);
  Object.assign(process.env, paths);
  after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return home;
}
