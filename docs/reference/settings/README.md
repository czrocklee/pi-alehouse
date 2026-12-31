# alehouse.yaml

Steward and Lantern share one file: `<Pi agent directory>/alehouse.yaml`, normally
`~/.pi/agent/alehouse.yaml` or under `PI_CODING_AGENT_DIR`. `version: 1` alone is
a complete file. Hearth and Joinery read no YAML.

| Key          | Read by          | Details                                                                     |
| ------------ | ---------------- | --------------------------------------------------------------------------- |
| `delegation` | Steward          | [Delegation settings](delegation.md): roles, presets, modes, capacity       |
| `ui`         | Steward, Lantern | [Display settings](#display-settings) and the [footer recipe](../footer.md) |

Start from the [annotated example](alehouse.example.yaml) or the
[footer-only one](../../../examples/alehouse.yaml), and point your editor at the
[JSON Schema](alehouse.schema.json).

**Nothing watches the file.** Steward reads it once for each Owner and Lantern at the start
of an interactive session. To see what is saved, run
[`/alehouse-delegation settings`](../commands.md#alehouse-delegation) or
[`/alehouse-stats footer`](../commands.md#alehouse-stats). Neither writes or applies anything.

## Display settings

| Key                                  | Default | Effect                                                                                                        |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------- |
| `ui.borderLabels`                    | `true`  | Titles and keys on the panel frame, or inside it when `false`. Applies to every Joinery panel in the process. |
| `ui.beerMugs`                        | `false` | `🍺` and `🍻` instead of arrows in the Subagents heading.                                                     |
| `ui.footer`                          | unset   | A [recipe](../footer.md), or `false`. Unset and `false` both leave Pi's footer alone.                         |
| `ui.contextUsage`, `ui.cacheHitRate` | below   | [Usage colors](#usage-colors).                                                                                |

An invalid `borderLabels` keeps the current placement. An invalid footer warns and isn't
mounted. Neither affects delegation.

## Usage colors

In **user** `alehouse.yaml`, set either group under `ui` to change the colors of known percentages. Both groups and all fields are optional. These are the defaults:

```yaml
version: 1
ui:
  contextUsage:
    warningAt: 70
    criticalAt: 90
    colors: { normal: success, warning: warning, critical: error }
  cacheHitRate:
    warningBelow: 95
    criticalBelow: 90
    colors: { normal: success, warning: warning, critical: error }
```

- **Context occupancy** reaches warning at 70% and critical at 90%. Set `warningAt` lower than `criticalAt`.
- **Cache-hit rate** reaches warning below 95% and critical below 90%. Exactly 90% is a warning; exactly 95% is normal. Set `warningBelow` higher than `criticalBelow`.

Thresholds are integers from 0 through 100, and the order must hold after filling in omitted fields. The unrounded percentage sets the level, with critical first. Omitted colors keep their defaults.

Each color in either group accepts:

- **Pi theme:** `success`, `text`, `dim`, `muted`, `accent`, `warning` or `error`.
- **Base16:** `base00` through `base0F` (also `base0a` through `base0f`), or a lowercase alias: `black` = `base00`, `white` = `base07`, `red` = `base08`, `orange` = `base09`, `yellow` = `base0A`, `green` = `base0B`, `cyan` = `base0C`, `blue` = `base0D`, `purple` or `magenta` = `base0E`, `brown` = `base0F`.
- **sRGB:** quote `'#RRGGBB'` or `'#RGB'`, for example `colors: { normal: '#0cf' }`. An unquoted `#` starts a YAML comment. Pi uses the requested color in truecolor mode and an approximation in 256-color mode.

Base16 uses the **terminal palette**, not private Pi theme variables. `base00` through `base0F` map to indices `0, 18, 19, 8, 20, 7, 21, 15, 1, 16, 3, 2, 6, 4, 5, 17` in order. Not every terminal assigns 16 and 17 that way, so use hex for a specific shade.

The optional [`alehouse-base16-terminal` theme](../../user/install.md#optional-pi-theme-alehouse-base16-terminal) uses the same layout; slots and aliases work with any Pi theme.

If a group is invalid (including an unknown key or bad color) or appears in a trusted workspace file, the plugin reports it and uses **all defaults for that group only**. `/alehouse-stats footer` and `/alehouse-delegation settings` show the message and each color's source.

## Workspace overlay

If Pi trusts the project, `<cwd>/.pi/alehouse.yaml` is read on top of your file. There is
no search through parent directories or the Git root. **Pi 1.10.0 can trust a directory
without asking,** so check the overlay before you rely on your defaults, or start Pi with
`--no-approve` to leave it out.

- **It may set** `delegation.enabled`, `mode`, `childSkills`, `models.defaultPreset`,
  `models.presets`, `ui.beerMugs` and `ui.borderLabels`.
- **Under `delegation`, a mistake keeps delegation from opening.** That includes the user-only
  `capacity`, `roles`, `modes` and `models.rolePresets`, even as `{}`.
- **Under `ui`, a mistake affects only the display.** `footer`, `contextUsage` and
  `cacheHitRate` are user-only, even as `{}` or `false`. Each invalid setting is reported and
  not applied, and an unknown key does that to all of `ui`. **Delegation still opens,** so
  `enabled: true` in the same file still counts.
- **Precedence** is packaged defaults, then your file, then the workspace. A workspace
  preset with the same name replaces yours **whole**, efforts included.

It can't hide an invalid value in your file: both are checked before either is used. But only
the `mode` and `defaultPreset` that win have to exist, so an overlay can cover for one in your
file that names nothing.

## File format

Each file is one UTF-8 YAML 1.2 document of at most 1 MiB, 65,536 tokens, 32 levels and
1,024 entries per collection. Keys are unique strings. Aliases, anchors, merge keys and tags
are errors, and so is a decimal that would round to a whole number. A file that breaks these
rules, has the wrong `version` or has an unknown top-level key rejects **both** files. An error
inside `delegation` or `ui` affects only that part.

- **Your file** may be a symlink to a regular file.
- **The workspace path** must have no symlinks, including the working directory and `.pi`.
- The two can't be the same file. Without trust, Alehouse refuses a user file with several
  hard links rather than guess where it came from.
- A leftover `alehouse.yaml.saving` marker [blocks reading](../../user/limits.md#interrupted-saves).

The schema checks shape. Steward also checks that selected modes and presets exist, that
every role has a preset, and UTF-16 lengths and Unicode format controls. Neither checks
that a model is available.

## Saving from Pi

Only Steward's plugin writes this file, through its [save review](../../system/steward.md#settings-changes).
