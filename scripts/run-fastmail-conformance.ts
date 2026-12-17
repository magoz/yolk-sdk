/** Read-only, practice account only. Staged recordings contain mail and must stay private. */
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Layer, Schema } from 'effect'
import {
  connectorHttpClientsFromEffectHttpClientLayer,
  staticCredentialResolverLayer
} from '../packages/connectors/src/conformance/index.ts'
import { BearerTokenCredential } from '../packages/connectors/src/credential.ts'
import {
  FastmailConformanceConfig,
  FastmailConformanceSeeds,
  fastmailConformanceCases,
  fastmailConformanceFixtureSeeds,
  type FastmailConformanceError,
  type FastmailConformanceRequirements
} from '../packages/connectors/src/fastmail/conformance/index.ts'
import {
  runConnectorConformanceCli,
  type ConnectorConformanceRunner
} from './connector-conformance-internal.ts'

export const fastmailRunner: ConnectorConformanceRunner<
  keyof FastmailConformanceSeeds,
  FastmailConformanceSeeds,
  FastmailConformanceError,
  FastmailConformanceRequirements
> = {
  provider: 'fastmail',
  displayName: 'Fastmail',
  practiceTarget: 'a practice Fastmail mailbox containing synthetic mail',
  tokenEnv: 'FASTMAIL_API_TOKEN',
  tokenScopes: 'JMAP core and mail (read only)',
  endpoint: 'https://api.fastmail.com',
  tokenFormat: {
    pattern: /^[a-zA-Z0-9._~+\/-]{16,2048}=*$/u,
    description: 'a Fastmail bearer token'
  },
  cases: fastmailConformanceCases,
  seedSources: [
    {
      key: 'messageId',
      flag: '--message-id',
      description: 'JMAP ID of a practice message with plain text and an attachment'
    },
    {
      key: 'threadId',
      flag: '--thread-id',
      description: 'JMAP ID of its thread (practice message among the first 20)'
    }
  ],
  caseSpecs: [
    {
      caseId: 'fastmail.session.mail',
      seeds: [],
      optionalSeeds: [],
      fileName: 'session.ts',
      exportName: 'fastmailSessionFixture',
      doc: 'Discover the primary mail account.'
    },
    {
      caseId: 'fastmail.mail.message',
      seeds: ['messageId'],
      optionalSeeds: [],
      fileName: 'message.ts',
      exportName: 'fastmailMessageFixture',
      doc: 'Read the practice message.'
    },
    {
      caseId: 'fastmail.mail.thread',
      seeds: ['threadId', 'messageId'],
      optionalSeeds: [],
      fileName: 'thread.ts',
      exportName: 'fastmailThreadFixture',
      doc: 'Read thread metadata.'
    },
    {
      caseId: 'fastmail.mail.missing',
      seeds: [],
      optionalSeeds: [],
      fileName: 'missing.ts',
      exportName: 'fastmailMissingFixture',
      doc: 'Look up an absent message.'
    }
  ],
  fixtureSeeds: fastmailConformanceFixtureSeeds,
  seedNoun: 'ids',
  seedsTypeName: 'FastmailConformanceSeeds',
  seedsExportName: 'fastmailConformanceFixtureSeeds',
  configName: 'FastmailConformanceConfig',
  decodeSeeds: Schema.decodeUnknownOption(FastmailConformanceSeeds),
  invalidSeedsMessage: 'Expected JMAP message and thread IDs.',
  casePorts: (http, token, seeds) =>
    Layer.mergeAll(
      connectorHttpClientsFromEffectHttpClientLayer.pipe(Layer.provide(http)),
      staticCredentialResolverLayer(BearerTokenCredential.make({ token })),
      Layer.succeed(FastmailConformanceConfig, seeds)
    ),
  recordedRequestHeaders: [],
  nameKeys: /^(name|email|username)$/u,
  textKeys: /^(subject|preview|value)$/u,
  listEveryString: true,
  recoveryAdvice: 'All checks are read only.',
  reviewNotice: {
    heading: 'Private mailbox data. Never commit recordings.',
    seeds: 'replace every ID',
    promote: 'replace all bodies and identifiers with synthetic data',
    stagedFixture: 'private until replaced wholesale',
    stagedSeeds: 'synthetic replacement'
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  runConnectorConformanceCli(fastmailRunner)
