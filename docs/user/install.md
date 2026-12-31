# Install Pi Alehouse

Install either plugin or both. **Lantern** needs the Joinery tarball and works without any
settings. **Steward** needs Hearth and Joinery, plus [a role and a
preset](../reference/settings/delegation.md) before it can delegate. Both need `yaml@2.9.1`.

These are private `0.1.0-preview.0` tarballs for Linux and Pi 1.10.0. They are
not on npm. You need all four tarballs and a `SHA256SUMS` file from someone you
trust, or you can [pack them yourself](../development/README.md#pack-the-tarballs).
A matching checksum identifies the bytes, not who made them.

## Install the tarballs

Use Bash and a **new** consumer directory. The install runs offline, so
`yaml@2.9.1` and its metadata must be in the npm cache you name. Use a scratch
copy if that cache must not change.

```bash
previews=/absolute/path/to/verified-previews
consumer=/absolute/path/to/new-consumer
cache=/absolute/path/to/prepopulated/npm-cache
yaml_input=yaml@2.9.1
```

If you have the YAML tarball instead, for example because you packed your own, `cache` can be
an empty directory:

```bash
runtime=/absolute/path/to/verified-runtime-tarballs
yaml_input="$runtime/yaml-2.9.1.tgz"
```

Install the tarballs together: Steward and Lantern pin their libraries. The script first
checks all four against `SHA256SUMS`, and stops on a mismatch.

```bash
(
  set -eo pipefail
  archives=(pi-alehouse-{hearth,joinery,lantern,steward}-0.1.0-preview.0.tgz)
  (cd "$previews" && sha256sum -- "${archives[@]}" | cmp - SHA256SUMS)
  inputs=()
  for archive in "${archives[@]}"; do inputs+=("$previews/$archive"); done
  trial=$(mktemp -d)
  mkdir "$consumer" "$trial/npm-home"
  touch "$trial/user.npmrc" "$trial/global.npmrc"
  printf '%s\n' '{"private":true,"type":"module"}' > "$consumer/package.json"
  env -i PATH="$PATH" HOME="$trial/npm-home" COREPACK_ENABLE_NETWORK=0 \
    npm install --prefix "$consumer" --offline --ignore-scripts --legacy-peer-deps \
    --omit=dev --no-audit --no-fund --no-update-notifier --workspaces=false \
    --userconfig "$trial/user.npmrc" --globalconfig "$trial/global.npmrc" --cache "$cache" \
    "${inputs[@]}" "$yaml_input"
)
```

If npm reports `ENOTCACHED`, the install did **not** complete. Fix the cache
rather than retrying online.

For one plugin, keep the four-file check and pass npm only the tarballs that plugin needs.
To import a library outside Pi's loader, make Pi's peer packages resolvable from your
consumer.

## Load the plugins in Pi

Add the plugin directories to `packages` in your user `settings.json` for Pi:

```json
{
  "packages": [
    "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/steward",
    "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/lantern"
  ]
}
```

Don't list Hearth or Joinery. They are libraries. Start Pi and type `/alehouse-`.
With both plugins you should see `/alehouse-context`, `/alehouse-cost`,
`/alehouse-delegation` and `/alehouse-stats`. If a name has a `:N` suffix, see
[when a name is taken](../reference/commands.md#when-a-name-is-taken).

`/alehouse-delegation settings --json` reports `no_roles` on a fresh install.
That's expected: delegation needs [a role and a preset](../reference/settings/delegation.md)
from you, and it starts Off.

**To try a plugin once** without editing settings, use a scratch working
directory, `HOME`, XDG state and `PI_CODING_AGENT_DIR`:

```sh
pi --offline --no-extensions -e "$consumer/node_modules/@pi-alehouse/lantern"
```

`--offline` doesn't keep prompts, tools or extensions off the network.

## Upgrade or remove plugins

For an upgrade, [install the new tarballs in a new consumer](#install-the-tarballs).
Different builds can have the **same preview version and filenames**. Check the
new build's own trusted `SHA256SUMS`. Don't install over the old directory or
mix the two builds' packages. For removal alone, skip the install.

1. Read any [Run results](follow-agents.md#runs) you need before leaving. Finish or stop
   work, release Agents and **exit Pi**. Retained Runs don't survive a restart. Don't use
   `/reload` while an Owner (a session's delegation runtime) is open. If you're removing the
   active Joinery theme, switch to another theme before exiting.
2. In Pi's user `settings.json`, **replace** each old plugin directory in
   `packages` with its new path, or remove the entry to stop loading that
   plugin. Don't append a second copy. Keep unrelated entries and settings.
   Update or remove any `themes` path into the old Joinery directory.
   Leave `alehouse.yaml` in place: Steward and Lantern share it.
3. Restart Pi. In the command picker, check that the plugins you kept each
   supply their [commands](../reference/commands.md) once. Inspect saved settings with
   `/alehouse-delegation settings --json` for Steward and `/alehouse-stats footer`
   for Lantern. After removal, check the picker rather than sending a missing
   command: Pi can treat it as a prompt.

If the new setup fails, exit Pi and restore the old paths. Retire an old
consumer only when nothing else uses it, including any theme or library.
Removing a plugin from `packages` doesn't uninstall files or erase sessions.

## Optional Pi theme: alehouse-base16-terminal

Use
[alehouse-base16-terminal.json](../../packages/joinery/themes/alehouse-base16-terminal.json)
only if your terminal has the [extended Base16
palette](../reference/settings/README.md#usage-colors) (`color16` to `color21`). Without it,
dim text and the selection background turn blue.

**HTML export:** Pi 1.10.0 ignores your terminal palette, so dim text exports as hard-to-read
dark blue. Switch to `dark` or `light` in `/settings` → Theme before `/export`.

**Light terminals:** Pi 1.10.0 treats this theme as dark. Save a copy as
`themes/my-base16-light.json` under your Pi agent directory (default `~/.pi/agent`), set its
`name` to `"my-base16-light"` and add `"appearance": "light"`. Restart Pi and pick it in
`/settings` → Theme.

**Unmodified theme:** If Pi already lists `alehouse-base16-terminal`, don't
install another copy. Otherwise, choose **one** installation method:

- **Theme only:** Save the linked JSON as `themes/alehouse-base16-terminal.json` under
  your Pi agent directory (default `~/.pi/agent`). No Alehouse package is required.
- **From an installed preview:** Both plugins depend on Joinery, which ships
  the same file. Append its absolute path to `themes` in your user `settings.json`,
  preserving your existing entries. For the installation above:

  ```json
  {
    "themes": [
      "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/joinery/themes/alehouse-base16-terminal.json"
    ]
  }
  ```

Restart Pi and choose **`/settings` → Theme → `alehouse-base16-terminal`**. This changes
Pi's interface, not just the Alehouse panels. To switch back, select your previous theme.
