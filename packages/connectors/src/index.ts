export {
  ConnectorBinaryHttpClient,
  ConnectorBinaryHttpError,
  ConnectorBinaryHttpStreamResponse
} from './binary-http.ts'

export type {
  ConnectorBinaryHttpBodyStream,
  ConnectorBinaryHttpBufferedResponse,
  ConnectorBinaryHttpClientApi,
  ConnectorBinaryHttpRequest,
  ConnectorBinaryHttpResponse
} from './binary-http.ts'

export { defineAction } from './action.ts'

export { connectorActionFile, sniffBase64MimeType } from './file-output.ts'

export type {
  ActionExecutionInput,
  ConnectorAction,
  ConnectorActionAccess,
  ConnectorActionFile,
  ConnectorActionFileOutput,
  UnknownConnectorActionFileOutput,
  DefineActionOptions,
  TypedConnectorAction,
  UnknownActionExecutionInput
} from './action.ts'

export { defineConnector } from './connector.ts'

export type { Connector, ConnectorInvokeInput, DefineConnectorOptions } from './connector.ts'

export {
  ApiKeyCredential,
  BearerTokenCredential,
  CredentialBinding,
  CredentialKind,
  CredentialResolver,
  CredentialSlot,
  OAuthCredential,
  RuntimeCredential,
  UsernamePasswordCredential,
  findCredentialBinding,
  makeCredentialBinding,
  resolveCredential
} from './credential.ts'

export type { CredentialResolveRequest, CredentialResolverApi } from './credential.ts'

export { ConnectorError, ConnectorErrorCause } from './error.ts'

export { optionalStringConfig, requiredStringConfig } from './config.ts'

export {
  ConnectorHttpClient,
  ConnectorHttpRequest,
  ConnectorHttpResponse,
  HttpMethod,
  decodeJsonResponse
} from './http.ts'

export type { ConnectorHttpClientApi } from './http.ts'

export { ConnectorIntegration, IntegrationConfig, makeIntegration } from './integration.ts'

export { PortableMetadata } from './portable-metadata.ts'

export { parseUnsubscribeMethods } from './unsubscribe.ts'

export type {
  UnsubscribeHttpMethod,
  UnsubscribeMailtoMethod,
  UnsubscribeMethods
} from './unsubscribe.ts'

export { ActionResult, ProviderFailure } from './result.ts'

export type { ActionResult as ActionResultType } from './result.ts'

export { ConnectorBinaryWriteHttpClient } from './binary-write-http.ts'

export type {
  ConnectorBinaryUploadSessionRequest,
  ConnectorBinaryWriteHttpClientApi,
  ConnectorBinaryWriteHttpRequest,
  ConnectorBinaryWriteStreamRequest
} from './binary-write-http.ts'

export { ConnectorFileTransferError, connectorLinkExpiryMarginMs } from './file-transfer.ts'

export {
  base64MimeLinesLength,
  mimeBase64LineLength,
  streamBase64MimeLines,
  streamedMime,
  StreamedMimePiece
} from './mime-stream.ts'

export type {
  ConnectorFileTransferBudget,
  ConnectorFileBytes,
  ConnectorFileStream,
  ConnectorUploadBody,
  ConnectorUploadContent
} from './file-transfer.ts'
