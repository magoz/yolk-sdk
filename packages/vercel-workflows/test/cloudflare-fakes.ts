import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { Predicate } from 'effect'
import {
  env,
  type DurableObjectSql,
  type DurableObjectState,
  type SqlRow,
  type SqlValue
} from 'cloudflare:workers'
import { WorkflowRun } from '../src/cloudflare/durable-object.ts'
import {
  workflowRunsBinding,
  type WorkflowRunNamespace,
  type WorkflowRunStub
} from '../src/cloudflare/namespace.ts'

// A Durable Object namespace of `WorkflowRun` instances in memory, each over its own SQLite
// database (`node:sqlite`, as Durable Object SQLite: blobs read back as `ArrayBuffer`). `evict`
// drops an instance but keeps its storage, as Cloudflare does when it evicts an object.

const toBinding = (value: unknown): SQLInputValue => {
  if (value instanceof ArrayBuffer) return new Uint8Array(value)

  if (
    value === null ||
    Predicate.isNumber(value) ||
    Predicate.isBigInt(value) ||
    Predicate.isString(value) ||
    Predicate.isUint8Array(value)
  ) {
    return value
  }

  throw new TypeError(`Durable Object SQL cannot bind ${String(value)}`)
}

const fromColumn = (value: SQLOutputValue): SqlValue => {
  if (value instanceof Uint8Array) {
    return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)
  }

  return Predicate.isBigInt(value) ? Number(value) : value
}

export const makeSqliteSql = (database: DatabaseSync): DurableObjectSql => ({
  exec: (query, ...bindings) => {
    const statement = database.prepare(query)
    const values = bindings.map(toBinding)

    const rows = statement.all(...values).map(row => {
      const converted: SqlRow = {}

      for (const [column, value] of Object.entries(row)) converted[column] = fromColumn(value)

      return converted
    })

    return { toArray: () => rows }
  }
})

/** A point a faked RPC waits at: `reached` once something waits, until the test calls `open`. */
export const makeGate = () => {
  let open: () => void = () => undefined

  const opened = new Promise<void>(resolve => {
    open = resolve
  })

  const gate = {
    reached: false,
    open: () => open(),
    wait: async () => {
      gate.reached = true
      await opened
    }
  }

  return gate
}

type Instance = {
  readonly database: DatabaseSync
  object: WorkflowRun | undefined
  alarm: number | null
  /** `setAlarm` rejects (a storage failure) while set. */
  alarmFails: boolean
}

export const makeFakeWorkflowRuns = () => {
  const instances = new Map<string, Instance>()
  const background: Array<Promise<unknown>> = []

  const instanceNamed = (name: string): Instance => {
    const existing = instances.get(name)

    if (existing !== undefined) return existing

    const created: Instance = {
      database: new DatabaseSync(':memory:'),
      object: undefined,
      alarm: null,
      alarmFails: false
    }

    instances.set(name, created)

    return created
  }

  const objectOf = (name: string): WorkflowRun => {
    const instance = instanceNamed(name)

    if (instance.object !== undefined) return instance.object

    const state: DurableObjectState = {
      id: { toString: () => name, name },
      storage: {
        sql: makeSqliteSql(instance.database),
        setAlarm: async time => {
          if (instance.alarmFails) throw new Error('setAlarm failed')

          instance.alarm = time
        },
        getAlarm: async () => instance.alarm
      },
      waitUntil: promise => {
        background.push(promise)
      }
    }

    instance.object = new WorkflowRun(state, {})

    return instance.object
  }

  const namespace: WorkflowRunNamespace = {
    getByName: (name): WorkflowRunStub => ({
      start: input => objectOf(name).start(input),
      startNew: input => objectOf(name).startNew(input),
      prepare: workflowId => objectOf(name).prepare(workflowId),
      status: () => objectOf(name).status(),
      settled: () => objectOf(name).settled(),
      cancel: () => objectOf(name).cancel(),
      resumeHook: (token, payload) => objectOf(name).resumeHook(token, payload),
      tailIndex: () => objectOf(name).tailIndex(),
      readable: startIndex => objectOf(name).readable(startIndex),
      hookHeld: token => objectOf(name).hookHeld(token),
      hookClaim: (token, runId) => objectOf(name).hookClaim(token, runId),
      hookRun: () => objectOf(name).hookRun()
    })
  }

  return {
    namespace,
    install: () => {
      Reflect.set(env, workflowRunsBinding, namespace)
    },
    /**
     * Installs the namespace with `wrap` around every stub the runtime gets, so a test can hold an
     * RPC at an await point (`makeGate`) or fail it. `namespace` itself stays unwrapped.
     */
    installWith: (wrap: (name: string, stub: WorkflowRunStub) => WorkflowRunStub) => {
      const wrapped: WorkflowRunNamespace = {
        getByName: name => wrap(name, namespace.getByName(name))
      }

      Reflect.set(env, workflowRunsBinding, wrapped)
    },
    /** Drops the live object; the next call builds a new one over the same storage. */
    evict: (name: string) => {
      const instance = instances.get(name)

      if (instance !== undefined) instance.object = undefined
    },
    /**
     * Fires the instance's alarm, as Cloudflare does once it is due (or after an eviction). A
     * firing alarm is no longer set: "If `getAlarm` is called while an `alarm` is already
     * running, it returns `null` unless `setAlarm` has also been called since the alarm handler
     * started running" (https://developers.cloudflare.com/durable-objects/api/alarms/,
     * `getAlarm`), and the handler may set the next one. The promise rejects when the handler
     * throws, which Cloudflare retries.
     */
    fireAlarm: (name: string) => {
      instanceNamed(name).alarm = null

      return objectOf(name).alarm()
    },
    alarmOf: (name: string) => instances.get(name)?.alarm ?? null,
    /** Makes the instance's `setAlarm` reject (a storage failure), or succeed again. */
    failAlarms: (name: string, fails: boolean) => {
      instanceNamed(name).alarmFails = fails
    },
    /** The tables an instance's storage holds (none until something wrote to it). */
    tablesOf: (name: string) =>
      instances
        .get(name)
        ?.database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map(row => String(row.name)) ?? [],
    settleBackground: () => Promise.all(background.splice(0))
  }
}
