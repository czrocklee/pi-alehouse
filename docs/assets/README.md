# Gallery images

## Regenerate the gallery

After installing the [locked development dependencies](../development.md#commands-repository-root), run these commands at the repository root:

```sh
npm run gallery
npm run gallery:check
```

Open `artifacts/gallery.html` locally. Select a slot to follow its route, then jump to **Transcript**. Switch between the expanded read, the folded read, a draft and the other Agents. In Runs, open the earlier result. Under **Lantern**, use the tabs above Stats and Context to switch views. The generator follows each panel's tab order and reads the selected labels from its title.

Click an image to enlarge it. On narrow screens, Subagents uses the widget's compact layout. Enlarge it to see all five routes and the cost columns. The controls select pre-rendered views; they don't send messages or run tools. No server, browser automation or model is needed to generate the preview. Don't commit the HTML.

The first command updates [the gallery](../gallery.md), `docs/assets/gallery/*.svg` and **only** the block between `<!-- gallery:start -->` and `<!-- gallery:end -->` in the [root README](../../README.md). Review those changes together. The second command compares the tracked outputs in memory, including the README block, without updating anything. It doesn't require the local HTML.

## Publish the interactive gallery

On a push to `main`, the [Pages workflow](../../.github/workflows/pages.yml) checks the tracked gallery for drift. If it matches, the workflow publishes a single `index.html` to the [interactive gallery](https://czrocklee.github.io/pi-alehouse/). Pull requests do not deploy.

Hosted links open the documentation at the published commit. The local preview links to files in your checkout. To inspect the hosted version without deploying, open the file printed by these commands:

```sh
dir=$(mktemp -d)
node scripts/gallery/index.mjs --pages "$(git rev-parse HEAD)" > "$dir/index.html" && echo "$dir/index.html"
```

## Edit the gallery

- To change **who does what**, edit [`scenario.yaml`](../../scripts/gallery/scenario.yaml). It sets the displayed routes, Agents and tasks, `transcript` messages and earlier result. Omit `mode` for Steward's default or choose another mode from [Steward's packaged modes](../../packages/steward/defaults.yaml), such as `manual`. This example doesn't change your Pi settings.
- To change **how the story is told**, edit [`exhibit.yaml`](../../scripts/gallery/exhibit.yaml). For example, `views.detail.heading.title` sets "Follow along." and `emphasis` sets the italic "Step in." The three views with a `heading` also appear in the README. Use inline Markdown for emphasis, code and links in captions. Make links relative to `docs/`. The generator rejects images and raw HTML in captions, including images inside links.

Use `provider/model` for `parentModel` and each slot's `model`. The generator checks the model and effort against Pi's bundled catalog, not your account. The cover highlights the lead Agent's slot. Its diagram uses the model ID unless you supply a short name in `modelLabels`, keyed by the full reference. Choose distinct labels of at most nine columns.

Use `{earlier}` for the first task and the `transcript` field names, such as `{draft}` and `{update}`, for messages in view descriptions. If you change the investigation, also review the opening question, captions and source excerpts. They explain this example, not every possible conversation.

Keep shared controls in placeholders. For example, `Open Delegation with **{delegationKey}**. {guideline}` uses the shortcut registered by Steward and the selected mode's actual work guideline. The generator also reads the Agents shortcut and Delegation hints. For panel-local actions such as folding a read, the captions use the same keys the script sends to the panel. The UI supplies its own labels and communication receipts.

Run `npm run gallery` after editing. Check long headlines and prompts in the preview. The [gallery scripts](../../scripts/gallery/) keep the reviewed source excerpts and Context samples separate from the dialogue and turn styled rows into SVG. Panels use the Base16 Espresso palette on light pages and One Light on dark ones. The viewer may substitute a different serif or monospace face.

## Image sources

The gallery images are **controlled UI renders**, not physical terminal captures. The scripts load the checkout's renderers, the packaged Base16 theme and Pi's local model catalog in a temporary fixture environment. The six preset names and the five model and effort pairs for `gpt-medium` follow a real setup. Only the selected preset's routes are included. This is not a check of model access or a set of product defaults. The Agent identities, tasks, messages, timings and usage are examples. The save review is cancelled. The generator doesn't import personal settings, sessions, credentials or screenshots. None of the figures is a benchmark, a provider bill or a model recommendation.

### Historical capture

- `stats-panel.svg` is a **reviewed real working-session capture** of an earlier Lantern Stats panel, using the author's personal setup and observed activity, not built-in defaults. The `*` and `—` legend belongs to that capture. See [Health and Stats](../interface.md#health-and-stats) for the current marks.

Only the [framed Stats panel](stats-panel.svg) was exported. No background conversation, terminal footer, raw capture, credential file or personal settings file accompanies it. The generator does not replace this image.

## Reviewing images

Keep raw terminal captures, ANSI dumps and personal color palettes outside the repository. Before replacing or adding an SVG illustration:

- Render synthetic inputs when illustrating UI controls, and label synthetic renders explicitly (`Current UI · scripted session`) rather than presenting them as live sessions.
- Redact any identifying run IDs, session IDs, hostnames or private working-directory paths before export, and strip terminal hyperlinks and surrounding scrollback.
- Inspect both the rendered image and its XML source. Keep private paths, credentials, real prompts and tool output out of the images. Agent Detail uses authored messages and reviewed public test code, not a session export. Never commit raw capture inputs.
