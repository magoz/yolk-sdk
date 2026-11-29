# Docs name only what exists, and Oxfmt wraps their prose

Status: accepted.

Yolk's docs (every `AGENTS.md`, README, pattern and ADR) named paths and identifiers nothing
checked, and their prose ran to any width: Oxfmt's Markdown default (`proseWrap: preserve`) keeps
lines as written. o-o's `pnpm docs:check` (`cli/docs-check/` there) fails a doc that names a path,
link or identifier that does not exist, and a prose line past 100 columns that a wrap could fix. o-o
deliberately does not let Oxfmt wrap Markdown: its check fails a wide line and a person wraps it.
Yolk's own `pnpm docs:check` is the docs site's type check, so the port is `pnpm docs:refs`
(`scripts/check-docs.ts`, part of `pnpm check`).

## Decision

- **Markdown prose wraps at 100 by the formatter.** `.oxfmtrc.json` sets `proseWrap: "always"` for
  `**/*.md`, so `pnpm format:fix` wraps prose and `pnpm format:check` holds it. This differs from
  o-o: a check that only fails asks for hand wrapping on every edit, and the formatter already knows
  how to do it the same way each time. The cost is that an edit can reflow the rest of its paragraph
  in the diff. Three kinds of file are left out:
  - `CHANGELOG.md`: history that Changesets writes, never reflowed after the fact.
  - `.changeset/*.md`: their bodies are copied verbatim into the changelogs at release.
  - `SKILL.md`: Oxfmt's `proseWrap` folds the YAML front matter too, and skill loaders read that
    front matter.
- **The width check stays** for what Oxfmt cannot wrap: `SKILL.md` bodies and files it ignores. It
  reports a prose line past 100 that has a break within the width, counting an inline code span or a
  link as one word.
- **References must exist.** Paths in inline code, relative links, and camelCase or PascalCase
  identifiers of six letters or more, in every `AGENTS.md`, `README.md` and `CONTEXT.md`, and every
  Markdown file under `patterns/`, `docs/` and `.agents/skills/`, in any workspace. Fenced blocks
  are examples and are skipped, as are `CHANGELOG.md` files, superseded ADRs and vendored docs. A
  reviewed exception goes in the script's allowance list with its reason, and an exception that
  stops matching fails, so the list only shrinks.

## Where the port differs from o-o

- **Git lists the files**, instead of a walk of the tree with a list of excluded folders: tracked
  files and untracked files that are not ignored. Build output, caches and anything else
  `.gitignore` names are never evidence that a name exists.
- **Ignored paths are accepted.** A doc that names a generated or local file (`.env.local`,
  `packages/extractors/dist/node/extraction-worker.mjs`, `next-env.d.ts`) names something real that
  git deliberately does not hold. A path git would ignore (`git check-ignore --no-index`, from the
  root or beside the doc) resolves.
- **Tail matching is narrower and workspace-aware.** A loose path (`chat/chat-core.ts`, a bare file
  name) may still match as the tail of any real path, as in o-o. A `./` path resolves only beside
  the doc or from the root. A path that starts with a top-level directory (`scripts/<file>`,
  `tools/<file>`) resolves from the root, beside the doc, or in the doc's own workspace or its
  `src/` (a package doc writes `tools/plan.ts` for `packages/agent/src/tools/plan.ts`), never as a
  tail. So a stale `./index.ts` does not pass because some other package has one. An extensionless
  `./react` is a package's subpath export, not a path, and JSON-RPC methods (`tools/call`) are not
  paths.
- **The review findings ledger's references are skipped.** Its rows name the code each finding was
  about, as it was then; `pnpm findings:check` validates the file instead, as o-o's `docs:check`
  skips its Findings rows.
- **An uninstalled direct dependency is skipped, not an error.** o-o fails the run when a
  workspace's direct dependency is missing from its `node_modules`. The port skips it: its type
  declarations then add no identifiers, so a name only they define is reported missing. That fails
  safe (a doc never passes because of a package that is not there), and a partial install still
  checks everything else.
- **`examples/` is covered.** o-o leaves its `examples/` out because they describe an adopting app;
  Yolk's `examples/next` is real code whose docs agents follow.

## Consequences

- The first run found doc drift (stale names and paths), now fixed or allowed with a reason.
- A doc edit that changes a paragraph's line breaks reflows it; reviewers read the rendered diff.
- `.oxfmtrc.json` `excludeFiles`, the script's allowance list and this ADR are where the exceptions
  live.
