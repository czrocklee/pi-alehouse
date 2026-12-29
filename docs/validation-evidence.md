# Validation scope and evidence

Public release remains **PENDING**. A passing check describes only the lane,
revision and environment exercised; it is not approval to publish, deploy or
run live provider trials. See [limitations](limitations.md) for the supported
operating boundaries.

## Lanes

| Lane                            | Command                                                       | What a pass establishes                                                                                                                                  | What it does not establish                                                                      |
| ------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Repository gate                 | `npm run check`                                               | Lint, Prettier check, offline `dist/` build, package/helper declaration checks, and all `unit`, `sdk`, `packaging`.                                      | Behavior of packed tarballs in an external consumer without running product gates.              |
| Focused product or layer suites | `npm run test:<product>` / `test:{unit,sdk,packaging}`        | Targeted verification of one package (`hearth`, `steward`, `lantern`, `joinery`, `settings`, `repo`) or lane.                                            | Cross-package regressions outside the selected glob.                                            |
| Installed preview gate          | `npm run check:products -- "$previews"`                       | Verified offline install of all four archives, public library imports, Stats and Cost after plugin delegation, and a host Run with synthetic guards.     | CLI delegation, upstream permission policy, human approval, or real provider calls.             |
| Pi delegation gate              | `npm run check:plugin-delegation -- "$previews"`              | Installed Pi CLI Run with native `read` and release; scripted SDK checks of retained Runs and fullscreen saves.                                          | Guarded child execution, custom tools, physical terminals or `@pi-alehouse/steward/host` usage. |
| Steward packaging fixture       | `node --test test/steward/packaging/steward-package.test.mjs` | Installed entrypoint and package boundaries, read-only settings inspection, preset restoration with `pi -c` and reset to the YAML default with `--fork`. | A Run through either Steward entry, upstream permission policy, or human approval.              |

A negative assertion about unsupported live-Owner `/reload` or an SDK
post-guard race is evidence of that limit, not authorization to run that
operation on a live session.

## npm products

With locked development dependencies installed (`npm ci --ignore-scripts`),
pack and verify the four preview tarballs on Linux:

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
npm run check:products -- "$previews"
npm run check:plugin-delegation -- "$previews"
```

Use a real temporary directory outside the checkout without a surrounding
`node_modules`. The Hearth, Joinery and Lantern packaging tests also check for
surrounding `node_modules` so that missing imports cannot resolve from another project.
The checksums in `SHA256SUMS` identify the exact bytes tested;
they do not authenticate an untrusted publisher. Both product checks compare
Steward's installed `defaults.yaml`, configuration guide and JSON Schema
byte for byte with the candidate checkout. This comparison applies only to
the candidate, not the earlier build in an upgrade check.

`check:products` runs the candidate suite once, even with
[`--upgrade-from`](#first-setup-replacement-and-removal). These checks use
separate installations so that extra dependencies cannot hide missing imports:

| Consumer                                     | Installed previews       | Host inputs and purpose                                                                         |
| -------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| Hearth                                       | Hearth                   | No Pi or YAML. Compile and run `/core`; reject a peerless runtime root.                         |
| Joinery                                      | Joinery                  | Only the pinned TUI and Node types with their dependencies. Compile and run the panel consumer. |
| Lantern                                      | Lantern, Joinery         | YAML, with Pi in a separate host. Exercise monitoring without delegation.                       |
| Combined                                     | All four                 | YAML and Pi. Check discovery, reports, delegated usage, the explicit host and plugin switches.  |
| `check:plugin-delegation` (separate command) | Steward, Hearth, Joinery | YAML and Pi. Check CLI delegation, retained Runs and fullscreen saves without Lantern.          |

The source packaging tests build their own archives. They check staging, file
inventories and failure cases; they cannot attest to the supplied tarball bytes.

The combined check imports the public Hearth and Joinery entries.
Pi must discover no theme from the two plugins alone. Given the installed
[`alehouse-base16-terminal` file](products.md#optional-pi-theme-alehouse-base16-terminal)
in `themes`, Pi must accept it under the CLI's theme schema and emit the expected
foreground and background indices. This does not verify the RGB palette of a
physical terminal.

Hearth and Joinery each install alone with an empty npm cache and normal peer
resolution. Neither install may pull in peers. The Hearth install
must contain no Pi, TypeBox, YAML or sibling packages. The [standalone check](../test/support/hearth-install.mjs)
applies the stager's [import rules](../scripts/checks/package-imports.mjs) to
installed core modules and declarations, including JSDoc imports and direct
`import.meta.resolve` calls in functions the consumer never calls. It then
compiles a [strict TypeScript consumer](../test/support/hearth-consumer.mts)
of `/core` with `NodeNext` resolution. Node runs the emitted module with global
module search disabled. It checks a completed Run and a stopped Run whose
execution must exit before the Owner releases its lease. The package root
must fail to load without its host peers. The [Hearth packaging test](../test/hearth/packaging/hearth-package.test.mjs)
runs the same check on a tarball it builds from source. It injects forbidden
imports into the temporary installation, including a relative path to the
runtime and failures caught at startup or before process exit. The [Steward
packaging fixture](../test/steward/packaging/steward-package.test.mjs) uses
its four archives to check that `--upgrade-from` rejects a newly checksummed
candidate with a lazy Pi import even when the previous Hearth archive is clean.

The [Joinery check](../test/support/joinery-install.mjs) runs a [`/format` consumer](../scripts/checks/joinery-format-consumer.mjs)
with only Joinery installed. It adds Node types and compiles the same consumer
before adding Pi TUI. A [strict panel consumer](../test/support/joinery-consumer.mts)
then uses installed declarations for the root, `/controls` and `/format`. Two
module instances from that install must cooperate on Pi's fullscreen renderer.
The [packaging test](../test/joinery/packaging/joinery-package.test.mjs) also
checks portable inferred types under `NodeNext` and `Bundler` resolution.
The [Steward packaging fixture](../test/steward/packaging/steward-package.test.mjs)
checks that `--upgrade-from` rejects a candidate with a broken `/controls`
declaration even if its runtime works and the previous build has valid types.

Fresh Pi RPC processes load Steward and Lantern from their manifests in both
orders. Direct `/alehouse-delegation settings --json` and `/alehouse-stats footer`
reports must work without starting work, changing the session or appending history.
Separate sessions check that a host keeps `/alehouse` and that duplicate
`/alehouse-stats` commands remain callable by their Pi `:N` suffixes.
Both plugins' text reports must show user overrides for the usage figures.
The delegation report covers no roles, saved Off, invalid settings and an
explicit role preset equal to the default. Saving settings outside Pi and
inspecting them in an already-open session does not open an Owner.
`state: "configured"` describes saved settings, **not** a successful Run or
an authority binding. `/alehouse-delegation --status` must still report the
startup role check after saved settings change. In a fresh SDK session, the
report must agree with the roles `agent_spawn` actually offers. The role
preview must resolve a registered fixture model and flag a missing model
without starting a model request, changing tools or appending history.

The combined check runs the candidate Steward and Lantern plugins in both
load orders, with a [fresh SDK session](../test/support/delegated-usage-consumer.mjs)
for each. A scripted parent spawns a reader, waits for its successful Run
and releases the Agent. The reader must receive the fixture text from Pi's
native `read`. After release, fullscreen Stats must show an idle session
with no open source, active Run or warning and still separate main and
source requests, tools, output and reported cost.
Stats names the configured child model. The parent journal must have one
`subagent` charge for the model that answered, including cache reads and writes.
The two providers report the same model ID. Cost must keep their charges
separate and show their sum without counting Stats observations again.
Cost leaves focus in the editor. Shutdown must release all overlays and
widgets. Inspection and shutdown must leave the journal unchanged, make no
further model requests and preserve Pi's session totals. Neither Run may
change saved settings. The prices are synthetic.

The Lantern check puts the pinned Pi host outside the consumer directory
and disables Node's global module search. Before Pi loads Lantern, the consumer [imports Joinery's `/format`
entry](../scripts/checks/joinery-format-consumer.mjs) with native ESM and
formats a cost without Pi. The [Lantern fixture](../scripts/checks/lantern-consumer.mjs)
rejects nested `node_modules` in either package and exercises Stats, Context
and Cost without Hearth or Steward. Scripted fullscreen sessions verify that
footer clicks open panels without taking focus and that an absent or disabled
footer, a repeated recipe part, malformed YAML or a workspace footer setting
leaves Pi's footer alone. The
[packaging test](../test/lantern/packaging/lantern-package.test.mjs) runs the
same fixture on tarballs it builds from source.

`check:products` also runs an installed `@pi-alehouse/steward/host`
consumer. Its scripted model and synthetic guards exercise a real SDK child,
refusals and confirmed drain, not Pi plugin delegation or any external
permission plugin. After the runtime checks, a strict TypeScript consumer
uses installed declarations for Hearth's root and `/core` and Steward's
root and `/host`. It checks that Steward's plugin accepts Pi's `ExtensionAPI`
and rejects an empty object. It also checks a child opener,
compatibility of the returned tools with Pi's `registerTool`, shutdown and
rejection of a host supplying both bindings.
It also compiles the optional session handoff examples from the packed guide
and the [contract](contract-steward.md#session-handoff), verifying that the
packaged handoff accepts each example's arguments and returns the documented
result. It compiles the packed guide's [Run badge producer](../packages/steward/README.md#report-a-run-badge)
against Pi's installed types. This checks the extension API, not delivery on
the event bus. The compiler uses TypeScript's `Node16` ESM resolution, not
`NodeNext`: Pi's declarations import JSON without the attributes `NodeNext`
requires.

`npm run check` runs the same type checker in the Steward packaging fixture.
A single invalid Pi call in the Run badge example must fail the check on its
own. Other cases cover a missing `/host` types target, a reference to a
declaration in the consumer root, a broken declaration, a plugin accepting
`any` instead of Pi's API, acceptance of both bindings, tools Pi cannot
register, duplicate guide examples and a changed handoff result. These tests
use disposable copies and never modify the verified previews.

`npm run check:plugin-delegation -- "$previews"` installs only Steward, Hearth,
Joinery and `yaml@2.9.1` beside Pi. A local test extension supplies scripted
model responses, not tools, policy or a host adapter. No roles and saved Off
must expose no parent tools to the model. With delegation on, the parent must spawn
an Agent, wait for and read its `task: 1` result (containing a nonce read
from a fixture file by the child's native `read`), then release it. The test
extension must run in both parent and child, Steward only in the parent. The
provider must see the real tool result in the child and the same Run result
in the parent. A missing tool is a failing acceptance check, not an
expected-failure pass.

The configured Run repeats in Pi RPC, where the parent has a UI context.
Only then does the child receive a [Run badge](contract-steward.md#run-badges)
setter, and only for its own session ID. Even with that ID, the parent gets
no setter on its own bus during the child's first model request. JSON mode
has no observer and must still complete the same work. This checks the
installed event exchange, not terminal rendering, a provider's service tier,
other extension tools or permission plugins in children.

A separate [SDK fixture](../scripts/checks/steward-runs-consumer.mjs) uses
that same installation with a scripted regular TUI. After reusing `oak`, it
opens Agent Detail with the registered `Alt+A` shortcut and presses `R` to
inspect `oak #2`. After releasing `oak`, it checks that `Alt+A` opens Runs
directly, reads both results and verifies that the parent still receives the
update and completion notice. This exercises the installed plugin, not a
physical terminal.

## First setup, replacement and removal

The [installed product smoke](../scripts/checks/product-smoke.mjs) checks
first setup without `alehouse.yaml`: Steward reports `no_roles` with delegation
Off and inspection creates no YAML file. The [plugin switch](products.md#upgrade-or-remove-plugins)
uses a separate Pi agent directory with fixture settings. Each step starts a
fresh Pi RPC process. The check follows the plugin paths reported by Pi across
the switch and both removals. It checks command names, saved delegation settings
and both usage color groups. After removing Steward from `packages`, Lantern must
still report the same footer settings. After removing both, only the unrelated
fixture command may remain. That command must work throughout. Each restart must
leave user YAML and unrelated Pi settings unchanged and workspace YAML absent.

`check:products` always tests **same-build replacement**: it switches from
another installation of the candidate to the combined installation. This
checks replacing the consumer directory, not upgrading between builds.
`--upgrade-from` adds a second switch from the earlier build, with its own
Pi agent directory and both removals. With `--upgrade-from`, skip a separate
default run but still run `check:plugin-delegation`.

`Before replacement:` and `Before upgrade:` identify the first line of
`/alehouse-delegation --help` from each starting installation. After each
switch, the candidate's `/alehouse-delegation --status` must report which
roles passed the startup tool check and why the others were not offered.

For a paired check, use two trusted preview sets. First run the earlier build's
own `check:products` on its archives: only that revision knows its exact Steward
file inventory. Then, from the candidate checkout, run:

```sh
npm run check:products -- --upgrade-from "$previous" "$previews"
```

Both arguments are preview directories, not checkouts. The gate verifies both
checksum lists before installing, rejects identical archive sets and always
checks the candidate's exact Steward inventory. The earlier build must have
the same preview version, package dependencies and Steward entries. Both
builds must accept the shared YAML fixture and have compatible commands and
reports. Record both revisions and archive hashes. A documentation change
alone can produce different hashes. This is not a settings migration, an
in-place npm update, a theme switch or a test of physical file deletion.
The [Runs trial](design/runs.md#validation-and-next-decisions) is separate.

The [CI product job](../.github/workflows/check.yml) packs the candidate once
and runs plugin delegation separately from the paired check. It first verifies
[#22](https://github.com/czrocklee/pi-alehouse/pull/22) with that revision's own
product check. Only CI requires #22's exact help line after `Before upgrade:`.
The same-build replacement cannot supply that evidence. The [source test](../test/repo/packaging/check-products.test.mjs)
checks that `productCheckPlan` selects the candidate for replacement and
adds the previous build only for `--upgrade-from`. CI runs the full candidate
suite only in paired mode, not a second time through the default command.

When changing the pin, choose a compatible earlier build with an observable
difference and update the CI assertion that distinguishes it. If an intentional
change such as a preview version bump leaves no compatible earlier build,
explain the gap in that PR and suspend only the paired upgrade and its
earlier-build setup. Run the default `check:products` instead, keep
`check:plugin-delegation` and restore the pair as soon as a compatible earlier
build is available.

## Owner transitions and supervision

The [Owner fixture](../test/hearth/unit/owner-transitions.test.mjs) interleaves
Runs on two providers. It checks reservations, slots and settlement after each
step and verifies that inspection leaves updates and completion notices for the
parent. Failures report the seed and first failing prefix. The fixture uses an
in-memory lease and tests separate module instances, not separate processes.

The [Steward SDK fixture](../test/steward/sdk/steward-plugin-entry.test.mjs)
holds child responses and freezes animation. The widget must show running and
queued work before the waiting tools return, with one paint per admission burst.
[Supervision tests](../test/steward/unit/supervision.test.mjs) check that idle
and retired widgets stop refreshing and stale callbacks cannot affect a
replacement Owner. Neither fixture measures terminal latency.

## Observed usage

The [Hearth SDK fixture](../test/hearth/sdk/usage-accounting.test.mjs) uses
scripted responses, a tool with model shares, standalone usage and compaction
across four Runs of one Agent. It checks each model and the sum of parent
entries plus the Owner's undelivered remainder against independent expectations,
including after a refusal and a listener failure. Token counts are exact; the
fixture allows an absolute error of `1e-12` USD for different orders of addition.
For those four SDK Runs, Agent Detail shows the selected Run while Lantern's
Cost panel, footer and regular summary include off-branch and hidden rows.

Separate tests in the same file simulate an unreadable journal after a failed
append. They check both write outcomes, new usage of the disputed model and
repeated failures that can duplicate zero-amount warnings but not the charge.

Rendering tests feed synthetic ledgers to Agent Detail and the corresponding
usage entries to Lantern. They check missing cache reads, rounded token counts,
small positive costs and decimal cost floors. The [monitor host test](../test/lantern/sdk/lantern-monitor-host.test.mjs)
checks that overlapping Stats observations do not change session totals. None
of these checks establishes complete provider billing.

## Steward's fullscreen save review

The [SDK tests](../test/steward/sdk/panel-sdk-dialogs.test.mjs) and the
[installed save fixture](../scripts/checks/steward-save-consumer.mjs) compare
`G` and `W` reviews on Pi's composed fullscreen display with the exact bytes of
both temporary YAML files. Cancellation, early `Enter`, clipping, resize, a
covering overlay, a Pi dialog, edits to either file or replacement of the
target must prevent saving. With **Save** selected, focus loss followed
immediately by focus return and `Enter` must leave both files unchanged.
Without focus observation, the warning must name the file to edit directly.

`check:plugin-delegation` invokes the installed `Alt+S` shortcut and changes
the mode, default preset and one slot's model and effort. Saving must leave
On/Off alone. `W` must refuse missing or withdrawn project trust. Fresh SDK
sessions use `/alehouse-delegation --status tester` to check the user route
without project trust and the workspace override with trust. A scripted
terminal cannot verify physical focus reports or rendering.

The SDK tests also use a recording writer and check which choices remain unsaved.
The [Steward save tests](../test/steward/unit/delegation-save.test.mjs) cover
adoption across saves, refusals and cleanup warnings. The [file writer tests](../test/settings/unit/settings-write.test.mjs)
inject I/O failures and check the target, locks, backup and fresh reads. See the
[writer source map](design/settings/README.md#gated-writer-source).

## Running the gates

The [single validation owner](development.md#task-floor-and-validation-ownership)
coordinates shared `dist/` builds and the full `npm run check` gate after
shared source and schemas freeze. Focused tasks run only their assigned
`node --test ...` or targeted Prettier/ESLint commands and report unrun full
gates explicitly.

## Evidence and gaps

Keep raw outputs outside source. Tie a concise record to the commit or change
that it validates: source revision and dirty diff state, lockfile and preview
`SHA256SUMS` hashes if applicable, platform/Node/npm/Pi versions, commands,
exit codes and test counts. State explicitly what passed, failed, skipped, was
blocked, interrupted, matched zero tests, or was not run. A zero match is not a
pass, and an earlier run is not evidence for modified source. Never commit
private transcripts, credentials or session fingerprints.

No automated lane establishes real-provider quality, complete billing,
human approval, physical terminal rendering, safe live `/reload` or forced process
exit. Those boundaries remain documented in [limitations](limitations.md) and
[security](security.md).
