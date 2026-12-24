import assert from "node:assert/strict";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// These suites overwrite fixture settings and remove the workspace's .pi directory.
const root = dirname(process.cwd());
assert.match(basename(root), /^alehouse-sdk-[a-zA-Z0-9]{6}$/u);
assert.equal(process.cwd(), join(root, "workspace"));
assert.equal(process.env.HOME, join(root, "home"));
assert.equal(process.env.PI_CODING_AGENT_DIR, join(root, "agent"));
assert.equal(process.env.PI_CODING_AGENT_SESSION_DIR, join(root, "sessions"));
assert.equal(process.env.PI_OFFLINE, "1");
await import(pathToFileURL(process.argv[2]));
