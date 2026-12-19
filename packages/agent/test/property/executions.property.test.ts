import { Arbitrary, Effect, Predicate, Schema } from 'effect'
import { expect, it } from '@effect/vitest'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import type { DriverFactory, Model } from '@yolk-sdk/model-testing/model'
import {
  checkModel,
  edgePaths,
  fixtureCommands,
  propertySeeds,
  runModel
} from '@yolk-sdk/model-testing/run'
import { AgentEnd, LLMStreamStart, LLMTextDelta, zeroAgentUsage } from '@yolk-sdk/agent/protocol'
import { initialAgentClientState, reduceAgentEvents } from '../../src/client'
import { propertyRuns, propertyTimeout } from './property-options'

const attempt = {
  turn: Schema.Literals([1, 2, 3]),
  slot: Schema.Literals(['a', 'b', 'c'])
}

const Command = Schema.Union([
  Schema.TaggedStruct('Start', attempt),
  Schema.TaggedStruct('Delta', attempt),
  Schema.TaggedStruct('End', {})
])

type Command = typeof Command.Type

type Response = { readonly _tag: 'Recorded' | 'Appended' | 'Ignored' }

type Entry = {
  readonly id: string
  readonly turn: number
  readonly status: 'Live' | 'Settled' | 'Superseded'
}

type State = { readonly ended: boolean; readonly entries: readonly Entry[] }

// For one run the highest observed turn owns the stream. An unseen attempt at that turn
// takes over, including when a resumed reader first sees a delta. A terminal seals the run.
const model: Model<State, Command, Response, State> = {
  initial: { ended: false, entries: [] },
  observe: state => state,
  label: state =>
    state.ended ? 'ended' : state.entries.some(e => e.status === 'Superseded') ? 'retried' : 'open',
  step: ({ ended, entries }, command) => {
    if (!('turn' in command)) {
      return {
        state: {
          ended: true,
          entries: entries.map(e => (e.status === 'Live' ? { ...e, status: 'Settled' } : e))
        },
        response: { _tag: 'Recorded' }
      }
    }

    const { turn, slot } = command
    const id = `${turn}:${slot}`
    const known = entries.find(e => e.id === id)
    const live = known ? known.status === 'Live' : !ended && entries.every(e => e.turn <= turn)

    const update = (e: Entry): Entry =>
      !live || e.status !== 'Live'
        ? e
        : {
            ...e,
            status: e.turn === turn ? 'Superseded' : 'Settled'
          }

    return {
      state: {
        ended,
        entries: known
          ? entries
          : [...entries.map(update), { id, turn, status: live ? 'Live' : 'Settled' }]
      },
      response: {
        _tag: Predicate.isTagged(command, 'Start') ? 'Recorded' : live ? 'Appended' : 'Ignored'
      }
    }
  }
}

const driver: DriverFactory<Command, Response, State, never, never> = Effect.sync(() => {
  let state = initialAgentClientState
  let sequence = 0

  return {
    send: command =>
      Effect.sync((): Response => {
        const identity = { streamId: 'run', eventId: String(++sequence) }

        if (!('turn' in command)) {
          state = reduceAgentEvents(
            [AgentEnd.make({ ...identity, messages: [], usage: zeroAgentUsage, turns: 3 })],
            state
          )

          return { _tag: 'Recorded' }
        }

        const tagged = { ...identity, executionId: `${command.turn}:${command.slot}` }

        if (Predicate.isTagged(command, 'Start')) {
          state = reduceAgentEvents([LLMStreamStart.make({ ...tagged, turn: command.turn })], state)

          return { _tag: 'Recorded' }
        }

        const text = `[${sequence}]`
        state = reduceAgentEvents(
          [LLMTextDelta.make({ ...tagged, executionTurn: command.turn, text })],
          state
        )

        return { _tag: state.text.endsWith(text) ? 'Appended' : 'Ignored' }
      }),
    read: Effect.sync(() => ({
      ended: state.executions?.some(run => run.ended) ?? false,
      entries:
        state.executions?.flatMap(run =>
          run.executions.map(({ executionId, turn, status }) => ({ id: executionId, turn, status }))
        ) ?? []
    }))
  }
})

const runs = Math.max(200, propertyRuns)

it.effect('checks every execution routing edge for two turns with two attempts each', () =>
  Effect.gen(function* () {
    const choices: Command[] = [{ _tag: 'End' }]

    for (const turn of [1, 2] as const)
      for (const slot of ['a', 'b'] as const)
        choices.push({ _tag: 'Start', turn, slot }, { _tag: 'Delta', turn, slot })

    const paths = edgePaths(model, { choices: () => choices })

    for (const path of paths) yield* runModel(model, driver, path)
    expect(paths.length).toBe(1_602)
  })
)

it.effect(
  'routes redelivered starts and late deltas across retries and termination',
  () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      for (const seed of propertySeeds(540)) {
        yield* checkModel(
          model,
          driver,
          Arbitrary.array(Arbitrary.schema(Command), { minLength: 1, maxLength: 20 }),
          {
            seed,
            // Removing the ended-run guard let a resumed delta reopen a finished stream.
            regressions: [
              yield* fixtureCommands(
                Command,
                '[{"_tag":"End"},{"_tag":"Delta","turn":2,"slot":"a"}]'
              )
            ],
            size: 40,
            runs,
            coverage
          }
        )
      }

      yield* assertCoverage(coverage, {
        commands: ['Start', 'Delta', 'End'],
        responses: ['Delta->Appended', 'Delta->Ignored'],
        states: ['open', 'retried', 'ended']
      })
    }),
  propertyTimeout(runs)
)
