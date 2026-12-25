import { assert, describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentStart,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantTextPart,
  BackgroundToolAccepted,
  HostToolCallPart,
  LLMStreamStart,
  LLMTextDelta,
  ProviderToolCallPart,
  ProviderToolResult,
  QuestionAnswered,
  QuestionPrompt,
  QuestionRequest,
  QuestionRequested,
  QuestionResponse,
  ToolApprovalDenied,
  ToolApprovalGranted,
  ToolApprovalRequest,
  ToolApprovalRequested,
  ToolApprovalResponse,
  ToolCall,
  ToolExecutionAccepted,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  UserMessageEvent,
  makeBackgroundToolAcceptedResult,
  zeroAgentUsage,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import {
  applyAgentEvent,
  initialAgentClientState,
  reduceAgentEvents,
  type AgentClientState
} from '../../src/client'
import { AgentToolRun } from '../../src/client/state.ts'

// Providers that number calls per response reuse `call_0` in every step: each step's call gets its
// own tool run, and replays without event ids of an earlier step's events act on the earlier run.

const weather = (city: string) => ToolCall.make({ id: 'call_0', name: 'weather', params: { city } })

const oslo = weather('Oslo')

const bergen = weather('Bergen')

const lyon = weather('Lyon')

const exporting = ToolCall.make({ id: 'call_0', name: 'export', params: { format: 'csv' } })

const result = (content: string) => ToolResult.make({ toolCallId: 'call_0', content })

const accepted = makeBackgroundToolAcceptedResult({
  toolCallId: exporting.id,
  acceptance: BackgroundToolAccepted.make({ version: 1, executionId: 'owner:export' })
})

const acknowledged = ToolResultMessage.make({
  toolCallId: exporting.id,
  content: accepted.content,
  acceptance: accepted.acceptance
})

let sequence = 0

type Identity = {
  readonly eventId: string
  readonly streamId: string
  readonly executionId?: string
}

type Tagging = 'tagged' | 'plain'

const identity = (tagging: Tagging, executionId: string, streamId = 'run-1'): Identity => {
  const eventId = `${streamId}:${(sequence += 1)}`

  return tagging === 'tagged' ? { eventId, streamId, executionId } : { eventId, streamId }
}

/** A host event (no execution), with its own event id. */
const host = (streamId = 'run-1') => ({ eventId: `${streamId}:host:${(sequence += 1)}`, streamId })

const answer = (content: string, calls: ReadonlyArray<ToolCall> = []) =>
  AssistantAgentMessage.make({
    parts: [
      AssistantTextPart.make({ content }),
      ...calls.map(call => HostToolCallPart.make({ call }))
    ]
  })

/** One model step: its start, text, the call's input stream and its `AssistantMessage`. */
const modelStep = (
  tagging: Tagging,
  executionId: string,
  step: number,
  message: AssistantAgentMessage,
  call?: ToolCall,
  streamId?: string
): ReadonlyArray<AgentEvent> => {
  const id = () => identity(tagging, executionId, streamId)

  return [
    LLMStreamStart.make({ ...id(), step }),
    LLMTextDelta.make({ ...id(), text: 'Thinking' }),
    ...(call === undefined
      ? []
      : [
          ToolInputStart.make({ ...id(), id: call.id, name: call.name }),
          ToolInputDelta.make({ ...id(), id: call.id, delta: JSON.stringify(call.params) }),
          ToolInputEnd.make({ ...id(), call })
        ]),
    AssistantMessageEvent.make({ ...id(), message })
  ]
}

/** The tool batch running a call to completion. */
const batch = (call: ToolCall, value: ToolResult, streamId?: string) => [
  ToolExecutionStarted.make({ ...host(streamId), call }),
  ToolExecutionCompleted.make({ ...host(streamId), call, result: value })
]

/** The tool batch handing a background call to its owner. */
const background = (streamId?: string) => [
  ToolExecutionStarted.make({ ...host(streamId), call: exporting }),
  ToolExecutionAccepted.make({ ...host(streamId), call: exporting, result: accepted })
]

const end = (messages: ReadonlyArray<AgentMessage>, streamId?: string) =>
  AgentEnd.make({ ...host(streamId), messages, steps: 1, usage: zeroAgentUsage })

/** A run as `id params:state`. */
const describeRun = (run: AgentToolRun) => {
  if ('call' in run) return `${run.call.id} ${JSON.stringify(run.call.params)}:${run._tag}`

  if ('request' in run && run.request !== undefined) {
    return `${run.request.call.id} ${JSON.stringify(run.request.call.params)}:${run._tag}`
  }

  return run._tag
}

const runs = (state: AgentClientState) => state.toolRuns.map(describeRun)

const reduce = (events: ReadonlyArray<AgentEvent>, initial = initialAgentClientState) =>
  reduceAgentEvents(events, initial)

const stepOne = answer('Oslo first', [oslo])

const stepTwo = answer('Now Bergen', [bergen])

const startedExport = answer('Starting the export', [exporting])

const working = answer('Working on it')

describe('tool runs of calls that reuse an id across steps', () => {
  it('keeps a completed run beside another call with the same id, even on replay (#461)', () => {
    const first = batch(oslo, result('12C'))

    const state = reduce([
      ...first,
      ToolExecutionStarted.make({ call: bergen }),
      ToolExecutionStarted.make({ call: oslo })
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:Executing'
    ])
    expect(state.toolRuns[0]).toMatchObject({ result: result('12C') })
  })

  it('keeps both results of a keyed early poll and ignores a redelivery (#476)', () => {
    const first = batch(oslo, result('12C'))
    const second = batch(oslo, result('14C'))
    const poll = modelStep('tagged', 'next', 2, stepOne, oslo)

    const state = reduce([
      ...modelStep('tagged', 'first', 1, stepOne, oslo),
      ...first,
      ...poll.slice(0, 1),
      ...first,
      ...second,
      ...poll.slice(1),
      ...first
    ])

    expect(state.toolRuns).toMatchObject([{ result: result('12C') }, { result: result('14C') }])
  })

  it('keeps a finished call when model input with its id arrives late', () => {
    const finished = reduce(batch(oslo, result('12C')))
    const input = ToolInputStart.make({ id: oslo.id, name: oslo.name })

    expect(reduce([ToolInputEnd.make({ call: oslo })], finished).toolRuns).toEqual(
      finished.toolRuns
    )
    expect(runs(reduce([input, ToolInputEnd.make({ call: bergen })], finished))).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:InputReady'
    ])
  })

  it('does not duplicate a preserved result when the late input is superseded', () => {
    const state = reduce([
      LLMStreamStart.make({ ...identity('tagged', 'first'), step: 1 }),
      ...batch(oslo, result('12C')),
      ToolInputEnd.make({ ...identity('tagged', 'first'), call: bergen }),
      LLMStreamStart.make({ ...identity('tagged', 'second'), step: 1 })
    ])

    expect(runs(state)).toEqual(['call_0 {"city":"Oslo"}:Completed'])
  })

  it('keeps a sibling run when an earlier finished call replays its model input (#461)', () => {
    const finished = reduce(batch(oslo, result('12C')))
    const running = reduce([ToolExecutionStarted.make({ call: bergen })], finished)

    const done = reduce(
      [ToolExecutionCompleted.make({ call: bergen, result: result('9C') })],
      running
    )

    const start = ToolInputStart.make({ id: oslo.id, name: oslo.name })
    const end = ToolInputEnd.make({ call: oslo })

    for (const state of [running, done]) {
      expect(reduce([end], state).toolRuns).toEqual(state.toolRuns)
      expect(reduce([start, end], state).toolRuns).toEqual(state.toolRuns)
    }
  })

  it.each(['tagged', 'plain'] as const)(
    "keeps an earlier step's run when a later step reuses its call id (%s)",
    tagging => {
      const firstStep = [
        ...modelStep(tagging, 'model-1:1', 1, stepOne, oslo),
        ...batch(oslo, result('12C'))
      ]

      const secondStep = modelStep(tagging, 'model-2:1', 2, stepTwo, bergen)

      expect(runs(reduce([...firstStep, ...secondStep]))).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:InputReady'
      ])

      const done = answer('Oslo 12C, Bergen 9C')

      const messages = [
        stepOne,
        ToolResultMessage.make({ toolCallId: 'call_0', content: '12C' }),
        stepTwo,
        ToolResultMessage.make({ toolCallId: 'call_0', content: '9C' }),
        done
      ]

      const ended = reduce([
        ...firstStep,
        ...secondStep,
        ...batch(bergen, result('9C')),
        ...modelStep(tagging, 'model-3:1', 3, done),
        end(messages)
      ])

      expect(runs(ended)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:Completed'
      ])

      expect(ended.messages).toEqual(messages)
    }
  )

  it.each(['tagged', 'plain'] as const)(
    "gives a later step's call its own run when an accepted background call has its id (%s)",
    tagging => {
      const before = reduce([
        ...modelStep(tagging, 'model-1:1', 1, startedExport, exporting),
        ...background(),
        ...modelStep(tagging, 'model-2:1', 2, stepTwo, bergen)
      ])

      const [started, completed] = batch(bergen, result('9C'))
      assert(started !== undefined && completed !== undefined)

      const running = reduce([started], before)

      expect(runs(running)).toEqual([
        'call_0 {"format":"csv"}:Accepted',
        'call_0 {"city":"Bergen"}:Executing'
      ])

      expect(running.status).toMatchObject({ _tag: 'Working', activity: { _tag: 'Tools' } })

      expect(runs(reduce([completed], running))).toEqual([
        'call_0 {"format":"csv"}:Accepted',
        'call_0 {"city":"Bergen"}:Completed'
      ])
    }
  )

  it('keeps one run when an untagged step of a step runs again', () => {
    // A redelivered step without `executionId` repeats the call: the step keeps its start.
    const state = reduce([
      ...modelStep('plain', 'model-1:1', 1, stepOne, oslo),
      ...batch(oslo, result('12C')),
      LLMStreamStart.make({ ...host(), step: 2 }),
      ToolInputEnd.make({ ...host(), call: bergen }),
      ...modelStep('plain', 'model-2:2', 2, stepTwo, bergen),
      ...batch(bergen, result('9C'))
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:Completed'
    ])
  })

  it('starts a new step when a later turn numbers its steps afresh without AgentStart', () => {
    const plainStep = (step: number, message: AssistantAgentMessage, call: ToolCall) => [
      LLMStreamStart.make({ step }),
      ToolInputEnd.make({ call }),
      AssistantMessageEvent.make({ message })
    ]

    const state = reduce([
      ...plainStep(1, stepOne, oslo),
      ToolExecutionStarted.make({ call: oslo }),
      ToolExecutionCompleted.make({ call: oslo, result: result('12C') }),
      AgentEnd.make({ messages: [stepOne], steps: 1, usage: zeroAgentUsage }),
      ...plainStep(1, stepTwo, bergen)
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:InputReady'
    ])
  })

  it("runs a later turn's call whose id the transcript acknowledged for a background call", () => {
    // Turn 1 hands `call_0` to a background owner; its transcript acknowledges it. Turn 2 reuses
    // it.
    const firstTurn = [
      AgentStart.make(host('run-1')),
      ...modelStep('tagged', 'model-1:1', 1, startedExport, exporting, 'run-1'),
      ...background('run-1'),
      ...modelStep('tagged', 'model-2:1', 2, working, undefined, 'run-1'),
      end([startedExport, acknowledged, working], 'run-1')
    ]

    const secondTurn = [
      AgentStart.make(host('run-2')),
      UserMessageEvent.make({
        ...host('run-2'),
        message: UserMessage.make({ content: 'Bergen?' })
      }),
      ...modelStep('tagged', 'model-1:1b', 1, stepTwo, bergen, 'run-2'),
      ...batch(bergen, result('9C'), 'run-2')
    ]

    expect(runs(reduce([...firstTurn, ...secondTurn]))).toEqual([
      'call_0 {"format":"csv"}:Accepted',
      'call_0 {"city":"Bergen"}:Completed'
    ])
  })

  describe('across a pause', () => {
    const approval = ToolApprovalRequest.make({
      requestId: 'approval:call_0',
      toolCallId: 'call_0',
      call: bergen
    })

    const approved = ToolApprovalResponse.make({
      requestId: approval.requestId,
      toolCallId: 'call_0',
      decision: 'approved',
      source: 'user'
    })

    it.each(['tagged', 'plain'] as const)(
      "acts on the paused call, not an earlier step's accepted call with its id (%s)",
      tagging => {
        const paused = reduce([
          ...modelStep(tagging, 'model-1:1', 1, startedExport, exporting),
          ...background(),
          ...modelStep(tagging, 'model-2:1', 2, stepTwo, bergen),
          ToolApprovalRequested.make({ ...host(), call: bergen, request: approval }),
          AgentAwaitingInput.make({
            ...host(),
            requests: [approval],
            messages: [startedExport, acknowledged, stepTwo],
            steps: 2,
            usage: zeroAgentUsage
          })
        ])

        expect(runs(paused)).toEqual([
          'call_0 {"format":"csv"}:Accepted',
          'call_0 {"city":"Bergen"}:ApprovalRequested'
        ])

        expect(paused.status).toMatchObject({ _tag: 'Blocked', kind: 'permission' })

        const done = answer('Bergen is 9C')

        const resumed = reduce(
          [
            ToolApprovalGranted.make({ ...host(), toolCallId: 'call_0', response: approved }),
            ...batch(bergen, result('9C')),
            ...modelStep(tagging, 'model-3:1', 3, done),
            end([done])
          ],
          paused
        )

        expect(runs(resumed)).toEqual([
          'call_0 {"format":"csv"}:Accepted',
          'call_0 {"city":"Bergen"}:Completed'
        ])

        expect(resumed.status._tag).toBe('Done')
      }
    )
  })

  describe('replays without event ids', () => {
    const unit = ToolCall.make({ id: 'call_0', name: 'question', params: { city: 'Oslo' } })

    const question = QuestionRequest.make({
      requestId: 'question:call_0',
      toolCallId: 'call_0',
      call: unit,
      questions: [QuestionPrompt.make({ id: 'unit', prompt: 'Celsius or Fahrenheit?' })]
    })

    const answered = QuestionResponse.make({
      requestId: question.requestId,
      toolCallId: 'call_0',
      outcome: 'answered',
      source: 'user',
      answers: []
    })

    // Step 1 hands `call_0` to a background owner; step 2 reuses the id; step 3 is streaming.
    const threeSteps = reduce([
      ...modelStep('tagged', 'model-1:1', 1, startedExport, exporting),
      ...background(),
      ...modelStep('tagged', 'model-2:1', 2, stepTwo, bergen),
      ...batch(bergen, result('9C')),
      ...modelStep('tagged', 'model-3:1', 3, working)
    ])

    const expected = ['call_0 {"format":"csv"}:Accepted', 'call_0 {"city":"Bergen"}:Completed']

    it('keeps the background fence for a replay of the accepted call', () => {
      expect(runs(threeSteps)).toEqual(expected)

      for (const replayed of [
        ToolExecutionStarted.make({ call: exporting }),
        ToolApprovalRequested.make({
          call: exporting,
          request: ToolApprovalRequest.make({
            requestId: 'approval:export',
            toolCallId: 'call_0',
            call: exporting
          })
        })
      ]) {
        expect(runs(applyAgentEvent(threeSteps, replayed))).toEqual(expected)
      }
    })

    it("acts on the earlier step's run for a replayed tool-batch event of its call", () => {
      const replayed = ToolExecutionCompleted.make({ call: bergen, result: result('9C') })

      expect(runs(applyAgentEvent(threeSteps, replayed))).toEqual(expected)
    })

    it("acts on the run holding the request for a replayed answer to an earlier step's question", () => {
      const asked = reduce([
        ...modelStep('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        QuestionRequested.make({ ...host(), request: question }),
        QuestionAnswered.make({ ...host(), response: answered }),
        ...modelStep('tagged', 'model-2:1', 2, stepTwo, bergen),
        ...batch(bergen, result('9C')),
        ...modelStep('tagged', 'model-3:1', 3, working)
      ])

      const shown = [
        'call_0 {"city":"Oslo"}:QuestionAnswered',
        'call_0 {"city":"Bergen"}:Completed'
      ]

      expect(runs(asked)).toEqual(shown)

      for (const replayed of [
        QuestionAnswered.make({ response: answered }),
        QuestionRequested.make({ request: question })
      ]) {
        const state = applyAgentEvent(asked, replayed)

        expect(state.toolRuns).toHaveLength(2)
        expect(runs(state)[1]).toBe(shown[1])
      }

      const replayedAnswer = applyAgentEvent(asked, QuestionAnswered.make({ response: answered }))

      expect(replayedAnswer.toolRuns[0]).toMatchObject({
        _tag: 'QuestionAnswered',
        request: question
      })
    })

    it("leaves a later step's pending question alone for a replayed answer to an earlier one", () => {
      const later = QuestionRequest.make({
        requestId: 'question:call_0:2',
        toolCallId: 'call_0',
        call: ToolCall.make({ id: 'call_0', name: 'question', params: { city: 'Bergen' } }),
        questions: [QuestionPrompt.make({ id: 'unit', prompt: 'Celsius or Fahrenheit?' })]
      })

      const pending = reduce([
        ...modelStep('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        QuestionRequested.make({ ...host(), request: question }),
        QuestionAnswered.make({ ...host(), response: answered }),
        ...modelStep('tagged', 'model-2:1', 2, answer('And Bergen?', [later.call]), later.call),
        QuestionRequested.make({ ...host(), request: later })
      ])

      const replayed = applyAgentEvent(pending, QuestionAnswered.make({ response: answered }))

      expect(runs(replayed)).toEqual([
        'call_0 {"city":"Oslo"}:QuestionAnswered',
        'call_0 {"city":"Bergen"}:QuestionRequested'
      ])
    })

    // The latest step's `call_0` has its result: an answer reaching it is a replay (the loop asks
    // only before a result). A replayed answer to step 1's question acts on step 1's run, a stale
    // one changes nothing, and an accepted call keeps its background fence.
    const search = ToolCall.make({ id: 'call_0', name: 'web_search', params: { q: 'Bergen' } })

    const finished = [
      {
        state: 'Completed',
        events: [
          ...modelStep('tagged', 'model-2:1', 2, stepTwo, bergen),
          ...batch(bergen, result('9C'))
        ]
      },
      {
        state: 'Accepted',
        events: [...modelStep('tagged', 'model-2:1', 2, startedExport, exporting), ...background()]
      },
      {
        state: 'Errored',
        events: [
          ...modelStep('tagged', 'model-2:1', 2, stepTwo, bergen),
          ToolExecutionStarted.make({ ...host(), call: bergen }),
          ToolExecutionError.make({
            ...host(),
            call: bergen,
            message: 'Weather is down',
            code: 'tool_error'
          })
        ]
      },
      {
        state: 'ProviderCompleted',
        events: [
          LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), step: 2 }),
          ProviderToolResult.make({
            ...identity('tagged', 'model-2:1'),
            call: search,
            result: result('Bergen')
          })
        ]
      }
    ]

    it.each(finished)(
      "leaves the latest step's $state run alone for a replayed or stale answer",
      ({ state, events }) => {
        const answeredFirst = reduce([
          ...modelStep('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
          QuestionRequested.make({ ...host(), request: question }),
          QuestionAnswered.make({ ...host(), response: answered }),
          ...events
        ])

        expect(answeredFirst.toolRuns.map(run => run._tag)).toEqual(['QuestionAnswered', state])

        const replay = QuestionAnswered.make({ response: answered })

        expect(applyAgentEvent(answeredFirst, replay).toolRuns).toEqual(answeredFirst.toolRuns)

        const latestOnly = reduce(events)

        expect(applyAgentEvent(latestOnly, replay).toolRuns).toEqual(latestOnly.toolRuns)
      }
    )

    it('still answers a running call (an answer can precede its request there)', () => {
      const running = reduce([
        ...modelStep('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        ToolExecutionStarted.make({ ...host(), call: unit })
      ])

      const state = applyAgentEvent(running, QuestionAnswered.make({ response: answered }))

      expect(state.toolRuns.map(run => run._tag)).toEqual(['QuestionAnswered'])
    })

    // A denial answers only a pending approval, and the loop asks only before a result: step 1's
    // denial replayed without event id leaves a later step's question or finished call alone.
    const deploy = ToolCall.make({ id: 'call_0', name: 'deploy', params: { env: 'prod' } })

    const deployRequest = ToolApprovalRequest.make({
      requestId: 'approval:call_0',
      toolCallId: 'call_0',
      call: deploy
    })

    /** The denial, as a replay without event id sends it unless given its identity. */
    const denial = (identity: { readonly eventId?: string; readonly streamId?: string } = {}) =>
      ToolApprovalDenied.make({
        ...identity,
        toolCallId: 'call_0',
        reason: 'Not now',
        response: ToolApprovalResponse.make({
          requestId: deployRequest.requestId,
          toolCallId: 'call_0',
          decision: 'denied',
          source: 'user'
        })
      })

    const askedDeploy = [
      ...modelStep('tagged', 'model-1:1', 1, answer('Deploy?', [deploy]), deploy),
      ToolApprovalRequested.make({ ...host(), call: deploy, request: deployRequest })
    ]

    const deniedFirst = [...askedDeploy, denial(host())]

    const laterRuns = [
      {
        state: 'QuestionRequested',
        events: [
          ...modelStep('tagged', 'model-2:1', 2, answer('Which unit?', [unit]), unit),
          QuestionRequested.make({ ...host(), request: question })
        ]
      },
      ...finished.filter(({ state }) => state === 'Completed' || state === 'Accepted')
    ]

    it.each(laterRuns)(
      "leaves the latest step's $state run alone for a replayed denial",
      ({ state, events }) => {
        const denied = reduce([...deniedFirst, ...events])

        expect(denied.toolRuns.map(run => run._tag)).toEqual(['Denied', state])
        expect(applyAgentEvent(denied, denial()).toolRuns).toEqual(denied.toolRuns)

        const latestOnly = reduce(events)

        expect(applyAgentEvent(latestOnly, denial()).toolRuns).toEqual(latestOnly.toolRuns)
      }
    )

    it('still denies a pending approval and a running call', () => {
      expect(applyAgentEvent(reduce(askedDeploy), denial()).toolRuns.map(run => run._tag)).toEqual([
        'Denied'
      ])

      const running = reduce([
        ...modelStep('tagged', 'model-1:1', 1, answer('Deploy', [deploy]), deploy),
        ToolExecutionStarted.make({ ...host(), call: deploy })
      ])

      expect(applyAgentEvent(running, denial()).toolRuns.map(run => run._tag)).toEqual(['Denied'])
    })

    it('keeps the transcript fence when a later step holds another call with the id', () => {
      const hydrated: AgentClientState = {
        ...initialAgentClientState,
        messages: [startedExport, acknowledged]
      }

      const running = reduce(
        [
          LLMStreamStart.make({ ...host(), step: 2 }),
          ToolInputEnd.make({ ...host(), call: bergen }),
          ToolExecutionStarted.make({ ...host(), call: bergen })
        ],
        hydrated
      )

      const replayed = applyAgentEvent(running, ToolExecutionStarted.make({ call: exporting }))

      expect(runs(replayed)).toEqual(['call_0 {"city":"Bergen"}:Executing'])
    })

    it('keeps the transcript fence for a replay of an acknowledged call after hydration', () => {
      // A client hydrated from the transcript sees a later step start, then a replayed start of the
      // acknowledged call, then a new call reusing its id.
      const hydrated: AgentClientState = {
        ...initialAgentClientState,
        messages: [startedExport, acknowledged]
      }

      const fenced = reduce(
        [
          LLMStreamStart.make({ ...host(), step: 2 }),
          ToolExecutionStarted.make({ call: exporting })
        ],
        hydrated
      )

      expect(fenced.toolRuns).toEqual([])

      const reused = reduce(
        [
          ToolInputStart.make({ ...host(), id: 'call_0', name: 'weather' }),
          ToolInputEnd.make({ ...host(), call: bergen }),
          ToolExecutionStarted.make({ ...host(), call: bergen })
        ],
        fenced
      )

      expect(runs(reused)).toEqual(['call_0 {"city":"Bergen"}:Executing'])
    })
  })

  it("removes a superseded execution's call, not an earlier step's provider result with its id", () => {
    const search = ToolCall.make({ id: 'call_0', name: 'web_search', params: { q: 'Oslo' } })
    const found = ToolResult.make({ toolCallId: 'call_0', content: 'Oslo' })

    const provided = AssistantAgentMessage.make({
      parts: [
        ProviderToolCallPart.make({ call: search }),
        AssistantTextPart.make({ content: 'Found Oslo' })
      ]
    })

    const state = reduce([
      LLMStreamStart.make({ ...identity('tagged', 'model-1:1'), step: 1 }),
      ProviderToolResult.make({ ...identity('tagged', 'model-1:1'), call: search, result: found }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-1:1'), message: provided }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), step: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:1'), call: bergen }),
      // A newer execution of step 2 supersedes the first, and reuses the id for its own call.
      LLMStreamStart.make({ ...identity('tagged', 'model-2:2'), step: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:2'), call: lyon })
    ])

    expect(runs(state)).toEqual([
      'call_0 {"q":"Oslo"}:ProviderCompleted',
      'call_0 {"city":"Lyon"}:InputReady'
    ])
  })

  it("reconciles an earlier step's runs only, not an older step's run with the id", () => {
    // Step 1 keeps a provider result under `call_0`. Step 2 runs twice: the newer execution, shown,
    // reuses `call_0`; the older one committed. Step 3 starts, then the pause commits step 2's
    // older answer: only step 2's call is removed.
    const search = ToolCall.make({ id: 'call_0', name: 'web_search', params: { q: 'Oslo' } })
    const found = ToolResult.make({ toolCallId: 'call_0', content: 'Oslo' })

    const provided = AssistantAgentMessage.make({
      parts: [
        ProviderToolCallPart.make({ call: search }),
        AssistantTextPart.make({ content: 'Found Oslo' })
      ]
    })

    const committed = answer('Oslo it is')
    const shown = answer('Now Lyon', [lyon])
    const later = answer('Turn three')

    const state = reduce([
      LLMStreamStart.make({ ...identity('tagged', 'model-1:1'), step: 1 }),
      ProviderToolResult.make({ ...identity('tagged', 'model-1:1'), call: search, result: found }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-1:1'), message: provided }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), step: 2 }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-2:1'), message: committed }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:2'), step: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:2'), call: lyon }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-2:2'), message: shown }),
      LLMStreamStart.make({ ...identity('tagged', 'model-3:1'), step: 3 }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-3:1'), message: later })
    ])

    expect(runs(state)).toEqual([
      'call_0 {"q":"Oslo"}:ProviderCompleted',
      'call_0 {"city":"Lyon"}:InputReady'
    ])

    const paused = reduce(
      [
        AgentAwaitingInput.make({
          ...host(),
          requests: [
            QuestionRequest.make({
              requestId: 'question:call_7',
              toolCallId: 'call_7',
              call: ToolCall.make({ id: 'call_7', name: 'question', params: {} }),
              questions: [QuestionPrompt.make({ id: 'go', prompt: 'Go on?' })]
            })
          ],
          messages: [provided, committed, later],
          steps: 3,
          usage: zeroAgentUsage
        })
      ],
      state
    )

    expect(runs(paused)).toEqual(['call_0 {"q":"Oslo"}:ProviderCompleted'])
  })

  describe("the latest step's start after earlier runs are removed", () => {
    it('still holds the step when a fenced replay drops an earlier stale run', () => {
      // A hydrated state holds a stale pending approval of the acknowledged call (step 1).
      const hydrated: AgentClientState = {
        ...initialAgentClientState,
        messages: [startedExport, acknowledged],
        toolRuns: [
          AgentToolRun.ApprovalRequested({
            call: exporting,
            request: ToolApprovalRequest.make({
              requestId: 'approval:export',
              toolCallId: 'call_0',
              call: exporting
            })
          })
        ]
      }

      const streaming = reduce(
        [
          LLMStreamStart.make({ ...host(), step: 2 }),
          ToolInputStart.make({ ...host(), id: 'call_1', name: 'weather' }),
          // The replayed start of the acknowledged call drops the stale run before the step's.
          ToolExecutionStarted.make({ call: exporting })
        ],
        hydrated
      )

      expect(runs(streaming)).toEqual(['InputStreaming'])

      const ended = reduce(
        [
          ToolInputDelta.make({ ...host(), id: 'call_1', delta: '{}' }),
          ToolInputEnd.make({
            ...host(),
            call: ToolCall.make({ id: 'call_1', name: 'weather', params: {} })
          })
        ],
        streaming
      )

      expect(runs(ended)).toEqual(['call_1 {}:InputReady'])
    })

    it('still holds the step when a retried start drops an earlier unfinished input', () => {
      const state: AgentClientState = {
        ...initialAgentClientState,
        toolRuns: [
          AgentToolRun.InputStreaming({ id: 'call_9', name: 'weather', input: '{' }),
          AgentToolRun.InputReady({ call: bergen })
        ],
        stepStart: { streamId: '', step: 2, firstRun: 1 }
      }

      // An untagged retry of step 2 drops the unfinished input, then streams its call again.
      const retried = reduce(
        [LLMStreamStart.make({ step: 2 }), ToolInputEnd.make({ call: bergen })],
        state
      )

      expect(runs(retried)).toEqual(['call_0 {"city":"Bergen"}:InputReady'])
      expect(retried.stepStart?.firstRun).toBe(0)
    })
  })

  describe('a turn start (#354)', () => {
    it("starts a new step at the turn's first start, also when it numbers it 0", () => {
      // A turn start (`AgentStart`, a local submit) never counts as a retried step: a host that
      // numbers its first model step 0 still starts it, so the model's call reusing `call_0` gets a
      // run of its own.
      const state: AgentClientState = {
        ...initialAgentClientState,
        toolRuns: [
          AgentToolRun.Completed({
            call: oslo,
            result: result('12C'),
            startedAtMs: 0,
            endedAtMs: 0
          })
        ],
        stepStart: { streamId: '', step: 0, firstRun: 1, turn: true }
      }

      const streamed = reduce(
        [LLMStreamStart.make({ step: 0 }), ToolInputEnd.make({ call: bergen })],
        state
      )

      expect(runs(streamed)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:InputReady'
      ])

      expect(streamed.stepStart).toEqual({
        streamId: '',
        step: 0,
        firstRun: 1,
        earlier: [{ streamId: '', step: 0, firstRun: 1 }]
      })
    })

    it("reconciles a resumed turn's step within its own runs, after the resumed batch's", () => {
      // Turn 1 completes `call_0` (Oslo). Turn 2 resumes a batch reusing the id (Bergen), then its
      // step 1 runs twice: the older execution committed, the newer one (shown) reused `call_0`
      // for Lyon. Step 2 starts, then the pause commits step 1's older answer.
      const committed = answer('Bergen is 9C')
      const shown = answer('Now Lyon', [lyon])
      const later = answer('Turn two')

      const stepOneRan = reduce([
        ...modelStep('tagged', 'run-1:model-1:1', 1, stepOne, oslo, 'run-1'),
        ...batch(oslo, result('12C'), 'run-1'),
        AgentStart.make(host('run-2')),
        ...batch(bergen, result('9C'), 'run-2'),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-1:1', 'run-2'), step: 1 }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-1:1', 'run-2'),
          message: committed
        }),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-1:2', 'run-2'), step: 1 }),
        ToolInputEnd.make({ ...identity('tagged', 'run-2:model-1:2', 'run-2'), call: lyon }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-1:2', 'run-2'),
          message: shown
        }),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-2:1', 'run-2'), step: 2 }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-2:1', 'run-2'),
          message: later
        })
      ])

      expect(runs(stepOneRan)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:Completed',
        'call_0 {"city":"Lyon"}:InputReady'
      ])

      // The run start is step 0 among the earlier starts: step 1's runs start after the batch's.
      expect(stepOneRan.stepStart).toMatchObject({
        streamId: 'run-2',
        step: 2,
        firstRun: 3,
        earlier: [
          { streamId: 'run-2', step: 0, firstRun: 1 },
          { streamId: 'run-2', step: 1, firstRun: 2 }
        ]
      })

      const paused = reduce(
        [
          AgentAwaitingInput.make({
            ...host('run-2'),
            requests: [
              QuestionRequest.make({
                requestId: 'question:call_7',
                toolCallId: 'call_7',
                call: ToolCall.make({ id: 'call_7', name: 'question', params: {} }),
                questions: [QuestionPrompt.make({ id: 'go', prompt: 'Go on?' })]
              })
            ],
            messages: [committed, later],
            steps: 2,
            usage: zeroAgentUsage
          })
        ],
        stepOneRan
      )

      expect(runs(paused)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:Completed'
      ])
    })
  })

  it('keeps a completed run even before a step start is seen', () => {
    const state = reduce([
      ...batch(oslo, result('12C')),
      ToolExecutionStarted.make({ ...host(), call: bergen })
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:Executing'
    ])
  })
})
