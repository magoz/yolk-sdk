import { describe, expect, it } from '@effect/vitest'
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

// Providers that number calls per response reuse `call_0` in every turn: each turn's call gets its
// own tool run, and replays without event ids of an earlier turn's events act on the earlier run.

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

/** One model turn: its start, text, the call's input stream and its `AssistantMessage`. */
const modelTurn = (
  tagging: Tagging,
  executionId: string,
  turn: number,
  message: AssistantAgentMessage,
  call?: ToolCall,
  streamId?: string
): ReadonlyArray<AgentEvent> => {
  const id = () => identity(tagging, executionId, streamId)

  return [
    LLMStreamStart.make({ ...id(), turn }),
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
  AgentEnd.make({ ...host(streamId), messages, turns: 1, usage: zeroAgentUsage })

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

const turnOne = answer('Oslo first', [oslo])

const turnTwo = answer('Now Bergen', [bergen])

const startedExport = answer('Starting the export', [exporting])

const working = answer('Working on it')

describe('tool runs of calls that reuse an id across turns', () => {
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
    const poll = modelTurn('tagged', 'next', 2, turnOne, oslo)

    const state = reduce([
      ...modelTurn('tagged', 'first', 1, turnOne, oslo),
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
      LLMStreamStart.make({ ...identity('tagged', 'first'), turn: 1 }),
      ...batch(oslo, result('12C')),
      ToolInputEnd.make({ ...identity('tagged', 'first'), call: bergen }),
      LLMStreamStart.make({ ...identity('tagged', 'second'), turn: 1 })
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
    "keeps an earlier turn's run when a later turn reuses its call id (%s)",
    tagging => {
      const firstTurn = [
        ...modelTurn(tagging, 'model-1:1', 1, turnOne, oslo),
        ...batch(oslo, result('12C'))
      ]

      const secondTurn = modelTurn(tagging, 'model-2:1', 2, turnTwo, bergen)

      expect(runs(reduce([...firstTurn, ...secondTurn]))).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:InputReady'
      ])

      const done = answer('Oslo 12C, Bergen 9C')

      const messages = [
        turnOne,
        ToolResultMessage.make({ toolCallId: 'call_0', content: '12C' }),
        turnTwo,
        ToolResultMessage.make({ toolCallId: 'call_0', content: '9C' }),
        done
      ]

      const ended = reduce([
        ...firstTurn,
        ...secondTurn,
        ...batch(bergen, result('9C')),
        ...modelTurn(tagging, 'model-3:1', 3, done),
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
    "gives a later turn's call its own run when an accepted background call has its id (%s)",
    tagging => {
      const before = reduce([
        ...modelTurn(tagging, 'model-1:1', 1, startedExport, exporting),
        ...background(),
        ...modelTurn(tagging, 'model-2:1', 2, turnTwo, bergen)
      ])

      const [started, completed] = batch(bergen, result('9C'))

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

  it('keeps one run when an untagged step of a turn runs again', () => {
    // A redelivered step without `executionId` repeats the call: the turn keeps its start.
    const state = reduce([
      ...modelTurn('plain', 'model-1:1', 1, turnOne, oslo),
      ...batch(oslo, result('12C')),
      LLMStreamStart.make({ ...host(), turn: 2 }),
      ToolInputEnd.make({ ...host(), call: bergen }),
      ...modelTurn('plain', 'model-2:2', 2, turnTwo, bergen),
      ...batch(bergen, result('9C'))
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:Completed'
    ])
  })

  it('starts a new turn when a later run numbers its turns afresh without AgentStart', () => {
    const plainTurn = (turn: number, message: AssistantAgentMessage, call: ToolCall) => [
      LLMStreamStart.make({ turn }),
      ToolInputEnd.make({ call }),
      AssistantMessageEvent.make({ message })
    ]

    const state = reduce([
      ...plainTurn(1, turnOne, oslo),
      ToolExecutionStarted.make({ call: oslo }),
      ToolExecutionCompleted.make({ call: oslo, result: result('12C') }),
      AgentEnd.make({ messages: [turnOne], turns: 1, usage: zeroAgentUsage }),
      ...plainTurn(1, turnTwo, bergen)
    ])

    expect(runs(state)).toEqual([
      'call_0 {"city":"Oslo"}:Completed',
      'call_0 {"city":"Bergen"}:InputReady'
    ])
  })

  it("runs a later run's call whose id the transcript acknowledged for a background call", () => {
    // Run 1 hands `call_0` to a background owner; its transcript acknowledges it. Run 2 reuses it.
    const firstRun = [
      AgentStart.make(host('run-1')),
      ...modelTurn('tagged', 'model-1:1', 1, startedExport, exporting, 'run-1'),
      ...background('run-1'),
      ...modelTurn('tagged', 'model-2:1', 2, working, undefined, 'run-1'),
      end([startedExport, acknowledged, working], 'run-1')
    ]

    const secondRun = [
      AgentStart.make(host('run-2')),
      UserMessageEvent.make({
        ...host('run-2'),
        message: UserMessage.make({ content: 'Bergen?' })
      }),
      ...modelTurn('tagged', 'model-1:1b', 1, turnTwo, bergen, 'run-2'),
      ...batch(bergen, result('9C'), 'run-2')
    ]

    expect(runs(reduce([...firstRun, ...secondRun]))).toEqual([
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
      "acts on the paused call, not an earlier turn's accepted call with its id (%s)",
      tagging => {
        const paused = reduce([
          ...modelTurn(tagging, 'model-1:1', 1, startedExport, exporting),
          ...background(),
          ...modelTurn(tagging, 'model-2:1', 2, turnTwo, bergen),
          ToolApprovalRequested.make({ ...host(), call: bergen, request: approval }),
          AgentAwaitingInput.make({
            ...host(),
            requests: [approval],
            messages: [startedExport, acknowledged, turnTwo],
            turns: 2,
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
            ...modelTurn(tagging, 'model-3:1', 3, done),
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

    // Turn 1 hands `call_0` to a background owner; turn 2 reuses the id; turn 3 is streaming.
    const threeTurns = reduce([
      ...modelTurn('tagged', 'model-1:1', 1, startedExport, exporting),
      ...background(),
      ...modelTurn('tagged', 'model-2:1', 2, turnTwo, bergen),
      ...batch(bergen, result('9C')),
      ...modelTurn('tagged', 'model-3:1', 3, working)
    ])

    const expected = ['call_0 {"format":"csv"}:Accepted', 'call_0 {"city":"Bergen"}:Completed']

    it('keeps the background fence for a replay of the accepted call', () => {
      expect(runs(threeTurns)).toEqual(expected)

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
        expect(runs(applyAgentEvent(threeTurns, replayed))).toEqual(expected)
      }
    })

    it("acts on the earlier turn's run for a replayed tool-batch event of its call", () => {
      const replayed = ToolExecutionCompleted.make({ call: bergen, result: result('9C') })

      expect(runs(applyAgentEvent(threeTurns, replayed))).toEqual(expected)
    })

    it("acts on the run holding the request for a replayed answer to an earlier turn's question", () => {
      const asked = reduce([
        ...modelTurn('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        QuestionRequested.make({ ...host(), request: question }),
        QuestionAnswered.make({ ...host(), response: answered }),
        ...modelTurn('tagged', 'model-2:1', 2, turnTwo, bergen),
        ...batch(bergen, result('9C')),
        ...modelTurn('tagged', 'model-3:1', 3, working)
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

    it("leaves a later turn's pending question alone for a replayed answer to an earlier one", () => {
      const later = QuestionRequest.make({
        requestId: 'question:call_0:2',
        toolCallId: 'call_0',
        call: ToolCall.make({ id: 'call_0', name: 'question', params: { city: 'Bergen' } }),
        questions: [QuestionPrompt.make({ id: 'unit', prompt: 'Celsius or Fahrenheit?' })]
      })

      const pending = reduce([
        ...modelTurn('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        QuestionRequested.make({ ...host(), request: question }),
        QuestionAnswered.make({ ...host(), response: answered }),
        ...modelTurn('tagged', 'model-2:1', 2, answer('And Bergen?', [later.call]), later.call),
        QuestionRequested.make({ ...host(), request: later })
      ])

      const replayed = applyAgentEvent(pending, QuestionAnswered.make({ response: answered }))

      expect(runs(replayed)).toEqual([
        'call_0 {"city":"Oslo"}:QuestionAnswered',
        'call_0 {"city":"Bergen"}:QuestionRequested'
      ])
    })

    // The latest turn's `call_0` has its result: an answer reaching it is a replay (the loop asks
    // only before a result). A replayed answer to turn 1's question acts on turn 1's run, a stale
    // one changes nothing, and an accepted call keeps its background fence.
    const search = ToolCall.make({ id: 'call_0', name: 'web_search', params: { q: 'Bergen' } })

    const finished = [
      {
        state: 'Completed',
        events: [
          ...modelTurn('tagged', 'model-2:1', 2, turnTwo, bergen),
          ...batch(bergen, result('9C'))
        ]
      },
      {
        state: 'Accepted',
        events: [...modelTurn('tagged', 'model-2:1', 2, startedExport, exporting), ...background()]
      },
      {
        state: 'Errored',
        events: [
          ...modelTurn('tagged', 'model-2:1', 2, turnTwo, bergen),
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
          LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), turn: 2 }),
          ProviderToolResult.make({
            ...identity('tagged', 'model-2:1'),
            call: search,
            result: result('Bergen')
          })
        ]
      }
    ]

    it.each(finished)(
      "leaves the latest turn's $state run alone for a replayed or stale answer",
      ({ state, events }) => {
        const answeredFirst = reduce([
          ...modelTurn('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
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
        ...modelTurn('tagged', 'model-1:1', 1, answer('Which unit?', [unit]), unit),
        ToolExecutionStarted.make({ ...host(), call: unit })
      ])

      const state = applyAgentEvent(running, QuestionAnswered.make({ response: answered }))

      expect(state.toolRuns.map(run => run._tag)).toEqual(['QuestionAnswered'])
    })

    // A denial answers only a pending approval, and the loop asks only before a result: turn 1's
    // denial replayed without event id leaves a later turn's question or finished call alone.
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
      ...modelTurn('tagged', 'model-1:1', 1, answer('Deploy?', [deploy]), deploy),
      ToolApprovalRequested.make({ ...host(), call: deploy, request: deployRequest })
    ]

    const deniedFirst = [...askedDeploy, denial(host())]

    const laterRuns = [
      {
        state: 'QuestionRequested',
        events: [
          ...modelTurn('tagged', 'model-2:1', 2, answer('Which unit?', [unit]), unit),
          QuestionRequested.make({ ...host(), request: question })
        ]
      },
      ...finished.filter(({ state }) => state === 'Completed' || state === 'Accepted')
    ]

    it.each(laterRuns)(
      "leaves the latest turn's $state run alone for a replayed denial",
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
        ...modelTurn('tagged', 'model-1:1', 1, answer('Deploy', [deploy]), deploy),
        ToolExecutionStarted.make({ ...host(), call: deploy })
      ])

      expect(applyAgentEvent(running, denial()).toolRuns.map(run => run._tag)).toEqual(['Denied'])
    })

    it('keeps the transcript fence when a later turn holds another call with the id', () => {
      const hydrated: AgentClientState = {
        ...initialAgentClientState,
        messages: [startedExport, acknowledged]
      }

      const running = reduce(
        [
          LLMStreamStart.make({ ...host(), turn: 2 }),
          ToolInputEnd.make({ ...host(), call: bergen }),
          ToolExecutionStarted.make({ ...host(), call: bergen })
        ],
        hydrated
      )

      const replayed = applyAgentEvent(running, ToolExecutionStarted.make({ call: exporting }))

      expect(runs(replayed)).toEqual(['call_0 {"city":"Bergen"}:Executing'])
    })

    it('keeps the transcript fence for a replay of an acknowledged call after hydration', () => {
      // A client hydrated from the transcript sees a later turn start, then a replayed start of the
      // acknowledged call, then a new call reusing its id.
      const hydrated: AgentClientState = {
        ...initialAgentClientState,
        messages: [startedExport, acknowledged]
      }

      const fenced = reduce(
        [
          LLMStreamStart.make({ ...host(), turn: 2 }),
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

  it("removes a superseded execution's call, not an earlier turn's provider result with its id", () => {
    const search = ToolCall.make({ id: 'call_0', name: 'web_search', params: { q: 'Oslo' } })
    const found = ToolResult.make({ toolCallId: 'call_0', content: 'Oslo' })

    const provided = AssistantAgentMessage.make({
      parts: [
        ProviderToolCallPart.make({ call: search }),
        AssistantTextPart.make({ content: 'Found Oslo' })
      ]
    })

    const state = reduce([
      LLMStreamStart.make({ ...identity('tagged', 'model-1:1'), turn: 1 }),
      ProviderToolResult.make({ ...identity('tagged', 'model-1:1'), call: search, result: found }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-1:1'), message: provided }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), turn: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:1'), call: bergen }),
      // A newer execution of turn 2 supersedes the first, and reuses the id for its own call.
      LLMStreamStart.make({ ...identity('tagged', 'model-2:2'), turn: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:2'), call: lyon })
    ])

    expect(runs(state)).toEqual([
      'call_0 {"q":"Oslo"}:ProviderCompleted',
      'call_0 {"city":"Lyon"}:InputReady'
    ])
  })

  it("reconciles an earlier turn's runs only, not an older turn's run with the id", () => {
    // Turn 1 keeps a provider result under `call_0`. Turn 2 runs twice: the newer execution, shown,
    // reuses `call_0`; the older one committed. Turn 3 starts, then the pause commits turn 2's
    // older answer: only turn 2's call is removed.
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
      LLMStreamStart.make({ ...identity('tagged', 'model-1:1'), turn: 1 }),
      ProviderToolResult.make({ ...identity('tagged', 'model-1:1'), call: search, result: found }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-1:1'), message: provided }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:1'), turn: 2 }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-2:1'), message: committed }),
      LLMStreamStart.make({ ...identity('tagged', 'model-2:2'), turn: 2 }),
      ToolInputEnd.make({ ...identity('tagged', 'model-2:2'), call: lyon }),
      AssistantMessageEvent.make({ ...identity('tagged', 'model-2:2'), message: shown }),
      LLMStreamStart.make({ ...identity('tagged', 'model-3:1'), turn: 3 }),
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
          turns: 3,
          usage: zeroAgentUsage
        })
      ],
      state
    )

    expect(runs(paused)).toEqual(['call_0 {"q":"Oslo"}:ProviderCompleted'])
  })

  describe("the latest turn's start after earlier runs are removed", () => {
    it('still holds the turn when a fenced replay drops an earlier stale run', () => {
      // A hydrated state holds a stale pending approval of the acknowledged call (turn 1).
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
          LLMStreamStart.make({ ...host(), turn: 2 }),
          ToolInputStart.make({ ...host(), id: 'call_1', name: 'weather' }),
          // The replayed start of the acknowledged call drops the stale run before the turn's.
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

    it('still holds the turn when a retried start drops an earlier unfinished input', () => {
      const state: AgentClientState = {
        ...initialAgentClientState,
        toolRuns: [
          AgentToolRun.InputStreaming({ id: 'call_9', name: 'weather', input: '{' }),
          AgentToolRun.InputReady({ call: bergen })
        ],
        turnStart: { streamId: '', turn: 2, firstRun: 1 }
      }

      // An untagged retry of turn 2 drops the unfinished input, then streams its call again.
      const retried = reduce(
        [LLMStreamStart.make({ turn: 2 }), ToolInputEnd.make({ call: bergen })],
        state
      )

      expect(runs(retried)).toEqual(['call_0 {"city":"Bergen"}:InputReady'])
      expect(retried.turnStart?.firstRun).toBe(0)
    })
  })

  describe('a run start (#354)', () => {
    it("starts a new turn at the run's first start, also when it numbers it 0", () => {
      // A run start (`AgentStart`, a local submit) never counts as a retried turn: a host that
      // numbers its first model turn 0 still starts it, so the model's call reusing `call_0` gets a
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
        turnStart: { streamId: '', turn: 0, firstRun: 1, run: true }
      }

      const streamed = reduce(
        [LLMStreamStart.make({ turn: 0 }), ToolInputEnd.make({ call: bergen })],
        state
      )

      expect(runs(streamed)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:InputReady'
      ])

      expect(streamed.turnStart).toEqual({
        streamId: '',
        turn: 0,
        firstRun: 1,
        earlier: [{ streamId: '', turn: 0, firstRun: 1 }]
      })
    })

    it("reconciles a resumed run's turn within its own runs, after the resumed batch's", () => {
      // Run 1 completes `call_0` (Oslo). Run 2 resumes a batch reusing the id (Bergen), then its
      // turn 1 runs twice: the older execution committed, the newer one (shown) reused `call_0`
      // for Lyon. Turn 2 starts, then the pause commits turn 1's older answer.
      const committed = answer('Bergen is 9C')
      const shown = answer('Now Lyon', [lyon])
      const later = answer('Turn two')

      const turnOneRan = reduce([
        ...modelTurn('tagged', 'run-1:model-1:1', 1, turnOne, oslo, 'run-1'),
        ...batch(oslo, result('12C'), 'run-1'),
        AgentStart.make(host('run-2')),
        ...batch(bergen, result('9C'), 'run-2'),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-1:1', 'run-2'), turn: 1 }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-1:1', 'run-2'),
          message: committed
        }),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-1:2', 'run-2'), turn: 1 }),
        ToolInputEnd.make({ ...identity('tagged', 'run-2:model-1:2', 'run-2'), call: lyon }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-1:2', 'run-2'),
          message: shown
        }),
        LLMStreamStart.make({ ...identity('tagged', 'run-2:model-2:1', 'run-2'), turn: 2 }),
        AssistantMessageEvent.make({
          ...identity('tagged', 'run-2:model-2:1', 'run-2'),
          message: later
        })
      ])

      expect(runs(turnOneRan)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:Completed',
        'call_0 {"city":"Lyon"}:InputReady'
      ])

      // The run start is turn 0 among the earlier starts: turn 1's runs start after the batch's.
      expect(turnOneRan.turnStart).toMatchObject({
        streamId: 'run-2',
        turn: 2,
        firstRun: 3,
        earlier: [
          { streamId: 'run-2', turn: 0, firstRun: 1 },
          { streamId: 'run-2', turn: 1, firstRun: 2 }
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
            turns: 2,
            usage: zeroAgentUsage
          })
        ],
        turnOneRan
      )

      expect(runs(paused)).toEqual([
        'call_0 {"city":"Oslo"}:Completed',
        'call_0 {"city":"Bergen"}:Completed'
      ])
    })
  })

  it('keeps a completed run even before a turn start is seen', () => {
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
