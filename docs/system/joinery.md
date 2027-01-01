# Joinery contract

[Who owns what](README.md) · [Joinery library guide](../../packages/joinery/README.md)

## Ownership and public entries

- Joinery owns shared Pi panel mechanics: centered frames and resize, the docked column,
  label placement, focus, pointer controls and body-bounded native selection. Consumers own
  the content, actions, and lifetime of their views. Use it for common behavior, not to move
  Lantern's monitoring logic, Steward's Agent supervision or permission decisions into the library.
- Consume the verified prebuilt, typed ESM library as a dependency of a Pi plugin. Import the
  [package root](../../packages/joinery/index.ts) for the text panel factories, or
  [`@pi-alehouse/joinery/controls`](../../packages/joinery/controls.ts) to compose a custom Pi
  view or apply panel appearance.
  [`@pi-alehouse/joinery/format`](../../packages/joinery/format.ts) turns figures into text
  without a theme or Pi. Do not autoload the library as an extension, deep-import internals, or
  rely on private renderer hooks as public Pi or Joinery APIs. The host supplies Pi TUI, not a
  runtime bundled by Joinery.
- Importing Joinery must not register Pi commands or tools, mount UI, read or write settings,
  start an Owner, or require a footer, model or permission service.
- The [optional Pi theme](../user/install.md#optional-pi-theme-alehouse-base16-terminal) is static
  JSON that Pi loads at the user's request. Joinery neither selects it nor changes the terminal
  palette.
- Joinery owns the `PanelAppearance` (`borderLabels`) that every panel in the process shares. A
  product applies the user's resolved choice with `applyPanelAppearance`; views follow it
  through `onPanelAppearanceChange`, both from `./controls`. Joinery itself never reads YAML.

## Shared parts

- `./controls` also offers [parts](../../packages/joinery/README.md#parts-for-consistent-panels) for
  custom views. None listens for input, calls an action or decides what a panel shows.
- `./format` returns text and at most a named level, never a color. Calculating a figure, and
  knowing whether it is complete, stays with the product that owns it.

## Content and host effects

The [library guide](../../packages/joinery/README.md) documents each factory, control and
handle. These rules hold for all of them:

- **Content stays the consumer's.** The panel factories fit and clip it and strip terminal
  sequences and bidirectional controls. The lower-level controls leave that to the caller:
  `panelChrome.title` strips terminal sequences but not bidirectional controls, and
  `columnHeader` strips neither. Stripping is not redaction or trust validation. The consumer owns
  scrolling, its keys and the recheck before any action.
- **A click acts only on what was pressed.** A changed target, a resize, lost capture, a
  covering overlay or a dialog cancels the press. A repeat cannot run a different action that
  moved under the pointer.
- **A dialog comes first.** Panels step aside, cancel held gestures, and never take the
  keyboard from it or resume the interrupted work. A consumer brackets a dialog that takes no
  Pi focus with `setInputBlocked`. It must not open a panel over an approval dialog Joinery
  cannot see, such as one queued behind another or shown as an overlay.
- **Focus goes back to whoever had it.** A dock takes focus only when it opens visibly or on
  request, never just because it was revealed. When it closes or runs out of room, the
  recipient it displaced gets the keyboard back if still available. Never revive a removed or
  hidden overlay or a detached editor. A consumer can opt a dock out of coming back after an
  interruption with `restoreAfterInterruption: false`.
- **If it's unclear who has the keyboard, leave it alone.** What is drawn on top is not
  evidence. Consumers ask `readPanelKeyboard` before they open a panel or take focus. A
  structural host that can't report focus at all counts as nobody having the keyboard.
- **Keep to one renderer.** Joinery removes only its own overlays and does not overwrite hooks
  another extension took over. The factories must not start a renderer; regular and headless
  fallback is the consumer's. Consumers close their handles before replacing the UI or ending
  the session.
