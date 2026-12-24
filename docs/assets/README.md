# README panel images

Each image in `docs/assets/` labels its provenance; none is a model recommendation or comparative benchmark.

- `stats-panel.svg` is a **reviewed real working-session capture** of an earlier Lantern Stats panel, using the author's personal setup and observed activity, not built-in defaults. The `*` and `—` legend belongs to that capture. See [Health and Stats](../interface.md#health-and-stats) for the current marks.

Only the framed panels were exported. No background conversation, terminal footer, raw capture, credential file or personal configuration is included in the repository.

## Updating an image

Keep raw terminal captures, ANSI dumps and personal color palettes outside the repository. Before replacing or adding an SVG illustration:

- Render synthetic inputs when illustrating UI controls, and label synthetic renders explicitly (`Controlled UI render · example models`) rather than presenting them as live sessions.
- Redact any identifying run IDs, session IDs, hostnames or private working-directory paths before export, and strip terminal hyperlinks and surrounding scrollback.
- Inspect both the rendered SVG appearance and the underlying SVG XML text to confirm no private paths, prompts, tokens or tool outputs remain. Never commit raw capture inputs.
