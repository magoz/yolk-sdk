import { always } from '@antithesishq/bombadil'
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser'

// Only drive the local playground composer. React tracks the textarea's own value setter.
const composer = extract(({ document }) => {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent prompt"]')
  const data = document.documentElement.dataset

  const steps: readonly string[] =
    document.querySelector('main')?.innerText.match(/Exploration turn \d+\b/gu) ?? []

  return {
    replay: data.replay === 'yes',
    pending: data.pending === 'yes',
    ready: Boolean(field?.form?.querySelector('button[type="submit"]')),
    draft: Boolean(field?.value),
    duplicate: steps.find((step, index) => steps.indexOf(step) !== index) ?? null
  }
})

export const uniqueSteps = always(() => composer.current.duplicate === null)

const edit = registerCustomAction('edit', async (document, window) => {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent prompt"]')

  if (!field) throw new Error('Missing prompt')

  const deadline = window.performance.now() + 2000

  while (!field.form?.querySelector('button[type="submit"]')) {
    if (window.performance.now() > deadline) throw new Error('Still running before edit')
    await new Promise(resolve => window.requestAnimationFrame(resolve))
  }

  const data = document.documentElement.dataset
  data.step = String(Number(data.step ?? 0) + 1)
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set

  if (!setter) throw new Error('Missing textarea setter')
  setter.call(field, `Exploration turn ${data.step}`)
  field.dispatchEvent(new Event('input', { bubbles: true }))
})

const send = registerCustomAction('send', async document => {
  const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Agent prompt"]')
  field?.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click()
})

const settle = registerCustomAction(
  'settle',
  async (document, window, outcome: 'finish' | 'stop' | 'drop') => {
    const deadline = window.performance.now() + 2000

    while (document.documentElement.dataset.pending !== 'yes') {
      if (window.performance.now() > deadline) throw new Error('Missing intercepted request')
      await new Promise(resolve => window.requestAnimationFrame(resolve))
    }

    if (outcome === 'stop') {
      const field = document.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Agent prompt"]'
      )

      const stop = Array.from(field?.form?.querySelectorAll('button') ?? []).find(
        button => button.textContent?.trim() === 'Stop'
      )

      if (!stop) throw new Error('Missing Stop')
      stop.click()
    }

    document.dispatchEvent(new CustomEvent('exploration-settle', { detail: outcome }))
  }
)

export const explore = actions(() => {
  const state = composer.current
  const outcomes = [settle('finish'), settle('stop'), settle('drop')]

  // Keep the recorded actions available even if the replay is one render behind.
  if (state.replay) return [edit(), send(), ...outcomes, 'Wait']

  if (state.pending) return outcomes

  if (!state.ready) return ['Wait']

  return state.draft ? [send(), send(), edit()] : [edit(), 'Wait']
})
