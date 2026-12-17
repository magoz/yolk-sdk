import { expect, it } from 'vitest'
import {
  defaultRunOptions,
  liveInputs,
  parseRunArgs,
  liveInCiMessage,
  ownerApprovalRequiredMessage
} from '../connector-conformance-internal.ts'
import { fastmailRunner } from '../run-fastmail-conformance.ts'

it('gates live Fastmail checks on approval, practice IDs, credentials and a non-CI environment', () => {
  const args = ['--live', '--account', 'practice']
  const approved = [...args, '--owner-approved']
  const env = { FASTMAIL_API_TOKEN: 'synthetic-practice-key' }
  expect(parseRunArgs(fastmailRunner, [], {})).toEqual(defaultRunOptions)
  expect(() => parseRunArgs(fastmailRunner, args, {})).toThrow(ownerApprovalRequiredMessage)
  expect(() => parseRunArgs(fastmailRunner, approved, { CI: 'false' })).toThrow(liveInCiMessage)
  expect(
    liveInputs(fastmailRunner, parseRunArgs(fastmailRunner, approved, {}), env)
  ).toHaveProperty('refusal')

  const options = parseRunArgs(
    fastmailRunner,
    [...approved, '--message-id=Mpractice', '--thread-id=Tpractice'],
    {}
  )

  expect(liveInputs(fastmailRunner, options, {})).toHaveProperty('refusal')
  expect(liveInputs(fastmailRunner, options, env)).not.toHaveProperty('refusal')
  expect(fastmailRunner.cases.every(c => c.safety === 'read')).toBe(true)
})
