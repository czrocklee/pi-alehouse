import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { abortAndWaitForIdle, requestAbort, subagentEnvHintKeys } from "../support/host.mjs";
import {
  FakePort,
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  tick,
  until,
} from "../support/controller-fixture.mjs";
import { flock } from "../support/flock.mjs";

// Intercept every external SDK/model entrypoint: these are shell environment
// regressions, not real-model calls or another SDK/permission acceptance suite.
// This private package's tests require the enclosing checkout and Bash.
const scriptsRoot = new URL("../../scripts/", import.meta.url);
// Execute the checker's actual discovery block with a controlled filesystem,
// before Jiti/SDK/authority loading. VM timeout bounds the pre-fix root loop.
for (const packageRoot of ["/fixture/sdk", "/", undefined]) {
  test(`managed-permission checker package discovery: ${packageRoot ?? "missing at filesystem root"}`, () => {
    const script = readFileSync(
      new URL("checks/check-pi-managed-permissions.mjs", scriptsRoot),
      "utf8",
    );
    const start = script.indexOf("let piRoot =");
    const end = script.indexOf("const { createJiti }");
    assert(start >= 0 && end > start, "discovery must precede SDK imports");
    const visited = [],
      executable = "/fixture/pi-link";
    const discover = () =>
      runInNewContext(
        `${script.slice(start, end)}\npiRoot;`,
        {
          assert,
          dirname,
          join,
          executable,
          realpathSync: (path) => {
            assert.equal(path, executable);
            return "/fixture/sdk/dist/cli.js";
          },
          existsSync: (path) => {
            assert(visited.length < 8, "unbounded package traversal");
            visited.push(path);
            return packageRoot !== undefined && path === join(packageRoot, "package.json");
          },
        },
        { timeout: 1000 },
      );
    if (packageRoot === undefined) {
      assert.throws(discover, /Pi package\.json not found above \/fixture\/pi-link/);
    } else assert.equal(discover(), packageRoot);
    assert.deepEqual(visited, [
      "/fixture/sdk/dist/package.json",
      "/fixture/sdk/package.json",
      ...(packageRoot === "/fixture/sdk" ? [] : ["/fixture/package.json", "/package.json"]),
    ]);
  });
}

const collectorScripts = ["collect-alehouse-evidence.sh"];
const liveTrialScripts = ["run-alehouse-live-trial.sh"];
for (const script of liveTrialScripts)
  test(`${script} requires an explicit model before creating trial resources`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "pi-live-explicit-model-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const output = join(root, "output");
    const result = spawnSync(
      "bash",
      [fileURLToPath(new URL(script, scriptsRoot)), "--output", output],
      {
        encoding: "utf8",
        timeout: 5000,
        env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: join(root, "forbidden-auth") },
      },
    );
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--model PROVIDER\/MODEL/);
    assert.equal(existsSync(output), false);
  });
const collectorCases = [
  [
    ["--tools-only"],
    [
      "packaging/entry-package.mjs",
      "host/entry.mjs",
      "host/tools.mjs",
      "host/model-trial.mjs --controlled",
      "host/model-trial-failures.mjs",
    ],
  ],
  [["--permissions-only"], ["host/readonly-permissions.mjs"]],
  [["--jev-only"], ["host/jev-approval.mjs"]],
  [
    ["--all"],
    [
      "packaging/entry-package.mjs",
      "host/entry.mjs",
      "host/tools.mjs",
      "host/model-trial.mjs --controlled",
      "host/model-trial-failures.mjs",
      "tui/reload.mjs",
      "host/session-integration.mjs",
      "host/run-lifecycle.mjs",
      "host/readonly-permissions.mjs",
    ],
  ],
  [
    [],
    [
      "packaging/entry-package.mjs",
      "host/entry.mjs",
      "host/tools.mjs",
      "host/model-trial.mjs --controlled",
      "host/model-trial-failures.mjs",
      "tui/reload.mjs",
      "host/session-integration.mjs",
      "host/run-lifecycle.mjs",
    ],
  ],
];
const portableScript = "checks/check-pi-agents.sh";
const repository = dirname(fileURLToPath(new URL("../../package.json", import.meta.url)));
const scriptCases = [
  ...collectorScripts.flatMap((script) =>
    collectorCases.map(([options, entries]) => [script, options, entries]),
  ),
  ...liveTrialScripts.map((script) => [script, [], ["host/model-trial.mjs"]]),
  ["checks/check-pi-sdk-history.sh", [], ["host/sdk-history.mjs"]],
  [portableScript, ["--built"], []],
  ...collectorScripts.map((script) => [script, ["--all"], [], true]),
];
for (const [script, options, entries, packageGateFails = false] of scriptCases)
  test(`${script} ${options.join(" ")} ${packageGateFails ? "stops on a failed package gate before SDK/PTY probes" : "strips inherited fixture hints before entrypoints"}`, (t) => {
    const collector = collectorScripts.includes(script);
    const live = liveTrialScripts.includes(script);
    const portable = script === portableScript;
    const all = collector && options.includes("--all");
    const homePattern = portable
      ? '"$TMPDIR"/pi-policy-fixture-*/home'
      : collector
        ? '"$TMPDIR"/alehouse-fixture-*/home'
        : '"$ALEHOUSE_TEST_FIXTURE_ROOT/output/home"';
    const root = mkdtempSync(join(tmpdir(), "pi-alehouse-env-")),
      bin = join(root, "bin"),
      scratch = join(root, "tmp"),
      log = join(root, "calls.txt"),
      routing = join(root, "routing.txt");
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(bin);
    mkdirSync(scratch);
    const fakePi = join(bin, "pi");
    writeFileSync(fakePi, "#!/usr/bin/env bash\nexit 99\n", { mode: 0o700 });
    for (const name of ["npm", "node", "python3"])
      writeFileSync(
        join(bin, name),
        `#!/usr/bin/env bash
set -euo pipefail
expected_jev=shadow
${collector ? '[[ "$1" != */test/host/jev-approval.mjs ]] || expected_jev=enforce-subagents' : ""}
[[ "$PI_JEV_APPROVAL_MODE" == "$expected_jev" ]] || { echo 'Wrong Jev isolation mode' >&2; exit 75; }
for key in PI_JEV_API_KEY_FILE PI_ALEHOUSE_PERMISSION_ROOT PI_ALEHOUSE_POLICY_ROOT ${subagentEnvHintKeys.join(" ")}; do
  if [[ -v "$key" ]]; then printf 'Inherited hint or override: %s\\n' "$key" >&2; exit 74; fi
done
${
  live
    ? ""
    : `[[ "$HOME" == ${homePattern} && "$XDG_CONFIG_HOME" == "$HOME/.config" && "$PI_OFFLINE" == 1 ]] || { echo 'Wrong offline HOME, XDG or mode' >&2; exit 77; }
[[ "$PI_CODING_AGENT_DIR" == "$ALEHOUSE_TEST_FIXTURE_ROOT/"* && "$PI_CODING_AGENT_DIR" != "$ALEHOUSE_TEST_FIXTURE_ROOT/missing-installed-agent" && "$PI_CODING_AGENT_SESSION_DIR" == "$ALEHOUSE_TEST_FIXTURE_ROOT/"* ]] || { echo 'Wrong offline agent or session path' >&2; exit 78; }`
}
${
  collector
    ? `if [[ "$1" == */test/packaging/entry-package.mjs ]]; then
  [[ "$PI_CODING_AGENT_DIR" == */${options.includes("--all") ? "agent-full" : "agent"} ]] || { echo 'Wrong packaging resource lane' >&2; exit 78; }
fi
if [[ "$expected_jev" == enforce-subagents ]]; then
  [[ "$PI_CODING_AGENT_DIR" == "$TMPDIR"/alehouse-fixture-*/agent ]] || exit 77
fi`
    : ""
}
${
  portable
    ? `fixture="\${HOME%/home}"
[[ "$PI_CODING_AGENT_DIR" == "$fixture/agent" ]] || exit 78
case "$1" in
  "$ALEHOUSE_TEST_REPO/scripts/checks/check-render-fixture.mjs"|"$ALEHOUSE_TEST_REPO/test/support/managed-authority.mjs")
    [[ "$2" == "$ALEHOUSE_TEST_REPO" && "$3" == "$fixture/agent" && "$4" == "$fixture/evidence" ]] || { echo 'Wrong portable fixture route' >&2; exit 80; }
    if [[ "$1" == */check-render-fixture.mjs ]]; then
      [[ "$#" -eq 5 && "$5" == jev ]] || { echo 'Wrong portable renderer lane' >&2; exit 81; }
      printf '%s\\n' 'render jev' >> "$ALEHOUSE_TEST_ROUTING_LOG"
    else
      [[ "$#" -eq 4 ]] || exit 80
      printf '%s\\n' 'prepare jev' >> "$ALEHOUSE_TEST_ROUTING_LOG"
    fi
    ;;
  "$ALEHOUSE_TEST_REPO/scripts/checks/check-pi-policy.mjs")
    [[ "$#" -eq 4 && "$2" == "$ALEHOUSE_TEST_REPO" && "$3" == "$ALEHOUSE_TEST_CANONICAL_PI" && "$4" == "$PI_CODING_AGENT_DIR" && "$PI_MANAGED_PERMISSIONS_ROOT" == "$ALEHOUSE_TEST_REPO/generated/authority/vendor" ]] || { echo 'Wrong managed portable policy inputs' >&2; exit 79; }
    printf '%s\\n' 'check policy' >> "$ALEHOUSE_TEST_ROUTING_LOG"
    ;;
esac`
    : ""
}
${
  all
    ? `operation=
case "$1" in
  "$ALEHOUSE_TEST_REPO/scripts/checks/check-render-fixture.mjs")
    [[ "$#" -eq 5 ]] || exit 80
    operation=render; lane="$5"
    ;;
  "$ALEHOUSE_TEST_REPO/test/support/managed-authority.mjs")
    [[ "$#" -eq 4 ]] || exit 80
    operation=prepare; lane="\${4##*/}"
    ;;
esac
if [[ -n "$operation" ]]; then
  [[ "$lane" == full || "$lane" == readonly ]] || exit 81
  [[ "$2" == "$ALEHOUSE_TEST_REPO" && "$3" == "\${HOME%/home}/agent-$lane" && "$4" == "$ALEHOUSE_TEST_FIXTURE_ROOT/output/$lane" ]] || { echo 'Wrong matched fixture route' >&2; exit 82; }
  printf '%s %s\\n' "$operation" "$lane" >> "$ALEHOUSE_TEST_ROUTING_LOG"
fi`
    : ""
}
if [[ "\${0##*/}" == npm ]]; then
  printf 'npm %s\\n' "$*" >> "$ALEHOUSE_TEST_ENV_PROBE_LOG"
  if [[ "$1" == run && "$2" == check:package ]]; then exit "\${ALEHOUSE_TEST_PACKAGE_EXIT:-0}"; fi
else
  printf '%s\\n' "$*" >> "$ALEHOUSE_TEST_ENV_PROBE_LOG"
fi
`,
        { mode: 0o700 },
      );
    const output = spawnSync(
      "bash",
      [
        fileURLToPath(new URL(script, scriptsRoot)),
        ...options,
        ...(portable ? [] : ["--output", join(root, "output")]),
        ...(live ? ["--model", "fixture/controlled"] : []),
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: 10000,
        env: {
          ...process.env,
          ...Object.fromEntries(
            subagentEnvHintKeys.map((key) => [key, "synthetic-inherited-hint"]),
          ),
          PATH: `${bin}:${process.env.PATH}`,
          TMPDIR: scratch,
          HOME: root,
          XDG_CONFIG_HOME: "/synthetic/inherited-xdg",
          PI_CODING_AGENT_DIR: join(root, "missing-installed-agent"),
          PI_CODING_AGENT_SESSION_DIR: "/synthetic/inherited-sessions",
          PI_OFFLINE: "0",
          PI_TEST_EXECUTABLE: fakePi,
          ...(portable ? { ALEHOUSE_TEST_CANONICAL_PI: realpathSync(fakePi) } : {}),
          PI_JEV_APPROVAL_MODE: "enforce-subagents",
          PI_JEV_API_KEY_FILE: "/synthetic/do-not-read-real-key",
          PI_ALEHOUSE_PERMISSION_ROOT: "/synthetic/inherited-authority",
          PI_ALEHOUSE_POLICY_ROOT: "/synthetic/inherited-policy",
          ...(portable ? { PI_MANAGED_PERMISSIONS_ROOT: "/synthetic/inherited-managed" } : {}),
          ALEHOUSE_TEST_REPO: repository,
          ALEHOUSE_TEST_FIXTURE_ROOT: root,
          ALEHOUSE_TEST_ENV_PROBE_LOG: log,
          ALEHOUSE_TEST_ROUTING_LOG: routing,
          ALEHOUSE_TEST_PACKAGE_EXIT: packageGateFails ? "73" : "0",
          ALEHOUSE_TEST_FLOCK: flock,
        },
      },
    );
    assert.equal(
      output.status,
      packageGateFails ? 73 : 0,
      `${output.error ?? ""}\n${output.stderr}`,
    );
    const calls = readFileSync(log, "utf8").trimEnd().split("\n");
    const prepared = calls.findIndex((call) =>
      call.includes("/test/support/managed-authority.mjs "),
    );
    if (portable) {
      assert.deepEqual(
        readFileSync(routing, "utf8").trimEnd().split("\n"),
        ["render jev", "prepare jev", "check policy"],
        "the portable policy check must follow rendering and authority preparation",
      );
      assert(
        !calls.some((call) => call.includes("/scripts/build/index.mjs")),
        "--built must not build again",
      );
      return;
    }
    if (collector) assert.match(calls[0], /^npm run check:package --prefix /);
    if (packageGateFails) {
      assert.equal(calls.length, 1, "a failed package gate must prevent host probes");
      return;
    }
    if (all)
      assert.deepEqual(readFileSync(routing, "utf8").trimEnd().split("\n"), [
        "render full",
        "render readonly",
        "prepare full",
        "prepare readonly",
      ]);
    if (collector) {
      const policyHelper = fileURLToPath(new URL("../support/release-policy.mjs", import.meta.url));
      const reporting = calls.filter((call) => call.startsWith(`${policyHelper} `));
      const scope =
        {
          "--tools-only": "core-and-tools-only",
          "--permissions-only": "core-and-readonly-permissions",
          "--jev-only": "core-and-jev-permissions",
        }[options[0]] ?? "core-and-full-suite";
      const summary = (directory, lane) =>
        `${policyHelper} --write-validation-summary --checks-passed ${join(root, "output", directory)} ${lane}`;
      const notice = `${policyHelper} --print-release-notice`;
      assert.deepEqual(
        reporting,
        options.includes("--all")
          ? [
              summary("full", "core-and-full-suite"),
              summary("readonly", "core-and-readonly-permissions"),
              notice,
              summary("", "core-full-suite-and-readonly-permissions"),
              notice,
            ]
          : [summary("", scope), notice],
        "reporting must preserve lane scope and use the canonical policy helper",
      );
    }
    const fixtureCall = (call) => /\/test\/(?:support|host|packaging|tui)\//.test(call);
    const fixtureName = (call) => /\/test\/(?:support|host|packaging|tui)\/(\S+)/.exec(call)[1];
    for (const call of calls.filter(fixtureCall)) {
      const needsInstalled = !collector && /\/host\/model-trial\.mjs(?: |$)/.test(call);
      assert.equal(
        call.includes(join(root, "missing-installed-agent")),
        needsInstalled,
        `only explicitly opt-in live model trials may receive the original agent dir: ${call}`,
      );
    }
    assert(prepared >= 0, "missing matched runtime managed authority preparation");
    for (const entry of entries)
      assert(
        calls.some((call, index) => index > prepared && call.includes(`/test/${entry} `)),
        `missing required entrypoint/arguments after authority preparation: ${entry}`,
      );
    if (entries.includes("packaging/entry-package.mjs")) {
      const packaged = calls.findIndex((call) =>
        call.includes("/test/packaging/entry-package.mjs "),
      );
      const smoke = calls.findIndex((call) => call.includes("/test/host/entry.mjs "));
      assert(packaged < smoke, "must build/capture actual launcher before entry smoke");
    }
    if (collector && (options.length === 0 || options.includes("--all"))) {
      assert(
        calls.some(
          (call) =>
            call.includes("/test/host/run-lifecycle.mjs ") &&
            call.endsWith(" --natural-finish-steer"),
        ),
        "missing natural finish/steer probe",
      );
      for (const kind of ["initial", "steer", "soft-budget"]) {
        assert(
          calls.some(
            (call) =>
              call.includes("/test/host/run-lifecycle.mjs ") &&
              call.endsWith(` --post-guard-${kind}`),
          ),
          `missing post-guard ${kind} probe`,
        );
      }
    }
    if (options.includes("--permissions-only")) {
      const probes = calls.filter((call) => call.includes("/test/host/readonly-permissions.mjs "));
      assert.equal(probes.length, 1);
      const fixtures = calls.filter(fixtureCall);
      assert.deepEqual(
        fixtures.map(fixtureName),
        [
          "managed-authority.mjs",
          "readonly-permissions.mjs",
          "release-policy.mjs",
          "release-policy.mjs",
        ],
        "permission-only modes must run only authority preparation, their one permission probe and reporting",
      );
    }
    if (options.includes("--all")) {
      const authorities = calls.filter((call) =>
        call.includes("/test/support/managed-authority.mjs "),
      );
      assert.equal(
        authorities.length,
        2,
        "all mode prepares independently rendered full and readonly resources",
      );
      assert(authorities[0].includes("/agent-full ") && authorities[0].includes("/output/full"));
      assert(
        authorities[1].includes("/agent-readonly ") && authorities[1].includes("/output/readonly"),
      );
      const probes = calls.filter((call) => call.includes("/test/host/readonly-permissions.mjs "));
      assert.equal(probes.length, 1);
      assert(
        probes[0].includes("/agent-readonly ") && probes[0].includes("/output/readonly"),
        "all mode permission probe must use its strict resource/output lane",
      );
      for (const name of [
        "host/entry.mjs",
        "host/tools.mjs",
        "host/session-integration.mjs",
        "host/run-lifecycle.mjs",
      ]) {
        for (const call of calls.filter((entry) => entry.includes(`/test/${name} `)))
          assert(call.includes("/agent-full "), call);
      }
    }
    if (options.includes("--jev-only")) {
      const unit = calls.findIndex((call) => call.includes("/scripts/checks/check-pi-jev.mjs "));
      const integration = calls.findIndex((call) => call.includes("/test/host/jev-approval.mjs "));
      assert(
        unit > prepared && integration > unit,
        "rendered authorizer regressions must precede real forwarding integration",
      );
      assert.deepEqual(
        calls.filter(fixtureCall).map(fixtureName),
        ["managed-authority.mjs", "jev-approval.mjs", "release-policy.mjs", "release-policy.mjs"],
        "Jev-only must not run unrelated SDK/PTY/model trials",
      );
    }
    assert(
      !calls.some((call) => call.includes("/npm/node_modules/@gotgenes/pi-permission-system")),
      "must not load the installed npm authority",
    );
  });

test("npm exposes the isolated host collector, not raw host fixtures", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url)));
  assert.equal(scripts["test:integration"], "bash scripts/collect-alehouse-evidence.sh --all");
  for (const alias of ["test:host", "test:host:run-lifecycle"])
    assert(!Object.hasOwn(scripts, alias), `${alias} must not be exposed`);
});

test("Nix deployment help names the full generation prerequisites without invoking Node or Pi", () => {
  const result = spawnSync(
    "bash",
    [
      "-c",
      'export PATH=""; exec "$BASH" "$1" --help',
      "nix-help",
      fileURLToPath(new URL("checks/check-nix-deployment.sh", scriptsRoot)),
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  assert.equal(result.status, 0, result.stderr);
  for (const requirement of ["enable", "ordinaryPi.enable", "permissions", "presets"])
    assert(result.stdout.includes(`programs.alehouse.${requirement}`));
});

test("Nix deployment preflights declarative store resources before host loading", () => {
  const script = readFileSync(new URL("checks/check-nix-deployment.sh", scriptsRoot), "utf8");
  const start = script.indexOf("const generation =");
  const end = script.indexOf("const launcher =");
  assert(
    start >= 0 && end > start,
    "generation prerequisites must precede launcher and host checks",
  );
  const generationArg = "/nix/store/generation";
  const agent = join(generationArg, "home-files/.pi/agent");
  const selector = join(agent, "managed-permissions.json");
  const presets = join(agent, "alehouse-presets.json");
  const permissions = join(agent, "extensions/pi-permission-system/config.json");
  const activate = join(generationArg, "activate");
  const bootstrapRoot = `/nix/store/${"a".repeat(32)}-alehouse-permission-bootstrap`;
  const bootstrap = join(bootstrapRoot, "bootstrap.ts");
  const migration = join(bootstrapRoot, "migrate-settings.mjs");
  const node = `/nix/store/${"b".repeat(32)}-nodejs/bin/node`;
  const command = `run ${node} ${migration} "$settings" ${bootstrap}`;
  const otherBootstrap = `/nix/store/${"c".repeat(32)}-other-extension/bootstrap.ts`;
  const installedActivation = `settings="$HOME/.pi/agent/settings.json"\n${command}\nrun install ${otherBootstrap} "$HOME/other.ts"\n`;
  const presetTarget = "/nix/store/presets.json";
  const permissionTarget = "/nix/store/permissions.json";
  const preflight = (override, activation = installedActivation) => {
    const paths = new Map([
      [generationArg, generationArg],
      [selector, selector],
      [presets, presetTarget],
      [permissions, permissionTarget],
      [activate, activate],
      [migration, migration],
      [bootstrap, bootstrap],
    ]);
    if (override) paths.set(...override);
    return runInNewContext(
      `${script.slice(start, end)}\n[ presets, permissions ].join("\\n");`,
      {
        assert,
        generationArg,
        dirname,
        join,
        realpathSync(path) {
          assert(paths.has(path), `unexpected fixture lookup: ${path}`);
          const target = paths.get(path);
          if (target) return target;
          throw Object.assign(new Error(`missing: ${path}`), { code: "ENOENT" });
        },
        statSync(path) {
          assert(path.startsWith("/nix/store/"), `must not read ambient input: ${path}`);
          return { isFile: () => true };
        },
        readFileSync(path) {
          assert.equal(path, activate);
          return activation;
        },
      },
      { timeout: 1000 },
    );
  };
  assert.throws(() => preflight([selector, undefined]), /ordinaryPi\.enable = true/);
  assert.throws(
    () => preflight(undefined, `run install ${bootstrap}`),
    /one Alehouse settings migration/,
  );
  assert.throws(
    () => preflight(undefined, `${command}\n${command}\n`),
    /one Alehouse settings migration/,
  );
  assert.throws(
    () => preflight(undefined, command.replace(bootstrap, otherBootstrap)),
    /sibling bootstrap source/,
  );
  assert.throws(() => preflight([migration, undefined]), /expected a store file/);
  assert.throws(
    () => preflight([migration, join(dirname(otherBootstrap), "migrate-settings.mjs")]),
    /must use the same migration script/,
  );
  assert.throws(() => preflight([presets, undefined]), /declarative programs\.alehouse\.presets/);
  assert.throws(
    () => preflight([permissions, undefined]),
    /declarative programs\.alehouse\.permissions/,
  );
  assert.throws(
    () => preflight([permissions, "/synthetic/home/config.json"]),
    /declarative programs\.alehouse\.permissions/,
  );
  assert.equal(preflight(), `${presetTarget}\n${permissionTarget}`);
});

test("Nix deployment bootstrap transitions use a deterministic policy instead of the installed one", (t) => {
  const script = readFileSync(
    new URL("checks/check-pi-permission-bootstrap.mjs", scriptsRoot),
    "utf8",
  );
  const start = script.indexOf("function fixture(name)");
  const end = script.indexOf("function setManagedShims");
  assert(start >= 0 && end > start, "expected the bootstrap transition fixture");
  const scratch = mkdtempSync(join(tmpdir(), "alehouse-bootstrap-policy-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const config = "extensions/pi-permission-system/config.json";
  const agent = runInNewContext(`${script.slice(start, end)}\nfixture("transition");`, {
    scratch,
    join,
    installed: "/synthetic/permission-package",
    packagePath: (path) => join(path, "npm/node_modules/@gotgenes/pi-permission-system"),
    fs: { mkdirSync, writeFileSync, symlinkSync() {} },
  });
  const { permission } = JSON.parse(readFileSync(join(agent, config), "utf8"));
  assert.deepEqual(permission, {
    "*": "deny",
    path_read: { "*": "deny", "ordinary.txt": "allow" },
    path_write: "deny",
    read: "allow",
    bash: { "*": "deny", "sudo *": "deny" },
  });
});

test("Nix deployment RPC loads the HM shims and requires a clean get_state for the isolated model", (t) => {
  const script = readFileSync(new URL("checks/check-nix-deployment.sh", scriptsRoot), "utf8");
  const hmModule = readFileSync(new URL("../../nix/hm-module.nix", import.meta.url), "utf8");
  const shims = /\bautoloadExtensions\s*=\s*\[([^\]]*)\];/.exec(hmModule);
  assert(shims, "expected the Home Manager extension inventory");
  const names = shims[1]
    .trim()
    .split(/\s+/)
    .map((literal) => JSON.parse(literal));
  assert(names.length > 0);
  const start = script.indexOf("const policyExtensions =");
  const shimEnd = script.indexOf("// Use the product's parser");
  const probeStart = script.indexOf("\n{\n  // Load the installed entries");
  const end = script.indexOf(
    '\nconst scratch = mkdtempSync(join(tmpdir(), "pi-deployment-check-"));',
  );
  assert(start >= 0 && shimEnd > start && probeStart > shimEnd && end > probeStart);
  const root = mkdtempSync(join(tmpdir(), "alehouse-fake-rpc-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const piExecutable = "/synthetic/host-pi";
  const resources = "/nix/store/generation/home-files/.pi/agent";
  const generated = "/nix/store/alehouse/lib/node_modules/pi-alehouse/generated";
  const installedShims = new Map(
    names.map((name) => [
      join(resources, "extensions", `${name}.ts`),
      `export { default } from "${join(generated, "extensions", `${name}.ts`)}";\n`,
    ]),
  );
  const runProbe = (result) =>
    runInNewContext(
      script.slice(start, shimEnd) + script.slice(probeStart, end),
      {
        assert,
        join,
        mkdtempSync,
        mkdirSync,
        writeFileSync,
        rmSync,
        piExecutable,
        resources,
        generated,
        ordinaryPi: "programs.alehouse.ordinaryPi.enable = true",
        requireStoreFile(path) {
          assert(installedShims.has(path), `not a Home Manager shim: ${path}`);
          return path;
        },
        readFileSync: (path) => installedShims.get(path),
        existsSync: (path) => installedShims.has(path),
        tmpdir: () => root,
        process: { env: { HOME: "/synthetic/home", OPENAI_API_KEY: "synthetic-inherited-auth" } },
        spawnSync(executable, args, { cwd, env, input, timeout, killSignal }) {
          assert.equal(executable, piExecutable);
          assert.deepEqual(
            [...args],
            [
              "--no-extensions",
              ...[...installedShims.keys()].flatMap((path) => ["-e", path]),
              "--mode",
              "rpc",
              "--no-session",
              "--model",
              "alehouse-fixture/controlled",
            ],
          );
          assert.equal(timeout, 60_000);
          assert.equal(killSignal, "SIGKILL");
          assert.equal(env.HOME, cwd);
          assert.equal(env.XDG_CONFIG_HOME, join(cwd, ".config"));
          assert.equal(env.PI_CODING_AGENT_DIR, join(cwd, "agent"));
          assert.equal(env.PI_OFFLINE, "1");
          assert(!Object.hasOwn(env, "OPENAI_API_KEY"));
          assert(!existsSync(join(env.PI_CODING_AGENT_DIR, "auth.json")));
          assert.deepEqual(
            JSON.parse(readFileSync(join(env.PI_CODING_AGENT_DIR, "models.json"), "utf8")),
            {
              providers: {
                "alehouse-fixture": {
                  api: "openai-completions",
                  baseUrl: "http://127.0.0.1:0/v1",
                  apiKey: "fixture-not-a-credential",
                  models: [{ id: "controlled" }],
                },
              },
            },
          );
          assert(input.endsWith("\n"));
          assert.deepEqual(JSON.parse(input), { type: "get_state", id: "load-check" });
          return { stderr: "", status: 0, signal: null, ...result };
        },
      },
      { timeout: 1000 },
    );
  const response = {
    id: "load-check",
    type: "response",
    command: "get_state",
    success: true,
    data: { model: { provider: "alehouse-fixture", id: "controlled" } },
  };
  const jsonl = (record) => `${JSON.stringify(record)}\n`;
  const good = jsonl(response);
  runProbe({
    stdout: `{"type":"agent_end"}\n${JSON.stringify(response).replaceAll(":", ": ")}\r\n`,
  });
  assert.throws(
    () => runProbe({ stdout: jsonl({ ...response, success: false, error: "fixture failure" }) }),
    /get_state failed: fixture failure/,
  );
  assert.throws(
    () => runProbe({ stdout: jsonl({ ...response, success: "true" }) }),
    /get_state failed/,
  );
  for (const data of [
    undefined,
    { model: { provider: "other-provider", id: "controlled" } },
    { model: { provider: "alehouse-fixture", id: "other-model" } },
  ])
    assert.throws(() => runProbe({ stdout: jsonl({ ...response, data }) }), /synthetic model/);
  for (const fields of [{ type: "agent_end" }, { id: "other-id" }, { command: "get_commands" }])
    assert.throws(() => runProbe({ stdout: jsonl({ ...response, ...fields }) }), /did not answer/);
  assert.throws(() => runProbe({ stdout: `${good}{broken` }), /invalid RPC JSONL at stdout line 2/);
  assert.throws(
    () =>
      runProbe({ stdout: good + jsonl({ type: "extension_error", error: "fixture hook failed" }) }),
    /could not load policy extensions:[\s\S]*fixture hook failed/,
  );
  assert.throws(
    () => runProbe({ stdout: good, stderr: "Failed to load extension: fixture module", status: 1 }),
    /could not load policy extensions:[\s\S]*Failed to load extension: fixture module/,
  );
  assert.throws(() => runProbe({ stdout: good, status: 7 }), /did not exit cleanly: exit 7/);
  assert.throws(
    () => runProbe({ stdout: good, status: null, signal: "SIGTERM" }),
    /did not exit cleanly: SIGTERM/,
  );
  assert.throws(
    // A response and zero exit do not erase a spawnSync timeout error.
    () => runProbe({ stdout: good, error: new Error("spawnSync ETIMEDOUT") }),
    /did not exit cleanly:[^\n]*ETIMEDOUT/,
  );
});

test("controlled failure aggregator budget covers all three child ceilings", () => {
  const collector = readFileSync(new URL("collect-alehouse-evidence.sh", scriptsRoot), "utf8");
  const child = readFileSync(new URL("../host/model-trial-failures.mjs", import.meta.url), "utf8");
  const seconds = Number(
    /timeout -k 5s (\d+)s node "\$TESTS\/host\/model-trial-failures\.mjs"/.exec(collector)?.[1],
  );
  const milliseconds = Number(/timeout: (\d+)/.exec(child)?.[1]);
  assert(
    seconds * 1000 >= 3 * milliseconds + 30000,
    "aggregate timeout must include child budgets and teardown margin",
  );
});

test("agent check reports missing Pi before creating resources or building runtime", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-missing-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(
    "bash",
    [
      "-c",
      'unset PI_TEST_EXECUTABLE; PATH="$1"; export PATH; exec "$BASH" "$2"',
      "missing-pi",
      root,
      fileURLToPath(new URL("checks/check-pi-agents.sh", scriptsRoot)),
    ],
    { encoding: "utf8", timeout: 10000 },
  );
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "Pi is not installed or is not on PATH.");
  assert.equal(result.stdout, "");
});

for (const outcome of ["success", "sync-throw", "async-reject"])
  test(`watchdog abort immediately dispatches and records ${outcome}`, async () => {
    const errors = [];
    let called = false;
    const session = {
      abort() {
        called = true;
        if (outcome === "sync-throw") throw new Error("synthetic abort failure");
        return outcome === "async-reject"
          ? Promise.reject(new Error("synthetic abort failure"))
          : Promise.resolve();
      },
    };
    const requested = requestAbort(session, errors);
    assert.equal(called, true, "abort dispatch must not be deferred to another microtask");
    await requested;
    assert.deepEqual(errors, outcome === "success" ? [] : ["Error: synthetic abort failure"]);
  });

test("fixture abort helper confirms abort, idle wait and actual idle before returning", async () => {
  const calls = [],
    session = {
      isIdle: false,
      async abort() {
        calls.push("abort");
      },
      async waitForIdle() {
        calls.push("idle");
        this.isIdle = true;
      },
    };
  await abortAndWaitForIdle(session);
  assert.deepEqual(calls, ["abort", "idle"]);
  session.waitForIdle = async () => {};
  session.isIdle = false;
  await assert.rejects(abortAndWaitForIdle(session), /EXECUTION_NOT_EXITED/);
});
for (const synchronous of [true, false])
  test(`fixture abort helper preserves ${synchronous ? "sync" : "async"} failure`, async () => {
    const failure = new Error("synthetic abort failure");
    let waited = false;
    const session = {
      abort() {
        if (synchronous) throw failure;
        return Promise.reject(failure);
      },
      async waitForIdle() {
        waited = true;
      },
      isIdle: true,
    };
    await assert.rejects(abortAndWaitForIdle(session), (error) => error === failure);
    assert.equal(waited, false);
  });
for (const phase of ["abort", "waitForIdle"])
  for (const late of ["resolve", "reject"]) {
    test(`fixture ${phase} timeout stays failed after late ${late}, without unhandled rejection`, async (t) => {
      const gate = deferred(),
        unhandled = [],
        observe = (error) => unhandled.push(error);
      process.on("unhandledRejection", observe);
      t.after(() => {
        gate.resolve();
        process.off("unhandledRejection", observe);
      });
      const session = { async abort() {}, async waitForIdle() {}, isIdle: true };
      session[phase] = () => gate.promise;
      const cleanup = abortAndWaitForIdle(session, 10);
      await assert.rejects(cleanup, /SESSION_ABORT_OR_IDLE_TIMEOUT/);
      if (late === "reject") gate.reject(new Error("late synthetic rejection"));
      else gate.resolve();
      await tick();
      await tick();
      await assert.rejects(cleanup, /SESSION_ABORT_OR_IDLE_TIMEOUT/);
      assert.deepEqual(unhandled, []);
    });
  }

for (const controlled of [false, true])
  test(`direct ${controlled ? "controlled" : "real-model"} trial refuses non-isolated HOME before host imports or auth access`, () => {
    const args = controlled
      ? [
          "--controlled",
          "/synthetic/no-pi",
          "/synthetic/no-agent",
          "/synthetic/fixture/agent",
          "/synthetic/no-output",
        ]
      : [
          "/synthetic/no-pi",
          "/synthetic/no-agent",
          "/synthetic/no-resources",
          "/synthetic/no-config",
          "/synthetic/no-output",
        ];
    const output = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("../host/model-trial.mjs", import.meta.url)), ...args],
      { env: { ...process.env, HOME: "/synthetic/wrong-home" }, encoding: "utf8", timeout: 5000 },
    );
    assert.equal(output.status, 1);
    assert.match(output.stderr, /Use the isolating shell wrapper/);
    assert.doesNotMatch(output.stderr, /ENOENT/); // loadHost would realpath /synthetic/no-pi if reached.
  });

for (const stop of [undefined, "user_cancel", "hard_budget"])
  test(`unobserved input still quarantines without replacing frozen ${stop ?? "no stop"} outcome`, async (t) => {
    const port = new FakePort(),
      runPort = port.run.bind(port);
    // The ordinary FakePort observes input; omitting it is essential to this bug.
    port.run = (prompt, callbacks) => runPort(prompt, { ...callbacks, inputEntered() {} });
    const { controller: c, ports } = await fixture(t, {
      controller: { createSession: async () => port, grace_turns: 0 },
    });
    ports.push(port);
    const a = await c.submit("a", task("a", { max_turns: 1 }));
    await until(() => port.streaming);
    if (stop === "user_cancel") c.cancel(a.run_id);
    if (stop === "hard_budget") port.callbacks.turnStart();
    port.finish("late success without observed input");
    const done = (await ended(c, a)).snapshots[0];
    assert.equal(done.stop_reason, stop);
    assert.equal(done.status, stop === "user_cancel" ? "cancelled" : "failed");
    assert.equal(
      done.outcome.reason,
      stop === "hard_budget" ? "turn_limit" : stop ? undefined : "input_not_observed",
    );
    assert.equal(done.unavailable_reason, "input_not_observed");
    assert.equal(done.resumable, false);
    assert.equal(port.disposed, 1);
    assert.equal(c.stats().resident, 0);
    assert.equal(c.stats().active, 0);
  });

for (const effect of ["throw", "async resolve", "async reject", "non-void"])
  test(`submit effect ${effect}: accepted failure retains idempotence and never calls factory`, async (t) => {
    let calls = 0;
    const { controller: c, ports } = await fixture(t, {
      controller: {
        onContextChange: () => {
          calls++;
          if (effect === "throw") throw new Error("synthetic context failure");
          if (effect === "async resolve") return Promise.resolve();
          if (effect === "async reject")
            return Promise.reject(new Error("synthetic rejected effect"));
          return true;
        },
      },
    });
    const a = await c.submit("a", task("a"));
    const done = (await ended(c, a)).snapshots[0];
    assert.equal(done.status, "failed");
    assert.equal(done.outcome.reason, "context_change_failed");
    assert.match(
      done.outcome.error,
      effect === "throw" ? /synthetic context failure/ : /synchronously return undefined/,
    );
    assert.equal(done.stop_reason, undefined);
    assert.equal(done.unavailable_reason, "context_change_failed");
    assert.equal(ports.length, 0);
    assert.equal(c.stats().resident, 0);
    assert.equal((await c.submit("a", task("a"))).run_id, a.run_id);
    assert.equal(calls, 1);
    await assert.rejects(c.submit("a", task("different")), errorCode("REQUEST_CONFLICT"));
  });

test("rejected async consumer cannot roll back its own late effect and leaks no unhandled rejection", async (t) => {
  const gate = deferred(),
    unhandled = [];
  let effect = false;
  const observe = (error) => {
    unhandled.push(error);
  };
  process.on("unhandledRejection", observe);
  t.after(() => {
    gate.resolve();
    process.off("unhandledRejection", observe);
  });
  const { controller: c, ports } = await fixture(t, {
    controller: {
      onContextChange: async () => {
        await gate.promise;
        effect = true;
        throw new Error("late synthetic effect failure");
      },
    },
  });
  const a = await c.submit("a", task("a"));
  assert.equal((await ended(c, a)).snapshots[0].outcome.reason, "context_change_failed");
  assert.equal(effect, false);
  assert.equal(ports.length, 0);
  gate.resolve();
  await until(() => effect);
  await tick();
  assert.deepEqual(unhandled, []);
});

test("failed resume effect keeps the new Run but isolates the old session before prompt", async (t) => {
  const { controller: c, ports } = await fixture(t, {
    controller: {
      onContextChange: (event) => {
        if (event.kind === "resume") throw new Error("resume context failure");
      },
    },
  });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("first answer");
  await ended(c, a);
  const request = { resume: a.agent_id, prompt: "follow-up" };
  const b = await c.submit("b", request);
  const done = (await ended(c, b)).snapshots[0];
  assert.notEqual(a.run_id, b.run_id);
  assert.equal(done.outcome.reason, "context_change_failed");
  assert.equal(ports[0].calls.length, 1);
  assert.equal(ports[0].disposed, 1);
  assert.equal(c.getResult(a.run_id).text, "first answer");
  assert.equal((await c.submit("b", request)).run_id, b.run_id);
  await assert.rejects(c.submit("c", request), errorCode("AGENT_UNAVAILABLE"));
});

test("failed steer effect rejects before dispatch or quota use", async (t) => {
  let reject = true;
  const { controller: c, ports } = await fixture(t, {
    controller: {
      onContextChange: (event) => {
        if (event.kind === "steer" && reject) throw new Error("steer context failure");
      },
    },
  });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  assert.throws(() => c.steer(a.run_id, "must not enter"), errorCode("CONTEXT_CHANGE_FAILED"));
  reject = false;
  for (let i = 0; i < 64; i++) c.steer(a.run_id, `accepted ${i}`);
  assert.throws(() => c.steer(a.run_id, "over quota"), errorCode("INPUT_LIMIT"));
  await until(() => ports[0].inputs.length === 64);
  assert(!ports[0].inputs.includes("must not enter"));
});

for (const kind of ["cancel", "hard_budget"])
  test(`${kind} freezes before reentrant/throwing context consumer and still aborts once`, async (t) => {
    let c,
      calls = 0;
    const f = await fixture(t, {
      controller: {
        grace_turns: 0,
        onContextChange: (event) => {
          if (event.kind !== kind) return;
          calls++;
          assert.equal(c.cancel(event.run_id).already_stopping, true);
          throw new Error("stop context failure");
        },
      },
    });
    c = f.controller;
    const a = await c.submit("a", task("a", { max_turns: 1 }));
    await until(() => f.ports[0]?.streaming);
    if (kind === "cancel") c.cancel(a.run_id);
    else f.ports[0].callbacks.turnStart();
    await until(() => f.ports[0].stopped === 1);
    f.ports[0].finish("late success");
    const done = (await ended(c, a)).snapshots[0];
    assert.equal(calls, 1);
    assert.equal(f.ports[0].disposed, 1);
    assert.equal(done.status, kind === "cancel" ? "cancelled" : "failed");
    assert.equal(done.outcome.reason, kind === "cancel" ? undefined : "turn_limit");
    assert.equal(done.stop_reason, kind === "cancel" ? "user_cancel" : "hard_budget");
    assert(done.cleanup_errors.some((error) => error.includes("stop context failure")));
  });
