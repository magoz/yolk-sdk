import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { makeHookIndex, makeSqliteRunStore } from '../src/cloudflare/sqlite-store.ts'
import {
  runVercelAgentWorkflow,
  type VercelAgentWorkflowLoopConfig,
  type VercelAgentWorkflowModelStepResult,
  type VercelAgentWorkflowToolBatchStepResult
} from '../src/workflow.ts'
import { makeSqliteSql } from './cloudflare-fakes.ts'

// The platform saves step inputs, step results and the run result as they are, and a run can
// outlive the deployment that started it: a renamed field strands the runs in flight (ADR 0028).
// Every string here is what the loop saves: change one only in a release that says so. Step results
// are parsed from strings, so renaming a field in code cannot rename it here.

const modelResult =
  '{"done":false,"messages":["request","answer"],"createdMessages":["answer"],"toolCalls":["call"],"usage":"usage","step":1,"eventSequence":3}'

const doneModelResult =
  '{"done":true,"messages":["request","answer"],"createdMessages":["answer"],"toolCalls":[],"usage":"usage","step":2,"eventSequence":6}'

const pausedToolsResult =
  '{"messages":[],"createdMessages":["answer"],"awaitingInput":{"hookToken":"hook","requests":["request"],"messages":["answer"],"usage":"usage","steps":1,"eventSequence":4}}'

const toolsResult =
  '{"messages":["result"],"createdMessages":["answer","result"],"usage":"usage","eventSequence":5}'

/** Runs the loop over saved step results and returns every value it hands the platform, as JSON. */
const savedBy = async (input: {
  readonly model: ReadonlyArray<string>
  readonly tools: ReadonlyArray<string>
  readonly awaitInput?: () => Promise<unknown>
  readonly closeStream?: () => Promise<void>
  readonly limits?: Pick<VercelAgentWorkflowLoopConfig, 'maxSteps'>
}) => {
  const saved: Array<string> = []
  const model = [...input.model]
  const tools = [...input.tools]

  const next = (results: Array<string>) => {
    const result = results.shift()

    return result === undefined
      ? Promise.reject(new Error('failed'))
      : Promise.resolve(JSON.parse(result))
  }

  const result = await runVercelAgentWorkflow({
    ...input.limits,
    input: { request: 'request', context: 'context' },
    runModelStep: stepInput => {
      saved.push(JSON.stringify(stepInput))

      return next(model)
    },
    runToolBatchStep: stepInput => {
      saved.push(JSON.stringify(stepInput))

      return next(tools)
    },
    awaitInput: awaitingInput => {
      saved.push(JSON.stringify(awaitingInput))

      return input.awaitInput === undefined ? Promise.resolve('approved') : input.awaitInput()
    },
    closeStream: input.closeStream ?? (() => Promise.resolve()),
    writeError: () => Promise.resolve()
  })

  return { steps: saved, result: JSON.stringify(result) }
}

describe('workflow state saved names', () => {
  // The loop passes some fields on without reading them. Typed here, a renamed field no longer
  // matches its recorded string.
  it('types step results by their recorded names', () => {
    const model: VercelAgentWorkflowModelStepResult = {
      done: false,
      messages: ['request', 'answer'],
      createdMessages: ['answer'],
      toolCalls: ['call'],
      usage: 'usage',
      step: 1,
      eventSequence: 3
    }

    const paused: VercelAgentWorkflowToolBatchStepResult = {
      messages: [],
      createdMessages: ['answer'],
      awaitingInput: {
        hookToken: 'hook',
        requests: ['request'],
        messages: ['answer'],
        usage: 'usage',
        steps: 1,
        eventSequence: 4
      }
    }

    expect(JSON.stringify(model)).toBe(modelResult)
    expect(JSON.stringify(paused)).toBe(pausedToolsResult)
  })

  it('reads saved step results and passes on the recorded state', async () => {
    const { steps, result } = await savedBy({
      model: [modelResult, doneModelResult],
      tools: [pausedToolsResult, toolsResult]
    })

    expect(steps).toEqual([
      '{"context":"context","state":{"request":"request","createdMessages":[],"step":1,"eventSequence":0}}',
      '{"context":"context","request":"request","calls":["call"],"createdMessages":["answer"],"hitlResponses":[],"usage":"usage","step":1,"eventSequence":3}',
      '{"hookToken":"hook","requests":["request"],"messages":["answer"],"usage":"usage","steps":1,"eventSequence":4}',
      '{"context":"context","request":"request","calls":["call"],"createdMessages":["answer"],"hitlResponses":["approved"],"usage":"usage","step":1,"eventSequence":4,"awaitingRequests":["request"]}',
      '{"context":"context","state":{"request":"request","messages":["request","answer","result"],"createdMessages":["answer","result"],"usage":"usage","step":2,"eventSequence":5}}'
    ])
    expect(result).toBe(
      '{"steps":2,"state":{"request":"request","messages":["request","answer"],"createdMessages":["answer"],"usage":"usage","step":2,"eventSequence":6},"_tag":"Completed"}'
    )
  })

  it.each([
    [
      'a model step',
      { model: [], tools: [] },
      '{"step":1,"error":{},"state":{"request":"request","createdMessages":[],"step":1,"eventSequence":0},"_tag":"ModelStepFailed"}'
    ],
    [
      'a tool batch step',
      { model: [modelResult], tools: [] },
      '{"step":1,"error":{},"state":{"request":"request","messages":["request","answer"],"createdMessages":["answer"],"usage":"usage","step":1,"eventSequence":3},"_tag":"ToolBatchStepFailed"}'
    ],
    [
      'waiting for input',
      {
        model: [modelResult],
        tools: [pausedToolsResult],
        awaitInput: () => Promise.reject(new Error('failed'))
      },
      '{"step":1,"error":{},"awaitingInput":{"hookToken":"hook","requests":["request"],"messages":["answer"],"usage":"usage","steps":1,"eventSequence":4},"state":{"request":"request","messages":["request","answer"],"createdMessages":["answer"],"usage":"usage","step":1,"eventSequence":4},"_tag":"AwaitInputFailed"}'
    ],
    [
      'closing the stream',
      {
        model: [doneModelResult],
        tools: [],
        closeStream: () => Promise.reject(new Error('failed'))
      },
      '{"steps":2,"error":{},"state":{"request":"request","messages":["request","answer"],"createdMessages":["answer"],"usage":"usage","step":2,"eventSequence":6},"_tag":"CloseStreamFailed"}'
    ],
    [
      'the limit',
      { model: [modelResult], tools: [toolsResult], limits: { maxSteps: 1 } },
      '{"maxSteps":1,"error":{},"state":{"request":"request","messages":["request","answer","result"],"createdMessages":["answer","result"],"usage":"usage","step":2,"eventSequence":5},"_tag":"MaxStepsExceeded"}'
    ]
  ])('returns the recorded result when %s ends the run', async (_, input, recorded) => {
    const { result } = await savedBy(input)

    expect(result).toBe(recorded)
  })
})

// What canary.196 saved: never edit one. The loop reads no old format, so a run that goes on after
// the upgrade has to fail and say why, never count from a `step` that is not there.
const oldModelResult =
  '{"done":false,"messages":["request","answer"],"createdMessages":["answer"],"toolCalls":["call"],"usage":"usage","turn":1,"eventSequence":3}'

const oldDoneModelResult =
  '{"done":true,"messages":["request","answer"],"createdMessages":["answer"],"toolCalls":[],"usage":"usage","turn":2,"eventSequence":6}'

const oldPausedToolsResult =
  '{"messages":[],"createdMessages":["answer"],"awaitingInput":{"hookToken":"hook","requests":["request"],"messages":["answer"],"usage":"usage","turns":1,"eventSequence":4}}'

/** `result` with one field replaced; `undefined` leaves it out, as JSON does. */
const withField = (result: string, field: string, value: unknown) =>
  JSON.stringify({ ...JSON.parse(result), [field]: value })

describe('saved step results of another shape', () => {
  /** Runs the loop over saved results with retries on, and counts what it did with them. */
  const run = async (model: string, tools?: string) => {
    const written: Array<unknown> = []
    const calls = { model: 0, tools: 0, awaitInput: 0, close: 0 }

    const result = await runVercelAgentWorkflow({
      input: { request: 'request', context: 'context' },
      modelStepRetry: { maxAttempts: 3 },
      toolBatchStepRetry: { maxAttempts: 3 },
      runModelStep: () => {
        calls.model += 1

        return Promise.resolve(JSON.parse(model))
      },
      runToolBatchStep: () => {
        calls.tools += 1

        return tools === undefined
          ? Promise.reject(new Error('unexpected tool batch'))
          : Promise.resolve(JSON.parse(tools))
      },
      awaitInput: () => {
        calls.awaitInput += 1

        return Promise.reject(new Error('unexpected wait'))
      },
      closeStream: () => {
        calls.close += 1

        return Promise.resolve()
      },
      writeError: error => {
        written.push(error)

        return Promise.resolve()
      }
    })

    return { result, written, calls }
  }

  const refusal = (what: string, field: string) =>
    `Vercel agent workflow cannot go on: a saved ${what} result has no valid \`${field}\`. An older version may have saved it. Start the run again.`

  it.each([
    ['canary.196 saved', oldModelResult, 'step'],
    ['canary.196 saved when it was done', oldDoneModelResult, 'step'],
    ['that is null', 'null', 'value'],
    ['with a `step` that is no number', withField(modelResult, 'step', '1'), 'step'],
    ['with a `step` that is null', withField(modelResult, 'step', null), 'step'],
    ['with a `step` that is no count', withField(modelResult, 'step', -1), 'step'],
    [
      'with an `eventSequence` of text',
      withField(modelResult, 'eventSequence', '3'),
      'eventSequence'
    ],
    ['without `done`', withField(modelResult, 'done', undefined), 'done'],
    ['without `toolCalls`', withField(modelResult, 'toolCalls', undefined), 'toolCalls'],
    ['without `messages`', withField(modelResult, 'messages', undefined), 'messages'],
    [
      'without `createdMessages`',
      withField(modelResult, 'createdMessages', undefined),
      'createdMessages'
    ]
  ])('fails the run on a model step result %s', async (_, saved, field) => {
    const { result, written, calls } = await run(saved)
    const error = new Error(refusal('model step', field))

    expect(result).toEqual({
      _tag: 'ModelStepFailed',
      step: 1,
      error,
      state: { request: 'request', createdMessages: [], step: 1, eventSequence: 0 }
    })
    expect(written).toEqual([error])
    // Not retried: running the model again would not change what is saved.
    expect(calls).toEqual({ model: 1, tools: 0, awaitInput: 0, close: 0 })
  })

  it.each([
    ['canary.196 saved for a pause', oldPausedToolsResult, 'awaitingInput.steps'],
    [
      'with an `awaitingInput` of null',
      withField(toolsResult, 'awaitingInput', null),
      'awaitingInput'
    ],
    ['without `messages`', withField(toolsResult, 'messages', undefined), 'messages'],
    [
      'without `createdMessages`',
      withField(toolsResult, 'createdMessages', undefined),
      'createdMessages'
    ],
    [
      'with an `eventSequence` of text',
      withField(toolsResult, 'eventSequence', '5'),
      'eventSequence'
    ]
  ])('fails the run on a tool batch result %s', async (_, saved, field) => {
    const { result, written, calls } = await run(modelResult, saved)
    const error = new Error(refusal('tool batch', field))

    expect(result).toEqual({
      _tag: 'ToolBatchStepFailed',
      step: 1,
      error,
      state: {
        request: 'request',
        messages: ['request', 'answer'],
        createdMessages: ['answer'],
        usage: 'usage',
        step: 1,
        eventSequence: 3
      }
    })
    expect(written).toEqual([error])
    expect(calls).toEqual({ model: 1, tools: 1, awaitInput: 0, close: 0 })
  })
})

// Workflow's own words (its run and step): the names canary.196 stored are the names today.
describe('Cloudflare workflow run saved names', () => {
  it('reads the rows of a run stored by canary.196', () => {
    const database = new DatabaseSync(':memory:')

    database.exec(`
      CREATE TABLE wf_run (id INTEGER PRIMARY KEY CHECK (id = 1), run_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL,
        completed_at INTEGER);
      CREATE TABLE wf_value (key TEXT NOT NULL, part INTEGER NOT NULL, text TEXT NOT NULL,
        PRIMARY KEY (key, part));
      CREATE TABLE wf_journal (key TEXT PRIMARY KEY, ok INTEGER NOT NULL);
      CREATE TABLE wf_sleep (key TEXT PRIMARY KEY, wake_at INTEGER NOT NULL);
      CREATE TABLE wf_hook (token TEXT PRIMARY KEY, key TEXT NOT NULL);
      CREATE TABLE wf_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO wf_run VALUES (1, 'run-1', 'agent#main', 'completed', 1, 2);
      INSERT INTO wf_value VALUES ('run:args', 0, '[1]'), ('run:outcome', 0, '[2]');
      INSERT INTO wf_value VALUES ('journal:step:model#0', 0, '[3]');
      INSERT INTO wf_journal VALUES ('step:model#0', 1);
      INSERT INTO wf_sleep VALUES ('sleep#0', 5);
      INSERT INTO wf_hook VALUES ('hook-1', 'hook#0');
      INSERT INTO wf_meta VALUES ('stream_closed', '1');
    `)

    const store = makeSqliteRunStore(makeSqliteSql(database))

    expect(store.readRun()).toEqual({
      runId: 'run-1',
      workflowId: 'agent#main',
      args: '[1]',
      status: 'completed',
      outcome: '[2]',
      createdAt: 1,
      completedAt: 2
    })
    expect(store.readJournal('step:model#0')).toEqual({ ok: true, value: '[3]' })
    expect(store.readSleep('sleep#0')).toBe(5)
    expect(store.readPendingHook('hook-1')).toBe('hook#0')
    expect(store.isStreamClosed()).toBe(true)
  })
  it('reads the row of a hook index stored by canary.196', () => {
    const database = new DatabaseSync(':memory:')

    database.exec(`
      CREATE TABLE wf_hook_run (id INTEGER PRIMARY KEY CHECK (id = 1), run_id TEXT NOT NULL);
      INSERT INTO wf_hook_run VALUES (1, 'run-1');
    `)

    expect(makeHookIndex(makeSqliteSql(database)).read()).toBe('run-1')
  })
})
