/**
 * Yolk tools on Effect's `McpServer`: one tool source whose `list` and `call` run per request.
 * Everything else a server offers (skills, resources, prompts, its transport) is Effect's own.
 */
import { Cause, Effect, ErrorReporter, Option } from 'effect'
import { McpSchema, McpServer } from 'effect/ai'
import { HttpEffect, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ToolCall, ToolResult } from '@yolk-sdk/agent/protocol'
import {
  answersApproval,
  approvalPrompt,
  approvalRound,
  approvalUnavailableMessage,
  errorResult,
  makeMcpServerApprovals,
  servesRounds,
  staleApprovalMessage,
  type McpRequestContext,
  type McpServerApprovalOptions,
  type McpServerApprovals,
  type McpServerCallOutcome
} from './approval.ts'
import { checkArguments } from './arguments.ts'
import { callToolResult, errorCallToolResult, listedTool, toolInputSchema } from './content.ts'
import type { McpServerError } from './errors.ts'
import { forwardAnswerRound, forwardInitialRound, forwardStaleMessage } from './forward.ts'
import { mismatchedParameterHeader } from './parameter-headers.ts'
import type { McpServerTool } from './tools.ts'

/**
 * The tools a request is offered. Asking tools (`McpServerApprovalTool`, `McpServerElicitedTool`)
 * are listed on `2026-07-28` requests only, and only with `approvals`: an earlier client cannot
 * bring an answer back to the call it belongs to.
 */
export type McpServerToolSet<R = never> = {
  readonly tools: ReadonlyArray<McpServerTool<R>>
  readonly approvals?: McpServerApprovalOptions
}

const asks = <R>(tool: McpServerTool<R>) => tool.approval !== undefined || tool.prompt !== undefined

const runCall = <R>(input: {
  readonly tool: McpServerTool<R>
  readonly approvals: McpServerApprovals
  readonly call: ToolCall
  readonly ctx: McpRequestContext
}): Effect.Effect<McpServerCallOutcome, McpServerError, R> => {
  const { approvals, call, ctx, tool } = input

  if (asks(tool) && !servesRounds(ctx))
    return Effect.succeed(errorResult(call, approvalUnavailableMessage))

  if (tool.forward === true) {
    const { approval, execute } = tool
    const request = { approvals, execute, call, ctx, needsApproval: approval !== undefined }

    return forwardAnswerRound(request).pipe(
      Effect.flatMap(answered => {
        if (Option.isSome(answered)) return Effect.succeed(answered.value)

        if (approval !== undefined)
          return approvalRound({
            approvals,
            prompt: current =>
              approvalPrompt({
                policy: approval,
                execute: (_, { approvalId }) => forwardInitialRound({ ...request, approvalId }),
                call: current
              }),
            call,
            ctx
          })

        // A tool without approval asks nothing of its own: a state that verifies nowhere is stale.
        return answersApproval(ctx)
          ? Effect.succeed(errorResult(call, forwardStaleMessage))
          : forwardInitialRound({ ...request, approvalId: undefined })
      })
    )
  }

  if (tool.approval !== undefined) {
    const { approval, execute } = tool

    return approvalRound({
      approvals,
      prompt: current => approvalPrompt({ policy: approval, execute, call: current }),
      call,
      ctx
    })
  }

  if (tool.prompt !== undefined) return approvalRound({ approvals, prompt: tool.prompt, call, ctx })

  return answersApproval(ctx)
    ? Effect.succeed(errorResult(call, staleApprovalMessage))
    : tool.execute(call)
}

/**
 * Refuses the request, not the call: a tool source can fail with neither this code nor this
 * status, so the answer to the request is replaced as it leaves.
 */
const refuseHeader = (ctx: McpRequestContext, header: string) => {
  const message = `The ${header} header does not match the arguments. Nothing ran.`

  return HttpEffect.appendPreResponseHandler(() =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        {
          jsonrpc: '2.0',
          id: ctx.requestId ?? null,
          error: { code: McpSchema.HEADER_MISMATCH_ERROR_CODE, message }
        },
        { status: 400 }
      )
    )
  ).pipe(Effect.as(errorCallToolResult(message)))
}

const callTool = <R>(
  { approvals, tools }: McpServerToolSet<R>,
  name: string,
  params: Parameters<McpServer.ToolSourceOptions['call']>[1]
) =>
  Effect.gen(function* () {
    const ctx = yield* McpSchema.McpRequestContext
    const tool = tools.find(({ def }) => def.name === name)

    if (tool === undefined) return yield* new Cause.NoSuchElementError(name)

    // Effect names the span of a registered tool, not of a sourced one.
    yield* Effect.annotateCurrentSpan('gen_ai.tool.name', name)

    const call = ToolCall.make({ id: String(ctx.requestId), name, params })
    const http = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest)

    if (Option.isSome(http) && servesRounds(ctx)) {
      const mismatched = mismatchedParameterHeader(
        toolInputSchema(tool.def),
        params,
        http.value.headers
      )

      if (Option.isSome(mismatched)) {
        return yield* refuseHeader(ctx, mismatched.value).pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, http.value)
        )
      }
    }

    return yield* checkArguments(call, toolInputSchema(tool.def)).pipe(
      Effect.andThen(runCall({ tool, approvals: makeMcpServerApprovals(approvals), call, ctx })),
      Effect.map(outcome => (outcome instanceof ToolResult ? callToolResult(outcome) : outcome)),
      Effect.catchTag('McpServerError', error =>
        Effect.succeed(errorCallToolResult(`MCP tool failed: ${error.message}`))
      ),
      // The cause can hold what the tool was working with, so only the reporter gets it.
      Effect.catchDefect(defect =>
        Effect.logError('An MCP tool died', { tool: name }).pipe(
          Effect.andThen(ErrorReporter.report(Cause.die(defect))),
          Effect.as(errorCallToolResult(`MCP tool failed: ${name} hit an internal error.`))
        )
      )
    )
  })

/**
 * Adds Yolk tools to an Effect `McpServer`. Pass the tool set itself when the server is built for
 * one request (`handleMcpHttpRequest`), or an Effect of it when one server answers many: it then
 * runs on every list and call, and may read the services an `HttpRouter` middleware provides.
 */
export const mcpServerTools = <R = never, R2 = never>(
  offered: McpServerToolSet<R> | Effect.Effect<McpServerToolSet<R>, McpSchema.McpErrorBase, R2>
) => {
  const toolSet = Effect.isEffect(offered) ? offered : Effect.succeed(offered)

  return McpServer.toolSource({
    list: Effect.gen(function* () {
      const ctx = yield* McpSchema.McpRequestContext
      const { approvals, tools } = yield* toolSet

      return tools
        .filter(tool => !asks(tool) || (approvals !== undefined && servesRounds(ctx)))
        .map(({ annotations, def }) => listedTool(def, annotations))
    }),
    call: (name, params) =>
      toolSet.pipe(
        Effect.mapError(error => new McpSchema.InternalError({ message: error.message })),
        Effect.flatMap(set => callTool(set, name, params))
      )
  })
}
