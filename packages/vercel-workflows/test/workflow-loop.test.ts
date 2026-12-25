import { describe, expect, it } from 'vitest'
import {
  defaultCloseStreamRetry,
  noWorkflowStepRetry,
  runVercelAgentWorkflow,
  retryWorkflowStep,
  settleWorkflowStep,
  VercelAgentWorkflowRunResult,
  WorkflowStepResult,
  type SerializableWorkflowState,
  type VercelAgentWorkflowLoopConfig,
  type VercelAgentWorkflowModelStepInput,
  type VercelAgentWorkflowModelStepResult,
  type VercelAgentWorkflowToolBatchStepInput,
  type VercelAgentWorkflowToolBatchStepResult
} from '../src/workflow.ts'

const terminalModelResult = (input: VercelAgentWorkflowModelStepInput) =>
  ({
    done: true,
    messages: [...(input.state.messages ?? [input.state.request]), `assistant-${input.state.turn}`],
    createdMessages: [...input.state.createdMessages, `assistant-${input.state.turn}`],
    toolCalls: [],
    usage: { turns: input.state.turn },
    turn: input.state.turn
  }) satisfies VercelAgentWorkflowModelStepResult

const toolModelResult = (input: VercelAgentWorkflowModelStepInput) =>
  ({
    done: false,
    messages: [...(input.state.messages ?? [input.state.request]), `assistant-${input.state.turn}`],
    createdMessages: [...input.state.createdMessages, `assistant-${input.state.turn}`],
    toolCalls: [`tool-${input.state.turn}-a`, `tool-${input.state.turn}-b`],
    usage: { turns: input.state.turn },
    turn: input.state.turn
  }) satisfies VercelAgentWorkflowModelStepResult

const toolBatchResult = (input: VercelAgentWorkflowToolBatchStepInput) =>
  ({
    messages: input.calls.map(call => `result-${String(call)}`),
    createdMessages: [
      ...input.createdMessages,
      ...input.calls.map(call => `result-${String(call)}`)
    ]
  }) satisfies VercelAgentWorkflowToolBatchStepResult

const step = <A>(body: () => A | Promise<A>) => Promise.resolve().then(body)

const emptyStep = () => Promise.resolve()

const failStep = (error: unknown) => Promise.reject(error)

const runWorkflow = (config: VercelAgentWorkflowLoopConfig) => runVercelAgentWorkflow(config)

describe('runVercelAgentWorkflow', () => {
  it('closes stream after terminal model step', async () => {
    const states: Array<SerializableWorkflowState> = []
    let closeCount = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => {
          states.push(input.state)

          return terminalModelResult(input)
        }),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: () =>
        step(() => {
          closeCount += 1
        }),
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(result).toMatchObject({
      state: {
        request: 'request-1',
        messages: ['request-1', 'assistant-1'],
        createdMessages: ['assistant-1'],
        usage: { turns: 1 },
        turn: 1,
        eventSequence: 0
      }
    })
    expect(states).toEqual([
      { request: 'request-1', createdMessages: [], turn: 1, eventSequence: 0 }
    ])
    expect(closeCount).toBe(1)
  })

  it('continues from model tool calls through tool batch result', async () => {
    const modelStates: Array<SerializableWorkflowState> = []
    const toolInputs: Array<VercelAgentWorkflowToolBatchStepInput> = []

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => {
          modelStates.push(input.state)

          return input.state.turn === 1 ? toolModelResult(input) : terminalModelResult(input)
        }),
      runToolBatchStep: input =>
        step(() => {
          toolInputs.push(input)

          return { ...toolBatchResult(input), usage: { turns: 1, subagentTurns: 3 } }
        }),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(result).toMatchObject({ turns: 2 })
    expect(toolInputs).toEqual([
      {
        context: 'ctx-1',
        request: 'request-1',
        calls: ['tool-1-a', 'tool-1-b'],
        createdMessages: ['assistant-1'],
        hitlResponses: [],
        usage: { turns: 1 },
        turn: 1,
        eventSequence: 0
      }
    ])
    expect(modelStates[1]).toEqual({
      request: 'request-1',
      messages: ['request-1', 'assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
      createdMessages: ['assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
      usage: { turns: 1, subagentTurns: 3 },
      turn: 2,
      eventSequence: 0
    })
  })

  it('continues directly to the next model step when no tools were requested', async () => {
    const modelStates: Array<SerializableWorkflowState> = []
    let toolBatchCalls = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => {
          modelStates.push(input.state)

          return input.state.turn === 1
            ? {
                done: false,
                messages: ['request-1', 'assistant-1', 'steered-user-2'],
                createdMessages: ['assistant-1', 'steered-user-2'],
                toolCalls: [],
                usage: { inputTokens: 12, outputTokens: 4 },
                turn: input.state.turn,
                eventSequence: 7
              }
            : terminalModelResult(input)
        }),
      runToolBatchStep: input =>
        step(() => {
          toolBatchCalls += 1

          return toolBatchResult(input)
        }),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(result).toMatchObject({ turns: 2 })
    expect(toolBatchCalls).toBe(0)
    expect(modelStates[1]).toEqual({
      request: 'request-1',
      messages: ['request-1', 'assistant-1', 'steered-user-2'],
      createdMessages: ['assistant-1', 'steered-user-2'],
      usage: { inputTokens: 12, outputTokens: 4 },
      turn: 2,
      eventSequence: 7
    })
  })

  it('carries event sequence across model and tool steps', async () => {
    const modelStates: Array<SerializableWorkflowState> = []
    const toolInputs: Array<VercelAgentWorkflowToolBatchStepInput> = []

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => {
          modelStates.push(input.state)

          return input.state.turn === 1
            ? { ...toolModelResult(input), eventSequence: 3 }
            : terminalModelResult(input)
        }),
      runToolBatchStep: input =>
        step(() => {
          toolInputs.push(input)

          return { ...toolBatchResult(input), eventSequence: 5 }
        }),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(toolInputs[0]?.eventSequence).toBe(3)
    expect(modelStates[1]?.eventSequence).toBe(5)
  })

  it('waits for HITL input and reruns tool batch with responses', async () => {
    const modelStates: Array<SerializableWorkflowState> = []
    const toolInputs: Array<VercelAgentWorkflowToolBatchStepInput> = []
    const awaitedInputs: Array<unknown> = []
    let closeCount = 0

    const awaitingInput = {
      hookToken: 'hook-1',
      requests: ['request-approval'],
      messages: ['assistant-1'],
      usage: { turns: 1 },
      turns: 1,
      eventSequence: 7
    }

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => {
          modelStates.push(input.state)

          return input.state.turn === 1 ? toolModelResult(input) : terminalModelResult(input)
        }),
      runToolBatchStep: input =>
        step(() => {
          toolInputs.push(input)

          return input.hitlResponses?.[0] === 'approved'
            ? { ...toolBatchResult(input), eventSequence: 9 }
            : {
                ...toolBatchResult(input),
                usage: { turns: 1, subagentTurns: 3 },
                awaitingInput,
                eventSequence: 5
              }
        }),
      awaitInput: input =>
        step(() => {
          awaitedInputs.push(input)
          expect(closeCount).toBe(0)

          return 'approved'
        }),
      closeStream: () =>
        step(() => {
          closeCount += 1
        }),
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(result).toMatchObject({ turns: 2 })
    expect(awaitedInputs).toEqual([awaitingInput])
    expect(toolInputs.map(input => input.hitlResponses)).toEqual([[], ['approved']])
    expect(toolInputs.map(input => input.usage)).toEqual([
      { turns: 1 },
      { turns: 1, subagentTurns: 3 }
    ])
    expect(toolInputs.map(input => input.eventSequence)).toEqual([0, 7])
    expect(modelStates[1]?.usage).toEqual({ turns: 1, subagentTurns: 3 })
    expect(closeCount).toBe(1)
  })

  it('appends HITL responses in order without aliasing prior tool-batch snapshots', async () => {
    const receivedHitlResponses: Array<ReadonlyArray<unknown>> = []
    const suppliedArrays: Array<ReadonlyArray<unknown>> = []
    const firstApproval = { decision: 'approved' }
    const secondApproval = { decision: 'retry' }
    let toolBatchRound = 0

    const awaiting = (hookToken: string, eventSequence: number) => ({
      hookToken,
      requests: [`request-${hookToken}`],
      messages: ['assistant-1'],
      usage: { turns: 1 },
      turns: 1,
      eventSequence
    })

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => (input.state.turn === 1 ? toolModelResult(input) : terminalModelResult(input))),
      runToolBatchStep: input =>
        step(() => {
          toolBatchRound += 1
          const snapshot = input.hitlResponses ?? []
          receivedHitlResponses.push(snapshot.slice())
          suppliedArrays.push(snapshot)

          // A hostile host can mutate a readonly-typed array at the JavaScript boundary.
          Object.assign(snapshot, { 0: 'host-mutated' })

          if (toolBatchRound === 1) {
            return {
              ...toolBatchResult(input),
              awaitingInput: awaiting('hook-1', 3),
              eventSequence: 3
            }
          }

          if (toolBatchRound === 2) {
            return {
              ...toolBatchResult(input),
              awaitingInput: awaiting('hook-2', 5),
              eventSequence: 5
            }
          }

          return { ...toolBatchResult(input), eventSequence: 9 }
        }),
      awaitInput: input =>
        step(() => (input.hookToken === 'hook-1' ? firstApproval : secondApproval)),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(toolBatchRound).toBe(3)
    expect(receivedHitlResponses).toEqual([[], [firstApproval], [firstApproval, secondApproval]])
    expect(suppliedArrays[0]).not.toBe(suppliedArrays[1])
    expect(suppliedArrays[1]).not.toBe(suppliedArrays[2])
    expect(suppliedArrays).toEqual([
      ['host-mutated'],
      ['host-mutated'],
      ['host-mutated', secondApproval]
    ])
    expect(receivedHitlResponses[1]?.[0]).toBe(firstApproval)
    expect(receivedHitlResponses[2]?.[1]).toBe(secondApproval)
  })

  it('passes each resume the requests of the pause it resumes', async () => {
    const received: Array<ReadonlyArray<unknown> | undefined> = []
    let round = 0

    const awaiting = (hookToken: string, requests: ReadonlyArray<string>) => ({
      hookToken,
      requests,
      messages: ['assistant-1'],
      usage: { turns: 1 },
      turns: 1
    })

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => (input.state.turn === 1 ? toolModelResult(input) : terminalModelResult(input))),
      runToolBatchStep: input =>
        step(() => {
          round += 1
          received.push(input.awaitingRequests)

          if (round === 1) {
            return {
              ...toolBatchResult(input),
              awaitingInput: awaiting('hook-1', ['approval:a', 'approval:b'])
            }
          }

          if (round === 2) {
            return { ...toolBatchResult(input), awaitingInput: awaiting('hook-2', ['approval:b']) }
          }

          return toolBatchResult(input)
        }),
      awaitInput: input => step(() => `answer-${input.hookToken}`),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(received).toEqual([undefined, ['approval:a', 'approval:b'], ['approval:b']])
  })

  it('fails when awaiting input without handler', async () => {
    const errors: Array<unknown> = []

    const awaitingInput = {
      hookToken: 'hook-1',
      requests: ['request-approval'],
      messages: ['assistant-1'],
      usage: { turns: 1 },
      turns: 1,
      eventSequence: 7
    }

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input => step(() => toolModelResult(input)),
      runToolBatchStep: input =>
        step(() => ({
          ...toolBatchResult(input),
          usage: { turns: 1, subagentTurns: 3 },
          awaitingInput
        })),
      closeStream: emptyStep,
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    const expectedResultFields = {
      turn: 1,
      awaitingInput,
      state: {
        request: 'request-1',
        messages: ['request-1', 'assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
        createdMessages: ['assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
        usage: { turns: 1, subagentTurns: 3 },
        turn: 1,
        eventSequence: 7
      }
    }

    expect(result._tag).toBe('AwaitInputFailed')
    expect(result).toMatchObject(expectedResultFields)
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('no awaitInput handler')
  })

  it('delegates model step failures without calling the success close', async () => {
    const error = new Error('model failed')
    const errors: Array<unknown> = []
    let closeCount = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: () => failStep(error),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: () =>
        step(() => {
          closeCount += 1
        }),
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result).toEqual(
      VercelAgentWorkflowRunResult.ModelStepFailed({
        turn: 1,
        error,
        state: { request: 'request-1', createdMessages: [], turn: 1, eventSequence: 0 }
      })
    )
    expect(errors).toEqual([error])
    expect(closeCount).toBe(0)
  })

  it('preserves non-Error model step rejections by identity', async () => {
    const error = { reason: 'model-denied' }
    const errors: Array<unknown> = []

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: () => failStep(error),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result).toEqual(
      VercelAgentWorkflowRunResult.ModelStepFailed({
        turn: 1,
        error,
        state: { request: 'request-1', createdMessages: [], turn: 1, eventSequence: 0 }
      })
    )
    expect(errors).toEqual([error])
    expect(errors[0]).toBe(error)
  })

  it('preserves the original failure when writeError also fails', async () => {
    const error = new Error('model failed')

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: () => failStep(error),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: () => failStep(new Error('error writer failed'))
    })

    const expectedResultFields = { error }
    expect(result._tag).toBe('ModelStepFailed')
    expect(result).toMatchObject(expectedResultFields)
  })

  it('retries model steps when policy allows', async () => {
    const errors: Array<unknown> = []
    let modelAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      modelStepRetry: { maxAttempts: 2 },
      runModelStep: input =>
        step(() => {
          modelAttempts += 1

          if (modelAttempts === 1) {
            throw new Error('transient model failure')
          }

          return terminalModelResult(input)
        }),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result._tag).toBe('Completed')
    expect(modelAttempts).toBe(2)
    expect(errors).toEqual([])
  })

  it('keeps step retries disabled by default', async () => {
    const error = new Error('model failed')
    const errors: Array<unknown> = []
    let modelAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: () =>
        step(() => {
          modelAttempts += 1
          throw error
        }),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result._tag).toBe('ModelStepFailed')
    expect(modelAttempts).toBe(1)
    expect(errors).toEqual([error])
  })

  it('retries tool batch steps with the same event sequence', async () => {
    const toolInputs: Array<VercelAgentWorkflowToolBatchStepInput> = []
    let toolAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      maxSteps: 2,
      toolBatchStepRetry: { maxAttempts: 2 },
      runModelStep: input =>
        step(() =>
          input.state.turn === 1
            ? { ...toolModelResult(input), eventSequence: 3 }
            : terminalModelResult(input)
        ),
      runToolBatchStep: input =>
        step(() => {
          toolAttempts += 1
          toolInputs.push(input)

          if (toolAttempts === 1) {
            throw new Error('transient tool failure')
          }

          return { ...toolBatchResult(input), eventSequence: 5 }
        }),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(toolInputs.map(input => input.eventSequence)).toEqual([3, 3])
  })

  it('replays background admission receipts through tool batch retry without completion or usage', async () => {
    const modelStates: Array<SerializableWorkflowState> = []
    const receipts = new Map<string, { readonly version: 1; readonly executionId: string }>()
    let physicalLaunches = 0
    let toolAttempts = 0

    // Host-owned idempotent admission: retry recovers the same receipt instead of relaunching.
    const accept = (callId: string) => {
      const existing = receipts.get(callId)

      if (existing !== undefined) return existing
      physicalLaunches += 1
      const receipt = { version: 1 as const, executionId: `owner:${callId}` }
      receipts.set(callId, receipt)

      return receipt
    }

    const acknowledgement = (callId: string) => ({
      _tag: 'ToolResult',
      toolCallId: callId,
      content: 'accepted',
      acceptance: accept(callId)
    })

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      maxSteps: 2,
      toolBatchStepRetry: { maxAttempts: 2 },
      runModelStep: input =>
        step(() => {
          modelStates.push(input.state)

          return input.state.turn === 1 ? toolModelResult(input) : terminalModelResult(input)
        }),
      runToolBatchStep: input =>
        step(() => {
          toolAttempts += 1
          const messages = input.calls.map(call => acknowledgement(String(call)))

          if (toolAttempts === 1) {
            throw new Error('step response lost after durable admission')
          }

          return { messages, createdMessages: [...input.createdMessages, ...messages] }
        }),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result._tag).toBe('Completed')
    expect(result).toMatchObject({ turns: 2 })
    expect(toolAttempts).toBe(2)
    expect(physicalLaunches).toBe(2)
    expect(modelStates[1]).toEqual({
      request: 'request-1',
      messages: [
        'request-1',
        'assistant-1',
        acknowledgement('tool-1-a'),
        acknowledgement('tool-1-b')
      ],
      createdMessages: ['assistant-1', acknowledgement('tool-1-a'), acknowledgement('tool-1-b')],
      // Acceptance carries no nested usage; only the model usage is retained.
      usage: { turns: 1 },
      turn: 2,
      eventSequence: 0
    })
    expect(JSON.parse(JSON.stringify(modelStates[1]))).toEqual(modelStates[1])
  })

  it('preserves accumulated usage when a resumed tool batch fails', async () => {
    const error = new Error('resumed tools failed')

    const awaitingInput = {
      hookToken: 'hook-1',
      requests: ['request-approval'],
      messages: ['assistant-1'],
      usage: { turns: 1 },
      turns: 1,
      eventSequence: 7
    }

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input => step(() => toolModelResult(input)),
      runToolBatchStep: input =>
        input.hitlResponses?.[0] === 'approved'
          ? failStep(error)
          : step(() => ({
              ...toolBatchResult(input),
              usage: { turns: 1, subagentTurns: 3 },
              awaitingInput
            })),
      awaitInput: () => step(() => 'approved'),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    const expectedResultFields = {
      turn: 1,
      error,
      state: {
        request: 'request-1',
        messages: ['request-1', 'assistant-1'],
        createdMessages: ['assistant-1'],
        usage: { turns: 1, subagentTurns: 3 },
        turn: 1,
        eventSequence: 7
      }
    }

    expect(result._tag).toBe('ToolBatchStepFailed')
    expect(result).toMatchObject(expectedResultFields)
  })

  it('preserves partial tool usage returned with a captured batch failure', async () => {
    const error = new Error('tools failed after partial progress')

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input => step(() => toolModelResult(input)),
      runToolBatchStep: input =>
        step(() => ({
          ...toolBatchResult(input),
          usage: { turns: 1, subagentTurns: 4 },
          eventSequence: 11,
          failure: error
        })),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    const expectedResultFields = {
      error,
      state: {
        messages: ['request-1', 'assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
        createdMessages: ['assistant-1', 'result-tool-1-a', 'result-tool-1-b'],
        usage: { turns: 1, subagentTurns: 4 },
        eventSequence: 11
      }
    }

    expect(result._tag).toBe('ToolBatchStepFailed')
    expect(result).toMatchObject(expectedResultFields)
  })

  it('preserves model usage when the initial tool batch fails', async () => {
    const error = new Error('tools failed')

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input =>
        step(() => ({
          ...toolModelResult(input),
          usage: { turns: 1, subagentTurns: 2 },
          eventSequence: 9
        })),
      runToolBatchStep: () => failStep(error),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    expect(result).toEqual(
      VercelAgentWorkflowRunResult.ToolBatchStepFailed({
        turn: 1,
        error,
        state: {
          request: 'request-1',
          messages: ['request-1', 'assistant-1'],
          createdMessages: ['assistant-1'],
          usage: { turns: 1, subagentTurns: 2 },
          turn: 1,
          eventSequence: 9
        }
      })
    )
  })

  it('retries the close step by default', async () => {
    const errors: Array<unknown> = []
    let closeAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input => step(() => terminalModelResult(input)),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: () =>
        step(() => {
          closeAttempts += 1

          if (closeAttempts === 1) throw new Error('close step completion lost')
        }),
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result._tag).toBe('Completed')
    expect(closeAttempts).toBe(2)
    expect(errors).toEqual([])
  })

  it('closes once when closeStreamRetry opts out of the default retry', async () => {
    const error = new Error('close failed')
    let closeAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      closeStreamRetry: noWorkflowStepRetry,
      runModelStep: input => step(() => terminalModelResult(input)),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: () => {
        closeAttempts += 1

        return failStep(error)
      },
      writeError: emptyStep
    })

    expect(result._tag).toBe('CloseStreamFailed')
    expect(closeAttempts).toBe(1)
  })

  it('writes close errors after every close attempt fails', async () => {
    const error = new Error('close failed')
    const errors: Array<unknown> = []
    let closeAttempts = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      runModelStep: input => step(() => terminalModelResult(input)),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: () => {
        closeAttempts += 1

        return failStep(error)
      },
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result).toEqual(
      VercelAgentWorkflowRunResult.CloseStreamFailed({
        turns: 1,
        error,
        state: {
          request: 'request-1',
          messages: ['request-1', 'assistant-1'],
          createdMessages: ['assistant-1'],
          usage: { turns: 1 },
          turn: 1,
          eventSequence: 0
        }
      })
    )
    expect(closeAttempts).toBe(defaultCloseStreamRetry.maxAttempts)
    expect(errors).toEqual([error])
  })

  it('writes max-step error when loop does not terminate', async () => {
    const errors: Array<unknown> = []

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      maxSteps: 2,
      runModelStep: input => step(() => toolModelResult(input)),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: value =>
        step(() => {
          errors.push(value)
        })
    })

    expect(result._tag).toBe('MaxTurnsExceeded')
    expect(result).toMatchObject({ maxTurns: 2 })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(Error)
    expect(String(errors[0])).toContain('exceeded max turns: 2')
  })

  it.each([
    [0, 1],
    [-1, 1],
    [1.9, 1]
  ])('normalizes finite max steps (%s) to %s', async (configured, expectedSteps) => {
    let modelStepsRun = 0

    const result = await runWorkflow({
      input: { request: 'request-1', context: 'ctx-1' },
      maxSteps: configured,
      runModelStep: input =>
        step(() => {
          modelStepsRun += 1

          return toolModelResult(input)
        }),
      runToolBatchStep: input => step(() => toolBatchResult(input)),
      closeStream: emptyStep,
      writeError: emptyStep
    })

    const expectedResultFields = { maxTurns: expectedSteps }
    expect(result._tag).toBe('MaxTurnsExceeded')
    expect(result).toMatchObject(expectedResultFields)
    expect(modelStepsRun).toBe(expectedSteps)
  })

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'normalizes non-finite max steps (%s) to the default',
    async configured => {
      let modelStepsRun = 0

      const result = await runWorkflow({
        input: { request: 'request-1', context: 'ctx-1' },
        maxSteps: configured,
        runModelStep: input =>
          step(() => {
            modelStepsRun += 1

            return modelStepsRun === 2 ? terminalModelResult(input) : toolModelResult(input)
          }),
        runToolBatchStep: input => step(() => toolBatchResult(input)),
        closeStream: emptyStep,
        writeError: emptyStep
      })

      expect(result._tag).toBe('Completed')
      expect(result).toMatchObject({ turns: 2 })
      expect(modelStepsRun).toBe(2)
    }
  )
})

describe('settleWorkflowStep', () => {
  it('captures success and failure without throwing', async () => {
    const error = new Error('nope')

    await expect(settleWorkflowStep(Promise.resolve('ok'))).resolves.toEqual(
      WorkflowStepResult.Success({ value: 'ok' })
    )
    await expect(settleWorkflowStep(Promise.reject(error))).resolves.toEqual(
      WorkflowStepResult.Failure({ error })
    )
  })
})

describe('retryWorkflowStep', () => {
  it.each([
    [0.9, 1],
    [1.9, 1],
    [2.9, 2]
  ])('floors finite retry attempts (%s) to %s', async (maxAttempts, expectedAttempts) => {
    let attempts = 0

    await expect(
      retryWorkflowStep(
        () =>
          step(() => {
            attempts += 1
            throw new Error('failed')
          }),
        { maxAttempts }
      )
    ).rejects.toThrow('failed')

    expect(attempts).toBe(expectedAttempts)
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'normalizes invalid retry attempts (%s) to one attempt',
    async maxAttempts => {
      let attempts = 0

      await expect(
        retryWorkflowStep(
          () =>
            step(() => {
              attempts += 1
              throw new Error('failed')
            }),
          { maxAttempts }
        )
      ).rejects.toThrow('failed')

      expect(attempts).toBe(1)
    }
  )
})
