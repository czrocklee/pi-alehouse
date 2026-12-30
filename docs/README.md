# Pi Alehouse documentation

The [gallery](gallery.md) shows Alehouse in Pi.

## Use Alehouse

[Install the plugins](user/install.md) you want. You can use either one alone.

**Steward** hands off work:

1. [Try your first round](user/delegate.md#your-first-round): one role, one preset and a small task.
2. [Delegate by difficulty](user/delegate.md): the scale, presets, roles, modes and capacity.
3. [Follow your Agents](user/follow-agents.md): transcripts, results, Stop, messages and this session's routing.

**Lantern** needs no setup. [Monitor the session](user/monitor-session.md): time, context, cost and the footer.

For both, [work with panels](user/panels.md) covers keys, resizing, text selection and colors. [Know the limits](user/limits.md) before you rely on a preview.

## Look something up

- [Slash commands](reference/commands.md)
- [`alehouse.yaml`](reference/settings/README.md), its [delegation settings](reference/settings/delegation.md) and the [footer recipe](reference/footer.md)
- [The `agent_*` tools](reference/parent-tools.md) and [worked calls](reference/parent-tool-examples.md)
- [Events, record names and shared symbols](reference/protocols.md)

## Understand or change it

Start with [who owns what](system/README.md).

| I want to…                              | Read                                                                                                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Know what can touch files or settings   | [Security](system/security.md)                                                                                                                                        |
| Find the code                           | [System overview](system/overview.md)                                                                                                                                 |
| Check one package's contract            | [Hearth](system/hearth.md) · [Steward](system/steward.md) · [Lantern](system/lantern.md) · [Joinery](system/joinery.md)                                               |
| Build on Hearth or Joinery              | [Hearth guide](../packages/hearth/README.md) · [Joinery guide](../packages/joinery/README.md) · [Steward from host code](system/steward.md#explicit-host-integration) |
| Build, test or pack                     | [Development](development/README.md) · [Which check proves what](development/validation.md)                                                                           |
| Change a panel or pick a word           | [Panel style](development/panel-style.md) · [Glossary](development/glossary.md)                                                                                       |
| Add, move or delete a page              | [Writing documentation](development/documentation.md)                                                                                                                 |
| Know why the parent never names a model | [Decision 0001](decision/0001-rate-difficulty-not-models.md)                                                                                                          |
| Know why panels stay passive            | [Decision 0002](decision/0002-keep-views-passive.md)                                                                                                                  |
