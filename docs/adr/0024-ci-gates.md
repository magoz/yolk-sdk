# Parallel verification and required checks

Status: accepted. Amends [ADR 0020](./0020-ci-verify.md).

## Public CI

The public repository uses GitHub-hosted runners only. Every draft into `main` gets source checks,
types and four shards of the unit tests Vitest relates to the diff against the first parent of the
merge commit. These are early feedback: indirect inputs and dynamic imports can escape that
selection.

Require a pull request up to date with `main`, with three successful Actions checks:

- `check`: types, packages, lint fixtures, tooling tests, formal models and source checks in
  parallel, plus the API comparison and
  [package cost report](../../patterns/PACKAGE_DISTRIBUTION.md).
- `test`: four unit shards, the local PostgreSQL suites and Workflow directive integration tests.
- `e2e`: the Next example on its own disposable database with dummy configuration.

Only the standalone lint fixture job filters the frozen install to the root `yolk` project. Its
plugins, vendor tests and Vitest runner use root dependencies. All other jobs install the workspace.

The tooling tests run in two Vitest shards. Typed lint runs alongside the findings, documentation
and formatting checks. The browser job starts the checkout's database while installing the Chromium
headless shell. It tries a launch before installing system packages: the runner's default fonts are
sufficient for the current tests. `pnpm test:e2e` reuses that database and runs the full suite.

Ready PRs and pushes to `main` run every part. The two aggregates run even on failure and require
success from their whole matrix. Retargeting a PR to `main` triggers verification. Other edits use a
separate concurrency group and skip all jobs. Skipped jobs on drafts and ignored edits have distinct
names so a skip cannot stand in for a required check. The release workflow keeps its own validation
and shares no dependency cache.

`scripts/ci-reporter.ts` saves test names, durations and the last ten outcomes, slowest first, as
history.json in each unit and DB job's artifact. Each shard reads all shards' first attempts on the
most recent completed earlier `main` push. PR reports never inform the next run. Only the suite jobs
get `actions: read` to restore history. History follows a test between shards. A failed lookup or
download, a missing artifact or a renamed test leaves affected tests with empty history. Duplicate
names within a project and file also start strict; keep parameterized case names unique. The job
summary compares flakes with previous observations and shows quarantine entries and exits if this
run were recorded on main. Vitest retries once for diagnosis. A recovered failure blocks unless the
same test already flaked twice in that window. Each new flake on main can extend quarantine, which
ends once fewer than two remain. A persistent failure always fails; no test is removed from the
suite. Local and release runs keep their original retry settings.

Every runner partitions the same files using `scripts/unit-durations.json`. Never use local cache or
independently downloaded timings for assignment: inconsistent plans can omit tests. Refresh the
weights from a complete first attempt of a successful main run and commit the result together:

```sh
gh run download <run-id> --pattern 'vitest-*-a1' --dir <empty-directory>
pnpm ci:weights <directory>
```

Files with at least 500 ms of recorded test work get that weight. Every file gets an additional 400
ms for worker startup and imports. Longest files go first to the lightest shard.

## Local pushes

Outside CI, install copies only `hooks/pre-push` into Git's hooks directory and marks the installing
worktree in its Git directory. Other worktrees stay inactive until they install. Any configured
hooks path (including `/dev/null`) or different pre-push hook takes precedence. Run `pnpm pre-push`
manually there. An older hook also counts as different: inspect it before removing a stale copy and
reinstalling. If Git's filesystem cannot store the hook, installation warns and continues. The hook
skips deletions and checks the current checkout; CI verifies the pushed code. Push and Box checks
finish docs generation before starting type-aware lint and other source scans.

## Private verification

Use the private runner only for an explicitly requested, reviewed, trusted local commit. Check that
the checkout is clean and inspect the commit and dependencies before submitting. Never submit fork
code or a PR merge snapshot. Pass no credentials. From the repository root:

```sh
ci run --box --ref "$(git rev-parse HEAD)" --command 'bash scripts/ci.sh box'
```

`pnpm ci:box` inside the slot uses the same script. It installs once from the clone's shared store,
finishes the lint corpus and docs generation before other checks (both write source files), runs the
remaining checks alongside unit, DB and Workflow suites. The slot provides Docker, prewarmed tools
and a private cache for Node and Vitest. No public workflow submits a job. This is supplementary
feedback; browser tests, package comparisons and merge enforcement stay on GitHub.
