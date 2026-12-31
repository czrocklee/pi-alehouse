# Which check proves what

A passing check covers only the revision and environment it ran on. Public release remains
**PENDING**, and no check here approves publishing or a live provider trial.

| Check                                                                 | A pass means                                                                                     | It doesn't cover                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `npm run check`                                                       | Lint, formatting, build, types and all `unit`, `sdk` and `packaging` tests pass on the checkout. | The tarballs you hand to someone.                               |
| `npm run test:<product>`, `test:unit`, `test:sdk` or `test:packaging` | That package or layer passes.                                                                    | Regressions elsewhere.                                          |
| `npm run check:products -- "$previews"`                               | These exact tarballs install offline, load in both orders and work, including a host Run.        | Delegation through the Pi CLI, or an outside permission plugin. |
| `npm run check:plugin-delegation -- "$previews"`                      | An installed plugin delegates, reads a file, returns the result, keeps Runs and saves settings.  | Guards in children, `@pi-alehouse/steward/host`.                |

All of them use scripted models. None shows real provider quality, complete billing,
approval by a real user, a physical terminal, a safe live `/reload` or a forced exit.

## Tarball checks

[Pack the tarballs](README.md#pack-the-tarballs) first, then run both product checks on the
same directory. Run them from the checkout that packed the tarballs: they compare Steward's
shipped guide, schema and modes with it. Keep the temporary directory (`TMPDIR`) outside the
checkout, with no `node_modules` above it, or a missing import could resolve from another
project.

## Replacement and upgrade

`check:products` always replaces one install of the candidate with another. That tests the
[directory switch](../user/install.md#upgrade-or-remove-plugins), not an upgrade between
builds. To test an upgrade, first run the earlier build's own `check:products` on its
tarballs, then from the candidate checkout:

```sh
npm run check:products -- --upgrade-from "$previous" "$previews"
```

Both arguments are preview directories. The check refuses two identical sets. Both builds need
the same preview version, dependencies and Steward entries, and both must accept the shared
YAML fixture. The upgrade check doesn't test a settings migration or an in-place npm update.

CI pins the earlier build to [#22](https://github.com/czrocklee/pi-alehouse/pull/22) in the
[product job](../../.github/workflows/check.yml) and expects that build's own help line after
`Before upgrade:`. **To move the pin,** choose a compatible build with a visible difference
and update that line. If a deliberate change, such as a new preview version, leaves no
compatible build, explain the gap in the PR and suspend only the upgrade pair. Keep the
default `check:products` and `check:plugin-delegation`, and bring the pair back as soon as
you can.

## Report what you ran

Give the commit and any uncommitted changes, `SHA256SUMS` if you used tarballs, platform and
versions of Node, npm and Pi, the commands, exit codes and test counts. Say what failed, was
skipped, blocked, interrupted or not run. Zero matching tests isn't a pass, and a run from
before your last edit isn't evidence for it.

Keep raw output out of the repository, and never commit transcripts, credentials or session
fingerprints.
