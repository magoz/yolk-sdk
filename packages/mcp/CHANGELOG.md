# @yolk-sdk/mcp

## 0.1.0-canary.202

### Minor Changes

- 41f46ab: Get a remote MCP server's events by webhook (MCP Events, SEP-3415, beta). The connection of `connectMcp` and `layerMcpHttp` has `listEvents`, `subscribeEvent` and `unsubscribeEvent` (`McpEventClient`), with the routing headers the protocol asks for. `makeMcpWebhookSecret` makes a subscription's secret, and `verifyMcpWebhook` checks a request over its raw body and answers what it delivers: an event, a gap, the end of the subscription, or the server's question whether the address wants deliveries. Storing, renewing and dropping repeats are the host's. This stands in until Effect's `McpClient` has events (Effect-TS/effect#12784).

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.202
  - @yolk-sdk/conformance@0.1.0-canary.202

## 0.1.0-canary.201

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/connectors`. No code changes in this package.
- Updated dependencies
- Updated dependencies [4fa27ef]
- Updated dependencies [db68faf]
  - @yolk-sdk/conformance@0.1.0-canary.201
  - @yolk-sdk/agent@0.1.0-canary.201

## 0.1.0-canary.200

### Minor Changes

- 189a8f8: Breaking for `@yolk-sdk/mcp/conformance`, `@yolk-sdk/connectors/{afloat,figma}/conformance` and `@yolk-sdk/emulators/mcp`: the MCP conformance cases run Effect's client, and their fixtures record its wire. Case ids and the number of fixtures are the same; `mcp.legacy.session` no longer claims anything of a standing `GET`. What the recorded requests say differently: JSON-RPC ids are numbers counted from 1 on each connection (`mcpConformanceDiscoverRequestId` is `1`, it was `'server-discover-probe-1'`; `initialize` is `1`, a listing `2`, a call `3`), a legacy `tools/list` carries `params: {}`, the `DELETE` that ends a session carries `accept`, the era probe declares form elicitation too when the host does, and no standing `GET` is opened. A case's client failure is an `McpClientError`.

  The observer's exchanges lose `responseFeeds` and gain `responseOpen`: the client stops reading an event stream at its response, and `responseBody` then holds what arrived. The call gate counts that, and refuses a stream with a line that means nothing in SSE. `eventsource-parser` is no longer a dependency.

  `@yolk-sdk/emulators/mcp` answers these requests. The two `GET` rows are gone (nineteen rows), as no fixture records one, and the closing `DELETE` must carry the recorded `accept`.

- 189a8f8: Breaking: every name that left `@yolk-sdk/mcp` with the official SDK. Most were the SDK's own, re-exported: import them from it, or use `McpSchema` in `effect/ai`. For Yolk's own names the package README has a table of old and new ("Coming from the official SDK").

  Breaking API: `Removed export: @yolk-sdk/mcp/client: defaultMcpClientInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: defaultMcpSecurityPolicy`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpClientInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpLocalServerConfig`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpRemoteServerConfig`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpSecurityPolicy`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpServerConfig`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: callLocalMcpServerTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: callMcpServerTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: callRemoteMcpServerTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: callRemoteMcpServerToolResumable`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: listLocalMcpServerTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: listMcpServerTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: listMcpTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: listRemoteMcpServerTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: resumeRemoteMcpServerToolCall`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallMcpServerToolInput`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallRemoteMcpServerToolInput`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpClientOptions`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/client: McpResolvedTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpResumableToolCallError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResumeRemoteMcpServerToolCallInput`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpErrorCause`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: decodeJsonRpcMessageFromJson`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: decodeJsonRpcResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: decodeJsonRpcResponseFromJson`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: decodeToolCallResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: decodeToolsListResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: encodeJsonRpcMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializeClientInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializeParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcErrorObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcSuccessResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: jsonRpcErrorToMcpError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: legacyMcpProtocolVersion`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: makeInitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: makeInitializeParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: makeJsonRpcRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpTool`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/client: mcpToolToToolDef`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TextContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolsCallParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolsListResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonRpcMessageType`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/client: McpToolExposureResolver`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AddClientAuthentication`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Annotations`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AssertionCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AudioContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthorizationServerMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: AuthorizationServerMismatchError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: BAGGAGE_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: BaseContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: BaseMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: BlobResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: BooleanSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CLIENT_CAPABILITIES_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CLIENT_INFO_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CacheEntry`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CacheKey`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CacheMode`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CacheScope`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CacheableRequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallToolRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallToolRequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallToolRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CancelTaskRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CancelTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CancelledNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CancelledNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Client`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientAuthMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientCredentialsProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientCredentialsProviderOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ClientResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompatibilityCallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompleteRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompleteRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompleteRequestPrompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompleteRequestResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CompleteResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ConnectOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageRequestParamsBase`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageRequestParamsWithTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateMessageResultWithTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CreateTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CrossAppAccessContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CrossAppAccessProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: CrossAppAccessProviderOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Cursor`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DEFAULT_NEGOTIATED_PROTOCOL_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DEFAULT_REQUEST_TIMEOUT_MSEC`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DPOP_SUPPORTED_ALGS`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DiscoverAndRequestJwtAuthGrantOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DiscoverRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DiscoverResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopAlg`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopKeyPair`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopProofRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopSession`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopSessionSource`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: DpopTokenSource`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitRequestFormParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitRequestURLParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitationCompleteNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ElicitationCompleteNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: EmbeddedResource`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: EmptyResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: EnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: FetchLike`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GenerateDpopKeyPairOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetPromptRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetPromptRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetPromptResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetTaskPayloadRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetTaskPayloadResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetTaskRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: GetTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: HandlerResultTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: INTERNAL_ERROR`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: INVALID_PARAMS`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: INVALID_REQUEST`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Icon`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Icons`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: IdJagTokenExchangeResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ImageContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Implementation`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InMemoryResponseCacheStore`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InMemoryResponseCacheStoreOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InMemoryTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InitializeResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputRequests`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputRequiredOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputRequiredResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InputResponses`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InsecureTokenEndpointError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InsufficientScopeError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InternalError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InvalidParamsError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: InvalidRequestError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: IssuerMismatchError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONArray`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPCResultResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONRPC_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JSONValue`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonSchemaType`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonSchemaValidator`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JsonSchemaValidatorResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: JwtAuthGrantResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LATEST_PROTOCOL_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LOG_LEVEL_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LegacyTitledEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListChangedCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListChangedHandlers`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListChangedOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListPromptsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListPromptsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListResourceTemplatesRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListResourceTemplatesResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListResourcesRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListResourcesResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListRootsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListRootsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListTasksRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListTasksResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListToolsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ListToolsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LoggingLevel`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LoggingMessageNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LoggingMessageNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: LoggingOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MAX_CACHE_TTL_MS`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: METHOD_NOT_FOUND`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MaybePromise`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: McpSubscription`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MessageClassification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MessageExtraInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MethodNotFoundError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Middleware`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MissingRequiredClientCapabilityError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MissingRequiredClientCapabilityErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ModelHint`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ModelPreferences`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: MultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Notification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: NotificationMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: NotificationOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: NotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: NotificationTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: NumberSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientFlowError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientInformation`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientInformationContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientInformationFull`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientInformationMixed`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthClientRegistrationError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthDiscoveryState`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthProtectedResourceMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthServerInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthTokenRevocationRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OAuthTokens`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OpenIdProviderDiscoveryMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: OpenIdProviderMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PARSE_ERROR`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PROTOCOL_VERSION_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PaginatedRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PaginatedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PaginatedResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ParseError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PingRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PrimitiveSchemaDefinition`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PriorDiscovery`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PrivateKeyJwtProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PrivateKeyJwtProviderOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Progress`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProgressCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProgressNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProgressNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProgressToken`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Prompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PromptArgument`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PromptListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PromptMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: PromptReference`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Protocol`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProtocolEra`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProtocolError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProtocolErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ProtocolOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RELATED_TASK_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ReadBuffer`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ReadResourceRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ReadResourceRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ReadResourceResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ReconnectionScheduler`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RegistrationRejectedError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RelatedTaskMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Request`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestHandlerSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestId`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestJwtAuthGrantOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestLogger`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestMeta`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestMetaEnvelope`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestMetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestStateAccessor`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RequestTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Resource`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceLink`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceNotFoundError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceTemplateReference`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceTemplateType`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceUpdatedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResourceUpdatedNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResponseCacheStore`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Result`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResultMetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ResultTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Role`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Root`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: RootsListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SERVER_INFO_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SSEClientTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SSEClientTransportOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: STDIO_DEFAULT_MAX_BUFFER_SIZE`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SUBSCRIPTION_ID_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SUPPORTED_PROTOCOL_VERSIONS`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SamplingContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SamplingMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SamplingMessageContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SdkError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SdkErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SdkHttpError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SdkHttpErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ServerCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ServerContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ServerNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ServerRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ServerResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SetLevelRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SetLevelRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SpecTypeName`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SpecTypes`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SseError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StandardSchemaV1`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StandardSchemaV1Sync`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StandardSchemaWithJSON`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StartSSEOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StaticPrivateKeyJwtProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StaticPrivateKeyJwtProviderOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StoredOAuthClientInformation`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StoredOAuthTokens`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StreamableHTTPClientTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StreamableHTTPClientTransportOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StreamableHTTPReconnectionOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: StringSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscribeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscribeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionFilter`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsAcknowledgedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsAcknowledgedNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsListenRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsListenRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsListenResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: SubscriptionsListenResultMeta`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TRACEPARENT_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TRACESTATE_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Task`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskAugmentedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskCreationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskStatus`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskStatusNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TaskStatusNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TextContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TextResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TitledMultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TitledSingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Tool`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolAnnotations`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolChoice`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolExecution`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolResultContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: ToolUseContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Transport`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: TransportSendOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UnauthorizedError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UnsubscribeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UnsubscribeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UnsupportedProtocolVersionError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UnsupportedProtocolVersionErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UntitledMultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UntitledSingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UriTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: UrlElicitationRequiredError`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: Variables`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: VersionNegotiationMode`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: VersionNegotiationOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: VersionNegotiationProbeOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: accessTokenHash`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: applyMiddlewares`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: assertCompleteRequestPrompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: assertCompleteRequestResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: assertSecureTokenEndpoint`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: auth`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: buildDiscoveryUrls`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: checkResourceAllowed`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: computeScopeUnion`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: createFetchWithInit`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: createMiddleware`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: createPrivateKeyJwtAuth`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: deserializeMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: discoverAndRequestJwtAuthGrant`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: discoverAuthorizationServerMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: discoverOAuthMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: discoverOAuthProtectedResourceMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: discoverOAuthServerInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: exchangeAuthorization`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: exchangeJwtAuthGrant`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: extractResourceMetadataUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: extractWWWAuthenticateParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: fetchToken`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: fromJsonSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: generateDpopKeyPair`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: getDisplayName`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: getSupportedElicitationModes`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isCallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isDpopNonceChallenge`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isHttpsUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isInitializeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isInitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isInputRequiredResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJSONRPCErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJSONRPCNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJSONRPCRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJSONRPCResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJSONRPCResultResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isJsonContentType`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isSpecType`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isStrictScopeSuperset`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: isTaskAugmentedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: jsonSchemaValidator`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: mergeCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: parseErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: parseJSONRPCMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: preloadSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: prepareAuthorizationCodeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: refreshAuthorization`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: registerClient`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: requestJwtAuthorizationGrant`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: resolveClientMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: resourceUrlFromServerUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: selectClientAuthMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: selectResourceURL`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: serializeMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: specTypeSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: startAuthorization`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: validateAuthorizationResponseIssuer`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: validateClientMetadataUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: withDpop`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: withDpopFromProvider`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: withInputRequired`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: withLogging`
  Breaking API: `Removed export: @yolk-sdk/mcp/client: withOAuth`
  Breaking API: `Removed subpath: @yolk-sdk/mcp/core`
  Breaking API: `Removed subpath: @yolk-sdk/mcp/client/node`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpAuthRejectedCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpCallReadCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpCallToolErrorCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpElicitationDeclarationCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpLegacySessionCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpModernStatelessCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpNegotiationEraCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpResponseEncodingCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpServerPingCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpToolsListCase`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpUnknownToolCase`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/conformance: McpConformanceCase`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/conformance: McpConformanceError`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/conformance: McpObservedExchange`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/conformance: mcpConformanceDiscoverRequestId`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: legacyMcpProtocolVersion`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcErrorObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcSuccessResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: JsonRpcMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: McpToolAnnotations`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: McpTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: ToolsListResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: TextContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: InitializeClientInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: InitializeParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: InitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: ToolsCallParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: makeJsonRpcRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: makeInitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: makeInitializeParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: jsonRpcErrorToMcpError`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/protocol: McpToolExposureResolver`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/protocol: mcpToolToToolDef`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: decodeJsonRpcResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: decodeToolsListResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: decodeToolCallResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: encodeJsonRpcMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: decodeJsonRpcResponseFromJson`
  Breaking API: `Removed export: @yolk-sdk/mcp/protocol: decodeJsonRpcMessageFromJson`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/server: approvalForm`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: declaresFormElicitation`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/server: McpServerApprovalOptions`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/server: McpServerCallOutcome`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/server: mcpFormBoolean`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/server: mcpFormChoice`
  Breaking API: `Incompatible value: @yolk-sdk/mcp/server: mcpFormMultiSelect`
  Breaking API: `Incompatible type: @yolk-sdk/mcp/server: McpServerForm`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: makeMcpToolServer`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpToolServer`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: runStdioMcpServer`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Annotations`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: AnyToolHandler`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: AudioContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: AuthInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: AuthMetadataOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: AuthorizationServerMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BAGGAGE_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BaseContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BaseMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BaseToolCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BearerAuthOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BlobResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: BooleanSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CLIENT_CAPABILITIES_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CLIENT_INFO_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CacheHint`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CacheScope`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CallToolRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CallToolRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CancelTaskRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CancelTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CancelledNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CancelledNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ClientCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ClientContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ClientNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ClientRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ClientResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompatibilityCallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompletableSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteRequestPrompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteRequestResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteResourceTemplateCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CompleteResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMcpHandlerOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageRequestParamsBase`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageRequestParamsWithTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateMessageResultWithTools`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: CreateTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Cursor`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: DEFAULT_MAX_REQUEST_BODY_SIZE`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: DEFAULT_NEGOTIATED_PROTOCOL_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: DEFAULT_REQUEST_TIMEOUT_MSEC`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: DiscoverRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: DiscoverResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitInputParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitRequestFormParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitRequestURLParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitationCompleteNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ElicitationCompleteNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: EmbeddedResource`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: EmptyResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: EnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: EventId`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: EventStore`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: FetchLike`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetPromptRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetPromptRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetPromptResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetTaskPayloadRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetTaskPayloadResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetTaskRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: GetTaskResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: HandleRequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: HandlerResultTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: HostHeaderValidationResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: INTERNAL_ERROR`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: INVALID_PARAMS`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: INVALID_REQUEST`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Icon`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Icons`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: IdJagTokenExchangeResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ImageContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Implementation`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InMemoryServerEventBus`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InMemoryTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundClassificationOutcome`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundHttpRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundLadderRejection`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundLegacyRoute`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundLegacyRouteReason`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundModernRoute`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InboundValidationRung`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InitializeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InitializeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InitializeResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputRequests`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputRequiredResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputRequiredSpec`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputResponseView`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InputResponses`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InternalError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InvalidParamsError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: InvalidRequestError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: IsLegacyRequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONArray`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPCResultResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONRPC_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JSONValue`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JsonSchemaType`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JsonSchemaValidator`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: JsonSchemaValidatorResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LATEST_PROTOCOL_VERSION`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LOG_LEVEL_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LegacyHttpHandler`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LegacyStatelessFallbackOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LegacyTitledEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListChangedCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListChangedHandlers`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListChangedOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListPromptsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListPromptsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListResourceTemplatesRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListResourceTemplatesResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListResourcesCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListResourcesRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListResourcesResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListRootsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListRootsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListTasksRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListTasksResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListToolsRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ListToolsResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LoggingLevel`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LoggingMessageNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: LoggingMessageNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: METHOD_NOT_FOUND`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpHandlerRequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpHttpHandler`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpRequestContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpServer`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpServerFactory`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: McpServerOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MessageClassification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MessageExtraInfo`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MethodNotFoundError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MissingRequiredClientCapabilityError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MissingRequiredClientCapabilityErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ModelHint`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ModelPreferences`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: MultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Notification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: NotificationMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: NotificationOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: NotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: NotificationTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: NumberSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthClientInformation`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthClientInformationFull`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthClientInformationMixed`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthClientMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthClientRegistrationError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthProtectedResourceMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthTokenRevocationRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthTokenVerifier`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OAuthTokens`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OpenIdProviderDiscoveryMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OpenIdProviderMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: OriginValidationResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PARSE_ERROR`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PROTOCOL_VERSION_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PaginatedRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PaginatedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PaginatedResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ParseError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PerRequestHTTPServerTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PerRequestHTTPServerTransportOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PerRequestMessageExtra`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PerRequestResponseMode`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PingRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PrimitiveSchemaDefinition`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Progress`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProgressCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProgressNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProgressNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProgressToken`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Prompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PromptArgument`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PromptCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PromptListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PromptMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: PromptReference`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Protocol`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProtocolEra`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProtocolError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProtocolErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ProtocolOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RELATED_TASK_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadBuffer`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadResourceCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadResourceRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadResourceRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadResourceResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ReadResourceTemplateCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RegisteredPrompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RegisteredResource`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RegisteredResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RegisteredTool`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RelatedTaskMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Request`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestHandlerSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestId`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestMeta`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestMetaEnvelope`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestMetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestMethod`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestStateAccessor`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestStateCodec`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestStateCodecOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RequestTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Resource`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceLink`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceNotFoundError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceTemplateReference`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceTemplateType`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceUpdatedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResourceUpdatedNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Result`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResultMetaObject`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ResultTypeMap`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Role`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Root`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: RootsListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SERVER_INFO_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: STDIO_DEFAULT_MAX_BUFFER_SIZE`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SUBSCRIPTION_ID_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SUPPORTED_PROTOCOL_VERSIONS`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SamplingContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SamplingMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SamplingMessageContentBlock`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ScopeChallenge`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ScopeChallengeHandler`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SdkError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SdkErrorCode`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SdkHttpError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SdkHttpErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Server`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerContext`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerEvent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerEventBus`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerNotifier`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ServerResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SetLevelRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SetLevelRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SpecTypeName`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SpecTypes`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StandardSchemaV1`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StandardSchemaV1Sync`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StandardSchemaWithJSON`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StoredOAuthClientInformation`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StoredOAuthTokens`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StreamId`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: StringSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscribeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscribeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionFilter`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsAcknowledgedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsAcknowledgedNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsListenRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsListenRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsListenResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: SubscriptionsListenResultMeta`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TRACEPARENT_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TRACESTATE_META_KEY`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Task`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskAugmentedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskCreationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskStatus`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskStatusNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TaskStatusNotificationParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TextContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TextResourceContents`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TitledMultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TitledSingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Tool`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolAnnotations`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolCallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolChoice`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolExecution`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolListChangedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolResultContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: ToolUseContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Transport`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: TransportSendOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UnsubscribeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UnsubscribeRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UnsupportedProtocolVersionError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UnsupportedProtocolVersionErrorData`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UntitledMultiSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UntitledSingleSelectEnumSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UriTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: UrlElicitationRequiredError`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: Variables`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: VerifyBearerTokenOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: WebStandardStreamableHTTPServerTransport`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: WebStandardStreamableHTTPServerTransportOptions`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: acceptedContent`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: assertCompleteRequestPrompt`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: assertCompleteRequestResourceTemplate`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: bearerAuthChallengeResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: buildOAuthProtectedResourceMetadata`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: checkResourceAllowed`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: classifyInboundRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: completable`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: createFetchWithInit`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: createMcpHandler`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: createRequestStateCodec`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: deserializeMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: fromJsonSchema`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: getDisplayName`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: getOAuthProtectedResourceMetadataUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: hostHeaderValidationResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: inputRequired`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: inputResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isCallToolResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isCompletable`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isInitializeRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isInitializedNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isInputRequiredResult`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJSONRPCErrorResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJSONRPCNotification`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJSONRPCRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJSONRPCResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJSONRPCResultResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isJsonContentType`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isLegacyRequest`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isSpecType`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: isTaskAugmentedRequestParams`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: jsonSchemaValidator`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: legacyStatelessFallback`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: localhostAllowedHostnames`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: localhostAllowedOrigins`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: mergeCapabilities`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: oauthMetadataResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: originValidationResponse`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: parseJSONRPCMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: preloadSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: readRequestBody`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: requireBearerAuth`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: requireScopes`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: resourceUrlFromServerUrl`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: serializeMessage`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: specTypeSchemas`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: validateHostHeader`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: validateOriginHeader`
  Breaking API: `Removed export: @yolk-sdk/mcp/server: verifyBearerToken`
  Breaking API: `Removed subpath: @yolk-sdk/mcp/server/node`

- 189a8f8: Breaking: `@yolk-sdk/mcp` is built on Effect's own MCP client and server (`effect/ai`) and keeps only what those do not have. The official SDK is no longer a dependency and no longer re-exported; `./core`, `./client/node` and `./server/node` are gone. The package README has a table of every old name and its new one ("Coming from the official SDK").

  Client:

  - `layerMcpHttp` (or `connectMcp`) gives Effect's `McpClient` in the version the server speaks. `callMcpTool` and `resumeMcpTool` take that client. They replace `listRemoteMcpServerTools`, `callRemoteMcpServerTool`, `callRemoteMcpServerToolResumable` and `resumeRemoteMcpServerToolCall`: list with `client.listTools()`, adapt with `resolveMcpTools`, call with the listed tool.
  - Every call answers `Complete` or `InputRequired`. Every call names its `timeout` (it was 30 s unless you said otherwise), and one message is bounded at 16 MiB (`maxMessageBytes`).
  - Failures are Effect's `McpClientError` with a typed `reason`; `McpError` is gone. An answer that is no valid pause is a `ValidationError`, no longer an `McpInputRequiredError`.
  - `mcpToolHints(tool)` answers the four hints as the server sent them. Effect's `tool.annotations` has defaults filled in: do not read "not said" from it.
  - An output schema that cannot be read is logged and the answer accepted, instead of failing the call before it is sent.
  - A call, listing or test under a `TestClock` now follows that clock.
  - When a server asks something while a tool runs (a `ping`), what it makes of the reply no longer matters to the call. After a deadline, an older server that hangs costs 2 s at most, and 250 ms when an interruption closes the connection.
  - Local servers over stdio are Effect's `McpClient.layerStdio`.
  - `mcpToolToToolDef` and `exposure` take Effect's `McpSchema.Tool`. The `JsonRpc*`, `Initialize*`, `make*` and `decode*` helpers are gone.

  Server:

  - `makeMcpToolServer({ name, version, tools, approvals })` is now two calls. `mcpServerTools({ tools, approvals })` is a layer that adds Yolk tools to any Effect `McpServer`; `handleMcpHttpRequest({ name, version, registrations }, request)` answers one web request with a server built for it, in both protocol eras and without a session. Skills, resources and prompts are Effect's own layers beside it.
  - `approvals` takes the server's name, which its states are bound to: `{ serverName, key, principal, ttlSeconds }`. Prompts that were open during the upgrade are asked again.
  - `runStdioMcpServer` is gone: use `McpServer.runStdio` or `McpServer.layerStdio` with `mcpServerTools`. So are `handleLine` and `handleJson`.
  - `declaresFormElicitation` is no longer exported, `McpServerCallOutcome` holds Effect's `McpSchema.InputRequired`, and `McpServerError.cause` no longer has `parse` and `protocol`.
  - Arguments are checked against the tool's input schema before anyone is asked and before anything runs. Every request body is bounded by `maxRequestBodySize`, those without `MCP-Protocol-Version` too. A 2025-era `tools/call` of an approval tool says why nothing ran, whatever its headers. A tool that dies answers an error result that says nothing of the cause; the log names the tool, and the cause goes to Effect's `ErrorReporter`.
  - A request that names version `2024-10-07` is answered `400`. For `2025-03-26` and `2024-11-05`, the root of a listed input schema keeps only `type`, `properties`, `required` and `$defs`.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.200
  - @yolk-sdk/conformance@0.1.0-canary.200

## 0.1.0-canary.199

### Patch Changes

- bfd7086: Advance in lockstep with `@yolk-sdk/connectors`, which adds a person's Telegram account. No code changes in this package.
- Updated dependencies [bfd7086]
  - @yolk-sdk/agent@0.1.0-canary.199
  - @yolk-sdk/conformance@0.1.0-canary.199

## 0.1.0-canary.198

### Patch Changes

- 59202c5: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`, whose saved names are now the names in code, and with `@yolk-sdk/connectors`, whose Gmail reply drafts answer the sender. No code changes in this package.
- Updated dependencies [59202c5]
- Updated dependencies [59202c5]
  - @yolk-sdk/conformance@0.1.0-canary.198
  - @yolk-sdk/agent@0.1.0-canary.198

## 0.1.0-canary.197

### Minor Changes

- c1c5d56: Optional inputs that accept `undefined` now say so in their type (`field?: T | undefined`), and so do the few outputs that can hold it. The packages compile with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, as most hosts do, so a type that breaks under them fails here first.

  - A host that compiles with `exactOptionalPropertyTypes` can pass `undefined` for these fields. Where it copies such a field into its own type, that type needs `| undefined` too, or the field left out.
  - `@yolk-sdk/codemode`: `CodeModeCatalogSummary` rejects a namespace with `description: undefined`. Leave `description` out when there is none.
  - `@yolk-sdk/sandbox`: options that are not set are left out of the Vercel SDK's `Sandbox.create` call. They were passed as `undefined`.
  - `@yolk-sdk/agent`: an OpenCode Go protocol the types do not allow is no longer answered with an `LLMError`; the compiler refuses it.
  - `@yolk-sdk/conformance`, `@yolk-sdk/emulators`: internal changes only.

  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInputToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInteractionToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeToolResultToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: ToolRegistration`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/voice: VoiceSessionOptions`
  Breaking API: `Incompatible value: @yolk-sdk/codemode: CodeModeCatalogSummary`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: ConnectorAction`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: Connector`
  Breaking API: `Incompatible type: @yolk-sdk/files: FileToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/knowledge/agent: KnowledgeLookupHandlers`
  Breaking API: `Incompatible type: @yolk-sdk/sandbox/agent: SandboxToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SequenceDurableAgentEventInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SequenceDurableAgentEventInput`

### Patch Changes

- Updated dependencies [c1c5d56]
- Updated dependencies [8f7d145]
- Updated dependencies [77b4f86]
- Updated dependencies [c363d6e]
- Updated dependencies [c1c5d56]
- Updated dependencies [5cdb7d4]
  - @yolk-sdk/agent@0.1.0-canary.197
  - @yolk-sdk/conformance@0.1.0-canary.197

## 0.1.0-canary.196

### Patch Changes

- cd67f2f: Advance in lockstep with Fastmail scheduled sends. No code changes in these packages.
- Updated dependencies [cd67f2f]
  - @yolk-sdk/agent@0.1.0-canary.196
  - @yolk-sdk/conformance@0.1.0-canary.196

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.
- Updated dependencies [09de63b]
  - @yolk-sdk/agent@0.1.0-canary.195
  - @yolk-sdk/conformance@0.1.0-canary.195

## 0.1.0-canary.194

### Patch Changes

- 6f37c0c: Advance in lockstep with the media size wording and the stricter Fastmail folder check. No code
  changes in these packages.
- Updated dependencies [d1352b5]
- Updated dependencies [6f37c0c]
  - @yolk-sdk/agent@0.1.0-canary.194
  - @yolk-sdk/conformance@0.1.0-canary.194

## 0.1.0-canary.193

### Patch Changes

- 7102326: Advance in lockstep with the agent compaction budgets and the reviewed Fastmail sending. No direct
  changes.
- Updated dependencies [7102326]
- Updated dependencies [7102326]
  - @yolk-sdk/agent@0.1.0-canary.193
  - @yolk-sdk/conformance@0.1.0-canary.193

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.
- Updated dependencies [8dd2cae]
- Updated dependencies [8dd2cae]
- Updated dependencies [9b7835b]
  - @yolk-sdk/agent@0.1.0-canary.192
  - @yolk-sdk/conformance@0.1.0-canary.192

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Advance in lockstep with the Fastmail connector fixes. No direct changes.
- Updated dependencies [1d59be9]
  - @yolk-sdk/agent@0.1.0-canary.191
  - @yolk-sdk/conformance@0.1.0-canary.191

## 0.1.0-canary.190

### Patch Changes

- 016ae81: Advance in lockstep with the Fastmail connector and emulator. No direct changes.
- Updated dependencies [016ae81]
  - @yolk-sdk/agent@0.1.0-canary.190
  - @yolk-sdk/conformance@0.1.0-canary.190

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [48d5f98]
- Updated dependencies [48d5f98]
  - @yolk-sdk/agent@0.1.0-canary.189
  - @yolk-sdk/conformance@0.1.0-canary.189

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Advance in lockstep with the Gmail multipart fix in `@yolk-sdk/connectors`. No direct changes.
- Updated dependencies [01e42da]
  - @yolk-sdk/agent@0.1.0-canary.188
  - @yolk-sdk/conformance@0.1.0-canary.188

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Stop advertising tool-list change notifications on stateless HTTP servers. Clients no longer open
  and repeatedly reconnect a subscription that cannot deliver changes across requests.
- Updated dependencies [a823dcf]
  - @yolk-sdk/agent@0.1.0-canary.187
  - @yolk-sdk/conformance@0.1.0-canary.187

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.
- Updated dependencies [172a49c]
- Updated dependencies [172a49c]
  - @yolk-sdk/agent@0.1.0-canary.186
  - @yolk-sdk/conformance@0.1.0-canary.186

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [a33be84]
- Updated dependencies [a33be84]
  - @yolk-sdk/conformance@0.1.0-canary.185
  - @yolk-sdk/agent@0.1.0-canary.185

## 0.1.0-canary.184

### Patch Changes

- Updated dependencies [424d083]
  - @yolk-sdk/agent@0.1.0-canary.184
  - @yolk-sdk/conformance@0.1.0-canary.184

## 0.1.0-canary.183

### Patch Changes

- Updated dependencies [25655ce]
  - @yolk-sdk/agent@0.1.0-canary.183
  - @yolk-sdk/conformance@0.1.0-canary.183

## 0.1.0-canary.182

### Patch Changes

- Updated dependencies [ab82b31]
- Updated dependencies [9931da0]
  - @yolk-sdk/agent@0.1.0-canary.182
  - @yolk-sdk/conformance@0.1.0-canary.182

## 0.1.0-canary.181

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.181
- @yolk-sdk/conformance@0.1.0-canary.181

## 0.1.0-canary.180

### Patch Changes

- Updated dependencies [b11f01b]
  - @yolk-sdk/agent@0.1.0-canary.180
  - @yolk-sdk/conformance@0.1.0-canary.180

## 0.1.0-canary.179

### Patch Changes

- Updated dependencies [6bb309e]
- Updated dependencies [86627b8]
- Updated dependencies [6bb309e]
  - @yolk-sdk/agent@0.1.0-canary.179
  - @yolk-sdk/conformance@0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

### Patch Changes

- Updated dependencies [81966e5]
  - @yolk-sdk/agent@0.1.0-canary.178
  - @yolk-sdk/conformance@0.1.0-canary.178

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.
- Updated dependencies [d20d6e6]
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.177
  - @yolk-sdk/conformance@0.1.0-canary.177

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.
- Updated dependencies
- Updated dependencies [2ceb6bc]
  - @yolk-sdk/conformance@0.1.0-canary.176
  - @yolk-sdk/agent@0.1.0-canary.176

## 0.1.0-canary.175

### Minor Changes

- 909f350: `McpResultFileSink.minStreamedTextChars`: a streamed text's own threshold (a text block's `text`, a resource's `text`), so a host can keep bounded texts such as JSON answers inline, their value parsed as before, while images, audio and blobs stream from `minStreamedChars`. Defaults to `minStreamedChars` (unchanged behaviour). A string of more than its threshold streams; one of at most that many stays (the docs said "at least"). Both thresholds must be finite (a `NaN` or `Infinity` threshold, or a `maxInlineBytes` or `textPreviewBytes` that is not finite, is a host bug: the call dies) and are clamped to 4 through `maxInlineBytes`, so a host threshold past `maxInlineBytes` streams those strings instead of holding them. The scan holds a candidate string in a buffer it grows up to the larger threshold, never past it (with the copy it passes on, at most about twice the threshold). A streamed text's ASCII escapes join its raw run instead of flushing the UTF-8 decoder each time (a 60 MiB escaped text scans about five times faster).

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.175
  - @yolk-sdk/conformance@0.1.0-canary.175

## 0.1.0-canary.174

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (outgoing email streams: streamed MIME, Gmail send and draft twins, Outlook attachment ranges from a stream). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.174
  - @yolk-sdk/conformance@0.1.0-canary.174

## 0.1.0-canary.173

### Minor Changes

- c533786: Stream large remote MCP result files (ADR 0021): `callRemoteMcpServerTool`, `callRemoteMcpServerToolResumable` and `resumeRemoteMcpServerToolCall` take an optional `files: McpResultFileSink`. With it each response body (JSON or SSE) streams to the SDK through an incremental scan that diverts strings of at least `minStreamedChars` bytes (default `defaultMcpMinStreamedChars`, 64 KiB) into the sink's `stage` as they arrive (behind a one-chunk queue), replacing each with a placeholder: base64 (`result.content[i].data`, `result.content[i].resource.blob`) decoded to its bytes, text (`result.content[i].text`, `result.content[i].resource.text`) to the UTF-8 the SDK's parse reads. The adapted result commits each staged file under its block's name and type and returns it as `FileStored` (viewed as the sink's `view` decides); a streamed text shows the model its first `textPreviewBytes` (default `defaultMcpTextPreviewBytes`, 16 KiB) and a truncation note, and is a file field, not part of `value`. The rest of a response is bounded by `maxInlineBytes` (new `McpError` cause `too_large`); a cut response stores nothing; short strings and calls without `files` are unchanged. New exports: `McpResultFileSink`, `McpStagedResultFile`, `McpResultFileKind`, `McpResultFileBodyError`, `McpResultFileBodyFailure`, `McpResultFileStoreError`, `defaultMcpMinStreamedChars`, `defaultMcpTextPreviewBytes`.

### Patch Changes

- Updated dependencies
- Updated dependencies [b09ba45]
  - @yolk-sdk/conformance@0.1.0-canary.173
  - @yolk-sdk/agent@0.1.0-canary.173

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.
- Updated dependencies [a943750]
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.172
  - @yolk-sdk/conformance@0.1.0-canary.172

## 0.1.0-canary.171

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (streams IMAP/POP3 attachments) and `@yolk-sdk/extractors` (`loadMammoth` for in-thread DOCX). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.171
  - @yolk-sdk/conformance@0.1.0-canary.171

## 0.1.0-canary.170

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors`, which now streams Gmail and Outlook attachments and Notion, Telegram and Fortnox files so a host never holds one whole. These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.170
  - @yolk-sdk/conformance@0.1.0-canary.170

## 0.1.0-canary.169

### Patch Changes

- 5752c3c: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`: in `@yolk-sdk/agent`, the chat projection no longer leaves a stuck tool card and every terminal settles the stream, a denial under another approval id wins over an exact approval, and a failed tool-ledger heartbeat retries sooner; in `@yolk-sdk/vercel-workflows/cloudflare`, a run object's alarm keeps the earliest wake-up. These packages have no direct changes in this release.
- Updated dependencies [3566cd7]
- Updated dependencies [68c3e11]
- Updated dependencies [5752c3c]
- Updated dependencies [1c6f116]
- Updated dependencies [47c8979]
  - @yolk-sdk/agent@0.1.0-canary.169
  - @yolk-sdk/conformance@0.1.0-canary.169

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.
- Updated dependencies [4ad0382]
- Updated dependencies [e0bec50]
- Updated dependencies [3db34d8]
  - @yolk-sdk/agent@0.1.0-canary.168
  - @yolk-sdk/conformance@0.1.0-canary.168

## 0.1.0-canary.167

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
- Updated dependencies [b26568e]
  - @yolk-sdk/agent@0.1.0-canary.167
  - @yolk-sdk/conformance@0.1.0-canary.167

## 0.1.0-canary.166

### Patch Changes

- 17616b8: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/extractors`: `markChatRunStart` takes the chat Schemas' states under `exactOptionalPropertyTypes`, and `.docx` extraction works where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. These packages have no direct changes in this release.
- Updated dependencies [c6a09c1]
- Updated dependencies [17616b8]
  - @yolk-sdk/agent@0.1.0-canary.166
  - @yolk-sdk/conformance@0.1.0-canary.166

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.
- Updated dependencies [cfb0e27]
- Updated dependencies [76a643f]
  - @yolk-sdk/agent@0.1.0-canary.165
  - @yolk-sdk/conformance@0.1.0-canary.165

## 0.1.0-canary.164

### Patch Changes

- 338a76f: Advance in lockstep with `@yolk-sdk/vercel-workflows`: its Cloudflare runtime can prepare a run's object before the run starts (`prepareRun`, `startWithRunId`, `registerRunPreloads`). These packages have no direct changes in this release.
- Updated dependencies [338a76f]
  - @yolk-sdk/agent@0.1.0-canary.164
  - @yolk-sdk/conformance@0.1.0-canary.164

## 0.1.0-canary.163

### Patch Changes

- f4b28c7: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`: Workflow `executionId`s must be unique per execution of a step body, cancelled Cloudflare runs abort their running steps (`getStepSignal()`) and settle, and Cloudflare code mode keeps the output a script sent before hitting its CPU limit. These packages have no direct changes in this release.
- Updated dependencies [f4b28c7]
  - @yolk-sdk/agent@0.1.0-canary.163
  - @yolk-sdk/conformance@0.1.0-canary.163

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.
- Updated dependencies [aab270f]
  - @yolk-sdk/agent@0.1.0-canary.162
  - @yolk-sdk/conformance@0.1.0-canary.162

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.
- Updated dependencies [34b7f96]
  - @yolk-sdk/agent@0.1.0-canary.161
  - @yolk-sdk/conformance@0.1.0-canary.161

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.
- Updated dependencies [d55175d]
- Updated dependencies [6f9a9e3]
  - @yolk-sdk/conformance@0.1.0-canary.160
  - @yolk-sdk/agent@0.1.0-canary.160

## 0.1.0-canary.159

### Patch Changes

- 0e5d1ac: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/harness` and `@yolk-sdk/vercel-workflows`: tool results can mark their nested usage incomplete (`ToolResult.usageIncomplete`), and durable model events name their execution's turn (`executionTurn`) so a client rebuilt from a snapshot mid-turn starts that turn. These packages have no direct changes in this release.
- Updated dependencies [0e5d1ac]
- Updated dependencies [0e5d1ac]
- Updated dependencies [628ebd5]
  - @yolk-sdk/conformance@0.1.0-canary.159
  - @yolk-sdk/agent@0.1.0-canary.159

## 0.1.0-canary.158

### Patch Changes

- d4141e3: Advance in lockstep with `@yolk-sdk/connectors`, which adds Fortnox bookkeeping actions (financial years, accounts, voucher series, vouchers, voucher file connections, and SIE files). These packages have no direct changes in this release.
- Updated dependencies [d4141e3]
  - @yolk-sdk/agent@0.1.0-canary.158
  - @yolk-sdk/conformance@0.1.0-canary.158

## 0.1.0-canary.157

### Patch Changes

- 7892f30: Advance in lockstep with `@yolk-sdk/connectors`, whose Fortnox supplier invoice reads now accept the JSON forms Fortnox sends beyond its OpenAPI types, and whose Fortnox reads fail an amount past the double range as `validation_failed`. These packages have no direct changes in this release.
- Updated dependencies [7892f30]
  - @yolk-sdk/agent@0.1.0-canary.157
  - @yolk-sdk/conformance@0.1.0-canary.157

## 0.1.0-canary.156

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.156
- @yolk-sdk/conformance@0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [d4d8714]
  - @yolk-sdk/agent@0.1.0-canary.155
  - @yolk-sdk/conformance@0.1.0-canary.155

## 0.1.0-canary.154

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.154
- @yolk-sdk/conformance@0.1.0-canary.154

## 0.1.0-canary.153

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.153
- @yolk-sdk/conformance@0.1.0-canary.153

## 0.1.0-canary.152

### Patch Changes

- 3b47dce: `@yolk-sdk/mcp/client/node` imports `NodeServices` from `@effect/platform-node/NodeServices` instead of the package root, so importing it no longer evaluates every Node platform module (about 2.6 MB less on import).
  - @yolk-sdk/agent@0.1.0-canary.152
  - @yolk-sdk/conformance@0.1.0-canary.152

## 0.1.0-canary.151

### Minor Changes

- 2055d60: The local stdio MCP client (`listLocalMcpServerTools`, `callLocalMcpServerTool`) no longer treats a server's own messages as a broken session (#386). Each stdout line is read as one JSON-RPC message (MCP `2025-11-25` basic/transports, stdio): a server `ping` is answered `{"jsonrpc":"2.0","id":<id>,"result":{}}` on stdin (basic/utilities/ping), any other server request gets JSON-RPC error `-32601` (the client declares no client capability), and notifications such as `notifications/message` are ignored. A line that is not a JSON-RPC message, including a request or notification whose `params` is not an object, still fails the operation. Listings now run in the same session as calls, so the client keeps the server's stdin open until it has its answers. Behaviour change: a server that only answers after stdin closes now fails listings (it already failed calls).

  The remote client ends a legacy-era session when it closes (#381): after each operation on a `2025-11-25` connection that holds an `MCP-Session-Id`, it sends `DELETE` with it (basic/transports, "Session Management" item 5) through the SDK's `terminateSession()`. The `DELETE` is awaited, so every legacy operation that holds a session takes one more round trip before it returns (at most 2 s, or the operation's `timeoutMs` if shorter). It is best effort: a 405 (the server does not let clients end sessions) or 404 (the session is already gone) is accepted silently, any other failure (or the timeout) is only logged at debug level, and the operation's result never changes. Modern (`2026-07-28`) connections, legacy servers that issue no session id, and operations interrupted before closing (the session is left to expire) send no `DELETE`; an interrupt that arrives during the `DELETE` waits at most 2 s. `mcp.legacy.session` now also checks the session end (exactly one `DELETE` after the last POST, carrying the session id, answered 2xx, 404 or 405; none without a session), and every legacy conformance fixture with a session ends with the `DELETE` (answered 200, as the official server SDK answers it); the synthetic builders gain `legacySessionEndExchange`.

  `@yolk-sdk/emulators/mcp` answers that `DELETE` on the synthetic legacy and Figma profiles: two new manifest rows (`DELETE <origin><path>#session-end`, twenty-one rows), the recorded 200 on a ready session, whose commit ends the session (later requests on it are refused), an `accept` of `*/*` tolerated (the fetch default), and the drill knob `sessionEndRejected` (the `DELETE` answered 500, failing only `mcp.legacy.session`). The fixture copies (`mcpEmulatorFixtures`, `mcpEmulatorServerPingFixtures`, `mcpEmulatorFigmaFixtures`) carry the new exchanges, and the conformance cross-checks now end exactly at the seed. `@yolk-sdk/connectors/figma/conformance` fixtures end each operation with the same `DELETE`.

### Patch Changes

- 7f0e412: `@yolk-sdk/mcp/conformance`: the fail-closed call gate now understands one server request, a plain server `ping` (#382). The calling cases (`mcp.tools.call-read`, `mcp.tools.call-tool-error`, `mcp.errors.unknown-tool`) used to refuse any legacy server that pings during `initialize`, which MCP `2025-11-25` allows. A ping in a POST's answer now counts as understood only when it has `jsonrpc: "2.0"`, a string or number id, `method: "ping"` and no other member, with params absent or empty; the client answered it exactly once, after it, in the session of the exchange that carried the ping, with a POST holding only the empty result; and the server accepted that answer with 202 and no body. A ping has no side effects (basic/utilities/ping: its only answer is an empty result, and the SDK's handler returns `{}`). It resolves none of the client's requests and carries no listing, and the accepted answer sends nothing back. Any other server request, a ping with params, a ping not answered exactly once, and an answer with no status yet, rejected, with a body, or in another session still refuse. A ping in the last `tools/list` page's answer almost always refuses against a live server: the client sends its answer and the call at almost the same moment, so the call is gated before the answer's 202 returns.
  - @yolk-sdk/agent@0.1.0-canary.151
  - @yolk-sdk/conformance@0.1.0-canary.151

## 0.1.0-canary.150

### Minor Changes

- 8a1475a: `@yolk-sdk/mcp/conformance` adds the opt-in `mcpServerPingCase` (`mcp.legacy.server-ping`, read, legacy era only; not in `mcpConformanceCases`) and its synthetic fixture `mcpConformanceServerPingFixtures` (`evidence: 'unverified'`; its note cites MCP `2025-11-25` basic/utilities/ping, basic/transports and basic/lifecycle), with the builder `legacyServerPingListingExchanges` and the constant `mcpConformanceServerPingRequestId`. Run it for a legacy target that pings its clients: the listing must hold a server `ping` request (else the precondition fails), and the real client must answer each ping exactly once with an empty JSON-RPC result on a POST carrying the issued session, which the server accepts with 202 and no body. `2026-07-28` removed `ping` and server-to-client requests, so it never applies to modern targets. `mcp.transport.response-encoding` no longer reads a client-sent response (such as the answer to a server ping) as a request, so it passes against a pinging server. Methods the client never sends (`DELETE`, its own `ping`, `resources/*`, `prompts/*`, `completion/*`, `logging/setLevel`, `tasks/*`, batches) stay uncovered, with the reasons in the package notes.

  `@yolk-sdk/emulators/mcp` answers it on the synthetic legacy profile: the seed gains `legacyInitialize` (`plain`, the default, or `server-ping`; new export `McpEmulatorLegacyInitialize`), the state gains `legacyInitialize`, and a session may carry `awaitingPingAnswer`. Under `server-ping`, `initialize` answers the fixture's pinging SSE answer, and the new manifest row `RPC https://mcp.example.test/legacy/mcp#response:ping` (nineteen rows) accepts the client's answer once, exactly as recorded, in either session phase, with the recorded 202. New exports `mcpEmulatorServerPingFixtures` (the data copy) and the drill knob `pingAnswerRejected`. The Figma profile records no ping and ignores the seed. Both packages take a minor bump: hosts that read the emulator state or seed summary see the new `legacyInitialize` field, and the conformance subpath gains public exports.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.150
- @yolk-sdk/conformance@0.1.0-canary.150

## 0.1.0-canary.149

### Patch Changes

- Updated dependencies [c112350]
- Updated dependencies [c112350]
- Updated dependencies [22f42c0]
- Updated dependencies [5039d29]
  - @yolk-sdk/agent@0.1.0-canary.149
  - @yolk-sdk/conformance@0.1.0-canary.149

## 0.1.0-canary.148

### Patch Changes

- Updated dependencies [1cd7e4c]
- Updated dependencies [e5bcedb]
- Updated dependencies [b501399]
- Updated dependencies [2c8e618]
- Updated dependencies [cb15a7b]
  - @yolk-sdk/agent@0.1.0-canary.148
  - @yolk-sdk/conformance@0.1.0-canary.148

## 0.1.0-canary.147

### Patch Changes

- Updated dependencies [e7bb9e6]
- Updated dependencies [6dc0b32]
- Updated dependencies [e7bb9e6]
  - @yolk-sdk/agent@0.1.0-canary.147
  - @yolk-sdk/conformance@0.1.0-canary.147

## 0.1.0-canary.146

### Patch Changes

- Updated dependencies [0de4b07]
- Updated dependencies [964b602]
- Updated dependencies [ad085cd]
  - @yolk-sdk/agent@0.1.0-canary.146
  - @yolk-sdk/conformance@0.1.0-canary.146

## 0.1.0-canary.145

### Patch Changes

- Updated dependencies [c1aaaeb]
  - @yolk-sdk/agent@0.1.0-canary.145
  - @yolk-sdk/conformance@0.1.0-canary.145

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [0bd8166]
- Updated dependencies [d8758cf]
- Updated dependencies [6afa1c5]
  - @yolk-sdk/agent@0.1.0-canary.144
  - @yolk-sdk/conformance@0.1.0-canary.144

## 0.1.0-canary.143

### Patch Changes

- Updated dependencies [bfbc4e9]
- Updated dependencies [83e4a7b]
  - @yolk-sdk/agent@0.1.0-canary.143
  - @yolk-sdk/conformance@0.1.0-canary.143

## 0.1.0-canary.142

### Patch Changes

- 8a3c032: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`, which add Cloudflare Workers runtimes (`@yolk-sdk/vercel-workflows/cloudflare*` and `@yolk-sdk/codemode/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [8a3c032]
  - @yolk-sdk/agent@0.1.0-canary.142
  - @yolk-sdk/conformance@0.1.0-canary.142

## 0.1.0-canary.141

### Patch Changes

- 7dca81c: A forwarding tool (`forward: true`) no longer forwards one remote pause under two rounds. The forwarded prompt's `roundId` was random each time a pause was forwarded, so a host that answers a retried accept (once-only on `approvalId`) or a retried `McpForwardRound.Resume` (once-only on `roundId`) with the outcome it stored forwarded the same remote pause again under a new `roundId`, and answering both prompts resumed that remote pause twice (a remote `delete` ran twice). A remote pause's `roundId` is now the digest of where it came from (the approval, or the round it resumed) and the pause, hashed as canonical JSON (keys sorted at every level, so a store that reorders keys keeps the round), so a replayed pause is asked in the same round and the host's `roundId` key resumes it once. A replay is accepted only while its origin (the approval or round state) is still valid, and the replayed pause then gets a fresh expiry. A first round without `approval` has no once-only key, so its pause keeps a random `roundId`. `roundId` stays an opaque string; it is no longer a UUID.
- Updated dependencies [d634a02]
- Updated dependencies [38f38cf]
- Updated dependencies [3fe00ec]
  - @yolk-sdk/agent@0.1.0-canary.141
  - @yolk-sdk/conformance@0.1.0-canary.141

## 0.1.0-canary.140

### Minor Changes

- 8998b9e: Finish tool calls that paused for a person's input (ADR 0014). A tool whose remote call paused (an MCP server asking a form over `2026-07-28` multi round-trip requests) stores the pause and returns `makeInputRequiredToolResult`: an error result carrying `{ code: 'input_required', inputRequired: { reviewToolName, pauseIds } }` (`toolInputRequired` reads it back). The new `makeInputReviewTool` interaction (`review_input({ pauseIds })`, renderer `input_review`) loads the stored pauses through a host `InputReviewHost`, admits one answer per pause, and resumes each pause once; its result lists every pause as `completed`, `input_required` (asked again), `not_sent` or `unknown` (`InputReviewOutcome`). Plan apply reports such calls with the new `input_required` status (with their ref, never stopping the apply; `ToolPlanCallCounts.input_required` is optional so earlier outcomes still decode), and code mode reports them in `structuredContent.codemode.inputRequired` and a notice even when the script caught the rejection. Yolk's MCP server gains forwarding tools (`forward: true`, optional `approval`): a remote tool's pause is asked of the server's own client under a signed, stateless forward state and resumed with its answers (`McpForwardRound`).

  Breaking for exhaustive consumers: `ToolPlanCallStatus` gains `input_required` and `McpServerTool` gains `McpServerForwardingTool`, so exhaustive `switch`es and `Record<ToolPlanCallStatus, …>` maps need a new case. `maxInputReviewPauses` is also exported from `@yolk-sdk/agent/protocol`. MCP clients keep a remote error result's structured content that decodes as the input-required marker under `remoteStructuredContent`.

### Patch Changes

- Updated dependencies [8998b9e]
  - @yolk-sdk/agent@0.1.0-canary.140
  - @yolk-sdk/conformance@0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [7c3a30d]
  - @yolk-sdk/agent@0.1.0-canary.139
  - @yolk-sdk/conformance@0.1.0-canary.139

## 0.1.0-canary.138

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.138
- @yolk-sdk/conformance@0.1.0-canary.138

## 0.1.0-canary.137

### Patch Changes

- Updated dependencies [41ba67b]
  - @yolk-sdk/agent@0.1.0-canary.137
  - @yolk-sdk/conformance@0.1.0-canary.137

## 0.1.0-canary.136

### Patch Changes

- Updated dependencies [12dfd4e]
  - @yolk-sdk/agent@0.1.0-canary.136
  - @yolk-sdk/conformance@0.1.0-canary.136

## 0.1.0-canary.135

### Minor Changes

- b963ec8: Approval tools now ask one required approve/deny choice (`approvalForm`) instead of an empty form. Some MCP clients accept an empty form without showing it (OpenCode answers `accept` with `{}`), so the tool would run without the user ever choosing. Approve runs the tool as before (`execute` and `approvalId` unchanged). Deny answers `declinedApprovalMessage` and runs nothing, like a declined form. An accept without the choice asks again. The prompt changed, so a prompt shown by an earlier version and accepted after the upgrade answers `changedPromptMessage`; the user is asked again on the next call.

  `mcpServerForm({})` now lists a problem ("a form needs a field"), so an elicited tool never asks an empty form; every form lists `required`. New exports: `approvalForm`, `declinedApprovalMessage`.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.135
- @yolk-sdk/conformance@0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.
- Updated dependencies [21fd3fe]
- Updated dependencies [dc74275]
  - @yolk-sdk/agent@0.1.0-canary.134
  - @yolk-sdk/conformance@0.1.0-canary.134

## 0.1.0-canary.133

### Patch Changes

- 02451a7: `makeMcpToolServer` takes `maxRequestBodySize`: the most bytes of a request body its SDK path reads (every request with `MCP-Protocol-Version`, both eras), passed to the SDK's `createMcpHandler` and to its era routing. Since MCP SDK 2.4.0 (canary.129) that path answers `413` over 4 MiB, so a host that accepts larger bodies (inline attachments) passes its own cap. An unusable value (not a positive finite number) answers a 500 error naming it, instead of a `RangeError` on every request. Omitted, the SDK's 4 MiB applies, as before.
  - @yolk-sdk/agent@0.1.0-canary.133
  - @yolk-sdk/conformance@0.1.0-canary.133

## 0.1.0-canary.132

### Minor Changes

- d8ad571: `makeMcpToolServer` serves elicited tools: a tool built with `makeMcpServerElicitedTool` asks the user a form through MCP form elicitation (`2026-07-28`) before it runs, and `execute` gets the answer decoded with the form's Effect Schema plus a per-prompt `elicitationId` for once-only execution. Forms (`mcpServerForm`) hold required yes/no (`mcpFormBoolean`), single-choice (`mcpFormChoice`) and multi-select (`mcpFormMultiSelect`, at least one value, optional `maxItems`) fields, built only by these functions; an answer that does not fit (a value not offered, a duplicate, an empty or too long selection, a missing field) asks again and runs nothing. A form that cannot be shown faithfully (repeated option values, a default the field would not accept, a `maxItems` out of range, a field named `__proto__`) lists its `problems`, and the tool answers an error result instead of asking. Approval tools are the empty-form case and keep their wire shape and API.

  Every asking tool (approval or elicited) now rebuilds its prompt on the answering round and binds the signed `requestState` to a digest of the prompt shown: an accept of a prompt whose message or form changed answers `changedPromptMessage` and runs nothing. Build approval messages and forms deterministically from the call and current data (no clocks or random ids), or every accept is refused. A prompt over `mcpServerMaxPromptBytes` (64 KiB) answers `oversizedPromptMessage` and is never cut. The state payload changed (`formDigest`, `elicitationId`), so a prompt signed by an earlier version is asked again.

  New exports: `makeMcpServerElicitedTool`, `mcpServerForm`, `mcpFormBoolean`, `mcpFormChoice`, `mcpFormMultiSelect`, `changedPromptMessage`, `oversizedPromptMessage`, `mcpServerMaxPromptBytes`, and the types `McpServerElicitedTool`, `McpServerElicitation`, `McpServerToolAnswered`, `McpServerForm`, `McpServerFormField`, `McpServerFormFieldOf`, `McpServerFormOption`. `McpServerTool` gains the `McpServerElicitedTool` member: code that narrows the union on `approval` alone must also handle `prompt`.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.132
- @yolk-sdk/conformance@0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 6e9bd7d: Advance in lockstep with `@yolk-sdk/agent`, whose providers now fail a returned tool call with an empty or padded id or name as a typed `invalid_response` instead of a defect, and `@yolk-sdk/vercel-workflows`, whose `TestWorkflowWorld` now stores step errors through the platform's serializer and records unstorable ones in `inspect(runId).unstorableStepErrors`. These packages have no direct changes in this release.
- Updated dependencies [59c9747]
- Updated dependencies [6e9bd7d]
  - @yolk-sdk/agent@0.1.0-canary.131
  - @yolk-sdk/conformance@0.1.0-canary.131

## 0.1.0-canary.130

### Patch Changes

- 6a6354a: A direct tool of `makeMcpToolServer` now refuses a call that answers an approval prompt (it carries a `requestState` or an answer under `approvalInputKey`) with the error result `staleApprovalMessage`, and runs nothing. Such a call answers a prompt from when the tool was an approval tool: a host that rebuilds its tools per request may have changed the tool's policy between the prompt and the answer, and neither a declined answer nor a replayed accept may then run as a plain call. New export: `staleApprovalMessage`.
  - @yolk-sdk/agent@0.1.0-canary.130
  - @yolk-sdk/conformance@0.1.0-canary.130

## 0.1.0-canary.129

### Minor Changes

- 1ad3071: Upgrade the official MCP SDK (`@modelcontextprotocol/client`, `core` and `server`) from 2.0.0 to 2.4.0, and require `eventsource-parser` 3.0.8 or later (the range the 2.4.0 client declares). Behavior changes that reach Yolk hosts: request bodies on `createMcpHandler` are capped at 4 MiB and batches at 100 messages; the server converts tool schemas when it lists them instead of at registration, so a server built per request no longer converts every tool on every request; request id `0` is a real id; the HTTP client follows only same-origin redirects that keep the method (a remote server whose URL redirects to another origin now fails: configure the final URL); a listing without a cursor follows `nextCursor` until the server stops sending one, and ends only on a repeated page (same items and cursor), no longer on a repeated cursor; the bundled Ajv validator rejects a `$id` or `$ref` whose text before the first colon is not a valid URI scheme (`my_tool:output`), so a remote tool whose `outputSchema` uses one fails before its call.
- 1ad3071: `makeMcpToolServer` can ask the user before a tool runs, through MCP form elicitation over multi round-trip requests (`2026-07-28`). A tool with an `approval` policy (`McpServerApprovalTool`; `McpServerTool` is now `McpServerDirectTool | McpServerApprovalTool`) answers its first call with an `input_required` result: one form elicitation under `approvalInputKey` (`'approval'`, no fields, the policy's `message`) and a `requestState` signed with the SDK's `createRequestStateCodec`, bound to the server's `name`, the new `approvals.principal` and the method, and expiring after `approvals.ttlSeconds` (default 600). Only a retry that accepts a state verified for the same principal, tool and arguments runs `execute(call, { approvalId })`; a decline or a cancel answers an error result, and a state that does not verify, belongs to another call, or comes without a decision asks again. The server keeps no state, so hosts key once-only execution on `approvalId`. Approval tools are offered only on `2026-07-28` requests and only with `approvals` (`key`: at least 32 bytes, the same on every instance); a request that does not declare form elicitation gets a tool error result (not `-32021`), and unusable `approvals` (a short key, an empty principal, a `ttlSeconds` that is not a positive integer) leave approval tools listed but answering an error result that names the problem. Tools may also carry `annotations` (`McpServerToolAnnotations`: `title` and the four hints), now listed on both the SDK and the header-less JSON paths. New exports: `approvalInputKey`, `declaresFormElicitation`, and the types `McpServerApprovalOptions`, `McpServerToolApprovalPolicy`, `McpServerToolApproved`, `McpServerApprovalTool`, `McpServerDirectTool` and `McpServerToolAnnotations`.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.129
- @yolk-sdk/conformance@0.1.0-canary.129

## 0.1.0-canary.128

### Patch Changes

- cae5998: Advance in lockstep with `@yolk-sdk/connectors`, which adds Microsoft Teams chats, channels, meeting lookup and transcripts to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [cae5998]
  - @yolk-sdk/agent@0.1.0-canary.128
  - @yolk-sdk/conformance@0.1.0-canary.128

## 0.1.0-canary.127

### Patch Changes

- 5a12835: Advance in lockstep with `@yolk-sdk/connectors`, which adds SharePoint site search, site drive listing and sharing-link resolution to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [5a12835]
  - @yolk-sdk/agent@0.1.0-canary.127
  - @yolk-sdk/conformance@0.1.0-canary.127

## 0.1.0-canary.126

### Minor Changes

- bcb26c8: Typed tool results (ADR 0013): a tool's typed output is the single contract for code mode scripts, files are typed fields of that output, and script values never contain file labels.

  - `@yolk-sdk/agent`: `makeTool` overloads. With `output`, `execute` returns `{ output }`; Yolk encodes it with `Schema.toCodecJson(output)` (a value that does not encode is a value-free `execution` `ToolError`) and shows the model `render(value, files)` when given, else a string output as is, else the compact JSON of the encoding with file labels. Without `output`, `execute` returns `{ content }`. Returning a raw `ToolResult` still works this canary but is deprecated. `resolveTools` checks every successful result of a registration with an output schema through `ToolRegistration.decodeOutput` (`makeTool` sets it from `output`; `toolOutputDecoder` for raw registrations): excess properties rejected, plain JSON only, the checked value passed on, a mismatch dropped with a value-free warning; a registration with `def.outputSchema` but no decoder fails `output_validation_required`. Encodings that are not plain JSON (bytes in a `Schema.Any` field) fail closed; `Schema.Void` encodes as `null`. `output` schemas must encode without services (`ToolOutputSchema`). With explicit type arguments the typed `makeTool` takes three (context, parameters, output); `ToolFile` in `parameters` throws. Files returned as `FilePart` by tools without `output` no longer reach scripts. New protocol file fields: `ToolFile` (tools return `FileBytes`, optionally `view: true`; the encoding holds `FileRef` or `FileUnavailable`), `ToolFileCapture` (provided by `resolveTools` to every registration; `makeToolFileCapture`), `typedToolResult`, `encodeToolOutput`, `toolFileJsonSchemaDefinitions`. `ToolResult.files` is derived from file fields. Capture no longer inserts text labels: captured image/document/audio parts are followed by a `File` part with a `Ref` source, an inline image/document/audio part that cannot be stored stays inline (without a `File` part), and unstored `File` parts become `File` parts with the new `Omitted { reason }` source (`FileSource`); providers render the same text, but readers older than this release cannot decode transcripts holding `Omitted`. Capture is idempotent. `ModelVisibleToolError` gains `code`. For raw interaction registrations, `def.outputSchema`/`decodeOutput` describe the completed action's own value (`structuredContent.result`), checked before the receipt is settled (bounded to 5 s; past it the value is dropped). The tool ledger stores typed values whole (content cut first) or, when the value alone is over the bound, a fixed error result, and keeps `File` parts structural through every reduction.
  - `@yolk-sdk/codemode`: typed tools resolve to their declared value (arrays and primitives included, nothing merged); a typed result without a value rejects `<label>: returned an invalid result`; untyped tools resolve to their text parts only; failures reject with the text and `error.code` (also through the pi executor). Breaking for scripts: no more `files` merged into values or `{ text, files }`. The description declares `FileRef`/`FileUnavailable` and says `string` results are text; signatures show file fields by name.
  - `@yolk-sdk/mcp`: adapted tools declare `{ value, files }` and `callRemoteMcpServerTool`/`callLocalMcpServerTool`/resumable calls return `mcpToolResult`: `value` is `structuredContent`, else the text of text blocks and embedded text resources parsed once when it is one JSON object or array, else the text; blobs, images and audio are file fields, stored through the new `fileCapture` call option or the ambient capture. Hosts building registrations from `mcpToolToToolDef` defs must set `decodeOutput: mcpToolOutputDecoder`: `resolveTools` requires a decoder for a declared `outputSchema` (`output_validation_required`). Local calls now list tools in the same session and validate `structuredContent` against the listed `outputSchema`. Breaking for scripts and for hosts reading MCP `structuredContent`.
  - `@yolk-sdk/connectors`: `fileOutput` actions (`gmail`/`outlook`/`email` `get_attachment`) declare `{ value, files }` with file fields instead of trailing `FilePart`s, and their descriptions say so. Breaking for scripts reading `{ ...metadata, files }`. Their tool listings (output schemas and descriptions) change once, so hosts that key grants or caches on a tool's listing see one change.

### Patch Changes

- Updated dependencies [74c1fe5]
- Updated dependencies [bcb26c8]
  - @yolk-sdk/conformance@0.1.0-canary.126
  - @yolk-sdk/agent@0.1.0-canary.126

## 0.1.0-canary.125

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.125
- @yolk-sdk/conformance@0.1.0-canary.125

## 0.1.0-canary.124

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

- Updated dependencies [6a1c1d4]
- Updated dependencies [4f6cd82]
  - @yolk-sdk/agent@0.1.0-canary.124
  - @yolk-sdk/conformance@0.1.0-canary.124

## 0.1.0-canary.123

### Patch Changes

- Updated dependencies [fc21cd8]
  - @yolk-sdk/agent@0.1.0-canary.123
  - @yolk-sdk/conformance@0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 6d9787f: Advance in lockstep with `@yolk-sdk/connectors`, whose action inputs now advertise only finite numbers (integer counts and page sizes of at least 1, some with upper bounds, and finite GitHub issue-field numbers and Fortnox nullable amounts). These packages have no direct changes in this release.
- Updated dependencies [6d9787f]
  - @yolk-sdk/agent@0.1.0-canary.122
  - @yolk-sdk/conformance@0.1.0-canary.122

## 0.1.0-canary.121

### Patch Changes

- b968bee: Fix `makeMcpToolServer().handleHttpRequest` running tools after its Effect returned. The official SDK answers 2025-era Streamable HTTP requests (and `2026-07-28` requests whose handler sends a related message) with an SSE stream that it fills after returning the `Response`, so tools ran with the caller's context after the caller's scope had closed: resources from a scoped request layer (an HTTP agent, a database pool) were already released, and outbound requests failed. `handleHttpRequest` now reads such a stream to its end before returning and answers with the same status, headers and events (a read failure answers 500 with JSON-RPC `-32603`), and runs tool calls as request-scoped fibers, so a call still running when it returns is interrupted and awaited first: no tool call outlives it. `subscriptions/listen` is still answered with its acknowledgement and a `complete` result. Tool Effects also run with the SDK's request signal, so a request with `MCP-Protocol-Version` that the client cancels (on Streamable HTTP, by closing its response stream) interrupts the tool, as the specification asks.
- Updated dependencies [59d338d]
  - @yolk-sdk/agent@0.1.0-canary.121
  - @yolk-sdk/conformance@0.1.0-canary.121

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.
- Updated dependencies [a9eee1b]
- Updated dependencies [79595fc]
  - @yolk-sdk/agent@0.1.0-canary.120
  - @yolk-sdk/conformance@0.1.0-canary.120

## 0.1.0-canary.119

### Patch Changes

- Updated dependencies [67cfa52]
  - @yolk-sdk/agent@0.1.0-canary.119
  - @yolk-sdk/conformance@0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.
- Updated dependencies [f7f6d58]
  - @yolk-sdk/agent@0.1.0-canary.118
  - @yolk-sdk/conformance@0.1.0-canary.118

## 0.1.0-canary.117

### Patch Changes

- 47827d8: Advance unchanged public packages in lockstep with the `@yolk-sdk/connectors` fix for email attachments above ~3 MB (the attachment base64 is no longer pattern-checked) and the one-copy byte decoding and new `base64ToBytes` in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [190c928]
- Updated dependencies [47827d8]
  - @yolk-sdk/agent@0.1.0-canary.117
  - @yolk-sdk/conformance@0.1.0-canary.117

## 0.1.0-canary.116

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

- Updated dependencies [02953b4]
- Updated dependencies [995762e]
  - @yolk-sdk/agent@0.1.0-canary.116
  - @yolk-sdk/conformance@0.1.0-canary.116

## 0.1.0-canary.115

### Patch Changes

- e662c70: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now reports one typed `AgentStatus` per run and per subagent (ADR 0010). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [5f08b0f]
- Updated dependencies [e662c70]
  - @yolk-sdk/agent@0.1.0-canary.115
  - @yolk-sdk/conformance@0.1.0-canary.115

## 0.1.0-canary.114

### Minor Changes

- fddf4a6: File claim check (ADR 0009): agents move files between tools by `fileId`; `File` bytes never reach
  the model, scripts, the tool ledger or the transcript (inline images, documents and audio the model
  views keep their inline source for now).

  - `@yolk-sdk/agent/protocol`: `FilePart` joins `ContentPart` (bytes to move, lowered by every
    provider as its text label only), `filePartFromBytes`, `bytesToBase64`, `filePartText`,
    `FileDescriptor`, `FileId`, `fileLabel`, `fileNotCapturedLabel`, `formatFileSize`, `isFileId`, `normalizeFileMimeType`,
    and `ToolResult.files` (captured descriptors, not sent to providers).
  - `@yolk-sdk/agent/tools`: `resolveTools(modules, context, { files: { store, maxFileBytes? } })`
    captures every executed result (direct, nested and staged) before the ledger: inline `File`
    parts are stored through the host `FileStoreApi` and rewritten to `Ref { id: fileId }`; inline
    image, document and audio parts are stored and followed by their label (the model still sees
    them). Without `files`, or when storing fails or a file is over the bound (default 100 MiB),
    inline `File` parts become a "file not captured" label. Exports `FileStoreApi`,
    `FileStoreError`, `ToolFileCaptureOptions`, `captureToolResultFiles`, and
    `defaultMaxCapturedFileBytes`. The tool ledger keeps `files` through every reduction step and on
    replay.
  - `@yolk-sdk/codemode`: a nested call that captured files also resolves `files: [{ fileId, name,
mimeType, size }]`, merged into an object result or as `{ text, files }`; the code mode
    description says so.
  - `@yolk-sdk/mcp`: embedded resource blobs in tool results become `FilePart`s instead of base64
    text; the MCP server lowers a `FilePart` with inline bytes to an embedded resource blob and a
    captured one to its label.
  - New `@yolk-sdk/files`: `makeObjectStorageFileStore` (a `FileStoreApi` over a host
    `ObjectStorageApi`: keys `<prefix>/<scope>/<fileId>`, `fileId` derived from scope and content
    hash, no database), `deleteScopeFiles`, `fileIdFor`, `isValidFileScope`, and `makeFileToolModule` with `file_upload`
    (`PUT` to an https URL over a host `FileUploadTransportApi`) and `file_url` (signed download
    link).
  - New `@yolk-sdk/files` tools `file_to_sandbox` (copy a file into the workspace, default
    `files/<fileId>/<name>`) and `file_from_sandbox` (turn a workspace file into a `fileId`, MIME type inferred
    from the extension), present when the host passes a sandbox with file transfer (the structural
    `FileSandboxApi`/`FileSandboxError` port, which `@yolk-sdk/sandbox` `SandboxApi` satisfies).
  - `@yolk-sdk/sandbox`: optional binary `SandboxApi.writeFile`/`readFile` on workspace-relative
    paths (`normalizeWorkspacePath`, `NormalizedWorkspacePath`), implemented by the Vercel layer (streamed, bounded reads) and
    `makeFakeSandboxFiles`; `SandboxInputErrorCause` gains `invalid_path`, `file_not_found` and
    `file_too_large`; `VercelSandboxHandle` gains `readFile` and `VercelSandboxFile.content` accepts
    bytes.
  - `@yolk-sdk/connectors`: actions may declare `fileOutput` (a byte-free tool output schema and a
    `split` into files). The agent bridge declares that schema and returns the bytes as `FilePart`s.
    `gmail.get_attachment`, `outlook.get_attachment` and `email.get_attachment` use it, so as agent
    tools they return a file instead of base64 (`connector.invoke` is unchanged).
    `gmail.get_attachment` takes optional `filename` and `mimeType` (from `gmail.list_attachments`,
    echoed unverified in the output) to name and type the file. New
    `connectorActionFile`, `sniffBase64MimeType`, `GmailGetAttachmentFileOutput`,
    `OutlookGetAttachmentFileOutput` and `EmailGetAttachmentFileOutput`.

  Host migration:

  - `ContentPart` has a new `File` member: exhaustive `Match`es over content parts need a case
    (render `filePartText`).
  - Custom `VercelSandboxHandle` implementations and fakes need `readFile`.
  - As agent tools, `gmail.get_attachment`, `outlook.get_attachment` and `email.get_attachment` now
    return a file instead of base64 (`structuredContent` keeps only metadata), and connector sinks
    such as Gmail draft attachments do not take `fileId`s yet: hosts that forwarded attachment
    base64 through the model need their own file-aware tool.
  - MCP embedded blobs reach the model as a file label instead of base64 text.
  - The code mode description gains one line (one cache prefix change).

### Patch Changes

- Updated dependencies [e2de782]
- Updated dependencies [fddf4a6]
  - @yolk-sdk/conformance@0.1.0-canary.114
  - @yolk-sdk/agent@0.1.0-canary.114

## 0.1.0-canary.113

### Patch Changes

- 2b74f9c: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now streams Claude thinking summaries and replays signed thinking. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [67ec15e]
- Updated dependencies [2b74f9c]
  - @yolk-sdk/agent@0.1.0-canary.113
  - @yolk-sdk/conformance@0.1.0-canary.113

## 0.1.0-canary.112

### Patch Changes

- Updated dependencies [c3da661]
- Updated dependencies [c3da661]
  - @yolk-sdk/agent@0.1.0-canary.112
  - @yolk-sdk/conformance@0.1.0-canary.112

## 0.1.0-canary.111

### Patch Changes

- a1e32bb: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose description now tells the model to call known tools without searching again. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a1e32bb]
  - @yolk-sdk/agent@0.1.0-canary.111
  - @yolk-sdk/conformance@0.1.0-canary.111

## 0.1.0-canary.110

### Patch Changes

- 47e7fb3: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose `searchTools` hits now include each tool's call signature. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [47e7fb3]
  - @yolk-sdk/agent@0.1.0-canary.110
  - @yolk-sdk/conformance@0.1.0-canary.110

## 0.1.0-canary.109

### Patch Changes

- 8bb8c83: Advance unchanged public packages in lockstep with the `@yolk-sdk/codemode` fix that makes every stageable tool searchable and describable from code mode scripts, including model-callable and deferred ones. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8bb8c83]
  - @yolk-sdk/agent@0.1.0-canary.109
  - @yolk-sdk/conformance@0.1.0-canary.109

## 0.1.0-canary.108

### Minor Changes

- 013b918: Add deferred tool loading (ADR 0007). `ToolDef.loading: 'deferred'` keeps a model-callable tool out of provider requests until the package `tool_search` tool (added by `resolveTools` when deferred tools resolve; opt out with `toolSearch: false`) activates it; the loop then declares it from the next request on (`declaredToolDefs`). Activation is derived from `tool_search` results in the transcript, never stored, so every step and redelivery declares the same tools. Approval-gated tools may be deferred and keep their approval. `rankToolSearchDocuments` (BM25) is shared by `tool_search` and code mode `searchTools`; code mode treats deferred tools like `search` tools. Activation counts only results answering a `tool_search` call of the assistant message they follow, so reused call ids never activate tools. `ToolExposure` (the `makeTool`, connector, and MCP `exposure` options) gains `loading`, typed only for model-callable tools; `mcpToolToToolDef` passes it through. `resolveTools` rejects `loading` on raw `callableBy: 'codemode'` definitions (`invalid_tool_exposure`) and deferral of `tool_search`, `question`, `subagent`, input, interaction, plan-review, background, and nested-access tools (`deferred_unsupported_tool`). `tool_search` rejects unknown arguments like other tools. New exports: `ToolLoading`, `isDeferredTool`, `declaredToolDefs`, `activatedToolNames`, `ToolSearchActivation`, `toolSearchToolName` (protocol); `makeToolSearchTool`, `rankToolSearchDocuments`, `toolSearchTokens`, `defaultToolSearchLimit`, `maxToolSearchLimit` (tools).

### Patch Changes

- Updated dependencies [013b918]
- Updated dependencies [013b918]
- Updated dependencies [3e34c1b]
- Updated dependencies [013b918]
- Updated dependencies [013b918]
  - @yolk-sdk/conformance@0.1.0-canary.108
  - @yolk-sdk/agent@0.1.0-canary.108

## 0.1.0-canary.107

### Patch Changes

- d3c2f98: Advance unchanged public packages in lockstep with the Fortnox Developer Portal scopes in `@yolk-sdk/connectors` (91 actions across the article, price, costcenter, payment, offer, print, inbox, settings, and profile scopes), the matching `@yolk-sdk/emulators` Fortnox read routes, and provider prompt caching in `@yolk-sdk/agent` (ADR 0008). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [d3c2f98]
- Updated dependencies [8972e3c]
  - @yolk-sdk/conformance@0.1.0-canary.107
  - @yolk-sdk/agent@0.1.0-canary.107

## 0.1.0-canary.106

### Minor Changes

- 284bfc9: Add durable MCP form elicitation (multi round-trip requests, protocol `2026-07-28`) to the remote client. `McpClientOptions.elicitation: { form: true }` is the host opt-in: only then do `listRemoteMcpServerTools` and the new resumable call functions declare `elicitation.form` in the per-request `_meta` client capabilities of a modern connection (never in a legacy `initialize`). `callRemoteMcpServerToolResumable` answers a Schema-backed `McpToolCallOutcome`: `Complete` (the adapted `ToolResult`) or `InputRequired` (`McpInputRequired`: bounded, decoded form elicitations with `key`, `message` and `requestedSchema`, the opaque `requestState`, the call binding `mcpToolName` and `argumentsDigest`, and the listed tool definition), which the host persists and decides on later. `resumeRemoteMcpServerToolCall` checks the call against the binding and re-sends it as a new request on a new connection, without listing, with the exact `requestState` and the decisions (`accept` with content, `decline`, `cancel`) as `inputResponses`, checked against the forms (type (integer vs number), `required`, `const`, `enum`, titled `oneOf`, `minLength`/`maxLength`, `format` (email, uri, date, date-time), `minimum`/`maximum`, `items.enum`, titled `items.anyOf`, `minItems`/`maxItems`) before sending. Failures are typed: `McpInputRequiredError` (`malformed`, also for a non-positive-integer `maxInputRequiredBytes` (checked before connecting) or a carried tool definition that is not a valid tool; `too_large` past the bound (256 KiB by default, up from the 64 KiB of the first draft) applied separately to the server-provided pause and to the listed tool definition (checked before the call, so nothing is sent), or past 16 requests; `unsupported_request` for URL mode, sampling, roots or input without the opt-in; `invalid_responses`; `mismatched_resume`; `unsupported_era`) and `McpClientCapabilityRequiredError` for MCP `-32021`. The official client wrongly validates an `input_required` answer as output, so every resumable call passes the listed or paused tool definition without its `outputSchema` (never the SDK response cache), compiles the output schema before calling, and validates complete results itself, also on resume. Legacy-era server-initiated elicitation is not supported. `callRemoteMcpServerTool` is unchanged and never declares the capability. `@yolk-sdk/mcp/conformance` adds the opt-in `mcpElicitationDeclarationCase` with `mcpConformanceElicitationFixtures`, outside the default suite. With the carried definition set, the official client makes no `HEADER_MISMATCH` re-list-and-retry on resume. The pause is decoded from the raw `input_required` response with the call's JSON-RPC id, captured at the transport before the official client normalises it, so a non-string `requestState` or non-object `inputRequests` fails `malformed`. Formats are standards-based syntax checks: RFC 3339 dates, an absolute RFC 3986 URI, and a pragmatic dot-atom mailbox.

### Patch Changes

- Updated dependencies [1cc86e7]
  - @yolk-sdk/agent@0.1.0-canary.106
  - @yolk-sdk/conformance@0.1.0-canary.106

## 0.1.0-canary.105

### Patch Changes

- c1b73d3: Advance unchanged public packages in lockstep with Gmail draft attachments in `@yolk-sdk/connectors` (optional `attachments` on `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply`) and the matching `@yolk-sdk/emulators` README note: the Google emulator does not emulate the Gmail draft media upload, so a draft with attachments answers its unrecognised 400. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [c1b73d3]
  - @yolk-sdk/agent@0.1.0-canary.105
  - @yolk-sdk/conformance@0.1.0-canary.105

## 0.1.0-canary.104

### Patch Changes

- 31b7e48: Advance unchanged public packages in lockstep with tool change previews in `@yolk-sdk/agent` (one before → after preview for approval-gated calls, shown on direct approvals and staged plan reviews). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [31b7e48]
- Updated dependencies [d5d557e]
  - @yolk-sdk/conformance@0.1.0-canary.104
  - @yolk-sdk/agent@0.1.0-canary.104

## 0.1.0-canary.103

### Patch Changes

- 1d51430: Advance unchanged public packages in lockstep with staged tool plans in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (code mode scripts stage approval-gated tool calls that a person reviews once before they are applied). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [1d51430]
- Updated dependencies [e4ca456]
  - @yolk-sdk/conformance@0.1.0-canary.103
  - @yolk-sdk/agent@0.1.0-canary.103

## 0.1.0-canary.102

### Patch Changes

- b3584f5: Advance unchanged public packages in lockstep with the Gmail draft `multipart/alternative` bodies, the optional draft `contentType`, and the `gmail.get_thread` decoding fix in `@yolk-sdk/connectors`, and the matching Google emulator draft MIME in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [b3584f5]
  - @yolk-sdk/agent@0.1.0-canary.102
  - @yolk-sdk/conformance@0.1.0-canary.102

## 0.1.0-canary.101

### Patch Changes

- 6afe855: Advance unchanged public packages in lockstep with the `gmail.list_threads` thread listing and `metadataHeaders` selections in `@yolk-sdk/connectors` and the matching Google emulator support in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [6afe855]
  - @yolk-sdk/agent@0.1.0-canary.101
  - @yolk-sdk/conformance@0.1.0-canary.101

## 0.1.0-canary.100

### Patch Changes

- 36620a8: Advance unchanged public packages in lockstep with the Google Calendar `sendUpdates` support in `@yolk-sdk/connectors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [36620a8]
  - @yolk-sdk/agent@0.1.0-canary.100
  - @yolk-sdk/conformance@0.1.0-canary.100

## 0.1.0-canary.99

### Patch Changes

- ee80a4a: Advance unchanged public packages in lockstep with the durable tool-call ledger in `@yolk-sdk/agent` and `@yolk-sdk/codemode`, the at-least-once tool step guidance in `@yolk-sdk/vercel-workflows`, and the README updates in `@yolk-sdk/extractors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [ee80a4a]
- Updated dependencies [c248eb0]
  - @yolk-sdk/conformance@0.1.0-canary.99
  - @yolk-sdk/agent@0.1.0-canary.99

## 0.1.0-canary.98

### Patch Changes

- def9f9c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/extractors` package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [def9f9c]
  - @yolk-sdk/agent@0.1.0-canary.98
  - @yolk-sdk/conformance@0.1.0-canary.98

## 0.1.0-canary.97

### Minor Changes

- b5c2b69: Upgrade the coordinated Effect runtime and platform dependencies to the stable Effect 4.0.0 release. Hosts must use the matching Effect version.

  Effect 4.0.0 removes the `effect/unstable/*` entrypoints: import from `effect/http`, `effect/socket`, `effect/sql`, `effect/process` and the other `effect/<area>` paths, and take `Arbitrary` from `effect`. The former `effect/Encoding` module is split into `effect/encoding/*` (for example `Base64.encode` from `effect/encoding/Base64`).

  Effect 4.0.0 exports `Schema.isPattern` to JSON Schema only when the regex flags are `u` (optionally with `d`, `g` or `y`; not `v`, and not `u` with `i`, `m` or `s`). Yolk's connector, emulator and conformance patterns now use `u`, so connector tool parameters keep their model-visible `pattern` hints with unchanged runtime validation; the Fortnox identifier pattern is advertised as its equivalent BMP-only character class. Add `u` to `Schema.isPattern` regexes in host tool parameter schemas to keep their patterns. String `Schema.isMinLength(n)` and the `Schema.isBetweenLength` minimum (n ≥ 2) are now advertised as `minLength: ceil(n / 2)`. See the migration guide.

### Patch Changes

- Updated dependencies [6567cc9]
- Updated dependencies [b5c2b69]
- Updated dependencies [4f24fe8]
  - @yolk-sdk/conformance@0.1.0-canary.97
  - @yolk-sdk/agent@0.1.0-canary.97

## 0.1.0-canary.96

### Patch Changes

- 367aceb: Add the code mode tool contract (ADR 0002, step 1) without adding code mode itself.

  - Output schemas: `makeTool({ output })` lowers an Effect Schema into declaration-only
    `ToolDef.outputSchema` the same way as `parameters`. Connector tool registrations pass the action
    `outputSchema` through, and `mcpToolToToolDef` passes a plain-object MCP `outputSchema` through.
    Output schemas are never sent to providers and never validate results.
  - Exposure: `ToolDef.callableBy` (`all` default, `model`, `codemode`) and, for `codemode` only,
    `discovery` (`listed` default, `search`), typed on `makeTool` options as the `ToolExposure`
    union. Protocol helpers `isCodeModeCallable`, `isCodeModeFailClosed`, `providerToolDefs`,
    `isProviderToolDef`, and `toolDiscovery` implement the rules. Approval, input, interaction,
    activated background, `question`, and `subagent` tools never run from code mode; `resolveTools`
    fails `codemode_unsupported_tool` when they are marked `codemode` and `invalid_tool_exposure` for
    `discovery` without `codemode`, and warns when codemode-only tools have no nested-access tool.
  - Exposure for generated tools: `makeConnectorToolRegistration` and `makeConnectorToolModule`
    accept `exposure`, a `ToolExposure` value or a resolver `(actionId, action) => ToolExposure`
    (`ConnectorToolExposureResolver`; `action` is the declared `id`/`description`/`access`, or
    `undefined` for an undeclared action id). `mcpToolToToolDef` and the MCP listing functions
    (`McpClientOptions.exposure`) accept the same option as `McpToolExposureResolver`, a value or
    `(tool, serverName) => ToolExposure`. Without it neither adapter sets `callableBy`/`discovery`;
    the fail-closed rules above still apply at resolution.
  - Codemode-only tools never reach providers: `run`, `runModelTurn`, capability checks, and the
    OpenAI Realtime session builders omit them. Provider-issued calls to them fail closed as unknown
    tools (`prepareToolBatch` synthetic error result, `ResolvedToolSet.execute` `not_found`, voice
    denial) without dispatch.
  - Nested tool access: registrations with `nestedToolAccess: true` receive a `nested`
    `NestedToolExecutor` scoped to the same resolution and host context. Its `tools` list the
    code-mode-callable tools (excluding nested-access registrations) with their module ids; its
    `execute` runs through the resolved execute path and returns model-visible error results for
    unknown, disabled, or non-callable tools and tool failures. Nested call ids follow
    `<parentToolCallId>/<seq>`. Decorators outside `ResolvedToolSet.execute` (for example a wrapped
    `ToolExecutor`) do not see nested calls.
  - Module descriptions: `ToolModule` accepts an optional `description`, carried on `NestedTool` as
    `moduleDescription` for code mode listing and search.
  - Nested-call record: optional `ToolResult.nestedCalls` (`NestedToolCalls`) and summed
    `ToolResult.usage`, built with `recordNestedToolCall` / `nestedToolCallResultFields` within
    exported bounds (256 calls, 8 KiB arguments per call, 32 KiB in total, 500-character errors).
    They round-trip as plain JSON and are dropped by `toolResultMessageFromResult`, so transcripts
    and providers never see them.

- adaf663: Add the experimental `@yolk-sdk/mcp/conformance` subpath: nine `read` conformance cases for MCP servers, run through the real `@yolk-sdk/mcp/client`. They cover era negotiation (`mcp.negotiation.era`), modern stateless headers (`mcp.modern.stateless`), the legacy session handshake (`mcp.legacy.session`), JSON and SSE answer encoding (`mcp.transport.response-encoding`), the tool listing with capabilities, cursors and unchanged metadata (`mcp.tools.list`), a read call (`mcp.tools.call-read`), a tool error for invalid arguments (`mcp.tools.call-tool-error`), an unknown tool (`mcp.errors.unknown-tool`), and a rejected credential (`mcp.auth.rejected`). The subpath also exports the `McpConformanceTarget` and `McpConformanceConfig` services, an observing `HttpClient` that never sends a request of its own and forwards a case's `tools/call` only through a fail-closed gate (only when the call operation's own complete, fully understood listing proves the call safe: the absent tool not listed, or the read tool marked `readOnlyHint: true`; anything else refuses; event streams are read with the same `eventsource-parser` the client resolves, now a direct dependency with the client's `^3.0.0` range (verified in-repo by a parity test; a consumer install that does not dedupe could resolve two copies)), never keeps a credential-named header, the URL query or a raw `mcp-session-id` value (only an equality class), and keeps request and response bodies exactly as received (sensitive: in memory only, never logged or persisted), the era filter `selectMcpConformanceCases`, and sixteen synthetic replay fixtures on `https://mcp.example.test/{modern,legacy}/mcp`. No case is observed live yet. `@yolk-sdk/mcp` now depends on `@yolk-sdk/conformance`, which only `src/conformance/` may import.
- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [0ce9c3e]
- Updated dependencies [575a282]
- Updated dependencies [a4ba6db]
- Updated dependencies [00904fd]
- Updated dependencies [425c172]
- Updated dependencies [9f7aba3]
- Updated dependencies [ccc64a3]
- Updated dependencies [6d3b497]
- Updated dependencies [9ff96b8]
- Updated dependencies [0c58a89]
- Updated dependencies [92f016f]
  - @yolk-sdk/agent@0.1.0-canary.96
  - @yolk-sdk/conformance@0.1.0-canary.96

## 0.1.0-canary.95

### Patch Changes

- 8d919b4: Advance unchanged public packages in lockstep with Gmail multipart sending and host-only Outlook draft attachment uploads in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8d919b4]
  - @yolk-sdk/agent@0.1.0-canary.95

## 0.1.0-canary.94

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.94

## 0.1.0-canary.93

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.93

## 0.1.0-canary.92

### Patch Changes

- 7bc4f70: Advance unchanged public packages in lockstep with the new GitHub connector at `@yolk-sdk/connectors/github`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [7bc4f70]
  - @yolk-sdk/agent@0.1.0-canary.92

## 0.1.0-canary.91

### Patch Changes

- bd61ed3: Advance unchanged public packages in lockstep with OpenAI-compatible tool-result attachment lowering and connector email Sent-copy plus OneDrive move and copy actions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [b9c5610]
  - @yolk-sdk/agent@0.1.0-canary.91

## 0.1.0-canary.90

### Patch Changes

- 76d6c5c: Advance unchanged public packages in lockstep with native PDF attachment lowering in the agent package and Fortnox customer and invoice writes in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [6c7efcb]
  - @yolk-sdk/agent@0.1.0-canary.90

## 0.1.0-canary.89

### Patch Changes

- 7eab996: Advance unchanged public packages in lockstep with the host-neutral background subagent guidance in the agent package and the Dropbox create-folder response fix in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [4188847]
  - @yolk-sdk/agent@0.1.0-canary.89

## 0.1.0-canary.88

### Patch Changes

- 879f27b: Advance unchanged public packages in lockstep with the portable email batch, filter, and permanent-deletion primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [879f27b]
  - @yolk-sdk/agent@0.1.0-canary.88

## 0.1.0-canary.87

### Patch Changes

- 30f73f0: Advance unchanged public packages in lockstep with the reviewed-email submission primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [30f73f0]
  - @yolk-sdk/agent@0.1.0-canary.87

## 0.1.0-canary.86

### Patch Changes

- c8d74d8: Advance unchanged public packages in lockstep with action-backed interactions in the agent and harness packages. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [275d402]
  - @yolk-sdk/agent@0.1.0-canary.86

## 0.1.0-canary.85

### Patch Changes

- 979db9e: Advance unchanged public packages in lockstep with the generic-email label, flag, move, and header additions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [979db9e]
  - @yolk-sdk/agent@0.1.0-canary.85

## 0.1.0-canary.84

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's normalized reasoning parsing fix for OpenAI-compatible chat completions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a627921]
  - @yolk-sdk/agent@0.1.0-canary.84

## 0.1.0-canary.83

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's Vercel AI Gateway DeepSeek thinking-parameter fix. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [245e0b0]
  - @yolk-sdk/agent@0.1.0-canary.83

## 0.1.0-canary.82

### Patch Changes

- 0561764: Advance unchanged public packages in lockstep with typed input interactions and Vercel AI Gateway streaming/reasoning options. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [16fa58c]
- Updated dependencies [79a074a]
  - @yolk-sdk/agent@0.1.0-canary.82

## 0.1.0-canary.81

### Patch Changes

- 0fae398: Advance the unchanged public packages in lockstep with the agent chat-stream diagnostics and Microsoft Outlook connector fixes. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [9f85933]
  - @yolk-sdk/agent@0.1.0-canary.81

## 0.1.0-canary.80

### Patch Changes

- Updated dependencies [82c3cad]
- Updated dependencies [df007e7]
- Updated dependencies [b3acb64]
  - @yolk-sdk/agent@0.1.0-canary.80

## 0.1.0-canary.79

### Patch Changes

- 3c243ee: Align all public SDK packages for the Go Responses replay fix and the branded-identity TypeScript migration. MCP and Vercel Workflows have no direct API or runtime changes in this release; they advance with the fixed SDK package group.
- Updated dependencies [3c243ee]
- Updated dependencies [2ab26c7]
  - @yolk-sdk/agent@0.1.0-canary.79

## 0.1.0-canary.78

### Minor Changes

- 5ff44d6: Upgrade the coordinated Effect runtime and platform dependencies to 4.0.0-rc.115. Hosts must use the matching Effect version.

  Adopt rc.115 schema-order construction, including `_tag` first: JSON field values and optional presence remain unchanged, but serialized property order can change. Schema errors now use the rc.115 native Error/SchemaIssue representation. Preserve strict Calendar boundary validation, closed empty tool schemas, portable custom JSON Schema output, and explicit WebSocket close semantics.

  Contributor property tests use native Effect arbitraries and Vitest 5. See the migration guide for API replacements and JSON Schema definition-name changes.

- 5ff44d6: `WebRtcPeerConnectionLike.addTrack` on `@yolk-sdk/agent/voice/browser` is a void command (was unused `unknown`). Hosts and fakes must not read a sender. Real `RTCPeerConnection.addTrack` remains assignable. No export-map change.

  Voice raw-argument JSON on `@yolk-sdk/agent/voice`: `protocolToolCallFromVoice` and `decideVoiceToolCall` admit finite JSON. Actual `null` / `false` / `0` still admit as those values. Raw text `1e999` uses the existing malformed fallbacks instead of publishing `Infinity` (projection params `'1e999'`; approval display `{ argumentsJson: '1e999' }`). Nested overflow takes the same fallbacks. Do not demonstrate with `JSON.stringify(Infinity)` (that is `null`). Execution schema validation and approval identifiers/gates are unchanged.

  `@yolk-sdk/mcp/client` and `@yolk-sdk/mcp/protocol` export Schema owners `InitializeClientInfo`, `InitializeParams`, `InitializedNotification`, and `ToolsCallParams`. Prefer Schema owners for new construction. Compatibility `makeJsonRpcRequest`, `makeInitializeParams`, and `makeInitializedNotification` remain and omit `params` when `undefined`. No new export subpath.

### Patch Changes

- 5ff44d6: Keep each Workflow tool-batch HITL response array independent from the loop's accumulator, preserving response order and element identity. Normalize custom React chat transport rejections through the existing transport error owner, retaining their underlying cause and recognizing aborts.

  Return a JSON-RPC invalid-request response when a legacy MCP HTTP request body cannot be read. Precisely narrow missing-sandbox SDK errors to HTTP 404/410 without assuming an object-shaped error payload or discarding other API errors.

- 5ff44d6: `ToolDef.parameters` admits a JSON Schema **representation** at construction: boolean schema or plain JSON object (unknown annotation keywords allowed as JSON). This is not meta-schema validation and is not `Schema.Json` for tool call params, results, or HITL — those stay opaque.

  Admission is identity-preserving (not a Record snapshot): enumerable data-only own string keys, including own `__proto__`/`constructor`, dense `Array.prototype` arrays, primitives, null-prototype objects, and DAG aliases. Accessors are rejected from property descriptors and are not invoked. Cycles, nonfinite numbers, functions, `undefined` values, Date/Map/class/custom prototypes, and sparse arrays fail before a tool runs. Effect/Result decoding reports `SchemaError`; synchronous `ToolDef.make` and `makeTool`'s generated-document admission throw the installed Effect constructor's `Error` shape with a `SchemaIssue` cause. Proxy traps on `ownKeys`/`getOwnPropertyDescriptor` are not claimed immune.

  Background activation wraps boolean `true`/`false` parameter documents as `arguments` schemas (not `{}`). Unsupported `$ref`/resource keywords still fail only at activation.

  MCP `tools/list` `inputSchema` admits the object arm at decode (`McpError` `validation`). Boolean MCP input schemas are rejected there. Omitted MCP input schemas still default to `{ type: 'object', additionalProperties: true }`.

- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [00e4d60]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
  - @yolk-sdk/agent@0.1.0-canary.78

## 0.1.0-canary.77

### Patch Changes

- 6b9c60b: Release all seven public packages together.

  This canary introduces `@yolk-sdk/harness` run lifecycle and related agent loop composition, collection, Codex missing-final-output, and overflow-after-output changes. `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/mcp`, `@yolk-sdk/sandbox`, and `@yolk-sdk/vercel-workflows` are unchanged except for lockstep compatibility.

- Updated dependencies [978ea8f]
- Updated dependencies [978ea8f]
- Updated dependencies [7827908]
- Updated dependencies [6b9c60b]
  - @yolk-sdk/agent@0.1.0-canary.77

## 0.1.0-canary.76

### Patch Changes

- 8f5ea35: Add host-only retrieval for Google Drive download/export, Gmail, Outlook, IMAP/POP3, Notion, Telegram, Todoist attachments, Fortnox preview/archive, and R2 gets, plus bounded Dropbox/OneDrive writes and conditional R2 puts. Preserve GET-only binary adapters, base64 attachment actions, and R2 presigning. OneDrive update requires acknowledgeOverwrite and is unconditional, not CAS; Dropbox revision and R2 ETag preconditions stay strict. Add Fortnox list_supplier_invoice_files and Todoist list_comments read actions. Drive bytes default to drive.file with host-only drive.readonly opt-in; Fortnox archive/connectfile slots are opt-in and not added to the combined hint. No generic agent byte actions or app wiring.
- 34b4275: Add a host-only Dropbox original-byte download helper, `downloadDropboxFile`, on `@yolk-sdk/connectors/dropbox`. It mirrors the host-only OneDrive original-byte helper, but Dropbox never follows content redirects. It reuses the existing `dropbox.oauth` binding through a new `files.content.read` scope and `DropboxContentReadOAuthCredentialSlot` (now also included in `DropboxCombinedOAuthCredentialSlot`), calls the Dropbox content endpoint once through the optional bounded binary HTTP port, returns allowlisted `Dropbox-API-Result` metadata plus untouched bytes, and sanitizes failures to typed codes. Default Dropbox actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.
- Updated dependencies [8f5ea35]
- Updated dependencies [34b4275]
  - @yolk-sdk/agent@0.1.0-canary.76

## 0.1.0-canary.75

### Minor Changes

- 7f238d8: Add a host-only OneDrive/SharePoint original-byte download helper and an optional bounded binary HTTP port. Reuse existing Microsoft read credentials, resolve remote item identities, sanitize failures, and strip all original headers on download redirects. Default Microsoft actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.

### Patch Changes

- Updated dependencies [7f238d8]
  - @yolk-sdk/agent@0.1.0-canary.75

## 0.1.0-canary.74

### Patch Changes

- 20588d9: Keep package versions aligned with the agent's opt-in background tool execution and the
  Workflow child-observation updates. No additional implementation changes in these packages.
- Updated dependencies [79fe70b]
- Updated dependencies [79fe70b]
  - @yolk-sdk/agent@0.1.0-canary.74

## 0.1.0-canary.73

### Patch Changes

- 6672571: Add opt-in background subagent acknowledgements without premature child-completion events,
  public whole-batch HITL preflight, and generic bounded Workflow tool orchestration and durable
  child read/sleep seams. Preserve inline subagent compatibility and logical usage identity.
  The Next example wires independent foreground/background child workflows with owned durable
  reservations/results and tombstone-first explicit Stop cancellation.
- 2749df0: Add Effect-native `resolveMessageAttachmentSources` and `resolveMessagesAttachmentSources` protocol helpers. Traverse user, assistant, and tool-result media, including nested assistant provider tool results, while preserving metadata and ordering without mutation or caching. Document host-owned fresh signing inside provider retries, native PDF/image tool results, and bounded attachment transport.

  Validate Gmail discovery attachment sizes as nonnegative integers and omit malformed optional size metadata. Keep download limits, decoded-byte validation, authorization, storage, and extraction policy host-owned.

- Updated dependencies [6672571]
- Updated dependencies [2749df0]
  - @yolk-sdk/agent@0.1.0-canary.73

## 0.1.0-canary.72

### Patch Changes

- 79b6ff8: Align installation examples with the SDK's Effect version, correct Google connector tool wiring, document Outlook optional read inputs, and date previously released canary migrations.
- 9897531: Add `@yolk-sdk/connectors/fortnox` with nine read-only actions for company information and list/get customers, invoices, suppliers, and supplier invoices. Include typed schemas, pagination, resource-scoped OAuth credential hints, provider failure handling, and agent-tool access metadata. Hosts retain HTTP execution, OAuth lifecycle, credentials, and policy; Fortnox OAuth scopes themselves still grant read and write access.
- 782092d: Normalize null and blank optional inputs for Outlook message search and listing, including null page sizes, before execution. Direct connector callers and generated agent tools now share the compatibility behavior while preserving real cursors, input validation, application-mailbox guards, and provider failures.
- Updated dependencies [79b6ff8]
- Updated dependencies [9897531]
- Updated dependencies [782092d]
  - @yolk-sdk/agent@0.1.0-canary.72

## 0.1.0-canary.71

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.71

## 0.1.0-canary.70

### Patch Changes

- Updated dependencies [7c636c9]
  - @yolk-sdk/agent@0.1.0-canary.70

## 0.1.0-canary.69

### Patch Changes

- Updated dependencies [9747ec9]
  - @yolk-sdk/agent@0.1.0-canary.69

## 0.1.0-canary.68

### Patch Changes

- 73e7a9b: Refresh public guidance for durable user-message events, voice WebSocket wiring, Calendar event boundaries, and Workflow testing.
- Updated dependencies [73e7a9b]
  - @yolk-sdk/agent@0.1.0-canary.68

## 0.1.0-canary.67

### Patch Changes

- 57795cf: Refresh public package descriptions, connector access guidance, and documented package subpaths.
- Updated dependencies [0da67d1]
- Updated dependencies [57795cf]
  - @yolk-sdk/agent@0.1.0-canary.67

## 0.1.0-canary.66

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.66

## 0.1.0-canary.65

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.65

## 0.1.0-canary.64

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.64

## 0.1.0-canary.63

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.63

## 0.1.0-canary.62

### Patch Changes

- Updated dependencies [7677e18]
  - @yolk-sdk/agent@0.1.0-canary.62

## 0.1.0-canary.61

### Patch Changes

- Updated dependencies [025b16b]
- Updated dependencies [f495460]
  - @yolk-sdk/agent@0.1.0-canary.61

## 0.1.0-canary.60

### Patch Changes

- Updated dependencies [8ac2ad9]
  - @yolk-sdk/agent@0.1.0-canary.60

## 0.1.0-canary.59

### Patch Changes

- a5581f7: Refresh public package documentation with verified imports, runtime boundaries, and host responsibilities.
- Updated dependencies [eb908b7]
- Updated dependencies [a5581f7]
  - @yolk-sdk/agent@0.1.0-canary.59

## 0.1.0-canary.58

### Patch Changes

- Updated dependencies [a4a3d52]
  - @yolk-sdk/agent@0.1.0-canary.58

## 0.1.0-canary.57

### Patch Changes

- da9e8ba: Refresh package documentation with runtime requirements, host responsibilities, subpath boundaries, and corrected usage examples.
- Updated dependencies [da9e8ba]
- Updated dependencies [de55946]
  - @yolk-sdk/agent@0.1.0-canary.57

## 0.1.0-canary.56

### Patch Changes

- Updated dependencies [2013d5e]
  - @yolk-sdk/agent@0.1.0-canary.56

## 0.1.0-canary.55

### Patch Changes

- Updated dependencies [6297363]
  - @yolk-sdk/agent@0.1.0-canary.55

## 0.1.0-canary.54

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.54

## 0.1.0-canary.53

### Patch Changes

- Updated dependencies [a47adb1]
  - @yolk-sdk/agent@0.1.0-canary.53

## 0.1.0-canary.52

### Patch Changes

- Updated dependencies [15d0159]
  - @yolk-sdk/agent@0.1.0-canary.52

## 0.1.0-canary.51

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.51

## 0.1.0-canary.50

### Minor Changes

- 5457ed9: Add full MCP `2026-07-28` client, server, and wire-schema support through the official TypeScript SDK v2, including stateless HTTP, MRTR, subscriptions, cache hints, routable headers, and dual-era legacy compatibility. Remote Yolk tool helpers now negotiate the modern protocol automatically while retaining initialize-based fallback and preserving discovered tool titles, input/output schemas, and annotations.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.50

## 0.1.0-canary.49

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.49

## 0.1.0-canary.48

### Patch Changes

- Updated dependencies [6cfc7fb]
  - @yolk-sdk/agent@0.1.0-canary.48

## 0.1.0-canary.47

### Patch Changes

- Updated dependencies [b0576d3]
  - @yolk-sdk/agent@0.1.0-canary.47

## 0.1.0-canary.46

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.46

## 0.1.0-canary.45

### Patch Changes

- Updated dependencies [d8c0b7a]
  - @yolk-sdk/agent@0.1.0-canary.45

## 0.1.0-canary.44

### Patch Changes

- Updated dependencies [607255e]
  - @yolk-sdk/agent@0.1.0-canary.44

## 0.1.0-canary.43

### Patch Changes

- Updated dependencies [5c53852]
  - @yolk-sdk/agent@0.1.0-canary.43

## 0.1.0-canary.42

### Patch Changes

- Add compaction checkpoint formatting and one-shot context-overflow retry helpers.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.42

## 0.1.0-canary.41

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.41

## 0.1.0-canary.40

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.40

## 0.1.0-canary.39

### Patch Changes

- Expose Effect-native attachment and durable workflow helpers, and refresh package documentation for current public exports.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.39

## 0.1.0-canary.38

### Patch Changes

- Harden agent transport and voice Effect boundaries.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.38

## 0.1.0-canary.37

### Patch Changes

- Publish canary with agent client stream continuation fixes and package docs updates.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.37

## 0.1.0-canary.36

### Patch Changes

- Updated dependencies [afb30a0]
  - @yolk-sdk/agent@0.1.0-canary.36

## 0.1.0-canary.35

### Patch Changes

- Updated dependencies [e9d235d]
- Updated dependencies [26b8b4d]
  - @yolk-sdk/agent@0.1.0-canary.35

## 0.1.0-canary.34

### Patch Changes

- Updated dependencies [01719c0]
  - @yolk-sdk/agent@0.1.0-canary.34

## 0.1.0-canary.33

### Patch Changes

- Voice as a first-class agent modality in `@yolk-sdk/agent`:

  - `@yolk-sdk/agent/voice`: provider-neutral voice protocol, client controller, server tool handler with approval HITL, transcript projection, durable voice event ids, WebSocket transport, and one-shot TTS/STT service contracts (`VoiceSpeechSynthesizer`, `VoiceTranscriber`, `VoiceSpeechRequest.instructions` for delivery-style steering).
  - `@yolk-sdk/agent/voice/browser`: Effect-native browser WebRTC voice transport with a fakeable runtime seam.
  - `@yolk-sdk/agent/voice/react`: headless `useYolkVoice` browser hook.
  - `@yolk-sdk/agent/providers/openai/realtime`: OpenAI Realtime session config, event codecs, and voice client codec.
  - `@yolk-sdk/agent/providers/openai/speech`: OpenAI TTS/STT adapters; 429 responses surface as `VoiceSpeechError` code `rate_limited` so hosts can distinguish quota exhaustion from outages.
  - Projection keys assistant drafts per provider output item (falling back to response id): back-to-back responses, multi-item responses, and duplicate final transcript event families no longer concatenate, wipe, or duplicate projected messages.

  Other `@yolk-sdk/*` packages ship as part of the lockstep canary release.

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.33

## 0.1.0-canary.32

### Patch Changes

- Add Effect-native Vercel Workflow host wrappers and refresh package documentation.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.32

## 0.1.0-canary.31

### Patch Changes

- Simplify knowledge to document, file, chunk, context, and search contracts.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.31

## 0.1.0-canary.30

### Patch Changes

- Updated dependencies [4148be9]
  - @yolk-sdk/agent@0.1.0-canary.30

## 0.1.0-canary.29

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.29

## 0.1.0-canary.28

### Patch Changes

- Updated dependencies [90b0558]
  - @yolk-sdk/agent@0.1.0-canary.28

## 0.1.0-canary.27

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.27

## 0.1.0-canary.26

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.26

## 0.1.0-canary.25

### Patch Changes

- Fix connector provider pagination, Google scoped OAuth, Gmail drafts/send-as, LinkedIn queued email lookup, and R2 public URL handling.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.25

## 0.1.0-canary.24

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.24

## 0.1.0-canary.23

### Patch Changes

- Updated dependencies [e8ac8ce]
  - @yolk-sdk/agent@0.1.0-canary.23

## 0.1.0-canary.22

### Patch Changes

- Updated dependencies [378cd92]
  - @yolk-sdk/agent@0.1.0-canary.22

## 0.1.0-canary.21

### Patch Changes

- Surface typed provider failure metadata, retry state, and retry-aware chat items.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.21

## 0.1.0-canary.20

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.20

## 0.1.0-canary.19

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.19

## 0.1.0-canary.18

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.18

## 0.1.0-canary.17

### Patch Changes

- 92d966b: Expose structured model-visible tool error details.
- Updated dependencies [92d966b]
- Updated dependencies [6a6d7a6]
  - @yolk-sdk/agent@0.1.0-canary.17

## 0.1.0-canary.16

### Patch Changes

- Updated dependencies [ca545a6]
  - @yolk-sdk/agent@0.1.0-canary.16

## 0.1.0-canary.15

### Minor Changes

- Unify public package shape around `@yolk-sdk/agent` subpaths, fold React/OAuth/provider/skillset/voice APIs into the agent package, and rename Vercel Workflow imports to `@yolk-sdk/vercel-workflows`.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.15

## 0.1.0-canary.14

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.14

## 0.1.0-canary.13

### Minor Changes

- Add model-visible message envelopes with timestamps, author display names, and annotations.

### Patch Changes

- Updated dependencies
- Updated dependencies [3797339]
  - @yolk-sdk/agent@0.1.0-canary.13

## 0.0.1-canary.12

### Patch Changes

- Updated dependencies [b5a297a]
  - @yolk-sdk/agent@0.0.1-canary.12

## 0.0.1-canary.11

### Patch Changes

- Updated dependencies [0c7ed24]
  - @yolk-sdk/agent@0.0.1-canary.11

## 0.0.1-canary.10

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.10

## 0.0.1-canary.9

### Patch Changes

- Add typed attachment sources for inline media, URLs, and host-owned refs.
- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.9

## 0.0.1-canary.8

### Patch Changes

- 76d5c21: Add document chat content parts with provider lowering.
- Updated dependencies [76d5c21]
  - @yolk-sdk/agent@0.0.1-canary.8

## 0.0.1-canary.7

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.7

## 0.0.1-canary.6

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.6

## 0.0.1-canary.5

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.5

## 0.0.1-canary.4

### Patch Changes

- Updated dependencies [992ae2c]
  - @yolk-sdk/agent@0.0.1-canary.4

## 0.0.1-canary.3

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.3

## 0.0.1-canary.2

### Patch Changes

- 55bc6c7: Prepare next canary release.
- Updated dependencies [55bc6c7]
  - @yolk-sdk/agent@0.0.1-canary.2

## 0.0.1-canary.1

### Patch Changes

- Prepare next canary release.
- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.1

## 0.0.1-canary.0

### Patch Changes

- 4232c86: Prepare first public canary release.
- Updated dependencies [4232c86]
  - @yolk-sdk/agent@0.0.1-canary.0
