# Who owns what

These contracts decide which package owns an action, what it may read or change and what it
may depend on. They are normative for this repository, but they are not a public API promise.
The [overview](overview.md) finds the code and [security](security.md) says what is and is not
enforced. The [glossary](../development/glossary.md#sessions-and-agents) defines Owner, Run,
Agent, explicit host and the other terms used here.

One rule comes before the rest: **the parent model rates difficulty and the user chooses the
model.** See [why](../decision/0001-rate-difficulty-not-models.md).

## The four packages

| Product               | Kind    | Decision it owns                                                                |
| --------------------- | ------- | ------------------------------------------------------------------------------- |
| [Hearth](hearth.md)   | Library | Whether an Owner admits a Run, holds a reservation or releases it; Pi binding   |
| [Steward](steward.md) | Plugin  | Which roles and preset route new Agents use; how the user supervises work in Pi |
| [Lantern](lantern.md) | Plugin  | How to show session activity, context, cost and an optional footer              |
| [Joinery](joinery.md) | Library | How a panel is framed, positioned, focused and hit-tested                       |

**Assign ownership by the effect, not the screen.** A Stop button in Agent Detail is a Steward action on one Run: Joinery delivers the click and Hearth decides the transition. Painting, focusing or refreshing it never requests a stop. Read-only does not mean "move it to Lantern": a Run's usage belongs beside its task in Steward, the session-wide breakdown in Lantern.

## Allowed connections

- **Required Alehouse package dependencies in the shipped artifacts:** Steward → Hearth and Joinery; Lantern → Joinery. Hearth and Joinery require no sibling package. Steward imports only Hearth's public root and `/core` entries, never its internal files. No product may depend on ambient modules from a source checkout.
- **Optional peers communicate through a named, session-bound interface.** A producer may attach [observations](../../src/shared/stats-protocol.d.mts) to Lantern, announce [compaction progress](lantern.md#compaction-progress) or, from a child, report a [Run badge](../reference/protocols.md#run-badges) for Steward's Agent Detail. A missing observer never fails work. None of these exchanges grants access, starts a missing plugin or requires a peer's private implementation.
- **Shared code is not a fifth product.** `src/settings`, `src/shared` and `src/commands` hold shared validation, protocols and command registration, not a back door to another product's runtime. Each plugin owns its own settings projection, report and [direct commands](../reference/commands.md). The registration helper binds no root command and shares no state between plugins. Do not take over a third-party command or route arbitrary slash-command text.
- **The host owns permission policy.** Pi supplies the session, runtime, project trust and credentials. No Alehouse product discovers or chooses an authority, sets policy or mints grants, and none is an OS sandbox. Delegation needs no approval plugin or YOLO setting. [Security](security.md#which-path-enforces-what) says what binds a guard to a child.
- **Site deployment is outside the products.** Account aliases, quota observers, request-tier tables, permission backends, approval UI and Nix/Home Manager configuration live outside this repository, not in the standalone packages. Every supported plugin workflow must work from prebuilt packages and declared prerequisites in Pi.

## Settings

Each consumer reads its own settings at [its own point](../reference/settings/README.md); there is no watcher or live apply. Parsing a file must not install a plugin, start an Owner or grant permission. Only the Steward plugin writes `alehouse.yaml`, through its [save review](steward.md#settings-changes), and no product keeps a second settings store. A consumer that changes format retires its old readers and writers together, with no migration or fallback.

## Changing a boundary

Before adding a command, dependency, persistent field or inter-plugin event, answer these questions in the change:

1. **Who owns the effect?** Name the product and the state that changes (view, live session, saved file or permission). If two products can commit the same change, resolve ownership first.
2. **What crosses the boundary?** Specify the public entry or protocol, the minimum data and session identity needed, and what happens when the peer is missing, stale or untrusted. Preserve the [compatibility contracts](../reference/protocols.md#compatibility-index); do not repurpose a historical record or a UI event as authority.
3. **How is it proved?** Update the affected product contracts together and identify a positive and a refusal/no-effect case. Use the [source dependency checks](../../test/repo/packaging/source-boundaries.test.mjs) for import rules; use the owning package's installed-consumer test for what actually ships. A new Pi plugin capability needs evidence outside the checkout with only its declared dependencies. Keep scripted, installed, live and human checks [separate](../development/validation.md).

A change that crosses a “must not” boundary needs an explicit contract change and review, not just a passing fixture. Until the implementation and the relevant evidence exist, label it a target; do not advertise it as available.
