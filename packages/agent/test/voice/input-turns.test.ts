import { describe, expect, it } from '@effect/vitest'
import { makeVoiceInputTurns } from '../../src/voice/browser/index.ts'

describe('microphone turns', () => {
  it('only lends a final to one call in its first response, even across replay', () => {
    const turns = makeVoiceInputTurns()
    expect(turns.take('injected')).toBeUndefined()
    turns.heard('a', '  book blue ')
    const first = turns.take('one')
    expect(first?.transcript).toBe('book blue')
    turns.heard('a', 'book twice')
    expect(turns.take('two')).toBeUndefined()
    turns.endResponse()
    expect(first?.current()).toBe(true)
    turns.heard('b', 'red instead')
    expect(first?.current()).toBe(false)
    expect(turns.take('one')).toBeUndefined()
    const replacement = turns.take('three')
    expect(replacement?.transcript).toBe('red instead')
    turns.interrupt()
    expect(replacement?.current()).toBe(false)
  })

  it('expires unused speech on a conversational answer, silence or barge-in', () => {
    const turns = makeVoiceInputTurns()
    turns.heard('a', 'hello')
    turns.endResponse()
    expect(turns.take('after')).toBeUndefined()
    turns.heard('b', 'old')
    turns.heard('c', ' ')
    expect(turns.take('silent')).toBeUndefined()
    turns.heard('d', 'old')
    turns.interrupt()
    expect(turns.take('late')).toBeUndefined()
  })
})
