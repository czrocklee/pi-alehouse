# Writing documentation

Write for someone with a question, not as a mirror of the code. Not everything needs a page.

## What gets in

A page or section belongs in `docs/` only if all three are true:

1. **Someone needs it before they act** and can't get it faster from `--help`, one file or `grep`.
2. **The code doesn't show it.** Good candidates are commands, saved formats, events other
   extensions use, rules that cross packages, and workflows.
3. **It has one home.** Other pages link to it in a sentence. They don't keep a second list.

Leave out:

- tours of one function, panel or script, and their timers and pixel counts
- a sentence for every bug that was fixed; write a test instead
- prose that retells what a test checks, or what it doesn't
- history, such as "now" or "no longer", outside upgrade notes and decisions

Delete a page that no longer passes. Before you do, find every promise and exception on it
and either move it or be able to say why it's gone.

## Where it goes

| Folder         | Answers                                       | Leave out                               |
| -------------- | --------------------------------------------- | --------------------------------------- |
| `user/`        | How do I do this in Pi?                       | Types, internals and full syntax        |
| `reference/`   | What exactly may I write, call or listen for? | Advice and background                   |
| `system/`      | Who owns this, and what must it refuse to do? | How to use it, and class-by-class tours |
| `development/` | How do I change, test or pack it?             | Contracts retold as checklists          |
| `decision/`    | Why did we choose this, and what did it cost? | Current behavior                        |

The [root README](../../README.md) says why Alehouse exists, what the parent sends and what it
won't do. The [gallery](../gallery.md) tells the story, with one example and the pictures; the
README borrows only its cover. Keep steps and internals out of both: how the packages fit
together is in the [system overview](../system/overview.md).

Package READMEs ship in the tarballs and document each package's API. Steward also ships
[its configuration guide](../reference/settings/delegation.md) and JSON Schema, so that guide
has to work offline and on its own.

Write a decision only when changing course would be expensive and someone is likely to
suggest the other option again. If you write it afterwards, say so.

## Before you finish

- Check names, defaults and commands against the source, and use the [glossary](glossary.md).
- Lead with the action. Put a warning before the step it changes.
- Link every page from the [documentation home](../README.md), and update links and paths in
  code when you move one. Don't leave a stub behind.
- Run `npx prettier --check` on what you changed. Some pages are read by tests: `npm run test:repo`
  and `npm run test:settings` cover most of them.
