import { describe, expect, it } from 'vitest'
import { runVercelAgentWorkflow } from '../src/workflow.ts'

// The platform saves step inputs, step results and the run result as they are, and a run can
// outlive the deployment that started it. Nothing encodes them, so their names in code are the
// saved names (ADR 0026): these strings are what canary.196 saved. Never edit them.
describe('workflow state saved names', () => {
  it('passes and returns state under the recorded names', async () => {
    const saved: Array<string> = []

    const result = await runVercelAgentWorkflow({
      input: { request: 'request', context: 'context' },
      runModelStep: input => {
        saved.push(JSON.stringify(input))

        return Promise.resolve({
          done: input.state.turn === 2,
          messages: ['request', 'answer'],
          createdMessages: ['answer'],
          toolCalls: input.state.turn === 2 ? [] : ['call'],
          usage: 'usage',
          turn: input.state.turn,
          eventSequence: 3
        })
      },
      runToolBatchStep: input => {
        saved.push(JSON.stringify(input))

        return Promise.resolve(
          input.awaitingRequests === undefined
            ? {
                messages: [],
                createdMessages: ['answer'],
                awaitingInput: {
                  hookToken: 'hook',
                  requests: ['request'],
                  messages: ['answer'],
                  usage: 'usage',
                  turns: 1,
                  eventSequence: 4
                }
              }
            : { messages: ['result'], createdMessages: ['answer', 'result'], eventSequence: 5 }
        )
      },
      awaitInput: input => {
        saved.push(JSON.stringify(input))

        return Promise.resolve('approved')
      },
      closeStream: () => Promise.resolve(),
      writeError: () => Promise.resolve()
    })

    saved.push(JSON.stringify(result))

    expect(saved).toEqual([
      '{"context":"context","state":{"request":"request","createdMessages":[],"turn":1,"eventSequence":0}}',
      '{"context":"context","request":"request","calls":["call"],"createdMessages":["answer"],"hitlResponses":[],"usage":"usage","turn":1,"eventSequence":3}',
      '{"hookToken":"hook","requests":["request"],"messages":["answer"],"usage":"usage","turns":1,"eventSequence":4}',
      '{"context":"context","request":"request","calls":["call"],"createdMessages":["answer"],"hitlResponses":["approved"],"usage":"usage","turn":1,"eventSequence":4,"awaitingRequests":["request"]}',
      '{"context":"context","state":{"request":"request","messages":["request","answer","result"],"createdMessages":["answer","result"],"usage":"usage","turn":2,"eventSequence":5}}',
      '{"turns":2,"state":{"request":"request","messages":["request","answer"],"createdMessages":["answer"],"usage":"usage","turn":2,"eventSequence":3},"_tag":"Completed"}'
    ])
  })
})
