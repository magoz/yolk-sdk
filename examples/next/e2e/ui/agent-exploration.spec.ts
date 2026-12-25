import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { Effect, Option, Predicate, Schema } from 'effect'
import {
  AgentEnd,
  AgentEvent,
  AgentMessage,
  AgentStart,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantTextPart,
  contentText,
  zeroAgentUsage
} from '@yolk-sdk/agent/protocol'
import { expect, test } from '../fixtures'

const encodeEvent = (event: AgentEvent) =>
  Effect.runSync(Schema.encodeEffect(Schema.fromJsonString(AgentEvent))(event))

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      messages: Schema.Array(AgentMessage)
    })
  )
)

const Outcome = Schema.Literals(['finish', 'stop', 'drop', 'drain'])

type Outcome = typeof Outcome.Type

// Every scripted message is one text block. Keep roles in the comparison with wire history.
const history = (message: AgentMessage) => {
  if (Predicate.isTagged(message, 'User'))
    return { role: 'user', text: contentText(message.content) }

  if (Predicate.isTagged(message, 'Assistant')) {
    const [part] = message.parts

    if (message.parts.length === 1 && Predicate.isTagged(part, 'Text'))
      return { role: 'assistant', text: contentText(part.content) }
  }

  throw new Error(`Unexpected exploration message: ${message._tag}`)
}

test.skip(process.env.E2E_BOMBADIL !== '1', 'Opt in with pnpm test:e2e:explore')

test('generated sends, Stops and transport failures preserve the transcript', async ({
  authedContext,
  playwright,
  explorationReplay: replay,
  baseURL
}, info) => {
  test.setTimeout(90_000)

  if (!baseURL || new URL(baseURL).hostname !== 'localhost') throw new Error('Expected local e2e')

  if (replay !== undefined && !isAbsolute(replay)) throw new Error('Expected absolute replay path')
  const profile = await mkdtemp(join(tmpdir(), 'yolk-explore-'))

  try {
    const context = await playwright.chromium.launchPersistentContext(profile, {
      args: [
        '--remote-debugging-port=0',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'
      ]
    })

    try {
      await context.addCookies(await authedContext.cookies())
      const [page] = context.pages()

      if (!page) throw new Error('Missing Chromium tab')

      const requests: Array<Array<ReturnType<typeof history>>> = []
      const outcomes: Outcome[] = []
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))

      // The local Next server proxies analytics to an external host. Block it before navigation.
      await context.route(
        url => url.pathname === '/ph' || url.pathname.startsWith('/ph/'),
        route => route.abort('blockedbyclient')
      )

      // Hold each HTTP response until the generator chooses a finish, network loss or Stop.
      // Stop cancels the fetch before any bytes arrive; this does not exercise mid-stream abort.
      await page.route('**/api/agent', async route => {
        const { messages } = Option.getOrThrow(decodeRequest(route.request().postData()))
        requests.push(messages.map(history))
        const index = requests.length

        const detail = await page.evaluate(
          () =>
            new Promise<string>(resolve => {
              const data = document.documentElement.dataset

              if (data.draining) return resolve('drain')
              data.pending = 'yes'
              document.addEventListener(
                'exploration-settle',
                event => {
                  delete data.pending

                  if (event instanceof CustomEvent) resolve(String(event.detail))
                },
                { once: true }
              )
            })
        )

        const outcome = Option.getOrThrow(Schema.decodeUnknownOption(Outcome)(detail))
        outcomes.push(outcome)

        if (outcome === 'drop') return route.abort('connectionreset')

        const message = AssistantAgentMessage.make({
          parts: [AssistantTextPart.make({ content: `Exploration answer ${index}` })]
        })

        const events = [
          AgentStart.make({}),
          AssistantMessageEvent.make({ message }),
          AgentEnd.make({ messages: [message], turns: 1, usage: zeroAgentUsage })
        ]

        await route.fulfill({
          contentType: 'application/x-ndjson',
          body: `${events.map(event => encodeEvent(event)).join('\n')}\n`
        })
      })

      await page.goto(`${baseURL}/agent/next`)
      await expect(page.getByLabel('Agent prompt')).toBeEnabled({ timeout: 30_000 })

      const observer = await page.getByLabel('Agent prompt').evaluateHandle((field, replaying) => {
        if (!(field instanceof HTMLTextAreaElement) || !field.form)
          throw new Error('Missing prompt form')

        if (replaying) document.documentElement.dataset.replay = 'yes'
        const submitted: string[] = []
        field.form.addEventListener('submit', () => submitted.push(field.value), true)

        return () => submitted
      }, Boolean(replay))

      const port = Number(
        (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]
      )

      if (!Number.isInteger(port) || port < 1 || port > 65_535)
        throw new Error('Invalid Chromium port')

      const trace = info.outputPath('agent.bin')

      try {
        await promisify(execFile)(
          // The npm launcher uses spawnSync. Give the timeout the native process directly.
          join(
            process.cwd(),
            'node_modules/@antithesishq/bombadil/binaries',
            `bombadil-${process.platform}-${process.arch}`
          ),
          [
            'browser',
            'test-external',
            '--remote-debugger',
            `http://127.0.0.1:${port}`,
            page.url(),
            'e2e/bombadil/agent.ts',
            '--no-screenshots',
            '--output-path',
            trace,
            ...(replay ? ['--reproduce', replay] : ['--time-limit', '12s', '--exit-on-violation'])
          ],
          { timeout: 45_000, env: { HOME: profile, NODE_ENV: 'test' } }
        )

        await page.evaluate(() => {
          document.documentElement.dataset.draining = 'yes'
          document.dispatchEvent(new CustomEvent('exploration-settle', { detail: 'drain' }))
        })
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
        const submitted = await observer.evaluate(read => read())
        expect(errors).toEqual([])
        expect(new Set(submitted).size).toBe(submitted.length)
        expect(requests).toHaveLength(submitted.length)
        expect(outcomes).toHaveLength(submitted.length)
        expect(new Set(outcomes.filter(outcome => outcome !== 'drain'))).toEqual(
          new Set(['finish', 'stop', 'drop'])
        )

        const expected: Array<ReturnType<typeof history>> = []

        for (const [i, turn] of submitted.entries()) {
          expected.push({ role: 'user', text: turn })
          expect(requests[i]).toEqual(expected)

          if (outcomes[i] === 'finish' || outcomes[i] === 'drain')
            expected.push({ role: 'assistant', text: `Exploration answer ${i + 1}` })
        }

        // Each scripted message renders as one Markdown paragraph. Exclude unsent drafts.
        const transcript = page
          .getByRole('main')
          .getByRole('paragraph')
          .filter({ hasText: 'Exploration' })

        await expect(transcript).toHaveText(expected.map(item => item.text))
      } finally {
        const submitted = await observer.evaluate(read => read()).catch(() => null)
        await writeFile(
          info.outputPath('observations.json'),
          JSON.stringify({ submitted, requests, outcomes, errors })
        )
      }
    } finally {
      await context.close()
    }
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
})
