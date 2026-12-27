import type { WireFixture } from '@yolk-sdk/conformance/fixture'
import {
  legacyListingExchanges,
  mcpConformanceSyntheticElicitationEnvelope,
  mcpSyntheticFixture,
  modernListingExchanges
} from './synthetic.ts'

const caseId = 'mcp.elicitation.declaration'

/** The modern listing of a host that declares form elicitation: every request says so. */
export const mcpElicitationDeclarationModernFixture: WireFixture = mcpSyntheticFixture({
  caseId,
  era: 'modern',
  note: 'An opted-in listing: the probe and tools/list declare elicitation.form in their _meta client capabilities, and the server lists normally.',
  exchanges: modernListingExchanges(undefined, mcpConformanceSyntheticElicitationEnvelope)
})

/** The legacy listing of the same host: nothing after the era probe declares elicitation. */
export const mcpElicitationDeclarationLegacyFixture: WireFixture = mcpSyntheticFixture({
  caseId,
  era: 'legacy',
  note: 'An opted-in listing in a session: the era probe declares elicitation.form, initialize declares no elicitation capability, and no later request carries _meta client capabilities.',
  exchanges: legacyListingExchanges(mcpConformanceSyntheticElicitationEnvelope)
})
