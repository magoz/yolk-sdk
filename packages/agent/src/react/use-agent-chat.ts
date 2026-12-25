'use client'

import { useCallback, useEffect, useReducer, useRef } from 'react'
import { Effect, Fiber, Option, Predicate, Stream } from 'effect'
import {
  AgentTransportError,
  appendAgentMessage,
  emptyHitlPauses,
  hitlPauseFor,
  streamAgentEventStream,
  type AgentTranscript,
  type StreamAgentEventsRequest
} from '@yolk-sdk/agent/client'
import {
  UserMessage,
  isContentEmpty,
  type AgentEvent,
  type AgentMessage,
  type AgentReasoningEffort,
  type Content,
  type HitlResponse,
  type InputResponse,
  type InteractionResponse,
  type QuestionResponse,
  type ToolApprovalResponse
} from '@yolk-sdk/agent/protocol'
import {
  AgentChatAction,
  AgentChatDeleteRoundResult,
  AgentChatEditUserMessageResult,
  AgentChatHitlResponseResult,
  AgentChatRegenerateResult,
  AgentChatSubmitResult
} from '../chat/chat-actions.ts'
import {
  hasAgentChatReasoningSummary,
  initialAgentChatState,
  reduceAgentChatState
} from '../chat/chat-core.ts'
import type { AgentChatState } from '../chat/chat-schemas.ts'
import {
  DeleteChatRoundResult,
  EditChatUserMessageResult,
  RegenerateChatMessagesResult,
  deleteChatRound,
  editChatUserMessage,
  regenerateChatMessagesFrom,
  toAgentMessages
} from '../chat/chat-messages.ts'

export type AgentChatTransportRequest = Omit<StreamAgentEventsRequest, 'signal'> & {
  readonly signal: AbortSignal
  /**
   * With `hitlResponses`: the pause the answer is for, the `eventId` of the latest
   * `AgentAwaitingInput` this chat applied that holds its request (`state.hitlPauses`). Absent when
   * no such pause carried an `eventId`. Durable transports send it with the answer, for example as
   * `pause` on `streamAgentTurnHitlResponseEventStreamUntilTerminal`; the default transport ignores
   * it.
   */
  readonly pause?: string
}

export type AgentChatTransport = (request: AgentChatTransportRequest) => AsyncIterable<AgentEvent>

export type UseAgentChatOptions = {
  readonly sessionId: string
  readonly endpoint?: string
  readonly initialMessages?: ReadonlyArray<AgentMessage>
  readonly model?: string
  readonly reasoningEffort?: AgentReasoningEffort
  readonly transport?: AgentChatTransport | undefined
  readonly onEvent?: (event: AgentEvent) => void
  readonly onError?: (message: string) => void
  readonly onAbort?: () => void
  readonly nowMs?: () => number
}

const admitAgentChatTransportCause = (error: unknown): AgentTransportError =>
  error instanceof AgentTransportError
    ? error
    : new AgentTransportError({
        message: error instanceof Error ? error.message : 'Agent request failed',
        cause: error
      })

const errorMessage = (error: AgentTransportError) => error.message

const isAbortError = (error: AgentTransportError) =>
  error.cause instanceof Error && error.cause.name === 'AbortError'

const defaultNowMs = () => globalThis.performance?.now() ?? 0

const transcriptFromChatMessages = (messages: ReadonlyArray<AgentMessage>) => {
  const first = messages[0]

  return first === undefined
    ? Option.none<AgentTranscript>()
    : Option.some<AgentTranscript>([first, ...messages.slice(1)])
}

/**
 * What `useAgentChat` returns. Written out, since the declaration bundler loses names in the
 * inferred type (`pnpm packages:types` checks the built one).
 */
export type UseAgentChatResult = {
  readonly state: AgentChatState
  readonly chatMessages: AgentChatState['chatMessages']
  readonly messages: Array<AgentMessage>
  readonly hasReasoningSummary: boolean
  readonly status: AgentChatState['status']
  readonly subagents: AgentChatState['subagents']
  readonly isRunning: boolean
  readonly isWaiting: boolean
  readonly canSubmitText: (value: string) => boolean
  readonly canSubmitContent: (content: Content) => boolean
  readonly canSubmitHitlResponse: () => boolean
  readonly submitMessage: (message: UserMessage) => AgentChatSubmitResult
  readonly submitText: (value: string) => AgentChatSubmitResult
  readonly submitToolApprovalResponse: (
    response: ToolApprovalResponse
  ) => AgentChatHitlResponseResult
  readonly submitQuestionResponse: (response: QuestionResponse) => AgentChatHitlResponseResult
  readonly submitInputResponse: (response: InputResponse) => AgentChatHitlResponseResult
  readonly submitInteractionResponse: (response: InteractionResponse) => AgentChatHitlResponseResult
  readonly deleteRound: (messageId: string) => AgentChatDeleteRoundResult
  readonly regenerateFrom: (messageId: string) => AgentChatRegenerateResult
  readonly editUserMessage: (messageId: string, content: Content) => AgentChatEditUserMessageResult
  readonly stop: () => void
  readonly applyEvent: (event: AgentEvent) => void
  readonly appendMessage: (message: AgentMessage) => void
  readonly fail: (message: string) => void
}

export function useAgentChat({
  sessionId,
  endpoint,
  initialMessages,
  model,
  reasoningEffort,
  transport,
  onEvent,
  onError,
  onAbort,
  nowMs = defaultNowMs
}: UseAgentChatOptions): UseAgentChatResult {
  const [state, dispatch] = useReducer(reduceAgentChatState, initialMessages ?? [], messages =>
    messages.reduce(
      (current, message) =>
        reduceAgentChatState(current, AgentChatAction.HydrateMessage({ message })),
      initialAgentChatState
    )
  )

  const abortControllerRef = useRef<AbortController | null>(null)
  const fiberRef = useRef<Fiber.Fiber<void, never> | null>(null)
  const isRunning = Predicate.isTagged(state.status, 'Working')
  const isWaiting = Predicate.isTagged(state.status, 'Blocked')

  const applyEvent = useCallback(
    (event: AgentEvent) => {
      onEvent?.(event)
      dispatch(AgentChatAction.Event({ event, nowMs: nowMs() }))
    },
    [nowMs, onEvent]
  )

  const fail = useCallback(
    (message: string) => {
      onError?.(message)
      dispatch(AgentChatAction.Error({ message }))
    },
    [onError]
  )

  const markAborted = useCallback(() => {
    onAbort?.()
    dispatch(AgentChatAction.Abort())
  }, [onAbort])

  const appendMessage = useCallback((message: AgentMessage) => {
    dispatch(AgentChatAction.AppendMessage({ message }))
  }, [])

  const makeTransportRequest = useCallback(
    (
      messages: AgentTranscript,
      signal: AbortSignal,
      hitlResponses?: ReadonlyArray<HitlResponse>,
      pause?: string
    ): AgentChatTransportRequest => {
      const base =
        endpoint === undefined ? { sessionId, messages } : { endpoint, sessionId, messages }

      const request = { ...base, hitlResponses, model, reasoningEffort, signal }

      return pause === undefined ? request : { ...request, pause }
    },
    [endpoint, model, reasoningEffort, sessionId]
  )

  const runAgent = useCallback(
    (messages: AgentTranscript, hitlResponses?: ReadonlyArray<HitlResponse>, pause?: string) => {
      const controller = new AbortController()
      abortControllerRef.current = controller

      const clearController = Effect.sync(() => {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null
          fiberRef.current = null
        }
      })

      const request = makeTransportRequest(messages, controller.signal, hitlResponses, pause)

      const eventStream =
        transport === undefined
          ? streamAgentEventStream(request)
          : Stream.fromAsyncIterable(transport(request), admitAgentChatTransportCause)

      const fiber = Effect.runFork(
        eventStream.pipe(
          Stream.runForEach(event => Effect.sync(() => applyEvent(event))),
          Effect.matchEffect({
            onFailure: caught =>
              Effect.sync(() => {
                if (controller.signal.aborted || isAbortError(caught)) {
                  markAborted()

                  return
                }

                fail(errorMessage(caught))
              }),
            onSuccess: () => Effect.void
          }),
          Effect.ensuring(clearController)
        )
      )

      fiberRef.current = fiber
    },
    [applyEvent, fail, makeTransportRequest, markAborted, transport]
  )

  const canSubmitText = useCallback(
    (value: string) =>
      value.trim().length > 0 && !isRunning && !isWaiting && abortControllerRef.current === null,
    [isRunning, isWaiting]
  )

  const canSubmitContent = useCallback(
    (content: Content) =>
      !isContentEmpty(content) && !isRunning && !isWaiting && abortControllerRef.current === null,
    [isRunning, isWaiting]
  )

  const canSubmitHitlResponse = useCallback(
    () => isWaiting && !isRunning && abortControllerRef.current === null,
    [isRunning, isWaiting]
  )

  const submitMessage = useCallback(
    (message: UserMessage): AgentChatSubmitResult => {
      if (!canSubmitContent(message.content)) {
        return AgentChatSubmitResult.Ignored()
      }

      const messages = appendAgentMessage(toAgentMessages(state.chatMessages), message)

      dispatch(AgentChatAction.Submit({ message }))
      runAgent(messages)

      return AgentChatSubmitResult.Submitted({
        content: message.content,
        message,
        messages
      })
    },
    [canSubmitContent, runAgent, state.chatMessages]
  )

  const submitText = useCallback(
    (value: string): AgentChatSubmitResult => {
      const content = value.trim()

      if (!canSubmitText(content)) {
        return AgentChatSubmitResult.Ignored()
      }

      return submitMessage(UserMessage.make({ content }))
    },
    [canSubmitText, submitMessage]
  )

  const deleteRound = useCallback(
    (messageId: string): AgentChatDeleteRoundResult => {
      if (isRunning || isWaiting || abortControllerRef.current !== null) {
        return AgentChatDeleteRoundResult.Ignored()
      }

      const next = deleteChatRound(state.chatMessages, messageId)

      if (DeleteChatRoundResult.$is('NotFound')(next)) {
        return AgentChatDeleteRoundResult.Ignored()
      }

      dispatch(AgentChatAction.DeleteRound({ messageId }))

      return AgentChatDeleteRoundResult.Deleted({
        roundStartMessageId: next.roundStartMessageId,
        deletedMessageIds: next.deletedMessageIds
      })
    },
    [isRunning, isWaiting, state.chatMessages]
  )

  const regenerateFrom = useCallback(
    (messageId: string): AgentChatRegenerateResult => {
      if (isRunning || isWaiting || abortControllerRef.current !== null) {
        return AgentChatRegenerateResult.Ignored()
      }

      const next = regenerateChatMessagesFrom(state.chatMessages, messageId)

      if (RegenerateChatMessagesResult.$is('NotFound')(next)) {
        return AgentChatRegenerateResult.Ignored()
      }

      const messages = toAgentMessages(next.messages)
      const transcript = transcriptFromChatMessages(messages)

      return Option.match(transcript, {
        onNone: () => AgentChatRegenerateResult.Ignored(),
        onSome: value => {
          dispatch(AgentChatAction.RegenerateFrom({ messageId }))
          runAgent(value)

          return AgentChatRegenerateResult.Regenerated({ messageId, messages: value })
        }
      })
    },
    [isRunning, isWaiting, runAgent, state.chatMessages]
  )

  const editUserMessage = useCallback(
    (messageId: string, content: Content): AgentChatEditUserMessageResult => {
      if (
        isContentEmpty(content) ||
        isRunning ||
        isWaiting ||
        abortControllerRef.current !== null
      ) {
        return AgentChatEditUserMessageResult.Ignored()
      }

      const next = editChatUserMessage(state.chatMessages, messageId, content)

      if (EditChatUserMessageResult.$is('Edited')(next)) {
        const messages = toAgentMessages(next.messages)
        const transcript = transcriptFromChatMessages(messages)

        return Option.match(transcript, {
          onNone: () => AgentChatEditUserMessageResult.Ignored(),
          onSome: value => {
            dispatch(AgentChatAction.EditUserMessage({ messageId, content }))
            runAgent(value)

            return AgentChatEditUserMessageResult.Edited({
              messageId: next.messageId,
              messages: value
            })
          }
        })
      }

      return AgentChatEditUserMessageResult.Ignored()
    },
    [isRunning, isWaiting, runAgent, state.chatMessages]
  )

  const submitHitlResponse = useCallback(
    (response: HitlResponse): AgentChatHitlResponseResult => {
      if (!canSubmitHitlResponse()) {
        return AgentChatHitlResponseResult.Ignored()
      }

      const transcript = transcriptFromChatMessages(toAgentMessages(state.chatMessages))

      return Option.match(transcript, {
        onNone: () => AgentChatHitlResponseResult.Ignored(),
        onSome: messages => {
          // Read before the dispatch: the answer starts a new stream, which has its own pauses.
          const pause = hitlPauseFor(state.hitlPauses ?? emptyHitlPauses, response)
          dispatch(AgentChatAction.SubmitHitlResponse({ response }))
          runAgent(messages, [response], pause)

          return AgentChatHitlResponseResult.Submitted({ response, messages })
        }
      })
    },
    [canSubmitHitlResponse, runAgent, state.chatMessages, state.hitlPauses]
  )

  const submitToolApprovalResponse = useCallback(
    (response: ToolApprovalResponse): AgentChatHitlResponseResult => submitHitlResponse(response),
    [submitHitlResponse]
  )

  const submitQuestionResponse = useCallback(
    (response: QuestionResponse): AgentChatHitlResponseResult => submitHitlResponse(response),
    [submitHitlResponse]
  )

  const submitInputResponse = useCallback(
    (response: InputResponse): AgentChatHitlResponseResult => submitHitlResponse(response),
    [submitHitlResponse]
  )

  const submitInteractionResponse = useCallback(
    (response: InteractionResponse): AgentChatHitlResponseResult => submitHitlResponse(response),
    [submitHitlResponse]
  )

  const stop = useCallback(() => {
    const controller = abortControllerRef.current
    const fiber = fiberRef.current

    if (controller === null && fiber === null && !isRunning) {
      return
    }

    controller?.abort()

    if (fiber !== null) {
      Effect.runFork(Fiber.interrupt(fiber))
    }

    markAborted()
  }, [isRunning, markAborted])

  useEffect(
    () => () => {
      abortControllerRef.current?.abort()
      const fiber = fiberRef.current

      if (fiber !== null) {
        Effect.runFork(Fiber.interrupt(fiber))
      }
    },
    []
  )

  return {
    state,
    chatMessages: state.chatMessages,
    messages: toAgentMessages(state.chatMessages),
    hasReasoningSummary: hasAgentChatReasoningSummary(state),
    status: state.status,
    subagents: state.subagents,
    isRunning,
    isWaiting,
    canSubmitText,
    canSubmitContent,
    canSubmitHitlResponse,
    submitMessage,
    submitText,
    submitToolApprovalResponse,
    submitQuestionResponse,
    submitInputResponse,
    submitInteractionResponse,
    deleteRound,
    regenerateFrom,
    editUserMessage,
    stop,
    applyEvent,
    appendMessage,
    fail
  }
}
