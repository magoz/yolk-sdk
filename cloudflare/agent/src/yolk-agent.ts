import { RuntimeContext } from 'alchemy/RuntimeContext'
import * as Cloudflare from '@alchemy.run/cloudflare'
import { Clock, Context, Effect, Predicate } from 'effect'
import * as Scope from 'effect/Scope'
import * as Layer from 'effect/Layer'
import * as Option from 'effect/Option'
import * as Schema from 'effect/Schema'
import * as Stream from 'effect/Stream'
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientError } from 'effect/http'
import * as HttpServerRequest from 'effect/http/HttpServerRequest'
import * as HttpServerResponse from 'effect/http/HttpServerResponse'
import { LLMDone, LLMProvider, LLMTextDelta, makeAgentLoopLayer } from '@yolk-sdk/agent/loop'
import type { ToolExecutor } from '@yolk-sdk/agent/loop'
import {
  latestIncompleteRuntimeTurn,
  replayRuntimeSessionEvents,
  runRuntime,
  RuntimeRequest,
  type AppendHitlResponseRuntimeRequest,
  type AppendInputRuntimeRequest
} from '@yolk-sdk/agent/runtime'
import { TokenBrokerRequest } from '@yolk-sdk/agent/oauth'
import {
  AgentError,
  AgentEvent,
  AgentWebSocketClientMessage,
  SessionSnapshot,
  UserInput,
  UserMessage,
  assistantContent,
  contentText,
  type AgentReasoningEffort,
  type HitlResponse
} from '@yolk-sdk/agent/protocol'
import { formatAvailableSkills, type MergedSkillset } from '@yolk-sdk/agent/skillset'
import { makeToolExecutorLayer, type ToolRegistryError } from '@yolk-sdk/agent/tools'
import { Driver } from '@yolk-sdk/harness/driver'
import { makeDurableObjectDriverLayer } from '@yolk-sdk/harness/driver/durable-object'
import type { DurableRunStoreSnapshot } from '@yolk-sdk/harness/store'
import { makeAnthropicClaudeProviderLayer } from '@yolk-sdk/agent/providers/anthropic/claude-provider'
import { makeCodexWsProviderLayer } from './codex-ws-provider.ts'
import { makeLiveDrain, notifyRejectedStart } from './drain-lifecycle.ts'
import {
  agentTextModel,
  agentTextModelMaxOutputTokens,
  agentTextModelProvider,
  isAgentTextModel,
  type AgentTextModel
} from '../../../examples/next/lib/agents/text-agent-config.ts'
import { resolveAgentToolSet } from '../../../examples/next/lib/agents/tools/resolve-toolset.ts'
import {
  isAnthropicTokenFresh,
  makeAnthropicTokenBrokerRequest,
  anthropicTokenToProviderToken
} from './anthropic-token-broker.ts'
import { cloudflareRuntimeErrorToAgentError } from './cloudflare-error.ts'
import { isCodexTokenFresh, makeCodexTokenBrokerRequest } from './codex-token-broker.ts'
import { generatedSkillsetManifest } from './generated/skillset.ts'
import {
  interruptLatestIncompleteTurn,
  loadRuntimeEventLogOrEmpty,
  makeRuntimeEventLogStorage,
  makeDurableObjectSessionEventStoreLayer,
  runtimeEventsStorageKey
} from './session-event-storage.ts'
import {
  BootstrapRequest,
  CodexAccessToken,
  type BootstrapRequest as BootstrapRequestType,
  type CodexAccessToken as CodexAccessTokenType
} from './schemas.ts'
import { makeCloudflareTextToolModules } from './tool-modules.ts'

type SocketAttachment = {
  readonly sessionId: string
  readonly socketId: string
}

const bootstrapKey = 'bootstrap'

const harnessStoreKey = 'harness-run-store'

const codexTokenKey = 'codex-access-token'

const anthropicTokenKey = 'anthropic-access-token'

const cloudflareSystemPrompt = 'You are a minimal Yolk Cloudflare runtime smoke-test agent.'

const skillsetFromBootstrap = (bootstrap: BootstrapRequestType | undefined): MergedSkillset => {
  const manifest = bootstrap?.skillset ?? generatedSkillsetManifest

  return {
    skills: manifest.skills,
    commands: manifest.commands
  }
}

const systemPromptWithSkills = (skillset: MergedSkillset) => {
  const availableSkills = formatAvailableSkills(skillset.skills)

  return availableSkills.length === 0
    ? cloudflareSystemPrompt
    : `${cloudflareSystemPrompt}\n\n${availableSkills}`
}

const runtimeBaseConfig = {
  model: agentTextModel
}

const messageText = (message: string | ArrayBuffer) =>
  Predicate.isString(message) ? message : new TextDecoder().decode(message)

const decodeClientMessage = (message: string | ArrayBuffer) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AgentWebSocketClientMessage))(
    messageText(message)
  )

const encodeAgentEventJson = Schema.encodeEffect(Schema.fromJsonString(AgentEvent))

const encodeSessionSnapshotJson = Schema.encodeEffect(Schema.fromJsonString(SessionSnapshot))

const encodeTokenBrokerRequestJson = Schema.encodeEffect(Schema.fromJsonString(TokenBrokerRequest))

const sendSnapshot = (socket: Cloudflare.WebSocket, snapshot: SessionSnapshot) =>
  encodeSessionSnapshotJson(snapshot).pipe(Effect.flatMap(encoded => socket.send(encoded)))

const sendEvent = (socket: Cloudflare.WebSocket, event: AgentEvent) =>
  encodeAgentEventJson(event).pipe(Effect.flatMap(encoded => socket.send(encoded)))

const toAgentError = (
  error: Parameters<typeof cloudflareRuntimeErrorToAgentError>[0] | AgentError
) => (Schema.is(AgentError)(error) ? error : cloudflareRuntimeErrorToAgentError(error))

const httpClientMessage = (error: HttpClientError.HttpClientError) => error.message

const tokenBrokerErrorMessage = (provider: string, status: number, body: string) => {
  const normalized = body.trim()

  if (normalized.length === 0) {
    return `Could not load ${provider} token: ${status}`
  }

  return `Could not load ${provider} token: ${status} ${normalized}`
}

const makeFauxProviderLayer = Layer.succeed(
  LLMProvider,
  LLMProvider.of({
    stream: request => {
      const last = request.messages.at(-1)

      const text =
        last === undefined
          ? ''
          : Predicate.isTagged(last, 'Assistant')
            ? contentText(assistantContent(last))
            : contentText(last.content)

      const reply = `faux-cloudflare: ${text}`

      return Stream.fromIterable([
        ...reply.split('').map(character => LLMTextDelta.make({ text: character })),
        LLMDone.make({ stopReason: 'stop' })
      ])
    }
  })
)

const toolRegistryErrorToAgentError = (error: ToolRegistryError) =>
  AgentError.make({
    code: 'tool_error',
    message: error.message,
    retryable: false
  })

export default class YolkAgent extends Cloudflare.DurableObject<YolkAgent>()(
  'YolkAgent',
  Effect.gen(function* () {
    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState
      const withRuntime = Effect.provideService(RuntimeContext, yield* RuntimeContext)
      const sockets = new Map<string, Cloudflare.WebSocket>()

      const runtimeEventLogStorage = makeRuntimeEventLogStorage(state.id.toString(), {
        get: () => state.storage.get(runtimeEventsStorageKey).pipe(withRuntime),
        put: saved => state.storage.put(runtimeEventsStorageKey, saved).pipe(withRuntime)
      })

      const instanceScope = yield* Scope.make()
      const live = yield* Scope.provide(makeLiveDrain(), instanceScope)

      const sendConflict = (socket: Cloudflare.WebSocket) =>
        sendEvent(
          socket,
          AgentError.make({
            code: 'conflict',
            message: 'Run already active',
            retryable: false
          })
        )

      const harnessContext = yield* Layer.buildWithScope(
        makeDurableObjectDriverLayer({
          load: state.storage.get<DurableRunStoreSnapshot>(harnessStoreKey).pipe(withRuntime),
          save: snapshot => state.storage.put(harnessStoreKey, snapshot).pipe(withRuntime),
          drain: () => live.runHeld
        }),
        instanceScope
      )

      const driver = Context.get(harnessContext, Driver)

      const loadLogOrEmpty = (sessionId: string) =>
        loadRuntimeEventLogOrEmpty(sessionId, runtimeEventLogStorage)

      const loadBootstrap = () =>
        state.storage.get<BootstrapRequestType>(bootstrapKey).pipe(
          withRuntime,
          Effect.flatMap(bootstrap =>
            bootstrap === undefined
              ? Effect.fail(
                  AgentError.make({
                    code: 'validation_error',
                    message: 'Cloudflare session is not bootstrapped',
                    retryable: false
                  })
                )
              : Effect.succeed(bootstrap)
          )
        )

      const requestCodexToken = (bootstrap: BootstrapRequestType) =>
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient

          const body = yield* encodeTokenBrokerRequestJson(
            makeCodexTokenBrokerRequest(bootstrap.userId)
          )

          const response = yield* client
            .execute(
              HttpClientRequest.post(bootstrap.tokenEndpoint).pipe(
                HttpClientRequest.setHeaders({
                  accept: 'application/json',
                  'content-type': 'application/json',
                  'x-yolk-cloudflare-secret': bootstrap.bridgeSecret
                }),
                HttpClientRequest.bodyText(body, 'application/json')
              )
            )
            .pipe(
              Effect.mapError(error =>
                AgentError.make({
                  code: 'provider_error',
                  message: `Could not request Codex token: ${httpClientMessage(error)}`,
                  retryable: true
                })
              )
            )

          if (response.status < 200 || response.status >= 300) {
            const text = yield* response.text.pipe(
              Effect.mapError(error =>
                AgentError.make({
                  code: 'provider_error',
                  message: `Could not read Codex token error: ${httpClientMessage(error)}`,
                  retryable: false
                })
              )
            )

            return yield* Effect.fail(
              AgentError.make({
                code: 'provider_error',
                message: tokenBrokerErrorMessage('Codex', response.status, text),
                retryable: response.status >= 500
              })
            )
          }

          const json = yield* response.json.pipe(
            Effect.mapError(error =>
              AgentError.make({
                code: 'invalid_response',
                message: `Could not parse Codex token response: ${httpClientMessage(error)}`,
                retryable: false
              })
            )
          )

          return yield* Schema.decodeUnknownEffect(CodexAccessToken)(json).pipe(
            Effect.mapError(error =>
              AgentError.make({
                code: 'invalid_response',
                message: error.message,
                retryable: false
              })
            )
          )
        }).pipe(Effect.provide(FetchHttpClient.layer))

      const requestAnthropicToken = (bootstrap: BootstrapRequestType) =>
        Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient

          const body = yield* encodeTokenBrokerRequestJson(
            makeAnthropicTokenBrokerRequest(bootstrap.userId)
          )

          const response = yield* client
            .execute(
              HttpClientRequest.post(bootstrap.tokenEndpoint).pipe(
                HttpClientRequest.setHeaders({
                  accept: 'application/json',
                  'content-type': 'application/json',
                  'x-yolk-cloudflare-secret': bootstrap.bridgeSecret
                }),
                HttpClientRequest.bodyText(body, 'application/json')
              )
            )
            .pipe(
              Effect.mapError(error =>
                AgentError.make({
                  code: 'provider_error',
                  message: `Could not request Anthropic token: ${httpClientMessage(error)}`,
                  retryable: true
                })
              )
            )

          if (response.status < 200 || response.status >= 300) {
            const text = yield* response.text.pipe(
              Effect.mapError(error =>
                AgentError.make({
                  code: 'provider_error',
                  message: `Could not read Anthropic token error: ${httpClientMessage(error)}`,
                  retryable: false
                })
              )
            )

            return yield* Effect.fail(
              AgentError.make({
                code: 'provider_error',
                message: tokenBrokerErrorMessage('Anthropic', response.status, text),
                retryable: response.status >= 500
              })
            )
          }

          const json = yield* response.json.pipe(
            Effect.mapError(error =>
              AgentError.make({
                code: 'invalid_response',
                message: `Could not parse Anthropic token response: ${httpClientMessage(error)}`,
                retryable: false
              })
            )
          )

          return yield* Schema.decodeUnknownEffect(CodexAccessToken)(json).pipe(
            Effect.mapError(error =>
              AgentError.make({
                code: 'invalid_response',
                message: error.message,
                retryable: false
              })
            )
          )
        }).pipe(Effect.provide(FetchHttpClient.layer))

      const getCodexToken = () =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis

          const cached = yield* state.storage
            .get<CodexAccessTokenType>(codexTokenKey)
            .pipe(withRuntime)

          if (cached !== undefined && isCodexTokenFresh(cached, nowMs)) {
            return cached
          }

          const bootstrap = yield* loadBootstrap()
          const token = yield* requestCodexToken(bootstrap)
          yield* state.storage.put(codexTokenKey, token).pipe(withRuntime)

          return token
        })

      const getAnthropicToken = () =>
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis

          const cached = yield* state.storage
            .get<CodexAccessTokenType>(anthropicTokenKey)
            .pipe(withRuntime)

          if (cached !== undefined && isAnthropicTokenFresh(cached, nowMs)) {
            return cached
          }

          const bootstrap = yield* loadBootstrap()
          const token = yield* requestAnthropicToken(bootstrap)
          yield* state.storage.put(anthropicTokenKey, token).pipe(withRuntime)

          return token
        })

      const resolveCloudflareToolSet = (sessionId: string) =>
        Effect.gen(function* () {
          const bootstrap = yield* state.storage
            .get<BootstrapRequestType>(bootstrapKey)
            .pipe(withRuntime)

          const modules = yield* makeCloudflareTextToolModules(bootstrap?.mcpServers ?? [])
          const skillset = skillsetFromBootstrap(bootstrap)

          return yield* resolveAgentToolSet({
            modules,
            context: {
              surface: 'text',
              route: '/agent/cloudflare',
              userId: bootstrap?.userId ?? sessionId,
              skillset
            }
          }).pipe(Effect.mapError(toolRegistryErrorToAgentError))
        })

      const makeRuntimeLayer = (
        sessionId: string,
        model: AgentTextModel,
        toolExecutorLayer: Layer.Layer<ToolExecutor, never, never>
      ) =>
        Layer.unwrap(
          state.storage.get<BootstrapRequestType>(bootstrapKey).pipe(
            withRuntime,
            Effect.flatMap(bootstrap =>
              bootstrap === undefined
                ? Effect.succeed(makeFauxProviderLayer)
                : agentTextModelProvider(model) === 'anthropic-claude'
                  ? getAnthropicToken().pipe(
                      Effect.map(token =>
                        makeAnthropicClaudeProviderLayer({
                          token: anthropicTokenToProviderToken(token),
                          maxTokens: agentTextModelMaxOutputTokens(model)
                        }).pipe(Layer.provide(FetchHttpClient.layer))
                      )
                    )
                  : getCodexToken().pipe(
                      Effect.map(token =>
                        makeCodexWsProviderLayer({
                          token,
                          sessionId,
                          fallback:
                            bootstrap.codexResponsesEndpoint === undefined
                              ? undefined
                              : {
                                  endpoint: bootstrap.codexResponsesEndpoint,
                                  bridgeSecret: bootstrap.bridgeSecret
                                }
                        }).pipe(Layer.provide(FetchHttpClient.layer))
                      )
                    )
            ),
            Effect.map(providerLayer =>
              Layer.mergeAll(
                makeAgentLoopLayer({ provider: providerLayer, tools: toolExecutorLayer }),
                makeDurableObjectSessionEventStoreLayer(sessionId, runtimeEventLogStorage)
              )
            )
          )
        )

      const handleRuntimeAppend = Effect.fnUntraced(function* (
        socket: Cloudflare.WebSocket,
        sessionId: string,
        socketId: string,
        input: {
          readonly model?: string | undefined
          readonly reasoningEffort?: AgentReasoningEffort | undefined
        },
        toRuntimeRequest: (
          turnId: string
        ) => AppendInputRuntimeRequest | AppendHitlResponseRuntimeRequest
      ) {
        const prepareEpoch = yield* live.beginPrepare()
        const loaded = yield* loadLogOrEmpty(sessionId).pipe(Effect.result)

        if (Predicate.isTagged(loaded, 'Failure')) {
          yield* sendEvent(socket, toAgentError(loaded.failure))

          return
        }

        const activeTurn = latestIncompleteRuntimeTurn(loaded.success.events)

        if (Option.isSome(activeTurn) || (yield* driver.isActive(sessionId))) {
          yield* sendConflict(socket)

          return
        }

        const resolvedToolSet = yield* resolveCloudflareToolSet(sessionId).pipe(Effect.result)

        if (Predicate.isTagged(resolvedToolSet, 'Failure')) {
          yield* sendEvent(socket, resolvedToolSet.failure)

          return
        }

        const toolSet = resolvedToolSet.success

        const bootstrap = yield* state.storage
          .get<BootstrapRequestType>(bootstrapKey)
          .pipe(withRuntime)

        const skillset = skillsetFromBootstrap(bootstrap)
        const selectedModel = input.model ?? runtimeBaseConfig.model
        const model = isAgentTextModel(selectedModel) ? selectedModel : agentTextModel

        const work = runRuntime(toRuntimeRequest(crypto.randomUUID()), {
          ...runtimeBaseConfig,
          model,
          systemPrompt: systemPromptWithSkills(skillset),
          tools: toolSet.tools,
          inputs: toolSet.inputs,
          reasoningEffort: input.reasoningEffort
        }).pipe(
          Stream.runForEach(event => sendEvent(socket, event)),
          Effect.provide(makeRuntimeLayer(sessionId, model, makeToolExecutorLayer(toolSet))),
          Effect.catch(error => sendEvent(socket, toAgentError(error))),
          Effect.catch(() => Effect.void)
        )

        const started = yield* live.runOwned(prepareEpoch, socketId, work, driver, sessionId)
        yield* notifyRejectedStart(started, sendConflict(socket))
      })

      const handleUserInput = (
        socket: Cloudflare.WebSocket,
        sessionId: string,
        socketId: string,
        input: UserInput
      ) => {
        const message = input.message
        const expectedRevision = input.expectedRevision

        return handleRuntimeAppend(socket, sessionId, socketId, input, turnId =>
          RuntimeRequest.AppendInput({
            sessionId,
            input: message,
            turnId,
            expectedRevision
          })
        )
      }

      const handleHitlResponse = (
        socket: Cloudflare.WebSocket,
        sessionId: string,
        socketId: string,
        input: {
          readonly response: HitlResponse
          readonly expectedRevision?: number | undefined
          readonly model?: string | undefined
          readonly reasoningEffort?: AgentReasoningEffort | undefined
        }
      ) => {
        const response = input.response
        const expectedRevision = input.expectedRevision

        return handleRuntimeAppend(socket, sessionId, socketId, input, turnId =>
          RuntimeRequest.AppendHitlResponse({
            sessionId,
            response,
            turnId,
            expectedRevision
          })
        )
      }

      for (const socket of yield* state.getWebSockets()) {
        const attachment = socket.deserializeAttachment<SocketAttachment>()

        if (attachment !== null) {
          sockets.set(attachment.socketId, socket)
        }
      }

      return {
        fetch: Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest

          if (request.method === 'POST') {
            const bootstrap = yield* HttpServerRequest.schemaBodyJson(BootstrapRequest)
            yield* state.storage.put(bootstrapKey, bootstrap).pipe(withRuntime)
            yield* state.storage.delete(codexTokenKey).pipe(withRuntime)
            yield* state.storage.delete(anthropicTokenKey).pipe(withRuntime)

            return yield* HttpServerResponse.json({ ok: true })
          }

          const [response, socket] = yield* Cloudflare.upgrade()
          const socketId = crypto.randomUUID()
          const sessionId = state.id.toString()
          yield* live.reconnect(
            driver,
            sessionId,
            interruptLatestIncompleteTurn(sessionId, runtimeEventLogStorage)
          )
          const log = yield* loadLogOrEmpty(sessionId)
          const messages = replayRuntimeSessionEvents(log.events)

          socket.serializeAttachment({ sessionId, socketId })
          sockets.set(socketId, socket)
          yield* sendSnapshot(
            socket,
            SessionSnapshot.make({
              revision: log.revision,
              messages
            })
          )

          return response
        }),
        webSocketMessage: Effect.fnUntraced(function* (
          socket: Cloudflare.WebSocket,
          message: string | ArrayBuffer
        ) {
          const attachment = socket.deserializeAttachment<SocketAttachment>()

          if (attachment === null) {
            yield* sendEvent(
              socket,
              AgentError.make({
                code: 'unknown',
                message: 'Missing socket attachment',
                retryable: false
              })
            )

            return
          }

          const decodedInput = yield* decodeClientMessage(message).pipe(Effect.result)

          if (Predicate.isTagged(decodedInput, 'Failure')) {
            return yield* handleUserInput(
              socket,
              attachment.sessionId,
              attachment.socketId,
              UserInput.make({ message: UserMessage.make({ content: messageText(message) }) })
            )
          }

          const input = decodedInput.success

          if (Predicate.isTagged(input, 'UserInput')) {
            yield* handleUserInput(socket, attachment.sessionId, attachment.socketId, input)

            return
          }

          yield* handleHitlResponse(socket, attachment.sessionId, attachment.socketId, input)
        }),
        webSocketClose: Effect.fnUntraced(function* (socket: Cloudflare.WebSocket) {
          const attachment = socket.deserializeAttachment<SocketAttachment>()

          if (attachment !== null) {
            sockets.delete(attachment.socketId)
            yield* live.closeOwner(attachment.socketId, driver, attachment.sessionId)
          }
        })
      }
    })
  })
) {}
