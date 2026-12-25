import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Data, Deferred, Effect, Layer, Result } from 'effect'
import { HttpClient } from 'effect/http'
import { assert, describe, expect, it } from 'vitest'
import {
  isWireBase64BodyResponse,
  isWireStreamResponse,
  type WireExchange,
  type WireFixture
} from '../../packages/conformance/src/fixture.ts'
import type { WireRecorderApi } from '../../packages/conformance/src/record.ts'
import { makeReplayHttpClient } from '../../packages/conformance/src/replay.ts'
import type { ConformanceReport } from '../../packages/conformance/src/runner.ts'
import {
  microsoftCalendarCreateEventFixture,
  microsoftCalendarListRangeFixture,
  microsoftConformanceCases,
  microsoftConformanceFixtureSeeds,
  microsoftConformanceFixtures,
  microsoftOneDriveCreateFolderFixture,
  microsoftOutlookPagingNextLinkFixture,
  microsoftSharePointSearchSitesFixture,
  microsoftTeamsChatsListMembersFixture,
  microsoftTeamsMeetingTranscriptsFixture
} from '../../packages/connectors/src/microsoft/conformance/index.ts'
import {
  liveInCiMessage,
  nodeRecordingWriter,
  ownerApprovalRequiredMessage,
  recordingContainsAccessToken,
  redactedLiveTokenMarker,
  textContainsAccessToken,
  type CliIo,
  type CliSignal,
  type RecordingWriter,
  type SignalSource
} from '../connector-conformance-internal.ts'
import {
  accessTokenRequiredMessage,
  defaultRunOptions,
  dryRunReport,
  liveAccountRequiredMessage,
  liveCredential,
  liveInputs,
  liveTarget,
  mergedFixtureSeeds,
  microsoftCaseSpecs,
  microsoftRecoveryAdvice,
  parseRunArgs,
  planMicrosoftRun,
  recordedTokenRefusal,
  recordingReviewChecklist,
  recordingRunId,
  recordingsRoot,
  renderFixtureModule,
  renderSeedsModule,
  renderedTokenRefusal,
  sameChatRefusal,
  runMicrosoftInterruptibly,
  runMicrosoftLive,
  runMicrosoftLiveCli,
  stageRecordings,
  staleSharedSeeds,
  type LiveInputs
} from '../run-microsoft-conformance.ts'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../..')

const tsxCli = join(repoRoot, 'node_modules/tsx/dist/cli.mjs')

const runnerScript = join(repoRoot, 'scripts/run-microsoft-conformance.ts')

const readSeedFlags = [
  '--range-start=2026-09-21T00:00:00Z',
  '--range-end=2026-09-28T00:00:00Z',
  '--event=AAMkAGI2-synthetic-event-0001=',
  '--event-start=2026-09-23T12:00:00Z',
  '--attachment-message=AAMkAGI2-synthetic-message-0001=',
  '--paging-folder=AAMkAGI2-synthetic-folder-0001=',
  `--site-query=${microsoftConformanceFixtureSeeds.siteSearchQuery}`,
  `--site=${microsoftConformanceFixtureSeeds.siteId}`,
  `--chat=${microsoftConformanceFixtureSeeds.chatId}`,
  `--send-chat-id=${microsoftConformanceFixtureSeeds.sendChatId}`,
  `--team=${microsoftConformanceFixtureSeeds.teamId}`,
  `--channel=${microsoftConformanceFixtureSeeds.channelId}`,
  `--channel-message=${microsoftConformanceFixtureSeeds.channelMessageId}`,
  `--meeting-join-url=${microsoftConformanceFixtureSeeds.meetingJoinWebUrl}`
]

describe('run-microsoft-conformance arguments', () => {
  it('defaults to a dry run with no writes, no approval, no account, and no seeds', () => {
    expect(parseRunArgs([])).toEqual(defaultRunOptions)
    expect(defaultRunOptions.ownerApproved).toBe(false)
    expect(liveTarget(defaultRunOptions)).toEqual({
      kind: 'live',
      account: 'dry-run',
      allowWrites: 'none',
      allowIrreversible: []
    })
  })

  it('requires --owner-approved and an explicit synthetic --account label with --live', () => {
    expect(() => parseRunArgs(['--live'])).toThrow(ownerApprovalRequiredMessage)
    expect(() => parseRunArgs(['--live', '--account', 'practice'])).toThrow(
      ownerApprovalRequiredMessage
    )
    expect(() => parseRunArgs(['--live', '--owner-approved'])).toThrow(liveAccountRequiredMessage)
    expect(() =>
      parseRunArgs(['--live', '--owner-approved', '--account', 'Example Person'])
    ).toThrow('--account must be a short synthetic label')
    expect(parseRunArgs(['--live', '--owner-approved', '--account', 'practice'])).toMatchObject({
      live: true,
      ownerApproved: true,
      account: 'practice'
    })
    expect(parseRunArgs(['--live', '--help']).help).toBe(true)
  })

  it('refuses --live whenever CI is non-empty, 0 and false included', () => {
    const argv = ['--live', '--owner-approved', '--account', 'practice']

    for (const ci of ['true', '1', '0', 'false']) {
      expect(() => parseRunArgs(argv, { CI: ci }), ci).toThrow(liveInCiMessage)
    }

    expect(parseRunArgs(argv, { CI: '' }).live).toBe(true)
    // A dry run is allowed in CI: it makes no request and reads no credential.
    expect(parseRunArgs([], { CI: 'true' })).toEqual(defaultRunOptions)
  })

  it('reads write policy, record, and seeds from flags over env', () => {
    const options = parseRunArgs(
      [
        '--live',
        '--owner-approved',
        '--account=practice',
        '--allow-writes',
        'reversible',
        '--record',
        '--mailbox',
        'ada@example.test'
      ],
      {
        MICROSOFT_CONFORMANCE_MAILBOX: 'grace@example.test',
        MICROSOFT_CONFORMANCE_DRIVE: ' b!synthetic-drive-0001 ',
        MICROSOFT_CONFORMANCE_EVENT: ''
      }
    )

    expect(options).toEqual({
      live: true,
      help: false,
      record: true,
      ownerApproved: true,
      account: 'practice',
      allowWrites: 'reversible',
      allowIrreversible: [],
      seeds: { mailbox: 'ada@example.test', driveId: 'b!synthetic-drive-0001' }
    })
  })

  it('takes --allow-irreversible only with the exact id of the write-irreversible Teams send', () => {
    const sendCase = 'microsoft.teams.send-chat-message'

    expect(
      parseRunArgs(['--allow-irreversible', sendCase, `--allow-irreversible=${sendCase}`])
        .allowIrreversible
    ).toEqual([sendCase])
    expect(liveTarget(parseRunArgs(['--allow-irreversible', sendCase]))).toEqual({
      kind: 'live',
      account: 'dry-run',
      allowWrites: 'none',
      allowIrreversible: [sendCase]
    })
    // The run id is generated per invocation, never taken from a flag or the environment.
    expect(() => parseRunArgs(['--run-id', 'run-synthetic'])).toThrow('Unknown argument')
    expect(parseRunArgs([], { MICROSOFT_CONFORMANCE_RUN_ID: 'run-synthetic' }).seeds).toEqual({})
  })

  it('rejects unknown flags, bad values, irreversible flags, and --record without --live', () => {
    expect(() => parseRunArgs(['--nope'])).toThrow('Unknown argument')
    expect(() => parseRunArgs(['--mailbox'])).toThrow('requires a value')
    expect(() => parseRunArgs(['--allow-writes=all'])).toThrow('none or reversible')

    // Only the exact id of a write-irreversible case: never a reversible case, a prefix, or `all`.
    for (const caseId of [
      'microsoft.calendar.cancel-semantics',
      'microsoft.teams.send',
      'all',
      'MICROSOFT.TEAMS.SEND-CHAT-MESSAGE'
    ]) {
      expect(() => parseRunArgs(['--allow-irreversible', caseId]), caseId).toThrow(
        '--allow-irreversible takes an exact write-irreversible case id: microsoft.teams.send-chat-message'
      )
    }

    expect(() => parseRunArgs(['--record'])).toThrow('--record requires --live')
  })
})

describe('run-microsoft-conformance plan', () => {
  it('knows every case and its fixture module', () => {
    expect(microsoftCaseSpecs.map(spec => spec.caseId)).toEqual(
      microsoftConformanceCases.map(testCase => testCase.id)
    )
    expect(
      microsoftConformanceCases
        .filter(testCase => testCase.safety === 'write-irreversible')
        .map(testCase => testCase.id)
    ).toEqual(['microsoft.teams.send-chat-message'])
  })

  it('runs only read cases by default and every case with reversible writes', () => {
    const skips = (argv: ReadonlyArray<string>) =>
      planMicrosoftRun(parseRunArgs(argv)).map(entry => [entry.id, entry.skipReason ?? 'runs'])

    expect(skips([])).toEqual([
      ['microsoft.calendar.list-range-returns-events', 'runs'],
      ['microsoft.calendar.timestamp-precision', 'runs'],
      ['microsoft.calendar.create-returns-event-id', 'writes-not-allowed'],
      ['microsoft.calendar.cancel-semantics', 'writes-not-allowed'],
      ['microsoft.outlook.attachments-listing', 'runs'],
      ['microsoft.outlook.attachment-content-id', 'runs'],
      ['microsoft.outlook.paging-next-link', 'runs'],
      ['microsoft.outlook.immutable-id-survives-move', 'writes-not-allowed'],
      ['microsoft.outlook.concurrent-writes-same-message', 'writes-not-allowed'],
      ['microsoft.onedrive.create-folder-roundtrip', 'writes-not-allowed'],
      ['microsoft.onedrive.copy-accepted-monitor', 'writes-not-allowed'],
      ['microsoft.sharepoint.search-finds-site', 'runs'],
      ['microsoft.sharepoint.site-drives-libraries', 'runs'],
      ['microsoft.teams.chats-list-members', 'runs'],
      ['microsoft.teams.chat-messages-paging', 'runs'],
      ['microsoft.teams.team-channels', 'runs'],
      ['microsoft.teams.channel-message-replies', 'runs'],
      ['microsoft.teams.meeting-transcripts', 'runs'],
      ['microsoft.teams.send-chat-message', 'manual-only']
    ])
    // Reversible writes never start the irreversible send; only its exact id does.
    expect(skips(['--allow-writes', 'reversible']).filter(([, skip]) => skip !== 'runs')).toEqual([
      ['microsoft.teams.send-chat-message', 'manual-only']
    ])
    expect(
      skips(['--allow-irreversible', 'microsoft.teams.send-chat-message']).filter(
        ([, skip]) => skip !== 'runs' && skip !== 'writes-not-allowed'
      )
    ).toEqual([])
  })

  it('prints a dry-run plan with safety, skip reasons, and missing seeds', () => {
    const report = dryRunReport(parseRunArgs(['--allow-writes', 'reversible']))

    expect(report.split('\n')).toEqual([
      'DRY RUN: no network request was made and no credential was read. Pass --live --owner-approved --account <label> to run (needs MICROSOFT_ACCESS_TOKEN).',
      'Plan for a live target: allowWrites=reversible',
      'RUN   microsoft.calendar.list-range-returns-events  [read]  needs --range-start, --range-end, --event',
      'RUN   microsoft.calendar.timestamp-precision  [read]  needs --range-start, --range-end, --event, --event-start',
      'RUN   microsoft.calendar.create-returns-event-id  [write-reversible]',
      'RUN   microsoft.calendar.cancel-semantics  [write-reversible]',
      'RUN   microsoft.outlook.attachments-listing  [read]  needs --attachment-message',
      'RUN   microsoft.outlook.attachment-content-id  [read]  needs --attachment-message',
      'RUN   microsoft.outlook.paging-next-link  [read]  needs --paging-folder',
      'RUN   microsoft.outlook.immutable-id-survives-move  [write-reversible]',
      'RUN   microsoft.outlook.concurrent-writes-same-message  [write-reversible]',
      'RUN   microsoft.onedrive.create-folder-roundtrip  [write-reversible]  needs --drive-parent',
      'RUN   microsoft.onedrive.copy-accepted-monitor  [write-reversible]  needs --drive, --drive-parent, --copy-source',
      'RUN   microsoft.sharepoint.search-finds-site  [read]  needs --site-query, --site',
      'RUN   microsoft.sharepoint.site-drives-libraries  [read]  needs --site',
      'RUN   microsoft.teams.chats-list-members  [read]',
      'RUN   microsoft.teams.chat-messages-paging  [read]  needs --chat',
      'RUN   microsoft.teams.team-channels  [read]  needs --team, --channel',
      'RUN   microsoft.teams.channel-message-replies  [read]  needs --team, --channel, --channel-message',
      'RUN   microsoft.teams.meeting-transcripts  [read]  needs --meeting-join-url',
      'SKIP  microsoft.teams.send-chat-message  [write-irreversible]  manual-only',
      "Use a Microsoft 365 practice tenant only, with the repository owner's approval; never in CI. Write-reversible cases create their own event, draft, or folder and remove it again; nothing sends mail or invitations.",
      'The write-irreversible microsoft.teams.send-chat-message case posts a real message naming a fresh run id to --send-chat-id that the connector cannot remove; it runs only with --allow-irreversible microsoft.teams.send-chat-message.'
    ])
  })

  it('plans the Teams send with its exact id, never asking for the generated run id', () => {
    const report = dryRunReport(
      parseRunArgs(['--allow-irreversible', 'microsoft.teams.send-chat-message'])
    )

    expect(report.split('\n')).toContain(
      'Plan for a live target: allowWrites=none, allowIrreversible=[microsoft.teams.send-chat-message]'
    )
    expect(report.split('\n')).toContain(
      'RUN   microsoft.teams.send-chat-message  [write-irreversible]  needs --send-chat-id'
    )
  })
})

describe('run-microsoft-conformance live refusal (no network)', () => {
  const live = (argv: ReadonlyArray<string>) =>
    parseRunArgs(['--live', '--owner-approved', '--account', 'practice', ...argv])

  it('refuses in CI, without approval, an account, or an access token', () => {
    const env = { MICROSOFT_ACCESS_TOKEN: 'synthetic-token' }

    expect(liveInputs(live(readSeedFlags), { ...env, CI: 'false' })).toEqual({
      refusal: liveInCiMessage
    })
    expect(liveInputs({ ...defaultRunOptions, live: true, account: 'practice' }, env)).toEqual({
      refusal: ownerApprovalRequiredMessage
    })
    expect(liveInputs({ ...defaultRunOptions, live: true, ownerApproved: true }, env)).toEqual({
      refusal: liveAccountRequiredMessage
    })
    expect(liveInputs(live(readSeedFlags), {})).toEqual({ refusal: accessTokenRequiredMessage })
    expect(liveInputs(live(readSeedFlags), { MICROSOFT_ACCESS_TOKEN: '  ' })).toEqual({
      refusal: accessTokenRequiredMessage
    })
  })

  it('reads no credential when it refuses in CI, without approval, or without an account', () => {
    // An environment whose token getter counts every read.
    const counted = (extra: Readonly<Record<string, string>> = {}) => {
      let reads = 0
      const env = { ...extra }

      Object.defineProperty(env, 'MICROSOFT_ACCESS_TOKEN', {
        enumerable: true,
        get: () => {
          reads += 1

          return 'synthetic-token'
        }
      })

      return { env, reads: () => reads }
    }

    const refusals = [
      [live(readSeedFlags), counted({ CI: 'false' })],
      [{ ...defaultRunOptions, live: true, account: 'practice' }, counted()],
      [{ ...defaultRunOptions, live: true, ownerApproved: true }, counted()]
    ] as const

    for (const [options, { env, reads }] of refusals) {
      expect(liveInputs(options, env)).toHaveProperty('refusal')
      expect(reads()).toBe(0)
    }

    // Parsing never reads it either, also when it refuses --live in CI.
    const parsing = counted({ CI: 'true' })

    expect(() =>
      parseRunArgs(['--live', '--owner-approved', '--account', 'practice'], parsing.env)
    ).toThrow(liveInCiMessage)
    expect(parsing.reads()).toBe(0)

    // The counter works: an accepted run reads the token.
    const accepted = counted()

    expect(liveInputs(live(readSeedFlags), accepted.env)).toHaveProperty('inputs')
    expect(accepted.reads()).toBeGreaterThan(0)
  })

  it('refuses when a case that would run lacks its seed or a seed is invalid', () => {
    const env = { MICROSOFT_ACCESS_TOKEN: 'synthetic-token' }

    expect(liveInputs(live([]), env)).toEqual({
      refusal:
        'Missing seed identities for the cases that would run: --range-start, --range-end, --event, --event-start, --attachment-message, --paging-folder, --site-query, --site, --chat, --team, --channel, --channel-message, --meeting-join-url'
    })
    expect(liveInputs(live([...readSeedFlags, '--event-start=2026-09-23 12:00']), env)).toEqual({
      refusal:
        'Seed identities must be non-empty trimmed values, and --range-start, --range-end, and --event-start ISO UTC instants (for example 2026-09-21T00:00:00Z)'
    })

    expect(liveInputs(live([...readSeedFlags, '--mailbox=ada@example.test']), env)).toMatchObject({
      inputs: {
        account: 'practice',
        accessToken: 'synthetic-token',
        seeds: { mailbox: 'ada@example.test', calendarEventStart: '2026-09-23T12:00:00Z' }
      }
    })
  })

  it('refuses a send chat that is the paging chat, compared decoded', () => {
    const env = { MICROSOFT_ACCESS_TOKEN: 'synthetic-token' }
    const chatId = microsoftConformanceFixtureSeeds.chatId ?? expect.fail('no chat seed')

    for (const sendChat of [chatId, encodeURIComponent(chatId), chatId.toUpperCase()]) {
      expect(
        liveInputs(live([...readSeedFlags, `--send-chat-id=${sendChat}`]), env),
        sendChat
      ).toEqual({
        refusal: sameChatRefusal
      })
    }

    expect(liveInputs(live(readSeedFlags), env)).toHaveProperty('inputs')
  })

  it('generates a fresh run id per invocation and merges it over the seeds', () => {
    const env = { MICROSOFT_ACCESS_TOKEN: 'synthetic-token' }
    const options = live(readSeedFlags)
    const first = liveInputs(options, env)
    const second = liveInputs(options, env)

    if (!('inputs' in first) || !('inputs' in second)) {
      return expect.fail('expected both invocations to be accepted')
    }

    expect(first.inputs.seeds.runId).toMatch(/^run-[0-9a-f]{8}$/)
    expect(second.inputs.seeds.runId).not.toBe(first.inputs.seeds.runId)
    expect(liveInputs(options, env, 'run-fixed')).toMatchObject({
      inputs: { seeds: { runId: 'run-fixed' } }
    })
  })

  it('binds the live credential to the mailbox seed as its account', () => {
    expect(liveCredential('synthetic-token', { mailbox: 'ada@example.test' })).toMatchObject({
      _tag: 'OAuthCredential',
      provider: 'microsoft',
      accountId: 'ada@example.test'
    })
    expect(liveCredential('synthetic-token', {}).accountId).toBeUndefined()
  })
})

describe('run-microsoft-conformance rendering', () => {
  it('renders the committed seeds module exactly', () => {
    const committed = readFileSync(
      join(repoRoot, 'packages/connectors/src/microsoft/conformance/seeds.ts'),
      'utf8'
    )

    expect(renderSeedsModule(microsoftConformanceFixtureSeeds)).toBe(committed)
  })

  it('merges the required and optional seeds of recorded cases only', () => {
    const merged = mergedFixtureSeeds(
      microsoftConformanceFixtureSeeds,
      { pagingFolderId: 'AAMkAGI2-synthetic-folder-0009=' },
      ['microsoft.outlook.paging-next-link']
    )

    // The live run used /me: the mailbox seed is dropped with the recorded case.
    const { mailbox: _dropped, ...rest } = microsoftConformanceFixtureSeeds

    expect(merged).toEqual({ ...rest, pagingFolderId: 'AAMkAGI2-synthetic-folder-0009=' })
    expect(
      staleSharedSeeds(microsoftConformanceFixtureSeeds, merged, [
        'microsoft.outlook.paging-next-link'
      ]).map(entry => entry.key)
    ).toEqual(['mailbox'])
  })

  it('renders a fixture module typed with the conformance fixture type', () => {
    const spec = microsoftCaseSpecs.find(
      entry => entry.caseId === 'microsoft.outlook.paging-next-link'
    )

    if (spec === undefined) {
      return expect.fail('missing paging spec')
    }

    const source = renderFixtureModule(spec, microsoftOutlookPagingNextLinkFixture)

    expect(source).toContain("import type { WireFixture } from '@yolk-sdk/conformance/fixture'")
    expect(source).toContain('export const microsoftOutlookPagingNextLinkFixture: WireFixture = {')
    expect(source).toContain(
      'pnpm conformance:microsoft --live --owner-approved --account <label> --record'
    )
  })
})

// Offline `--record` gate: fake recorders hand back synthetic exchanges; an in-memory writer stands
// in for the filesystem. Nothing touches the disk or the network.

const recorderOf = (exchanges: ReadonlyArray<WireExchange>): WireRecorderApi => ({
  drain: Effect.succeed(exchanges)
})

const passedReport = (caseIds: ReadonlyArray<string>): ConformanceReport => ({
  target: { kind: 'live', account: 'practice' },
  startedAt: '2026-09-30T12:00:00.000Z',
  results: caseIds.map(id => ({
    id,
    safety: microsoftConformanceCases.find(testCase => testCase.id === id)?.safety ?? 'read',
    status: 'passed',
    warnings: [],
    durationMs: 1
  })),
  summary: { passed: caseIds.length, failed: 0, skipped: 0 }
})

const recordInputs: LiveInputs = {
  account: 'practice',
  accessToken: 'synthetic-token',
  seeds: microsoftConformanceFixtureSeeds
}

const isUnder = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)

/**
 * In-memory directory tree behind `RecordingWriter`. `failOnWrite` throws on that (0-based)
 * `writeFile` call; `failRename` throws on the rename.
 */
const memoryWriter = (
  faults: { readonly failOnWrite?: number; readonly failRename?: boolean } = {}
) => {
  const directories = new Set<string>()
  const files = new Map<string, string>()
  const operations: Array<string> = []
  let writeCount = 0

  const writer: RecordingWriter = {
    exists: path => directories.has(path) || files.has(path),
    mkdir: path => {
      operations.push(`mkdir ${path}`)

      for (let dir = path; dir !== dirname(dir); dir = dirname(dir)) directories.add(dir)
    },
    writeFile: (path, contents) => {
      operations.push(`write ${path}`)

      if (writeCount++ === faults.failOnWrite) throw new Error('synthetic write failure')

      if (!directories.has(dirname(path)) || files.has(path)) throw new Error('synthetic EEXIST')

      files.set(path, contents)
    },
    rename: (from, to) => {
      operations.push(`rename ${from} -> ${to}`)

      if (faults.failRename === true || directories.has(to))
        throw new Error('synthetic rename failure')

      for (const dir of [...directories].filter(dir => isUnder(dir, from))) {
        directories.delete(dir)
        directories.add(to + dir.slice(from.length))
      }

      for (const [path, contents] of [...files].filter(([path]) => isUnder(path, from))) {
        files.delete(path)
        files.set(to + path.slice(from.length), contents)
      }
    },
    rm: path => {
      operations.push(`rm ${path}`)

      for (const dir of [...directories].filter(dir => isUnder(dir, path))) directories.delete(dir)

      for (const file of [...files.keys()].filter(file => isUnder(file, path))) files.delete(file)
    },
    // No symlinks in memory: every path is its own canonical location.
    realpath: path => path,
    inspect: path => ({ kind: 'present', realpath: path })
  }

  /** Directories and files strictly inside `recordingsRoot`. */
  const entriesUnderRoot = () =>
    [...directories, ...files.keys()].filter(path => path.startsWith(`${recordingsRoot}/`)).sort()

  return { writer, files, operations, entriesUnderRoot }
}

const runId = recordingRunId(new Date('2026-09-30T12:34:56.789Z'), 'a1b2c3d4')

const stagingDir = join(recordingsRoot, runId)

const tempDir = join(recordingsRoot, `.tmp-${runId}`)

const rangeId = microsoftCalendarListRangeFixture.caseId

const folderId = microsoftOneDriveCreateFolderFixture.caseId

const rangeRecorders = () =>
  new Map([[rangeId, recorderOf(microsoftCalendarListRangeFixture.exchanges)]])

/** An opaque live token: no Bearer prefix, not JWT-shaped, no known API-key prefix. */
const opaqueToken = 'opaque7c1d9e2b4a6f8e0d3c5b'

/** `opaqueToken` with an interior JSON Unicode escape (`\u0037` is `7`), as JSON text. */
const escapedOpaqueToken = `opaque\\u0037${opaqueToken.slice('opaque7'.length)}`

const stageWithToken = (
  recorders: ReadonlyMap<string, WireRecorderApi>,
  writer: RecordingWriter,
  accessToken: string = opaqueToken
) =>
  Effect.runPromise(
    stageRecordings(
      passedReport([...recorders.keys()]),
      recorders,
      { ...recordInputs, accessToken },
      { writer, stagingDir, recordedAt: '2026-09-30' }
    ).pipe(Effect.result)
  )

/** The calendar range recording with `from` replaced by `to` in its (raw JSON) response body. */
const rangeWith = (from: string, to: string): WireFixture['exchanges'] => {
  const [first, ...rest] = microsoftCalendarListRangeFixture.exchanges

  if (isWireStreamResponse(first.response) || isWireBase64BodyResponse(first.response)) {
    return expect.fail('expected a text calendar response')
  }

  expect(first.response.body).toContain(from)

  return [
    { ...first, response: { ...first.response, body: first.response.body.replace(from, to) } },
    ...rest
  ]
}

const stage = (
  recorders: ReadonlyMap<string, WireRecorderApi>,
  writer: RecordingWriter,
  dir: string = stagingDir
) =>
  Effect.runPromise(
    stageRecordings(passedReport([...recorders.keys()]), recorders, recordInputs, {
      writer,
      stagingDir: dir,
      recordedAt: '2026-09-30'
    }).pipe(Effect.result)
  )

const failureMessage = (result: Awaited<ReturnType<typeof stage>>): string =>
  Result.isFailure(result) ? result.failure.message : expect.fail('expected a refusal')

describe('run-microsoft-conformance --record staging (offline)', () => {
  it('keeps the staging directory gitignored and outside committed sources', () => {
    const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf8')

    expect(gitignore.split('\n')).toContain('/.conformance-recordings/')
    expect(recordingsRoot).toBe(join(repoRoot, '.conformance-recordings', 'microsoft'))
  })

  it('names each run directory by UTC date, time, and a random suffix', () => {
    expect(runId).toBe('2026-09-30T123456Z-a1b2c3d4')
  })

  it('writes the whole batch into a temp directory, then publishes it with one rename', async () => {
    const { writer, files, operations, entriesUnderRoot } = memoryWriter()

    const result = await stage(
      new Map([
        [rangeId, recorderOf(microsoftCalendarListRangeFixture.exchanges)],
        [folderId, recorderOf(microsoftOneDriveCreateFolderFixture.exchanges)]
      ]),
      writer
    )

    if (Result.isFailure(result) || result.success === undefined) {
      return expect.fail('expected staged recordings')
    }

    const staged = [
      join(stagingDir, 'calendar-list-range.ts'),
      join(stagingDir, 'onedrive-create-folder.ts'),
      join(stagingDir, 'seeds.ts')
    ]

    expect(operations).toEqual([
      `mkdir ${tempDir}`,
      `write ${join(tempDir, 'calendar-list-range.ts')}`,
      `write ${join(tempDir, 'onedrive-create-folder.ts')}`,
      `write ${join(tempDir, 'seeds.ts')}`,
      `rename ${tempDir} -> ${stagingDir}`
    ])
    expect(entriesUnderRoot()).toEqual([stagingDir, ...staged].sort())
    expect(files.get(staged[0] ?? '')).toContain(`"id": "${rangeId}.recorded"`)
    expect(files.get(staged[0] ?? '')).toContain('"evidence": "verified"')
    expect(files.get(staged[0] ?? '')).toContain('"account": "practice"')
    expect(files.get(staged[2] ?? '')).toBe(renderSeedsModule(microsoftConformanceFixtureSeeds))
    expect(result.success.files).toEqual(staged)
    expect(result.success.checklist.join('\n')).toContain(
      'names and subjects: "Synthetic planning session"'
    )
    expect(result.success.checklist.join('\n')).not.toContain('SHARED SEED')
    // The staged seeds module is scanned like the fixtures.
    expect(result.success.checklist).toContain('  seeds.ts: no candidates found; still read it')
  })

  it('scans the staged seeds one by one, so a stray % never hides a tenant GUID', async () => {
    const tenant = '7d5c4b3a-2f1e-4d0c-9b8a-6f5e4d3c2b1a'
    const syntheticTenant = '00000000-0000-4000-8000-00000000c0de'
    const withTenant = (text: string) => text.replaceAll(syntheticTenant, tenant)

    const rewritten = (
      fixture: WireFixture,
      rewrite: (text: string) => string
    ): ReadonlyArray<WireExchange> =>
      fixture.exchanges.map(({ request, response }) =>
        isWireStreamResponse(response) || isWireBase64BodyResponse(response)
          ? expect.fail('expected text answers')
          : {
              request: { ...request, url: rewrite(request.url) },
              response: { ...response, body: rewrite(response.body) }
            }
      )

    const searchId = microsoftSharePointSearchSitesFixture.caseId
    const meetingId = microsoftTeamsMeetingTranscriptsFixture.caseId

    const recorders = new Map([
      [
        searchId,
        recorderOf(
          rewritten(microsoftSharePointSearchSitesFixture, text =>
            text.replace('search=synthetic', 'search=50%25+off')
          )
        )
      ],
      [meetingId, recorderOf(rewritten(microsoftTeamsMeetingTranscriptsFixture, withTenant))]
    ])

    const { writer } = memoryWriter()

    const result = await Effect.runPromise(
      stageRecordings(
        passedReport([searchId, meetingId]),
        recorders,
        {
          ...recordInputs,
          seeds: {
            ...microsoftConformanceFixtureSeeds,
            siteSearchQuery: '50% off',
            meetingJoinWebUrl: withTenant(microsoftConformanceFixtureSeeds.meetingJoinWebUrl ?? '')
          }
        },
        { writer, stagingDir, recordedAt: '2026-09-30' }
      ).pipe(Effect.result)
    )

    if (Result.isFailure(result) || result.success === undefined) {
      return expect.fail('expected staged recordings')
    }

    const { checklist } = result.success
    const seedsAt = checklist.indexOf('  seeds.ts:')

    expect(seedsAt).toBeGreaterThan(0)
    expect(checklist.slice(seedsAt + 1)).toContain(`    - tenant GUIDs: "${tenant}"`)
  })

  it('leaves no run directory and removes the temp directory when a write fails mid-batch', async () => {
    const { writer, operations, entriesUnderRoot } = memoryWriter({ failOnWrite: 1 })

    const result = await stage(
      new Map([
        [rangeId, recorderOf(microsoftCalendarListRangeFixture.exchanges)],
        [folderId, recorderOf(microsoftOneDriveCreateFolderFixture.exchanges)]
      ]),
      writer
    )

    expect(failureMessage(result)).toBe(
      `Writing the staged recordings failed; nothing was staged in ${stagingDir}`
    )
    expect(operations.at(-1)).toBe(`rm ${tempDir}`)
    expect(entriesUnderRoot()).toEqual([])
  })

  it('leaves no run directory when the publishing rename fails', async () => {
    const { writer, entriesUnderRoot } = memoryWriter({ failRename: true })

    expect(failureMessage(await stage(rangeRecorders(), writer))).toBe(
      `Writing the staged recordings failed; nothing was staged in ${stagingDir}`
    )
    expect(entriesUnderRoot()).toEqual([])
  })

  it('refuses an existing run directory and writes nothing', async () => {
    const { writer, operations } = memoryWriter()

    writer.mkdir(stagingDir)
    operations.length = 0

    expect(failureMessage(await stage(rangeRecorders(), writer))).toBe(
      `Refusing to overwrite ${stagingDir}; nothing was written`
    )
    expect(operations).toEqual([])
  })

  it('writes nothing when any recording fails replay verification', async () => {
    const { writer, operations } = memoryWriter()

    // The range recording no longer supports its claim: the populated range came back empty.
    const contradicted = microsoftCalendarListRangeFixture.exchanges.map(exchange =>
      !isWireStreamResponse(exchange.response) && !isWireBase64BodyResponse(exchange.response)
        ? {
            ...exchange,
            response: {
              status: exchange.response.status,
              headers: exchange.response.headers,
              body: JSON.stringify({ ...JSON.parse(exchange.response.body), value: [] })
            }
          }
        : exchange
    )

    const result = await stage(
      new Map([
        [folderId, recorderOf(microsoftOneDriveCreateFolderFixture.exchanges)],
        [rangeId, recorderOf(contradicted)]
      ]),
      writer
    )

    expect(failureMessage(result)).toBe(
      `${rangeId} did not pass on replay of its recording; nothing was written`
    )
    expect(operations).toEqual([])
  })

  it('writes nothing when a recording fails the secret scan', async () => {
    const { writer, operations } = memoryWriter()
    const [first, ...rest] = microsoftCalendarListRangeFixture.exchanges

    const leaky: ReadonlyArray<WireExchange> = [
      {
        ...first,
        request: {
          ...first.request,
          headers: { ...first.request.headers, authorization: 'Bearer synthetic-leaked-token-0000' }
        }
      },
      ...rest
    ]

    expect(failureMessage(await stage(new Map([[rangeId, recorderOf(leaky)]]), writer))).toBe(
      `${rangeId}: recording rejected (WireFixtureSecretsFound); nothing was written`
    )
    expect(operations).toEqual([])
  })

  // An opaque (not JWT-shaped, as consumer tokens are) token in an event subject, or with an
  // interior JSON escape (which rendering escapes again) in an etag: the secret scan cannot see
  // it. The recorded exchanges are searched before anything is rendered.
  for (const [label, from, to] of [
    ['in an event subject', '"subject":"', `"subject":"${opaqueToken} `],
    ['with an interior Unicode escape in an etag', 'DwAAABYAAAAsynthetic0001', escapedOpaqueToken]
  ] as const) {
    it(`writes nothing when a JSON body field echoes the live access token ${label}`, async () => {
      const { writer, operations } = memoryWriter()
      const echoed = rangeWith(from, to)

      expect(recordingContainsAccessToken(echoed, opaqueToken)).toBe(true)

      const result = await stageWithToken(new Map([[rangeId, recorderOf(echoed)]]), writer)

      expect(failureMessage(result)).toBe(recordedTokenRefusal)
      expect(operations).toEqual([])
    })
  }

  it('the rendered-text check alone also finds the doubly escaped token', () => {
    const spec = microsoftCaseSpecs.find(entry => entry.caseId === rangeId) ?? expect.fail('spec')

    const rendered = renderFixtureModule(spec, {
      ...microsoftCalendarListRangeFixture,
      exchanges: rangeWith('DwAAABYAAAAsynthetic0001', escapedOpaqueToken)
    })

    expect(rendered).toContain('opaque\\\\u0037')
    expect(textContainsAccessToken(rendered, opaqueToken)).toBe(true)
  })

  it('still refuses rendered files that carry the token when the recordings do not', async () => {
    const { writer, operations } = memoryWriter()

    // Only the rendered seeds module carries this value (the committed copy-source seed).
    const seedValue = microsoftConformanceFixtureSeeds.copySourceItemId ?? expect.fail('seed')

    expect(
      recordingContainsAccessToken(microsoftCalendarListRangeFixture.exchanges, seedValue)
    ).toBe(false)

    const result = await stageWithToken(rangeRecorders(), writer, seedValue)

    expect(failureMessage(result)).toBe(renderedTokenRefusal)
    expect(operations).toEqual([])
  })

  it('stages the same recording when no field carries the token', async () => {
    const { writer } = memoryWriter()

    expect(Result.isSuccess(await stageWithToken(rangeRecorders(), writer))).toBe(true)
  })

  it('refuses a staging directory that is not a direct child of the recordings root', async () => {
    for (const dir of [
      join(repoRoot, 'packages/connectors/src/microsoft/conformance'),
      join(repoRoot, '.conformance-recordings', 'fortnox', runId),
      join(stagingDir, 'nested'),
      recordingsRoot,
      tempDir
    ]) {
      const { writer, operations } = memoryWriter()

      expect(failureMessage(await stage(rangeRecorders(), writer, dir))).toBe(
        `Refusing to stage recordings outside the recordings root (${recordingsRoot}); nothing was written`
      )
      expect(operations).toEqual([])
    }
  })

  it('refuses a recordings root inside committed package sources', async () => {
    const { writer, operations } = memoryWriter()
    const root = join(repoRoot, 'packages/connectors/src/microsoft/conformance/recordings')

    const result = await Effect.runPromise(
      stageRecordings(passedReport([rangeId]), rangeRecorders(), recordInputs, {
        writer,
        recordingsRoot: root,
        stagingDir: join(root, runId),
        recordedAt: '2026-09-30'
      }).pipe(Effect.result)
    )

    expect(failureMessage(result)).toBe(
      `Refusing a recordings root inside committed package sources (${root}); nothing was written`
    )
    expect(operations).toEqual([])
  })

  it('writes nothing when no case passed', async () => {
    const { writer, operations } = memoryWriter()

    expect(await stage(new Map(), writer)).toMatchObject({ _tag: 'Success', success: undefined })
    expect(operations).toEqual([])
  })

  it('lists foreign emails, tenant hosts, names, and body text for review', () => {
    const [first, ...rest] = microsoftOutlookPagingNextLinkFixture.exchanges

    const leaky: WireFixture = {
      ...microsoftOutlookPagingNextLinkFixture,
      exchanges: [
        {
          ...first,
          response: {
            status: 200,
            headers: {},
            body: '{"value":[{"id":"x","subject":"Quarterly numbers","bodyPreview":"Hi team","from":{"emailAddress":{"name":"Person","address":"person@practice.invalid"}},"toRecipients":[{"emailAddress":{"address":"ada@example.test"}}],"webLink":"https://practice-tenant-my.sharepoint.com/x"}]}'
          }
        },
        ...rest
      ]
    }

    const spec =
      microsoftCaseSpecs.find(entry => entry.caseId === leaky.caseId) ??
      expect.fail('missing paging spec')

    const checklist = recordingReviewChecklist([{ spec, fixture: leaky }]).join('\n')

    expect(checklist).toContain(
      'emails outside example.test/example.com: "person@practice.invalid"'
    )
    expect(checklist).not.toContain('"ada@example.test"')
    expect(checklist).toContain('tenant host names: "practice-tenant-my.sharepoint.com"')
    expect(checklist).toContain('"Quarterly numbers"')
    expect(checklist).toContain('body text: "Hi team"')
  })

  it('lists Teams chat topics and tenant GUIDs for review, but not the synthetic ones', () => {
    const tenant = '7d5c4b3a-2f1e-4d0c-9b8a-6f5e4d3c2b1a'
    const [list, get] = microsoftTeamsChatsListMembersFixture.exchanges
    assert(get !== undefined)
    const joinLink = `https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=%7b%22Tid%22%3a%22${tenant.toUpperCase()}%22%7d`

    const leaky: WireFixture = {
      ...microsoftTeamsChatsListMembersFixture,
      exchanges: [
        {
          ...list,
          response: {
            status: 200,
            headers: {},
            body: JSON.stringify({
              value: [
                {
                  id: '19:x@thread.v2',
                  topic: 'Practice launch plans',
                  webUrl: `https://teams.microsoft.com/l/chat/19%3Ax%40thread.v2/0?tenantId=${tenant}`,
                  onlineMeetingInfo: { joinWebUrl: joinLink },
                  members: [{ tenantId: tenant }]
                }
              ]
            })
          }
        },
        get
      ]
    }

    const spec =
      microsoftCaseSpecs.find(entry => entry.caseId === leaky.caseId) ??
      expect.fail('missing chats spec')

    const checklist = recordingReviewChecklist([{ spec, fixture: leaky }]).join('\n')

    expect(checklist).toContain('"Practice launch plans"')
    expect(checklist).toContain(`tenant GUIDs: "${tenant}"`)

    // The committed synthetic fixture carries only the fixtures' synthetic tenant GUID.
    const committed = recordingReviewChecklist([
      { spec, fixture: microsoftTeamsChatsListMembersFixture }
    ]).join('\n')

    expect(committed).not.toContain('tenant GUIDs')
    expect(committed).toContain('"Synthetic project chat"')
  })

  describe('user and tenant identifiers a live Teams recording carries', () => {
    const tenant = '7d5c4b3a-2f1e-4d0c-9b8a-6f5e4d3c2b1a'
    const person = '3c2b1a0f-9e8d-4c7b-8a69-5f4e3d2c1b0a'
    const other = '6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d'

    const spec =
      microsoftCaseSpecs.find(
        entry => entry.caseId === microsoftTeamsChatsListMembersFixture.caseId
      ) ?? expect.fail('missing chats spec')

    /** The review checklist of the chats fixture with its first answer replaced by `body`. */
    const checklistOf = (body: unknown): string => {
      const [list, get] = microsoftTeamsChatsListMembersFixture.exchanges
      assert(get !== undefined)

      return recordingReviewChecklist([
        {
          spec,
          fixture: {
            ...microsoftTeamsChatsListMembersFixture,
            exchanges: [
              { ...list, response: { status: 200, headers: {}, body: JSON.stringify(body) } },
              get
            ]
          }
        }
      ]).join('\n')
    }

    const context = `{"Tid":"${tenant}","Oid":"${person}"}`

    it('sees a twice percent-encoded join link context through (Tid and Oid)', () => {
      const twice = encodeURIComponent(encodeURIComponent(context))

      const checklist = checklistOf({
        joinWebUrl: `https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=${twice}`
      })

      expect(checklist).toContain(`tenant GUIDs: "${tenant}"`)
      expect(checklist).toContain(`user and object ids: "${person}"`)
    })

    it('lists users(…) keys, foreign mailbox keys, user.id, and userId values', () => {
      const checklist = checklistOf({
        '@odata.context': `https://graph.microsoft.com/v1.0/$metadata#users('${person}')/onlineMeetings`,
        mailbox: `https://graph.microsoft.com/v1.0/$metadata#users('person%40practice.invalid')/messages`,
        synthetic: `https://graph.microsoft.com/v1.0/$metadata#users('ada%40example.test')/messages`,
        from: { user: { id: other, displayName: null } },
        members: [{ userId: 'opaque-user-7' }]
      })

      expect(checklist).toContain(`user and object ids: "${person}", "${other}", "opaque-user-7"`)
      expect(checklist).toContain(
        'emails outside example.test/example.com: "person@practice.invalid"'
      )
      expect(checklist).not.toContain('ada@example.test')
    })

    it('lists the user GUIDs of a one-on-one chat id', () => {
      expect(checklistOf({ id: `19:${person}_${other}@unq.gbl.spaces` })).toContain(
        `user and object ids: "${person}", "${other}"`
      )
    })

    it('lists GUIDs inside base64 and base64url ids, but not the synthetic ones', () => {
      const member = Buffer.from(`1#${tenant}##19:x@thread.v2##${person}`).toString('base64')
      const url = Buffer.from(`??${other}??`).toString('base64url')

      const checklist = checklistOf({ members: [{ id: member }, { id: url }] })

      expect(checklist).toContain(person)
      expect(checklist).toContain(other)
      expect(checklistOf({ value: microsoftTeamsChatsListMembersFixture.exchanges })).not.toContain(
        'user and object ids'
      )
    })

    it('scans each staged seed value on its own', () => {
      const checklist = recordingReviewChecklist([], {
        ...microsoftConformanceFixtureSeeds,
        chatId: `19:${person}_${other}@unq.gbl.spaces`
      }).join('\n')

      expect(checklist).toContain('  seeds.ts:')
      expect(checklist).toContain(`user and object ids: "${person}", "${other}"`)
      expect(recordingReviewChecklist([], microsoftConformanceFixtureSeeds)).toContain(
        '  seeds.ts: no candidates found; still read it'
      )
    })

    it('decodes the other seeds when one holds a stray percent sign', () => {
      const joinLink = `https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?context=${encodeURIComponent(context)}`

      const checklist = recordingReviewChecklist([], {
        ...microsoftConformanceFixtureSeeds,
        siteSearchQuery: '50% off',
        meetingJoinWebUrl: joinLink
      }).join('\n')

      expect(checklist).toContain(`tenant GUIDs: "${tenant}"`)
      expect(checklist).toContain(`user and object ids: "${person}"`)
    })

    it('decodes the valid escapes of a string that also holds a stray percent sign', () => {
      const joinLink = `https://teams.microsoft.com/l/meetup-join/0?context=${encodeURIComponent(context)}`

      expect(checklistOf({ note: `50% off, see ${joinLink}` })).toContain(
        `tenant GUIDs: "${tenant}"`
      )
    })

    it('finds base64 ids inside URL paths and in percent-encoded paths', () => {
      // `MT8/…`: the id holds `/`, and only its decoded path keeps the token whole and aligned.
      const slashed = Buffer.from(`1??#${person}`).toString('base64')
      const plain = Buffer.from(`1?#${other}`).toString('base64')

      expect(slashed).toContain('/')

      const checklist = checklistOf({
        encoded: `https://graph.microsoft.com/v1.0/x/${encodeURIComponent(slashed)}/messages`,
        path: `https://graph.microsoft.com/v1.0/sites/a/${plain}/drives`
      })

      expect(checklist).toContain(person)
      expect(checklist).toContain(other)
    })
  })
})

describe('run-microsoft-conformance --record containment (real filesystem)', () => {
  const stageUnder = (base: string) => {
    const root = join(base, '.conformance-recordings', 'microsoft')

    return {
      root,
      result: Effect.runPromise(
        stageRecordings(passedReport([rangeId]), rangeRecorders(), recordInputs, {
          writer: nodeRecordingWriter,
          recordingsRoot: root,
          containmentRoot: base,
          stagingDir: join(root, runId),
          recordedAt: '2026-09-30'
        }).pipe(Effect.result)
      )
    }
  }

  it('refuses a symlinked recordings directory and writes nothing through it', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'yolk-recordings-')))

    try {
      const target = join(base, 'packages-like-target')

      mkdirSync(target)
      symlinkSync(target, join(base, '.conformance-recordings'))

      const { root, result } = stageUnder(base)

      expect(failureMessage(await result)).toBe(
        `Refusing recordings under a symlinked or redirected directory (${root}); nothing was written`
      )
      expect(readdirSync(target)).toEqual([])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('refuses a dangling symlinked recordings directory and creates nothing through it', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'yolk-recordings-')))

    try {
      const target = join(base, 'packages-like-target')

      symlinkSync(target, join(base, '.conformance-recordings'))

      const { root, result } = stageUnder(base)

      expect(failureMessage(await result)).toBe(
        `Refusing recordings under a symlinked or redirected directory (${root}); nothing was written`
      )
      expect(existsSync(target)).toBe(false)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('stages into a real directory under the containment root', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'yolk-recordings-')))

    try {
      const { root, result } = stageUnder(base)

      expect(Result.isSuccess(await result)).toBe(true)
      expect(readdirSync(join(root, runId)).sort()).toEqual(['calendar-list-range.ts', 'seeds.ts'])
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })

  it('re-checks containment immediately before publishing, and publishes nothing when it moved', async () => {
    const { writer, operations, entriesUnderRoot } = memoryWriter()
    let renames = 0

    // The temp directory becomes a symlink after its files were written, before the rename.
    const swapping: RecordingWriter = {
      ...writer,
      inspect: path =>
        path === tempDir && operations.some(operation => operation.startsWith('write '))
          ? { kind: 'refused' }
          : writer.inspect(path),
      rename: (from, to) => {
        renames += 1
        writer.rename(from, to)
      }
    }

    expect(failureMessage(await stage(rangeRecorders(), swapping))).toBe(
      `Writing the staged recordings failed; nothing was staged in ${stagingDir}`
    )
    expect(renames).toBe(0)
    expect(entriesUnderRoot().filter(path => path.startsWith(stagingDir))).toEqual([])
  })
})

// Live-run signal handling: an injected signal source, never real process signals.

const fakeSignals = () => {
  const handlers = new Map<CliSignal, Array<() => void>>()

  const source: SignalSource = {
    on: (signal, handler) => {
      handlers.set(signal, [...(handlers.get(signal) ?? []), handler])
    },
    off: (signal, handler) => {
      handlers.set(
        signal,
        (handlers.get(signal) ?? []).filter(registered => registered !== handler)
      )
    }
  }

  const emit = (signal: CliSignal) => {
    for (const handler of handlers.get(signal) ?? []) handler()
  }

  const registered = () => [...handlers.values()].reduce((total, list) => total + list.length, 0)

  return { source, emit, registered }
}

const fakeIo = () => {
  const errors: Array<string> = []
  const exitCodes: Array<number> = []
  const forcedExits: Array<number> = []

  const io: CliIo = {
    error: message => {
      errors.push(message)
    },
    setExitCode: code => {
      exitCodes.push(code)
    },
    forceExit: code => {
      forcedExits.push(code)
    }
  }

  return { io, errors, exitCodes, forcedExits }
}

const exchangeAt = (fixture: WireFixture, index: number): WireExchange =>
  fixture.exchanges[index] ?? expect.fail(`no exchange ${index} in ${fixture.id}`)

/** A program that starts, then waits; its uninterruptible cleanup waits for `releaseCleanup`. */
const runningProgram = () => {
  const started = Effect.runSync(Deferred.make<void>())
  const releaseCleanup = Effect.runSync(Deferred.make<void>())
  const cleaned: Array<string> = []

  const program = Deferred.succeed(started, undefined).pipe(
    Effect.andThen(Deferred.await(Effect.runSync(Deferred.make<void>()))),
    Effect.ensuring(
      Deferred.await(releaseCleanup).pipe(
        Effect.andThen(Effect.sync(() => cleaned.push('removed')))
      )
    )
  )

  return {
    program,
    cleaned,
    started: Effect.runPromise(Deferred.await(started)),
    releaseCleanup: () => Effect.runSync(Deferred.succeed(releaseCleanup, undefined))
  }
}

describe('run-microsoft-conformance live runs are interruptible', () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    it(`interrupts the run on ${signal}, lets the removal finish, and exits 130 with Microsoft advice`, async () => {
      const signals = fakeSignals()
      const { io, errors, exitCodes, forcedExits } = fakeIo()
      const running = runningProgram()
      const done = runMicrosoftInterruptibly(running.program, signals.source, io, { pid: 4242 })

      await running.started
      signals.emit(signal)
      running.releaseCleanup()
      await done

      expect(running.cleaned).toEqual(['removed'])
      expect(errors[0]).toContain(
        `${signal}: interrupting the run (pid 4242); the running case's cleanup is attempted before exit`
      )
      expect(errors.at(-1)).toBe(`Interrupted. Read the WARN lines. ${microsoftRecoveryAdvice}`)
      // This runner has no leftover lookup, so no message may promise one.
      expect(errors.join('\n')).not.toContain('warns about the ones it finds')
      // Where to look: optional seeds fall back to the token user's mailbox and default calendar.
      expect(microsoftRecoveryAdvice).toContain(
        "the token user's mailbox), in Drafts and Deleted Items"
      )
      expect(microsoftRecoveryAdvice).toContain('the default calendar')
      expect(exitCodes).toEqual([130])
      expect(forcedExits).toEqual([])
      expect(signals.registered()).toBe(0)
    })
  }

  it('ignores duplicates of one keypress, and force-exits on a signal a second or more later', async () => {
    const signals = fakeSignals()
    const { io, errors, forcedExits } = fakeIo()
    const running = runningProgram()
    let clock = 10_000

    const done = runMicrosoftInterruptibly(running.program, signals.source, io, {
      now: () => clock
    })

    await running.started

    // One Ctrl-C: the node child receives SIGINT, then relayed SIGTERM and SIGINT within ms.
    signals.emit('SIGINT')
    clock += 2
    signals.emit('SIGTERM')
    clock += 997
    signals.emit('SIGINT')

    expect(forcedExits).toEqual([])
    expect(errors).toHaveLength(1)

    clock += 1
    signals.emit('SIGINT')

    expect(forcedExits).toEqual([130])
    expect(errors[1]).toBe(
      `Second SIGINT: exiting now without waiting for cleanup. ${microsoftRecoveryAdvice}`
    )

    running.releaseCleanup()
    await done
  })

  it('prints the case-specific WARN when a real write case is interrupted and its removal fails', async () => {
    const signals = fakeSignals()
    const { io, errors, exitCodes, forcedExits } = fakeIo()
    const out: Array<string> = []
    const sent = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())

    // The create-event case: its create (0) answers, its claim's GET (1) is held, and after the
    // interruption only the removal's DELETE (3) follows, answering 500, so the removal fails.
    const created = microsoftCalendarCreateEventFixture
    const removal = exchangeAt(created, 3)

    const failedRemoval: WireFixture = {
      ...created,
      exchanges: [
        exchangeAt(created, 0),
        exchangeAt(created, 1),
        {
          ...removal,
          response: {
            status: 500,
            headers: { 'content-type': 'application/json' },
            body: '{"error":{"code":"ErrorInternalServerError","message":"Synthetic placeholder: server error."}}'
          }
        }
      ]
    }

    const { client } = await Effect.runPromise(
      makeReplayHttpClient(
        microsoftConformanceFixtures.map(fixture =>
          fixture.id === created.id ? failedRemoval : fixture
        )
      )
    )

    // Hold the first GET after the first create (earlier read cases send GETs too).
    let createSeen = false
    let held = false

    const holding = HttpClient.transform(client, (response, request) => {
      if (request.method === 'POST') {
        createSeen = true
      } else if (request.method === 'GET' && createSeen && !held) {
        held = true

        return response.pipe(
          Effect.tap(() => Deferred.succeed(sent, undefined)),
          Effect.tap(() => Deferred.await(release))
        )
      }

      return response
    })

    const done = runMicrosoftInterruptibly(
      runMicrosoftLive(
        {
          ...defaultRunOptions,
          live: true,
          ownerApproved: true,
          account: 'practice',
          allowWrites: 'reversible'
        },
        recordInputs,
        {
          http: Layer.succeed(HttpClient.HttpClient, holding),
          out: line => out.push(line),
          // stderr: the WARN lines share the stream with the runner's own messages.
          err: line => io.error(line)
        }
      ),
      signals.source,
      io,
      { pid: 4242 }
    )

    await Effect.runPromise(Deferred.await(sent))
    signals.emit('SIGINT')
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    Effect.runSync(Deferred.succeed(release, undefined))
    await done

    const removalFailed =
      'microsoft.calendar.create-returns-event-id: restore failed; remove the case-created item by hand if it still exists (subjects and names start with yolk-conformance). Restore error: microsoft.conformance.delete_event microsoft_delete_e... 500. Claim failed first: interrupted'

    expect(errors[0]).toContain('SIGINT: interrupting the run (pid 4242)')
    expect(errors.filter(line => line.startsWith('WARN '))).toEqual([`WARN ${removalFailed}`])
    // Effect drops the RestoreFailed the interruption kept from its handler, so the run ends
    // interrupt-only: exit 130, no report; the WARN line is the record of the failed removal.
    expect(errors.at(-1)).toBe(`Interrupted. Read the WARN lines. ${microsoftRecoveryAdvice}`)
    expect(exitCodes).toEqual([130])
    expect(forcedExits).toEqual([])
    expect(out).toEqual([])
    expect(signals.registered()).toBe(0)
  })

  it('reports a failed run with exit code 1 and no signal handlers left behind', async () => {
    class SyntheticLiveFailure extends Data.TaggedError('SyntheticLiveFailure')<{
      readonly message: string
    }> {}

    const signals = fakeSignals()
    const { io, errors, exitCodes } = fakeIo()

    await runMicrosoftInterruptibly(
      Effect.fail(new SyntheticLiveFailure({ message: 'synthetic live failure' })),
      signals.source,
      io
    )

    expect(errors).toEqual(['synthetic live failure'])
    expect(exitCodes).toEqual([1])
    expect(signals.registered()).toBe(0)
  })
})

describe('run-microsoft-conformance Teams send (write-irreversible)', () => {
  const sendCase = 'microsoft.teams.send-chat-message'

  const runOver = async (allowIrreversible: ReadonlyArray<string>) => {
    const { client } = await Effect.runPromise(makeReplayHttpClient(microsoftConformanceFixtures))
    const out: Array<string> = []
    const exitCode = process.exitCode

    try {
      await Effect.runPromise(
        runMicrosoftLive(
          {
            ...defaultRunOptions,
            live: true,
            ownerApproved: true,
            account: 'practice',
            allowIrreversible
          },
          recordInputs,
          {
            http: Layer.succeed(HttpClient.HttpClient, client),
            out: line => out.push(line),
            err: () => {}
          }
        )
      )
    } finally {
      process.exitCode = exitCode
    }

    return out
  }

  it('prints the run id before any case and runs the send when named by its exact id', async () => {
    const out = await runOver([sendCase])

    expect(out[0]).toBe(
      'runId for this run: run-synthetic (the Teams send names it in the message it posts to --send-chat-id)'
    )
    expect(out[1]).toContain(`PASS  ${sendCase}`)
  })

  it('prints no run id and skips the send without --allow-irreversible', async () => {
    const out = await runOver([])

    expect(out).toHaveLength(1)
    expect(out[0]).not.toContain('runId for this run')
    expect(out[0]).toContain(`SKIP  ${sendCase}`)
  })
})

describe('run-microsoft-conformance live output is redacted of the live token', () => {
  const liveToken = 'SyntheticMicrosoftGraphLiveToken000000000000001'
  const firstCaseId = microsoftConformanceCases[0]?.id ?? expect.fail('no Microsoft case')

  const liveOptions = {
    ...defaultRunOptions,
    live: true,
    ownerApproved: true,
    account: 'practice',
    allowWrites: 'reversible' as const
  }

  for (const [label, echoed] of [
    ['raw', liveToken],
    ['base64-encoded', Buffer.from(`x${liveToken}`).toString('base64')]
  ] as const) {
    it(`prints no trace of a ${label} token echoed in a reported failure to stdout or stderr`, async () => {
      const { client } = await Effect.runPromise(makeReplayHttpClient(microsoftConformanceFixtures))

      let requests = 0

      // The first case's first request fails with the token in its message, which the report
      // prints as that case's failure.
      const echoing = HttpClient.transform(client, response =>
        ++requests === 1 ? Effect.die(new Error(`Graph answered ${echoed}`)) : response
      )

      const stdout: Array<string> = []
      const stderr: Array<string> = []
      const signals = fakeSignals()
      const { io, errors, exitCodes } = fakeIo()
      const exitCode = process.exitCode

      try {
        // The CLI's own entry: the run's lines and its CLI messages, each through the redaction.
        await runMicrosoftLiveCli(
          liveOptions,
          { ...recordInputs, accessToken: liveToken },
          signals.source,
          io,
          {
            http: Layer.succeed(HttpClient.HttpClient, echoing),
            out: line => stdout.push(line),
            err: line => stderr.push(line)
          }
        )
      } finally {
        // A failed report sets the exit code of this process; keep the test run's own.
        process.exitCode = exitCode
      }

      const printedOut = stdout.join('\n')
      const printedErr = [...stderr, ...errors].join('\n')

      expect(printedOut).toContain(`FAIL  ${firstCaseId}`)
      expect(printedOut).toContain(redactedLiveTokenMarker)
      expect(textContainsAccessToken(printedOut, liveToken)).toBe(false)
      expect(textContainsAccessToken(printedErr, liveToken)).toBe(false)
      expect(printedOut).not.toContain(echoed)
      expect(printedErr).not.toContain(echoed)
      expect(exitCodes).toEqual([])
      expect(signals.registered()).toBe(0)
    })
  }

  it('prints no trace of a token echoed in an interrupted removal failure (WARN on stderr)', async () => {
    const signals = fakeSignals()
    const { io, errors, exitCodes, forcedExits } = fakeIo()
    const stdout: Array<string> = []
    const stderr: Array<string> = []
    const sent = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())

    const { client } = await Effect.runPromise(makeReplayHttpClient(microsoftConformanceFixtures))

    // The create-event case: its claim's GET after the create is held until the interruption; its
    // removal's DELETE then fails with the token in the failure message, which the case's
    // RestoreFailed summarizes: printed as the WARN line (the run's err, on stderr). The run itself
    // ends interrupt-only, so the CLI io prints the interrupted advice, not the failure.
    let createSeen = false
    let held = false

    const echoing = HttpClient.transform(client, (response, request) => {
      if (request.method === 'POST') {
        createSeen = true
      } else if (request.method === 'GET' && createSeen && !held) {
        held = true

        return response.pipe(
          Effect.tap(() => Deferred.succeed(sent, undefined)),
          Effect.tap(() => Deferred.await(release))
        )
      } else if (request.method === 'DELETE') {
        return Effect.die(new Error(liveToken))
      }

      return response
    })

    const done = runMicrosoftLiveCli(
      liveOptions,
      { ...recordInputs, accessToken: liveToken },
      signals.source,
      io,
      {
        http: Layer.succeed(HttpClient.HttpClient, echoing),
        out: line => stdout.push(line),
        err: line => stderr.push(line)
      },
      { pid: 4242 }
    )

    await Effect.runPromise(Deferred.await(sent))
    signals.emit('SIGINT')
    await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    Effect.runSync(Deferred.succeed(release, undefined))
    await done

    const warns = stderr.filter(line => line.startsWith('WARN '))

    expect(warns).toHaveLength(1)
    expect(warns[0]).toContain('microsoft.calendar.create-returns-event-id: restore failed')
    expect(warns[0]).toContain(redactedLiveTokenMarker)
    expect(errors.at(-1)).toBe(`Interrupted. Read the WARN lines. ${microsoftRecoveryAdvice}`)
    expect(textContainsAccessToken([...stdout, ...stderr, ...errors].join('\n'), liveToken)).toBe(
      false
    )
    expect(exitCodes).toEqual([130])
    expect(forcedExits).toEqual([])
    expect(stdout).toEqual([])
    expect(signals.registered()).toBe(0)
  })
})

const runCli = (argv: ReadonlyArray<string>, env: Readonly<Record<string, string>>) =>
  new Promise<{ failed: boolean; stdout: string; stderr: string }>(resolvePromise => {
    execFile(
      process.execPath,
      [tsxCli, runnerScript, ...argv],
      { cwd: repoRoot, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        resolvePromise({ failed: error !== null, stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })

describe('run-microsoft-conformance CLI', () => {
  it('dry-runs by default without a token', async () => {
    const result = await runCli([], { MICROSOFT_ACCESS_TOKEN: '', CI: '' })

    expect(result.failed).toBe(false)
    expect(result.stdout).toContain('DRY RUN: no network request was made')
    expect(result.stdout).toContain(
      'SKIP  microsoft.onedrive.copy-accepted-monitor  [write-reversible]  writes-not-allowed'
    )
  })

  it('refuses --live in CI before reading any token', async () => {
    const result = await runCli(['--live', '--owner-approved', '--account', 'practice'], {
      MICROSOFT_ACCESS_TOKEN: 'synthetic-token',
      CI: 'true'
    })

    expect(result.failed).toBe(true)
    expect(result.stderr).toContain(liveInCiMessage)
  })

  it('refuses --live without --owner-approved before reading any token', async () => {
    const result = await runCli(['--live', '--account', 'practice'], {
      MICROSOFT_ACCESS_TOKEN: 'synthetic-token',
      CI: ''
    })

    expect(result.failed).toBe(true)
    expect(result.stderr).toContain(ownerApprovalRequiredMessage)
  })
})
