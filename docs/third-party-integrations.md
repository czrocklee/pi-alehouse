# Third-party integrations

Pi Alehouse supplies modular libraries and Pi plugins, never a second Pi
runtime or a vendored permission backend. [Third-party notices](../THIRD_PARTY_NOTICES.md)
contains the runtime `yaml@2.9.1` license and reproduced MIT notices.

| Project                                                                                                                     | Relationship to Alehouse                                                                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Pi](https://github.com/earendil-works/pi)                                                                                  | Supplies the host SDK sessions, model registry, extension events and terminal components at runtime. The lockfile pins `@earendil-works/*` `1.10.0` as development/peer baselines without forking or bundling the host runtime.                                                                                                     |
| [`yaml@2.9.1`](https://github.com/eemeli/yaml)                                                                              | The sole runtime third-party npm dependency across Steward and Lantern, used for bounded `alehouse.yaml` parsing. Hearth and Joinery have no runtime npm dependencies.                                                                                                                                                              |
| [pi-subagents](https://github.com/gotgenes/pi-packages/tree/b3b6159399f541fd0623f65818557dd3e707a34f/packages/pi-subagents) | Design reference only, **not** a runtime or build dependency. Hearth repeats its child lifecycle events under pi-subagents' `subagents:child:*` names so permission plugins that link children by them recognize Hearth's, and Steward's roster widget follows its display vocabulary; all code here is an Alehouse implementation. |

## Connecting a permission plugin

For Steward plugin delegation, install the permission plugin where Pi loads
it for every session in the directory (a settings package or the extension
directory, not `-e`). Hearth announces each child on the parent's event bus
before binding it. Check that the plugin handles the [child lifecycle events](contract-steward.md#plugin-installation-target),
applies the intended rules in each child and forwards approval requests to the
parent's dialog if needed. Installation alone does not verify any of these.

For guarded delegation in an explicit host integration, use the
[SDK child opener](contract-steward.md#optional-sdk-child-opener)
(Hearth's `createPiChildOpener`, passed to `@pi-alehouse/steward/host`'s
`openStewardSession` or to Hearth's `openHearthSession`). Install the permission plugin's Pi extension on
each actual child via `prepare`, before `request.runGate`; `lifecycle`
(`beforeBind`, `assertBound`, `assertReleased`) is an optional interface for
plugins that also verify parent/child linkage. The permission plugin owns its
rules, decision UI and ask forwarding without sending policy or decisions to
any Alehouse package. Site-specific permission assembly lives outside this
repository.

For display coordination only, any permission or dialog integration can notify
Lantern and Steward's UI about an active approval dialog on **the Pi
session displaying it**, even if another session requested the action. Panels
step aside for a dialog in the editor's place by themselves; the report also
keeps Steward's panels and Stats from opening while the dialog is pending, even
before it is shown, and counts toward Stats' approval wait. Emit
immediately before showing the dialog, and close the same ID in a `finally`
when it settles or fails:

```ts
const span = { sessionId: ctx.sessionManager.getSessionId(), requestId: crypto.randomUUID() };
pi.events.emit("pi-alehouse:shared:approval-ui:v1", { ...span, phase: "open" });
try {
  return await showDialog();
} finally {
  pi.events.emit("pi-alehouse:shared:approval-ui:v1", { ...span, phase: "close" });
}
```

Use an opaque, unique request ID per dialog (at most 256 UTF-16 code units). Do
not send a path, prompt text or verdict. A missing listener changes nothing,
and `close` does not mean approved. An SDK dialog ending cannot identify which
request ended, so a missing `close` can keep Steward's panels and Stats from
opening for that session. Keep at most 128 distinct approval IDs open at once
per session. Beyond that, even closing every known ID cannot prove the queue
is empty. The panels cannot reopen until a fresh session, and Stats marks its
observations incomplete. Neither condition blocks delegation or alters permission
rules.

Report to the session showing the dialog, not a shared stream of unrelated
sessions. Before a plugin binds, it remembers pending approvals for up to 64
sessions, dropping the oldest session first. After binding, each view tracks its
own session independently.

Consult [architecture](architecture.md) for ownership boundaries and
[development](development.md) before changing dependency pins. Neither UI
events nor a role's name confer permission.
