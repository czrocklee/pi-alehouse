# Gallery images

## Regenerate the gallery

After installing the [locked development dependencies](../development/README.md), run these commands at the repository root:

```sh
npm run gallery
npm run gallery:check
```

The first command updates [the gallery](../gallery.md) and `docs/assets/gallery/*.svg`. Review those changes together. It also writes an interactive preview to `artifacts/gallery.html`: open it locally to try it, but don't commit it. The second command compares the tracked outputs in memory without updating anything. It doesn't require the local HTML.

## Publish the interactive gallery

On a push to `main`, the [Pages workflow](../../.github/workflows/pages.yml) checks the tracked gallery for drift. If it matches, the workflow publishes a single `index.html` to the [interactive gallery](https://czrocklee.github.io/pi-alehouse/). Pull requests don't deploy.

To inspect the hosted version without deploying, open the file printed by these commands:

```sh
dir=$(mktemp -d)
node scripts/gallery/index.mjs --pages "$(git rev-parse HEAD)" > "$dir/index.html" && echo "$dir/index.html"
```

## Edit the gallery

- To change **who does what**, edit [`scenario.yaml`](../../scripts/gallery/scenario.yaml). It sets the displayed routes, Agents and tasks, `transcript` messages, the made-up source `files` they read and the earlier result.
- To change **how the story is told**, edit [`exhibit.yaml`](../../scripts/gallery/exhibit.yaml). `pages.story` is the opening.

Use `provider/model` for `parentModel` and each slot's `model`. The generator checks the model and effort against Pi's bundled catalog, not your account.

Choose tasks whose difficulty a newcomer can judge without knowing Alehouse. If you change the example, also review the opening, captions and `files`. They explain this example, not every possible conversation.

Keep keys in placeholders such as `{delegationKey}`, so the text can't name a shortcut the UI no longer uses.

Run `npm run gallery` after editing. Check long headlines and prompts in the preview.

## Image sources

The gallery images are **controlled UI renders**, not physical terminal captures. The scripts load the checkout's renderers, the packaged Base16 theme and Pi's local model catalog in a temporary fixture environment. The six preset names and the five model and effort pairs for `gpt-medium` follow a real setup. Only the selected preset's routes are included. This isn't a check of model access or a set of product defaults. The shop, its source files, and the Agent identities, tasks, messages, timings and usage are made up. The save review is cancelled. The generator doesn't import personal settings, sessions, credentials or screenshots. None of the figures is a benchmark, a provider bill or a model recommendation.

## Reviewing images

Keep raw terminal captures, ANSI dumps and personal color palettes outside the repository. Before replacing or adding an SVG illustration:

- Render synthetic inputs when illustrating UI controls, and label synthetic renders explicitly (`Current UI · scripted session`) rather than presenting them as live sessions.
- Redact any identifying run IDs, session IDs, hostnames or private working-directory paths before export, and strip terminal hyperlinks and surrounding scrollback.
- Inspect both the rendered image and its XML source. Keep private paths, credentials, real prompts and tool output out of the images. Never commit raw capture inputs.
