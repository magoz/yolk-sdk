import { defineConnector } from '../connector.ts'
import { calendarActions } from './calendar.ts'
import { fastmailDavActions } from './dav.ts'
import { draftActions } from './drafts.ts'
import { messageActions } from './messages.ts'
import { mutationActions } from './mutations.ts'
import { fastmailJmapActions } from './methods.ts'
import { fastmailCancelScheduledSendAction, fastmailSendVerifiedMessageAction } from './sending.ts'
import { fastmailConnectorId } from './shared.ts'

export {
  FastmailCalendarEvent,
  fastmailCalendarCreateEventAction,
  fastmailCalendarUpdateEventAction
} from './calendar.ts'

export {
  FastmailCalendarSlot,
  FastmailContactsSlot,
  FastmailFilesSlot,
  FastmailDavClient,
  fastmailDavRequest,
  type FastmailDavRequest
} from './dav-client.ts'

export { FastmailDavListing } from './dav-xml.ts'

export {
  FastmailMessage,
  FastmailThread,
  FastmailGetAttachmentFileOutput,
  FastmailGetAttachmentOutput,
  fastmailGetMessageAction,
  fastmailGetThreadAction,
  fastmailGetAttachmentAction,
  fastmailAttachmentMaxBytes
} from './messages.ts'

export { fastmailDraftReplyAction, fastmailDraftUpdateAction } from './drafts.ts'

export {
  EmailBatchMessageIds,
  EmailBatchOperationStatus,
  EmailBatchResultCode,
  EmailBatchOperationOutput,
  EmailBatchResultItem,
  EmailBatchSummary,
  hasCompleteBatchCoverage
} from '../email-batch.ts'

export {
  FastmailScheduledSendAt,
  fastmailCreateDraftAction,
  fastmailSendMessageAction
} from './methods.ts'

export { FastmailSession, fastmailGetSessionAction, fastmailJmapRequest } from './jmap.ts'

export {
  FastmailReviewedDraft,
  FastmailSendingIdentity,
  fastmailAccountCanSend,
  fastmailCancelScheduledSendAction,
  fastmailFindSendingIdentity,
  fastmailSendVerifiedMessageAction,
  fastmailVerifyDraft
} from './sending.ts'

export { FastmailEmailProperty, fastmailJmapOutputs } from './outputs.ts'

export { downloadFastmailAttachment, streamFastmailAttachment } from './attachments.ts'

export {
  FastmailErrorCode,
  FastmailTokenSlot,
  fastmailConnectorId,
  fastmailMcpServerUrl,
  fastmailOAuth,
  fastmailScopes,
  fastmailSessionUrl
} from './shared.ts'

export {
  downloadFastmailBlob,
  downloadFastmailFile,
  streamFastmailBlob,
  streamFastmailFile,
  uploadFastmailBlob,
  uploadFastmailFile
} from './transfers.ts'

export const FastmailConnector = defineConnector({
  id: fastmailConnectorId,
  description: 'Fastmail email, contacts, masked addresses, vacation replies, calendars and files.',
  actions: [
    ...fastmailJmapActions,
    fastmailSendVerifiedMessageAction,
    fastmailCancelScheduledSendAction,
    ...fastmailDavActions,
    ...messageActions,
    ...draftActions,
    ...mutationActions,
    ...calendarActions
  ]
})
