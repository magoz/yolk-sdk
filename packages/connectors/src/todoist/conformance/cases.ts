/**
 * Todoist conformance cases for `@yolk-sdk/conformance/runner`.
 *
 * Each case checks one wire claim the Todoist connector relies on, running the REAL connector
 * actions over the connector ports (`ConnectorHttpClient`, `CredentialResolver`) plus the
 * host-supplied `TodoistConformanceConfig` seed ids. The same cases run on replay fixtures, an
 * emulator, or by hand against a practice Todoist account. None is observed live yet (`observed`
 * absent = unverified); sub-claims no live run has settled are marked "(unverified: ...)" in their
 * `wire`.
 *
 * Write ownership. Every write case works only inside its own case project
 * `yolk-conformance-<runId>-<case>`, created under the `workProjectId` seed: the `runId` seed makes
 * that namespace unique per invocation (fixtures replay with a fixed synthetic run id; the live
 * runner generates a fresh random one each time). The project create, its decoding, and the
 * registration of the created project's id run uninterruptibly together. Then:
 *
 * - A definitive rejection (HTTP 4xx other than 408) proves the case created nothing: it fails
 *   with `TodoistConformanceActionFailed` and deletes NOTHING.
 * - An ambiguous outcome (a transport or decoding failure, no status, HTTP 408, or HTTP 5xx) may
 *   or may not have created the project, and the case never learned an id to delete: it fails with
 *   `TodoistConformanceActionFailed` (`createOutcome: 'unknown'`) naming the exact project to check
 *   by hand. Todoist project names are not unique, so the case never deletes by name.
 * - A success registers the created project by id. The cleanup deletes it by id (a not-found answer
 *   proves it gone) and verifies that `todoist.get_project` then answers not-found. A create that
 *   answers a project without the requested run-scoped name, or with a seeded project's id, is
 *   never adopted for cleanup: the case fails with `TodoistConformanceCleanupRefused` naming it.
 *   Tasks the case creates must answer the case project as their `project_id`, or the case refuses
 *   them the same way. The cleanup verifies only that the project is gone; that its tasks go with
 *   it is the delete case's unverified claim.
 * - Every later write inside the case project (task create, update, close, project delete) is
 *   masked too, so an aborted request cannot land after the cleanup.
 *
 * A failed cleanup is reported as `TodoistConformanceRestoreFailed` naming the project (never
 * swallowed). Neither the runner nor the bridges set a request timeout, so a hanging request delays
 * an interruption until it answers. `findTodoistConformanceLeftovers` lists (read-only) the
 * `yolk-conformance-run-*` projects earlier runs left behind, for a runner to warn about.
 */
import { Cause, Context, Data, Effect, Exit, Option, Predicate, Ref, Result } from 'effect'
import * as Schema from 'effect/Schema'
import {
  ConformanceMismatch,
  defineConformanceCase,
  expectConformance,
  expectEqual,
  type ConformanceCase
} from '@yolk-sdk/conformance/case'
import { sanitizeConformanceMessage } from '@yolk-sdk/conformance/runner'
import { classifyWriteExit, failReporting } from '../../conformance/cleanup-reporter.ts'
import { makeCredentialBinding, type CredentialResolver } from '../../credential.ts'
import type { ConnectorError } from '../../error.ts'
import { ConnectorHttpClient, type ConnectorHttpRequest } from '../../http.ts'
import { makeIntegration } from '../../integration.ts'
import type { ActionResult, ProviderFailure } from '../../result.ts'
import {
  TodoistCloseTaskInput,
  TodoistCreateProjectInput,
  TodoistCreateTaskInput,
  TodoistListTasksInput,
  TodoistPaginationInput,
  TodoistProjectIdInput,
  TodoistTaskIdInput,
  TodoistUpdateTaskInput,
  todoistCloseTaskAction,
  todoistCreateProjectAction,
  todoistCreateTaskAction,
  todoistDeleteProjectAction,
  todoistGetProjectAction,
  todoistGetTaskAction,
  todoistListLabelsAction,
  todoistListProjectsAction,
  todoistListTasksAction,
  todoistUpdateTaskAction,
  type TodoistProject,
  type TodoistTask
} from '../index.ts'
import { todoistApiTokenSlotId, todoistConnectorId } from '../shared.ts'
import { todoistDueDatesFixture } from './due-dates.ts'
import { todoistNotFoundEnvelopeFixture } from './not-found-envelope.ts'
import { todoistProjectDeleteFixture } from './project-delete.ts'
import { todoistProjectParentIdFixture } from './project-parent-id.ts'
import { todoistProjectsPagingFixture } from './projects-paging.ts'
import { todoistTaskLabelsFixture } from './task-labels.ts'
import { todoistTaskLifecycleFixture } from './task-lifecycle.ts'
import { todoistTasksPagingFixture } from './tasks-paging.ts'

/** A Todoist id: letters, digits, `_` and `-` (API v1 ids are opaque strings). */
const SeedId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u))

/**
 * A run id: `run-` then lower-case letters, digits, and inner hyphens, at most 40 characters. The
 * `run-` prefix is required so `findTodoistConformanceLeftovers` covers every valid run id.
 */
const RunId = Schema.String.check(
  Schema.isPattern(/^run-[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(40)
)

/**
 * Host-supplied seed ids in the practice Todoist account. Cases never hard-code account data. A
 * case whose required seed is missing fails with a `precondition:` `ConformanceMismatch` before any
 * request.
 */
export const TodoistConformanceSeeds = Schema.Struct({
  /** A project holding more than two active tasks, for list paging. */
  pagingProjectId: Schema.optionalKey(SeedId),
  /** An active task carrying at least one personal label (not a shared-only label). */
  labeledTaskId: Schema.optionalKey(SeedId),
  /**
   * An existing project the write cases create (and delete) their own `yolk-conformance-*`
   * sub-projects under.
   */
  workProjectId: Schema.optionalKey(SeedId),
  /**
   * Invocation-unique segment of every write case's project name: `run-` then lower-case letters,
   * digits, and inner hyphens (the prefix keeps every run's projects visible to the leftover
   * lookup). Replay uses the fixed synthetic id of the fixtures; the live runner generates a fresh
   * random one per invocation.
   */
  runId: Schema.optionalKey(RunId)
})

export type TodoistConformanceSeeds = typeof TodoistConformanceSeeds.Type

export type TodoistConformanceSeedKey = keyof TodoistConformanceSeeds

/** Host-supplied seed ids for the Todoist conformance cases. */
export class TodoistConformanceConfig extends Context.Service<
  TodoistConformanceConfig,
  TodoistConformanceSeeds
>()('@yolk-sdk/connectors/todoist/conformance/TodoistConformanceConfig') {}

/**
 * Credential reference the cases bind to the `todoist.api_token` slot. A host `CredentialResolver`
 * (for example `staticCredentialResolverLayer` from `@yolk-sdk/connectors/conformance`) resolves
 * it to a Todoist API token.
 */
export const todoistConformanceCredentialRef = 'todoist.conformance'

/** The integration every Todoist conformance case invokes the connector with. */
export const todoistConformanceIntegration = makeIntegration({
  connectorId: todoistConnectorId,
  credentialBindings: [
    makeCredentialBinding({
      slotId: todoistApiTokenSlotId,
      credentialRef: todoistConformanceCredentialRef
    })
  ]
})

/** Synthetic marker every case-created project name and task content starts with. */
export const todoistConformanceMarker = 'yolk-conformance'

/** Name prefix of every run-scoped case project: `yolk-conformance-run-`. */
export const todoistConformanceRunProjectPrefix = `${todoistConformanceMarker}-run-`

/**
 * A connector action failed where the case needed success. `code` and `status` keep the underlying
 * classification (a `ConnectorError` cause such as `transport_failed`, or a provider failure code).
 *
 * `createOutcome: 'unknown'` marks an ambiguous create (a transport or decoding failure, no status,
 * HTTP 408, or HTTP 5xx): Todoist may have created the item without the case learning its id, so
 * the message names the exact `target` to check by hand.
 */
export class TodoistConformanceActionFailed extends Data.TaggedError(
  'TodoistConformanceActionFailed'
)<{
  readonly actionId: string
  readonly code: string
  readonly status?: number
  readonly createOutcome?: 'unknown'
  readonly target?: string
}> {
  override get message(): string {
    const status = this.status === undefined ? '' : ` (HTTP ${this.status})`

    const advice =
      this.createOutcome === 'unknown'
        ? `; create outcome unknown: delete ${this.target ?? 'the case project'} by hand if it exists`
        : ''

    return `${this.actionId} failed: ${this.code}${status}${advice}`
  }
}

/**
 * A create answered an item outside the run namespace (a project without the requested run-scoped
 * name, or a task outside the case project). The case never deletes outside its own namespace, so
 * nothing was deleted: check `item` by hand.
 */
export class TodoistConformanceCleanupRefused extends Data.TaggedError(
  'TodoistConformanceCleanupRefused'
)<{
  readonly caseId: string
  readonly item: string
}> {
  override get message(): string {
    return `${this.caseId}: cleanup refused; a create answered ${this.item}, outside the run namespace, so nothing was deleted there; check it by hand.`
  }
}

/** `text` ending in a period (a truncated `...` summary already does). */
const sentence = (text: string): string => (text.endsWith('.') ? text : `${text}.`)

/**
 * Deleting a write case's own project failed. `caseOutcome` says whether the claim itself held
 * before the restore; `claimFailure` is a sanitized summary of why it failed. The project may or
 * may not still exist: check it, and delete it by hand only if it does.
 */
export class TodoistConformanceRestoreFailed extends Data.TaggedError(
  'TodoistConformanceRestoreFailed'
)<{
  readonly caseId: string
  readonly project: string
  readonly reason: string
  readonly caseOutcome: 'claim held' | 'claim failed'
  readonly claimFailure?: string
}> {
  override get message(): string {
    const claim =
      this.caseOutcome === 'claim held'
        ? 'Claim held first.'
        : this.claimFailure === undefined
          ? 'Claim failed first.'
          : `Claim failed first: ${this.claimFailure}`

    // Conformance reports cap failure messages at 300 characters: the advice comes first.
    return `${this.caseId}: restore failed; delete ${this.project} by hand if it still exists. Restore error: ${sentence(this.reason)} ${claim}`
  }
}

export type TodoistConformanceError =
  | ConformanceMismatch
  | ConnectorError
  | TodoistConformanceActionFailed
  | TodoistConformanceCleanupRefused
  | TodoistConformanceRestoreFailed

/** What every Todoist conformance case requires from the host. */
export type TodoistConformanceRequirements =
  | ConnectorHttpClient
  | CredentialResolver
  | TodoistConformanceConfig

export type TodoistConformanceCase = ConformanceCase<
  TodoistConformanceError,
  TodoistConformanceRequirements
>

const integration = todoistConformanceIntegration

const requireSeed = <K extends TodoistConformanceSeedKey>(key: K) =>
  Effect.gen(function* () {
    const seeds = yield* TodoistConformanceConfig
    const value = seeds[key]

    if (value === undefined) {
      return yield* new ConformanceMismatch({
        message: `precondition: TodoistConformanceConfig.${key} is not configured`
      })
    }

    return value
  })

const successValue =
  (actionId: string) =>
  <A>(result: ActionResult<A>): Effect.Effect<A, TodoistConformanceActionFailed> => {
    if (Predicate.isTagged(result, 'Success')) {
      return Effect.succeed(result.value)
    }

    const { code, status } = result.error

    return Effect.fail(
      status === undefined
        ? new TodoistConformanceActionFailed({ actionId, code })
        : new TodoistConformanceActionFailed({ actionId, code, status })
    )
  }

/** The provider failure of a result, or `undefined` for a success. */
const failureOf = <A>(result: ActionResult<A>): ProviderFailure | undefined =>
  Predicate.isTagged(result, 'Failure') ? result.error : undefined

/** `code status` of a result for mismatch details (`success` for a success). */
const outcomeOf = <A>(result: ActionResult<A>): string => {
  const failure = failureOf(result)

  return failure === undefined ? 'success' : `${failure.code} ${failure.status ?? 'no-status'}`
}

const isNotFound = <A>(result: ActionResult<A>): boolean =>
  failureOf(result)?.code === 'todoist_not_found'

/** Longest failure summary embedded in a `TodoistConformanceRestoreFailed` message. */
const failureSummaryLength = 60

const truncated = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length - 3).trimEnd()}...` : text

/** Short, sanitized summary of a failure (credential patterns redacted). */
const failureSummary = (cause: Cause.Cause<unknown>): string => {
  if (Cause.hasInterruptsOnly(cause)) {
    return 'interrupted'
  }

  const error = Cause.findErrorOption(cause)
  const value = Option.isSome(error) ? error.value : Cause.squash(cause)

  if (value instanceof TodoistConformanceActionFailed) {
    const status = value.status === undefined ? '' : ` ${value.status}`

    return `${truncated(sanitizeConformanceMessage(`${value.actionId} ${value.code}`), failureSummaryLength - status.length)}${status}`
  }

  const tag = Predicate.hasProperty(value, '_tag') ? String(value._tag) : 'defect'
  const message = Predicate.hasProperty(value, 'message') ? String(value.message) : ''

  const raw =
    message.length === 0
      ? tag
      : value instanceof ConformanceMismatch
        ? message
        : `${tag}: ${message}`

  return truncated(sanitizeConformanceMessage(raw), failureSummaryLength)
}

/** The project a task belongs to (Todoist answers `project_id`; `projectId` for older shapes). */
const projectOf = (task: TodoistTask): string | undefined => task.project_id ?? task.projectId

// Connector action shorthands.

const getProject = (projectId: string) =>
  todoistGetProjectAction.executeTyped({
    integration,
    input: TodoistProjectIdInput.make({ projectId })
  })

const deleteProject = (projectId: string) =>
  todoistDeleteProjectAction.executeTyped({
    integration,
    input: TodoistProjectIdInput.make({ projectId })
  })

const getTask = (taskId: string) =>
  todoistGetTaskAction.executeTyped({ integration, input: TodoistTaskIdInput.make({ taskId }) })

const updateTask = (fields: {
  readonly taskId: string
  readonly content?: string
  readonly dueDatetime?: string
}) =>
  todoistUpdateTaskAction
    .executeTyped({ integration, input: TodoistUpdateTaskInput.make(fields) })
    .pipe(Effect.flatMap(successValue(todoistUpdateTaskAction.id)), Effect.uninterruptible)

// Write-case projects: an invocation-unique namespace, the created project registered
// uninterruptibly with its create, and cleanup confined to that project, by id.

/** A registered cleanup target: the created project's id and its run-scoped name. */
export type TodoistOwnedProject = { readonly id: string; readonly name: string }

/** Projects the restore must delete; a case drops them once it has itself proven they are gone. */
type PendingProjects = Ref.Ref<ReadonlyArray<TodoistOwnedProject>>

const describeProject = (project: { readonly id: string; readonly name: string }) =>
  `project ${project.name} (id ${project.id})`

/**
 * Delete an owned project that may still exist, by id, then verify `todoist.get_project` answers
 * not-found. A not-found answer to the delete proves the project gone.
 */
const ensureProjectAbsent = (project: TodoistOwnedProject) =>
  Effect.gen(function* () {
    const deleted = yield* deleteProject(project.id)

    if (!Predicate.isTagged(deleted, 'Success') && !isNotFound(deleted)) {
      return yield* successValue(todoistDeleteProjectAction.id)(deleted).pipe(Effect.asVoid)
    }

    const after = yield* getProject(project.id)

    yield* expectConformance(
      isNotFound(after),
      'expected get_project of the case-created project to answer not found after restoring',
      { actual: outcomeOf(after) }
    )
  })

/**
 * Classify a create of `target` (see `classifyWriteExit`): no status, a 408 or 5xx, or a transport
 * or decoding failure is ambiguous (the error names `target` for manual recovery); any other 4xx is
 * definitive.
 */
const classifyCreate = <A>(
  actionId: string,
  target: string,
  exit: Exit.Exit<ActionResult<A>, ConnectorError>
):
  | { readonly kind: 'success'; readonly value: A }
  | { readonly kind: 'rejected'; readonly error: TodoistConformanceActionFailed }
  | { readonly kind: 'ambiguous'; readonly error: TodoistConformanceActionFailed } => {
  const outcome = classifyWriteExit(exit)

  switch (outcome.kind) {
    case 'success':
      return outcome
    case 'rejected':
      return {
        kind: 'rejected',
        error: new TodoistConformanceActionFailed({ actionId, ...outcome.failure })
      }
    case 'ambiguous':
      return {
        kind: 'ambiguous',
        error: new TodoistConformanceActionFailed({
          actionId,
          ...outcome.failure,
          createOutcome: 'unknown',
          target
        })
      }
  }
}

/**
 * Create the case project `name` under `workProjectId`, run `use`, then ALWAYS delete every
 * pending project by id and verify it is gone.
 *
 * The create request, its decoding, and the registration of the created project run
 * uninterruptibly together; `use` runs interruptibly; the restore runs uninterruptibly after `use`
 * succeeds, fails, or is interrupted, and does nothing once `pending` is empty. A definitive create
 * rejection deletes nothing; an ambiguous one is reported as `createOutcome: 'unknown'` naming the
 * project; a create answering another name or a seeded project's id fails with
 * `TodoistConformanceCleanupRefused` and deletes nothing. A failed restore fails the case with
 * `TodoistConformanceRestoreFailed`, which says whether the claim itself held; otherwise the
 * outcome of `use` is returned unchanged.
 */
const withOwnProject = <A, E, R>(
  caseId: string,
  name: string,
  use: (
    project: TodoistOwnedProject,
    created: TodoistProject,
    pending: PendingProjects
  ) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const workProjectId = yield* requireSeed('workProjectId')
    const pending: PendingProjects = yield* Ref.make<ReadonlyArray<TodoistOwnedProject>>([])

    return yield* Effect.uninterruptibleMask(unmask =>
      Effect.gen(function* () {
        const created = classifyCreate(
          todoistCreateProjectAction.id,
          `project ${name} under workProjectId`,
          yield* Effect.exit(
            todoistCreateProjectAction.executeTyped({
              integration,
              input: TodoistCreateProjectInput.make({ name, parentId: workProjectId })
            })
          )
        )

        switch (created.kind) {
          case 'rejected':
            return yield* created.error
          case 'ambiguous':
            return yield* failReporting(unmask, created.error)
          case 'success':
            break
        }

        const project = created.value
        const seeds = yield* TodoistConformanceConfig

        // Adopt only the run-scoped project, and never a seeded project. The parent is a claim of
        // the parent-id case, not an ownership rule: a fresh project under another parent is still
        // ours to delete by id.
        if (
          project.name !== name ||
          project.id === seeds.workProjectId ||
          project.id === seeds.pagingProjectId
        ) {
          return yield* failReporting(
            unmask,
            new TodoistConformanceCleanupRefused({ caseId, item: describeProject(project) })
          )
        }

        const owned: TodoistOwnedProject = { id: project.id, name }

        yield* Ref.set(pending, [owned])

        const outcome = yield* Effect.exit(unmask(use(owned, project, pending)))

        const restored = yield* Effect.exit(
          Ref.get(pending).pipe(
            Effect.flatMap(projects =>
              Effect.forEach(projects, ensureProjectAbsent, { discard: true })
            )
          )
        )

        if (Exit.isFailure(restored)) {
          return yield* failReporting(
            unmask,
            Exit.isSuccess(outcome)
              ? new TodoistConformanceRestoreFailed({
                  caseId,
                  project: describeProject(owned),
                  reason: failureSummary(restored.cause),
                  caseOutcome: 'claim held'
                })
              : new TodoistConformanceRestoreFailed({
                  caseId,
                  project: describeProject(owned),
                  reason: failureSummary(restored.cause),
                  caseOutcome: 'claim failed',
                  claimFailure: failureSummary(outcome.cause)
                }),
            Exit.isFailure(outcome) && Cause.hasInterrupts(outcome.cause)
          )
        }

        return yield* outcome
      })
    )
  })

/**
 * Create a task inside the case project (masked with its decoding). An ambiguous create is reported
 * as `createOutcome: 'unknown'` naming the task; a definitive rejection created nothing; a task
 * answered outside the case project is refused, never adopted.
 */
const createOwnTask = (
  caseId: string,
  project: TodoistOwnedProject,
  fields: { readonly content: string; readonly dueDate?: string }
) =>
  Effect.uninterruptibleMask(unmask =>
    Effect.gen(function* () {
      const created = classifyCreate(
        todoistCreateTaskAction.id,
        `task "${fields.content}" in project ${project.name}`,
        yield* Effect.exit(
          todoistCreateTaskAction.executeTyped({
            integration,
            input: TodoistCreateTaskInput.make({ ...fields, projectId: project.id })
          })
        )
      )

      switch (created.kind) {
        case 'rejected':
          return yield* created.error
        case 'ambiguous':
          return yield* failReporting(unmask, created.error)
        case 'success':
          break
      }

      const task = created.value

      if (projectOf(task) !== project.id) {
        return yield* failReporting(
          unmask,
          new TodoistConformanceCleanupRefused({
            caseId,
            item: `task ${task.id} in project ${projectOf(task) ?? 'none'}`
          })
        )
      }

      return task
    })
  )

/** The case project name `yolk-conformance-<runId>-<suffix>`. */
const caseProjectName = (suffix: string) =>
  Effect.gen(function* () {
    const runId = yield* requireSeed('runId')

    return `${todoistConformanceMarker}-${runId}-${suffix}`
  })

const taskContent = `${todoistConformanceMarker} task: safe to delete`

// Read cases.

/** List page size, and the page cap. */
const listLimit = 2

const pageCap = 10

export const todoistTasksPagingCase: TodoistConformanceCase = defineConformanceCase({
  id: 'todoist.tasks.list-cursor-paging',
  title: 'A filtered task listing larger than the limit pages through next_cursor',
  safety: 'read',
  docs: '`todoist.list_tasks` sends GET /api/v1/tasks with `project_id`, `limit`, and `cursor` query parameters and decodes `{ results, next_cursor }`, requiring `next_cursor` (string or null) on every page; it returns `{ tasks, nextCursor }` and never follows a cursor by itself.',
  wire: '`todoist.list_tasks` with `limit: 2` for a project seeded with more than two active tasks answers at most two tasks and a string `next_cursor`; sending that cursor with the same `project_id` returns further tasks of that project (none repeated, compared by id), and the last page answers `next_cursor: null` present (not absent).',
  fixtures: [todoistTasksPagingFixture.id],
  run: Effect.gen(function* () {
    const projectId = yield* requireSeed('pagingProjectId')

    const listPage = (cursor: string | undefined) =>
      todoistListTasksAction
        .executeTyped({
          integration,
          input: TodoistListTasksInput.make({ projectId, limit: listLimit, cursor })
        })
        .pipe(Effect.flatMap(successValue(todoistListTasksAction.id)))

    const first = yield* listPage(undefined)

    if (first.nextCursor === null) {
      return yield* new ConformanceMismatch({
        message:
          first.tasks.length <= listLimit
            ? 'precondition: pagingProjectId needs more than two active tasks'
            : 'expected a next_cursor for a listing larger than the limit'
      })
    }

    const seen: Array<string> = []
    let page = first

    for (let count = 1; ; count++) {
      const ids = page.tasks.map(task => task.id)

      yield* expectConformance(
        ids.length <= listLimit,
        'expected at most limit tasks on every page',
        { actual: ids.length }
      )
      yield* expectConformance(
        page.tasks.every(task => projectOf(task) === projectId),
        'expected every task on every page to belong to the filtered project'
      )
      yield* expectConformance(
        ids.every(id => !seen.includes(id)),
        'expected a later page to repeat no task from an earlier page'
      )
      seen.push(...ids)

      if (page.nextCursor === null) {
        break
      }

      yield* expectConformance(
        page.nextCursor.length > 0,
        'expected a non-empty next_cursor while more tasks remain'
      )

      if (count >= pageCap) {
        return yield* new ConformanceMismatch({
          message: `precondition: pagingProjectId spans more than ${pageCap} pages; use a smaller project`
        })
      }

      page = yield* listPage(page.nextCursor)
    }

    yield* expectConformance(
      seen.length > listLimit,
      'expected the next_cursor pages to return further tasks'
    )
  })
})

/** A well-formed task id that addresses no task (synthetic, never account data). */
const absentTaskId = '6YolkAbsentTask0'

/** The error body field the connector appends to its failure message first. */
const TodoistErrorBody = Schema.Struct({ error: Schema.NonEmptyString })

const decodeErrorBody = Schema.decodeUnknownEffect(Schema.fromJsonString(TodoistErrorBody))

export const todoistNotFoundEnvelopeCase: TodoistConformanceCase = defineConformanceCase({
  id: 'todoist.errors.not-found-envelope',
  title: 'An unknown task id answers HTTP 404 with a JSON error message',
  safety: 'read',
  docs: 'The connector maps a non-2xx Todoist response by HTTP status (401/403 `todoist_unauthorized`, 404 `todoist_not_found`, 429 `todoist_rate_limited`, otherwise the action code), appends the first non-empty string of the JSON body fields `error`, `message`, `error_description`, `error_tag` to its failure message, and keeps the body as `underlying`.',
  wire: '`todoist.get_task` of a well-formed id that addresses no task answers HTTP 404 (`todoist_not_found`; unverified: that an unknown id answers 404, not 400) with a JSON body whose `error` is a non-empty string (unverified: the API v1 error body `{ error, error_code, error_extra, error_tag, http_code }`), so the connector message is `Todoist get task failed: <error>`.',
  fixtures: [todoistNotFoundEnvelopeFixture.id],
  run: Effect.gen(function* () {
    const failure = failureOf(yield* getTask(absentTaskId))

    if (failure === undefined) {
      return yield* new ConformanceMismatch({
        message: 'expected todoist.get_task of an unknown id to fail'
      })
    }

    yield* expectEqual(
      [failure.code, failure.status ?? null],
      ['todoist_not_found', 404],
      'expected an unknown task id to map to todoist_not_found with HTTP 404'
    )

    const body = Predicate.isString(failure.underlying)
      ? yield* decodeErrorBody(failure.underlying).pipe(
          Effect.result,
          Effect.map(result => (Result.isSuccess(result) ? result.success : undefined))
        )
      : undefined

    if (body === undefined) {
      return yield* new ConformanceMismatch({
        message: 'expected the 404 body to be JSON with a non-empty string error'
      })
    }

    yield* expectEqual(
      failure.message,
      `Todoist get task failed: ${body.error}`,
      'expected the connector message to end with the body error'
    )
  })
})

/** Label listing page size (the Todoist maximum), and the page cap. */
const labelPageSize = 200

/**
 * Project listing page size of the leftover lookup (the Todoist maximum), and the pages it reads
 * before giving up.
 */
const leftoverPageSize = 200

const leftoverPageCap = 20

export const todoistTaskLabelsCase: TodoistConformanceCase = defineConformanceCase({
  id: 'todoist.labels.task-labels-are-names',
  title: 'Task labels are label names, matching the personal label list',
  safety: 'read',
  docs: '`todoist.get_task` decodes `TodoistTask` with `labels` as an array of strings, and `todoist.create_task` / `todoist.update_task` send `labels` as given; `todoist.list_labels` sends GET /api/v1/labels and decodes `{ results: [{ id, name }], next_cursor }`.',
  wire: '`todoist.get_task` of the seeded task answers `labels` as label NAMES (not ids): every entry equals the `name` of a personal label that `todoist.list_labels` returns (paged with `limit: 200` until `next_cursor` is null).',
  fixtures: [todoistTaskLabelsFixture.id],
  run: Effect.gen(function* () {
    const taskId = yield* requireSeed('labeledTaskId')

    const task = yield* getTask(taskId).pipe(Effect.flatMap(successValue(todoistGetTaskAction.id)))

    const labels = task.labels ?? []

    if (labels.length === 0) {
      return yield* new ConformanceMismatch({
        message: 'precondition: labeledTaskId needs at least one personal label'
      })
    }

    const names: Array<string> = []
    let cursor: string | undefined

    for (let count = 1; ; count++) {
      const page = yield* todoistListLabelsAction
        .executeTyped({
          integration,
          input: TodoistPaginationInput.make({ limit: labelPageSize, cursor })
        })
        .pipe(Effect.flatMap(successValue(todoistListLabelsAction.id)))

      names.push(...page.labels.map(label => label.name))

      if (page.nextCursor === null) {
        break
      }

      if (count >= pageCap) {
        return yield* new ConformanceMismatch({
          message: `precondition: the account has more than ${pageCap * labelPageSize} labels`
        })
      }

      cursor = page.nextCursor
    }

    yield* expectConformance(
      labels.every(label => names.includes(label)),
      'expected every task label to be the name of a listed personal label',
      { actual: labels.filter(label => !names.includes(label)).length }
    )
  })
})

/** Project listing page size of the small pages, and the pages the case reads before giving up. */
const projectSmallPageSize = 1

const projectPageCap = 50

/**
 * Every project id of a `todoist.list_projects` listing in pages of `limit`, reading at most `cap`
 * pages.
 */
const listAllProjects = (limit: number, cap: number) =>
  Effect.gen(function* () {
    const ids: Array<string> = []
    let cursor: string | undefined

    for (let count = 1; ; count++) {
      const page = yield* todoistListProjectsAction
        .executeTyped({ integration, input: TodoistPaginationInput.make({ limit, cursor }) })
        .pipe(Effect.flatMap(successValue(todoistListProjectsAction.id)))

      const pageIds = page.projects.map(project => project.id)

      yield* expectConformance(
        pageIds.length <= limit,
        'expected at most limit projects on every page',
        { actual: pageIds.length }
      )
      yield* expectConformance(
        pageIds.every(id => !ids.includes(id)) && new Set(pageIds).size === pageIds.length,
        'expected a later page to repeat no project from an earlier page'
      )
      ids.push(...pageIds)

      if (page.nextCursor === null) {
        return ids
      }

      yield* expectConformance(
        page.nextCursor.length > 0,
        'expected a non-empty next_cursor while more projects remain'
      )

      if (count >= cap) {
        return yield* new ConformanceMismatch({
          message: `precondition: the account has more than ${cap * limit} active projects`
        })
      }

      cursor = page.nextCursor
    }
  })

export const todoistProjectsPagingCase: TodoistConformanceCase = defineConformanceCase({
  id: 'todoist.projects.list-cursor-paging',
  title: 'The project listing the leftover lookup reads pages through next_cursor',
  safety: 'read',
  docs: '`todoist.list_projects` sends GET /api/v1/projects with `cursor` and `limit` query parameters and decodes `{ results, next_cursor }`, requiring `next_cursor` (string or null) on every page; it returns `{ projects, nextCursor }` and never follows a cursor by itself. `findTodoistConformanceLeftovers` reads it with `limit: 200` and follows `next_cursor` until it is null.',
  wire: "`todoist.list_projects` with `limit: 200` (the leftover lookup's request), followed through `next_cursor`, answers every active project once, including the seeded paging project, and its last page answers `next_cursor: null` present (not absent); the same listing with `limit: 1` answers one project per page, chains through string `next_cursor` values with no project repeated (compared by id), and ends with the same projects (unverified: that both listings include sub-projects, as the leftover lookup needs for the case projects under the seeded work project).",
  fixtures: [todoistProjectsPagingFixture.id],
  run: Effect.gen(function* () {
    const pagingProjectId = yield* requireSeed('pagingProjectId')

    const full = yield* listAllProjects(leftoverPageSize, leftoverPageCap)

    yield* expectConformance(
      full.includes(pagingProjectId),
      'expected the project listing to include the seeded paging project'
    )

    const paged = yield* listAllProjects(projectSmallPageSize, projectPageCap)

    yield* expectEqual(
      [...paged].sort(),
      [...full].sort(),
      'expected the one-per-page listing to answer the same projects as the limit 200 listing'
    )
  })
})

// Write cases.

const lifecycleCaseId = 'todoist.tasks.lifecycle-close'

const updatedTaskContent = `${todoistConformanceMarker} task updated: safe to delete`

export const todoistTaskLifecycleCase: TodoistConformanceCase = defineConformanceCase({
  id: lifecycleCaseId,
  title: 'A task created, read, updated, and closed drops out of the active task list',
  safety: 'write-reversible',
  docs: '`todoist.create_task` sends POST /api/v1/tasks and `todoist.update_task` POST /api/v1/tasks/{id} (JSON, snake_case, undefined fields omitted), both decoding the answer as `TodoistTask`; `todoist.get_task` GETs /tasks/{id}; `todoist.close_task` POSTs /tasks/{id}/close and treats any 2xx as closed without reading the body; `todoist.list_tasks` is documented as listing ACTIVE tasks.',
  wire: 'In the case-owned project: `todoist.create_task` answers the task with the requested `content` and `project_id`; `todoist.get_task` answers the same id and content; `todoist.update_task` with new `content` answers the same id with the new content; `todoist.close_task` answers 2xx; afterwards `todoist.list_tasks` for the project no longer lists the closed task. The case creates its own run-unique project under the seeded work project and deletes it (with the task) again, by id, even when a step fails.',
  fixtures: [todoistTaskLifecycleFixture.id],
  run: Effect.gen(function* () {
    const name = yield* caseProjectName('lifecycle')

    yield* withOwnProject(lifecycleCaseId, name, project =>
      Effect.gen(function* () {
        const task = yield* createOwnTask(lifecycleCaseId, project, { content: taskContent })

        yield* expectEqual(
          task.content,
          taskContent,
          'expected the created task to carry the requested content'
        )

        const fetched = yield* getTask(task.id).pipe(
          Effect.flatMap(successValue(todoistGetTaskAction.id))
        )

        yield* expectEqual(
          [fetched.id, fetched.content],
          [task.id, taskContent],
          'expected get_task to answer the created task'
        )

        const updated = yield* updateTask({ taskId: task.id, content: updatedTaskContent })

        yield* expectEqual(
          [updated.id, updated.content],
          [task.id, updatedTaskContent],
          'expected update_task to answer the same task with the new content'
        )

        yield* todoistCloseTaskAction
          .executeTyped({ integration, input: TodoistCloseTaskInput.make({ taskId: task.id }) })
          .pipe(Effect.flatMap(successValue(todoistCloseTaskAction.id)), Effect.uninterruptible)

        const active = yield* todoistListTasksAction
          .executeTyped({
            integration,
            input: TodoistListTasksInput.make({ projectId: project.id })
          })
          .pipe(Effect.flatMap(successValue(todoistListTasksAction.id)))

        yield* expectConformance(
          active.tasks.every(candidate => candidate.id !== task.id),
          'expected list_tasks to omit the closed task (active tasks only)'
        )
      })
    )
  })
})

const dueCaseId = 'todoist.tasks.due-dates'

/** A fixed synthetic day far in the future. */
const dueDate = '2030-01-15'

/**
 * Noon UTC: the instant stays on 2030-01-15 in time zones from UTC-12 to UTC+11 (not +12 to +14).
 */
const dueDatetime = '2030-01-15T12:00:00Z'

/** A due the answer carries: an object with a `date` string (its other fields are unchecked). */
const AnsweredDue = Schema.Struct({ date: Schema.String })

const answeredDueDate = (due: unknown): string | null =>
  Schema.is(AnsweredDue)(due) ? due.date : null

/** The due fields of an outgoing task request body, as the connector maps them. */
const OutgoingDue = Schema.Struct({
  due_date: Schema.optional(Schema.String),
  due_datetime: Schema.optional(Schema.String)
})

const decodeOutgoingDue = Schema.decodeUnknownOption(Schema.fromJsonString(OutgoingDue))

/** `[due_date, due_datetime]` of an observed request body (`null` when absent or unreadable). */
const outgoingDue = (request: ConnectorHttpRequest | undefined) => {
  const decoded = Predicate.isString(request?.body)
    ? decodeOutgoingDue(request.body)
    : Option.none()

  return Option.isSome(decoded)
    ? [decoded.value.due_date ?? null, decoded.value.due_datetime ?? null]
    : null
}

export const todoistDueDatesCase: TodoistConformanceCase = defineConformanceCase({
  id: dueCaseId,
  title: 'Todoist applies due_date and due_datetime as the connector sends them',
  safety: 'write-reversible',
  docs: '`todoist.create_task` and `todoist.update_task` send `dueDate` / `dueDatetime` as the JSON body fields `due_date` / `due_datetime` and decode any 2xx answer as `TodoistTask`; `TodoistTask.due` is passed to hosts untyped, so the connector reads nothing inside it.',
  wire: 'In the case-owned project: `todoist.create_task` with `dueDate: "2030-01-15"` sends `due_date: "2030-01-15"` (observed at the `ConnectorHttpClient` port), and Todoist answers 2xx with a task whose `due` is an object with a `date` starting `2030-01-15`, so the field was applied, not ignored; `todoist.update_task` with `dueDatetime: "2030-01-15T12:00:00Z"` sends `due_datetime` with that value and answers a task whose `due.date` still starts `2030-01-15` (unverified: that a timed due keeps its day at the start of `due.date` in the account\'s time zone). The due\'s other fields (`is_recurring`, where a timed due keeps its time) are not checked: the connector passes `due` to hosts untyped. The case creates its own run-unique project under the seeded work project and deletes it (with the task) again, by id, even when a step fails.',
  fixtures: [todoistDueDatesFixture.id],
  run: Effect.gen(function* () {
    const name = yield* caseProjectName('due')

    yield* withOwnProject(dueCaseId, name, project =>
      Effect.gen(function* () {
        const http = yield* ConnectorHttpClient
        const sent = yield* Ref.make<ReadonlyArray<ConnectorHttpRequest>>([])

        // The host's own client, observed: the requests and answers are unchanged.
        const observing = ConnectorHttpClient.of({
          request: request =>
            Ref.update(sent, requests => [...requests, request]).pipe(
              Effect.andThen(http.request(request))
            )
        })

        const task = yield* createOwnTask(dueCaseId, project, {
          content: taskContent,
          dueDate
        }).pipe(Effect.provideService(ConnectorHttpClient, observing))

        yield* expectConformance(
          answeredDueDate(task.due)?.startsWith(dueDate) === true,
          'expected the created task to answer a due whose date starts with 2030-01-15',
          { actual: answeredDueDate(task.due) }
        )

        const updated = yield* updateTask({ taskId: task.id, dueDatetime }).pipe(
          Effect.provideService(ConnectorHttpClient, observing)
        )

        yield* expectConformance(
          answeredDueDate(updated.due)?.startsWith(dueDate) === true,
          'expected the updated task to answer a due whose date starts with 2030-01-15',
          { actual: answeredDueDate(updated.due) }
        )

        const [create, update] = yield* Ref.get(sent)

        yield* expectEqual(
          outgoingDue(create),
          [dueDate, null],
          'expected todoist.create_task to send dueDate as due_date'
        )
        yield* expectEqual(
          outgoingDue(update),
          [null, dueDatetime],
          'expected todoist.update_task to send dueDatetime as due_datetime'
        )
      })
    )
  })
})

const parentCaseId = 'todoist.projects.parent-id'

export const todoistProjectParentIdCase: TodoistConformanceCase = defineConformanceCase({
  id: parentCaseId,
  title: 'A project created with parent_id answers and reads back that parent',
  safety: 'write-reversible',
  docs: '`todoist.create_project` sends POST /api/v1/projects with `parent_id` (from `parentId`); `todoist.get_project` GETs /projects/{id}; both decode `TodoistProject`, whose optional `parent_id` is how hosts see the project hierarchy.',
  wire: '`todoist.create_project` with `parentId` set to the seeded work project answers the new project with `parent_id` equal to that id, and `todoist.get_project` of the new project reads the same `parent_id` back. The case creates its own run-unique project and deletes it again, by id, even when a step fails.',
  fixtures: [todoistProjectParentIdFixture.id],
  run: Effect.gen(function* () {
    const workProjectId = yield* requireSeed('workProjectId')
    const name = yield* caseProjectName('parent')

    yield* withOwnProject(parentCaseId, name, (project, created) =>
      Effect.gen(function* () {
        yield* expectEqual(
          created.parent_id ?? null,
          workProjectId,
          'expected create_project to answer parent_id naming the work project'
        )

        const fetched = yield* getProject(project.id).pipe(
          Effect.flatMap(successValue(todoistGetProjectAction.id))
        )

        yield* expectEqual(
          fetched.parent_id ?? null,
          workProjectId,
          'expected get_project to read parent_id back'
        )
      })
    )
  })
})

const deleteCaseId = 'todoist.projects.delete-then-not-found'

export const todoistProjectDeleteCase: TodoistConformanceCase = defineConformanceCase({
  id: deleteCaseId,
  title: 'A deleted project, and a task in it, answer not found',
  safety: 'write-reversible',
  docs: "`todoist.delete_project` sends DELETE /api/v1/projects/{id} and treats any 2xx as deleted without reading the body; `todoist.get_project` and `todoist.get_task` map HTTP 404 to `todoist_not_found`. The write cases' own cleanup deletes the case project by id and relies on this.",
  wire: 'In the case-owned project holding one task: `todoist.delete_project` answers 2xx; afterwards `todoist.get_project` answers HTTP 404 (`todoist_not_found`; unverified: that a deleted project answers 404 rather than a body marked `is_deleted`), and `todoist.get_task` of the task that was in it answers `todoist_not_found` too (unverified: that deleting a project deletes its tasks). The case creates its own run-unique project under the seeded work project and deletes it again whenever the claim did not.',
  fixtures: [todoistProjectDeleteFixture.id],
  run: Effect.gen(function* () {
    const name = yield* caseProjectName('delete')

    yield* withOwnProject(deleteCaseId, name, (project, _created, pending) =>
      Effect.gen(function* () {
        const task = yield* createOwnTask(deleteCaseId, project, { content: taskContent })

        yield* deleteProject(project.id).pipe(
          Effect.flatMap(successValue(todoistDeleteProjectAction.id)),
          Effect.uninterruptible
        )

        const after = yield* getProject(project.id)

        yield* expectConformance(
          isNotFound(after) && failureOf(after)?.status === 404,
          'expected get_project after delete_project to answer todoist_not_found (HTTP 404)',
          { actual: outcomeOf(after) }
        )
        yield* Ref.set(pending, [])

        const orphan = yield* getTask(task.id)

        yield* expectConformance(
          isNotFound(orphan),
          `expected get_task of task ${task.id}, which was in the deleted project, to answer todoist_not_found; check it by hand`,
          { actual: outcomeOf(orphan) }
        )
      })
    )
  })
})

/**
 * READ-ONLY and bounded: `name (id)` of every active project whose name starts with
 * `yolk-conformance-run-`, which earlier runs left behind (a killed process, a failed or ambiguous
 * cleanup). It reads at most 20 `todoist.list_projects` pages of 200 projects and then stops, so a
 * larger account may hide some leftovers. Every valid run id starts with `run-`, so every run's
 * projects match `todoistConformanceRunProjectPrefix`, wherever they were created. Live runners
 * call it before any write case and warn per leftover; nothing is ever deleted automatically.
 */
export const findTodoistConformanceLeftovers: Effect.Effect<
  ReadonlyArray<string>,
  TodoistConformanceError,
  TodoistConformanceRequirements
> = Effect.gen(function* () {
  const found: Array<string> = []
  let cursor: string | undefined

  for (let count = 1; count <= leftoverPageCap; count++) {
    const page = yield* todoistListProjectsAction
      .executeTyped({
        integration,
        input: TodoistPaginationInput.make({ limit: leftoverPageSize, cursor })
      })
      .pipe(Effect.flatMap(successValue(todoistListProjectsAction.id)))

    for (const project of page.projects) {
      if (project.name.startsWith(todoistConformanceRunProjectPrefix)) {
        found.push(`${project.name} (${project.id})`)
      }
    }

    if (page.nextCursor === null) {
      break
    }

    cursor = page.nextCursor
  }

  return found
})

/** Every Todoist conformance case, in fixture order. */
export const todoistConformanceCases: ReadonlyArray<TodoistConformanceCase> = [
  todoistTasksPagingCase,
  todoistNotFoundEnvelopeCase,
  todoistTaskLabelsCase,
  todoistProjectsPagingCase,
  todoistTaskLifecycleCase,
  todoistDueDatesCase,
  todoistProjectParentIdCase,
  todoistProjectDeleteCase
]
