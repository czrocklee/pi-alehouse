# Develop Alehouse

```sh
npm ci --ignore-scripts # locked development inputs
npm run check           # lint, formatting, build, types and every test
```

You need Linux, Node `^22.19.0 || >=24`, npm, Bash, Git and tar. Everything after the
install runs offline and never calls a live provider.

Before you move a responsibility between packages, read [who owns what](../system/README.md).
Changed something people see in Pi? [Regenerate the
gallery](../assets/README.md#regenerate-the-gallery) and follow the [panel
style](panel-style.md).

The [system overview](../system/overview.md#source-boundary) maps `packages/` and `src/`.
The root `package.json` sets `pi.extensions: []`, so Pi never loads the repository itself as
an extension.

## Commands

| Command                                                | What it does                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `npm run build`                                        | Compiles into `dist/` for the tests. Never edit `dist/` by hand.                                  |
| `npm run lint`, `npm run format:check`                 | Check without changing files. `npm run format` rewrites every file, so avoid it for a small edit. |
| `npm run typecheck:packages`                           | Checks the `.mjs` / `.d.mts` pairs and Lantern.                                                   |
| `npm run test:unit`, `test:sdk`, `test:packaging`      | Build, then run one layer.                                                                        |
| `npm run test:<product>`, `test:settings`, `test:repo` | Build, then run one area.                                                                         |
| `npm run gallery:check`                                | Compares the gallery with the UI. `npm run gallery` updates it.                                   |

With a fresh build, run one file with `node --test test/hearth/unit/core-performance.test.mjs`.

- **`unit`** covers logic and layout without Pi's SDK, **`sdk`** real Pi 1.10.0 sessions and
  terminal behavior with synthetic input, and **`packaging`** installed tarballs and
  repository-wide rules.
- Tests that write files use their own `HOME`, XDG and Pi state. Never point them at real
  sign-ins, live providers or personal sessions.

The optional `.githooks/pre-commit` runs lint and the format check on the whole working tree.
Check that you don't already have hooks, then use `git config --local core.hooksPath .githooks`.

## Pack the tarballs

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
npm pack --offline --ignore-scripts --pack-destination "$pack_root" ./node_modules/yaml
```

This makes the four `0.1.0-preview.0` tarballs and `SHA256SUMS` without using the network or
running lifecycle scripts. The last line packs `yaml@2.9.1`, which Steward and Lantern need
but their tarballs don't include. To [install them](../user/install.md#install-the-tarballs),
set `yaml_input="$pack_root/yaml-2.9.1.tgz"` and point `cache` at a new empty directory.

The output directory must not exist, and its parent path can't contain a symlink, `..` or a
leading `-`. Use the same absolute path for the checks below. To inspect one package, run
`node scripts/stage-package.mjs <hearth|joinery|lantern|steward> <new-dir>`.

## Check the tarballs

```sh
npm run check:products -- "$previews" &&
  npm run check:plugin-delegation -- "$previews"
```

See [which check proves what](validation.md), which also covers upgrades from an earlier build.

## Change a dependency

The root devDependency pins Pi 1.10.0 (`@earendil-works/pi-ai`, `pi-coding-agent` and `pi-tui`)
for everything. To move it, install the new versions with `--ignore-scripts --save-exact`,
update the four packages' peers and `THIRD_PARTY_NOTICES.md`, then run
`test/repo/packaging/version-labels.test.mjs`, which finds every version label in the prose.

- Keep `@types/node` on the oldest supported Node major and TypeScript within
  `typescript-eslint`'s peer range.
- Pin `yaml@2.9.1` in the root, Steward and Lantern. Leave Pi's own copy alone.

## Performance

- **Cache only what can't change within a known revision.** Never cache admission, lease health,
  task numbers or the check that a Run is still the original one.
- **Treat a Pi component's `render()` result as read-only.** Pi can reuse the array. Copy it
  before you change a row, and return a new one when the content changes.
- **A UI cache never authorizes a Stop or uses up a message.** Model, branch, compaction, theme
  and width changes invalidate it.
- **Prefer a test of what's reused or dropped** to one that asserts a time.

To compare the Cost panel with another checkout, run `npm ci --ignore-scripts` in both, then
`node scripts/bench-cost-panel.mjs --compare /path/to/baseline`. Add `--check` first to compare
frames without timing. If the output is meant to change, run each checkout on its own and
explain the difference. `medianCpuSavingsPercent` is the median over pairs of runs, not the
change between two medians.

## Register a slash command

Register each command once, as `/alehouse-NAME`, in the plugin that owns it, using
`src/commands/entry.ts`. Don't add bare aliases or a shared dispatcher. In the
[command reference](../reference/commands.md), describe what the command does without an
argument and what it changes, and test those effects. Handlers that print usage must stay
methods, because `this.invocationName` holds the `:N` suffix Pi assigned. When you upgrade
Pi, check `--help` and both plugin load orders.
