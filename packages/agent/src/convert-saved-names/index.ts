/**
 * The one-time conversion of what canary.196 and canary.197 saved to the names the code reads now
 * (ADR 0028). For a host's migration only: run each function exactly once over each saved value,
 * with every writer stopped. Nothing in Yolk imports this.
 */
export {
  convertSavedAgentEvent,
  convertSavedAgentMessage,
  convertSavedAgentStatus,
  convertSavedAgentStatusTree,
  convertSavedChatMessage,
  convertSavedChatProjection,
  convertSavedChatSessionEvent,
  convertSavedChatState,
  convertSavedRuntimeSessionEvent,
  convertSavedSubagentStatusEntry,
  convertSavedToolResult,
  SavedNamesConversionError,
  type ConvertSavedOptions
} from './convert.ts'
