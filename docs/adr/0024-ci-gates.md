# Parallel verification and required checks

Status: accepted. Amends [ADR 0020](./0020-ci-verify.md).

## Public CI

The public repository uses GitHub-hosted runners only. Every draft into `main` gets source checks,
types and the unit tests Vitest relates to the diff against the first parent of the merge commit.
These are early feedback: indirect inputs and dynamic imports can escape that selection.

Require a pull request up to date with `main`, with three successful Actions checks:

- `check`: all four parts of `pnpm check` in parallel (types, packages, tools and source).
- `test`: three unit shards, the local PostgreSQL suites and Workflow directive integration tests.
- `e2e`: the Next example on its own disposable database with dummy configuration.

Ready PRs and pushes to `main` run every part. The two aggregates run even on failure and require
success from their whole matrix. Drafts name skipped jobs separately: a skip cannot stand in for a
required check. The release workflow keeps its own validation and shares no dependency cache.

`scripts/ci-reporter.ts` saves test names, durations and the last ten outcomes, slowest first, as
history.json in each unit and DB job's artifact. Each shard starts from the same shard's first
attempt on the most recent completed earlier `main` push. PR reports never inform the next run.
History starts empty on a missing artifact, a move between shards or a renamed test. Vitest retries
once for diagnosis. A recovered failure blocks unless the same test already flaked twice in that
window. This quarantine expires as those observations age out. A persistent failure always fails; no
test is removed from the suite. Local and release runs keep their original retry settings.

## Private verification

Use the private runner only for an explicitly requested, reviewed, trusted local commit. Check that
the checkout is clean and inspect the commit and dependencies before submitting. Never submit fork
code or a PR merge snapshot. Pass no credentials. From the repository root:

```sh
ci run --box --ref "$(git rev-parse HEAD)" --command 'bash scripts/ci.sh box'
```

`pnpm ci:box` inside the slot uses the same script. It installs once from the clone's shared store,
runs the four check groups alongside unit tests, then runs the DB and Workflow suites. The slot
provides Docker, prewarmed tools and a private cache for Node and Vitest. No public workflow submits
a job. This is supplementary feedback; browser tests and merge enforcement stay on GitHub.
