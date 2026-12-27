import { type Duration, Effect, Match, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { type McpClient, McpClientError, McpSchema } from 'effect/ai'
import type { ToolFileCapture } from '@yolk-sdk/agent/protocol'
import { jsonSchemaProblem } from '../json-schema.ts'
import {
  decodeMcpInputRequired,
  mcpArgumentsDigest,
  mcpMaxInputRequiredBytes,
  McpPausedTool,
  mcpPausedToolBytes,
  McpToolCallComplete,
  McpToolCallInputRequired,
  toMcpInputResponses,
  type McpElicitationResponses,
  type McpElicitationSupport,
  type McpInputRequired,
  type McpToolCallOutcome
} from './elicitation.ts'
import { McpClientCapabilityRequiredError, McpInputRequiredError } from './errors.ts'
import { latestMcpProtocolVersion, mcpToolResultWithFiles } from './protocol.ts'
import {
  CallResultFiles,
  makeMcpResultFiles,
  type McpResultFiles,
  type McpResultFileSink
} from './result-files.ts'

/** What a call takes beside the client it is made with (`connectMcp`, or Effect's own layers). */
type CallOptions = {
  /** The host's name for the server, for the errors a person reads. */
  readonly server: string
  readonly toolCallId: string
  readonly arguments: unknown
  /** The bounds of a pause. The client declares that it takes forms (`capabilities`). */
  readonly elicitation?: McpElicitationSupport | undefined
  /**
   * Streams the answer's large blocks into the host's storage as they arrive (ADR 0021). It takes
   * a client of `connectMcp` or `layerMcpHttp`; with another, the answer is held whole.
   */
  readonly files?: McpResultFileSink | undefined
  /** Stores the files that stay in the answer; without it, the ambient `ToolFileCapture`. */
  readonly fileCapture?: ToolFileCapture['Service'] | undefined
  /** How long the call may take. Its host says, `'Infinity'` included: none is assumed. */
  readonly timeout: Duration.Input
}

export type McpCallInput = CallOptions & { readonly tool: McpSchema.Tool }

export type McpResumeInput = CallOptions & {
  /** The tool the host is about to call: a pause of another is refused. */
  readonly toolName: string
  /** The paused call, exactly as the call before answered it. */
  readonly inputRequired: McpInputRequired
  /** One decision per form, by its key. */
  readonly responses: McpElicitationResponses
}

export type McpCallError =
  | McpClientError.McpClientError
  | McpInputRequiredError
  | McpClientCapabilityRequiredError

const missingClientCapability = -32_021

const ToolArguments = Schema.Record(Schema.String, Schema.Unknown)

const decodeArguments = Schema.decodeUnknownEffect(ToolArguments)

/** The content as it went over the wire: Effect hands out bytes, and the adapters read base64. */
const encodeResult = Schema.encodeEffect(McpSchema.CallToolResult)

const decodeRequired = Schema.decodeUnknownOption(
  Schema.Struct({ requiredCapabilities: Schema.Record(Schema.String, Schema.Unknown) })
)

const invalid = (description: string, cause?: unknown) =>
  new McpClientError.McpClientError({
    reason: new McpClientError.ValidationError({ description, cause })
  })

/** The arguments and their digest, which binds a pause to its call. */
const readArguments = (input: CallOptions) =>
  Effect.gen(function* () {
    const args = yield* decodeArguments(input.arguments)

    return { args, digest: yield* mcpArgumentsDigest(args) }
  }).pipe(Effect.mapError(error => invalid('The arguments are no JSON object', error)))

/**
 * What a pause carries of its tool. Checked before anything is sent: a call whose pause could not
 * be kept would run and never be resumed.
 */
const carriedTool = (server: string, tool: McpSchema.Tool, maxBytes: number) =>
  Option.match(
    Option.flatMap(Schema.decodeUnknownOption(McpPausedTool)(tool), paused =>
      Option.map(mcpPausedToolBytes(paused), bytes => ({ bytes, paused }))
    ),
    {
      onNone: () =>
        Effect.fail(
          new McpInputRequiredError({
            server,
            reason: 'malformed',
            message: `The definition of ${tool.name} cannot be carried in a pause`
          })
        ),
      onSome: ({ bytes, paused }) =>
        bytes <= maxBytes
          ? Effect.succeed(paused)
          : Effect.fail(
              new McpInputRequiredError({
                server,
                reason: 'too_large',
                message: `The definition of ${tool.name} is ${bytes} bytes; the limit is ${maxBytes}`
              })
            )
    }
  )

/**
 * Effect's client does not hold a result to the schema its tool promised. A schema that cannot be
 * read promises nothing: the tool has run, and to call that a failure asks for it a second time.
 */
const checkPromised = (
  tool: Pick<McpSchema.Tool, 'name' | 'outputSchema'>,
  result: McpSchema.CallToolResult
) => {
  if (tool.outputSchema === undefined || result.isError === true) return Effect.void

  if (result.structuredContent === undefined) {
    return Effect.fail(
      invalid(`Tool ${tool.name} has an output schema but did not return structured content`)
    )
  }

  return jsonSchemaProblem(tool.outputSchema, result.structuredContent).pipe(
    Effect.catch(({ message }) =>
      Effect.logWarning('An MCP tool lists an output schema that cannot be read', {
        tool: tool.name,
        message
      }).pipe(Effect.as(undefined))
    ),
    Effect.flatMap(problem =>
      problem === undefined
        ? Effect.void
        : Effect.fail(
            invalid(`The answer of ${tool.name} does not match its output schema: ${problem}`)
          )
    )
  )
}

const adapted = (
  input: CallOptions,
  result: McpSchema.CallToolResult,
  files: McpResultFiles | undefined
) =>
  encodeResult(result).pipe(
    Effect.mapError(error => invalid('The answer cannot be read', error)),
    Effect.flatMap(encoded =>
      mcpToolResultWithFiles(
        { toolCallId: input.toolCallId, result: encoded, fileCapture: input.fileCapture },
        files
      )
    )
  )

/** An answer past the bound of its streamed files broke off for that, whatever the client saw. */
const nameScanFailure =
  (files: McpResultFiles | undefined) =>
  (error: McpClientError.McpClientError): McpClientError.McpClientError =>
    Match.value(files?.failure()).pipe(
      Match.when(
        'too_large',
        () =>
          new McpClientError.McpClientError({
            reason: new McpClientError.LimitError({
              description: `The answer is over ${files?.sink.maxInlineBytes} bytes outside its streamed files`
            })
          })
      ),
      Match.when('invalid_json', () => invalid('The answer has malformed JSON in a streamed file')),
      Match.orElse(() => error)
    )

/** The server's refusal for a capability the call did not declare, or the error as it is. */
const nameRequiredCapabilities =
  (server: string) =>
  (error: McpClientError.McpClientError): McpCallError =>
    Match.value(error.reason).pipe(
      Match.tag('HttpError', 'ProtocolError', ({ code, data, description }) =>
        code === missingClientCapability
          ? new McpClientCapabilityRequiredError({
              server,
              message: description ?? 'The server needs a capability this call did not declare',
              requiredCapabilities: Option.match(decodeRequired(data), {
                onNone: () => ({}),
                onSome: ({ requiredCapabilities }) => requiredCapabilities
              })
            })
          : error
      ),
      Match.orElse(() => error)
    )

/** What a resumed call sends beside its arguments. */
type Continuation = Pick<
  Parameters<McpClient.McpClient['callTool']>[0],
  'inputResponses' | 'requestState'
>

const send = (
  client: McpClient.McpClient,
  input: CallOptions,
  call: {
    readonly tool: McpSchema.Tool
    readonly paused: McpPausedTool | undefined
    readonly args: typeof ToolArguments.Type
    readonly digest: string
    readonly continuation?: Continuation
  }
): Effect.Effect<McpToolCallOutcome, McpCallError> =>
  Effect.gen(function* () {
    const files =
      input.files === undefined
        ? undefined
        : yield* makeMcpResultFiles(input.files, yield* Effect.scope)

    return yield* client
      .callTool(
        { tool: call.tool, arguments: call.args, ...call.continuation },
        { timeout: input.timeout }
      )
      .pipe(
        Effect.provideService(CallResultFiles, files),
        Effect.mapError(nameScanFailure(files)),
        Effect.tap(result => checkPromised(call.tool, result)),
        Effect.flatMap(result => adapted(input, result, files)),
        Effect.map((result): McpToolCallOutcome => McpToolCallComplete.make({ result })),
        Effect.catchTag(
          'McpClientError',
          (error): Effect.Effect<McpToolCallOutcome, McpCallError> =>
            Predicate.isTagged(error.reason, 'InputRequiredError')
              ? decodeMcpInputRequired({
                  server: input.server,
                  raw: { ...error.reason.result, resultType: 'input_required' },
                  elicitation: input.elicitation,
                  binding: {
                    mcpToolName: call.tool.name,
                    argumentsDigest: call.digest,
                    tool: call.paused
                  }
                }).pipe(
                  Effect.map(inputRequired => McpToolCallInputRequired.make({ inputRequired }))
                )
              : Effect.fail(nameRequiredCapabilities(input.server)(error))
        )
      )
  }).pipe(Effect.scoped)

/**
 * The tool a pause of this call would carry. Where forms are declared, one that does not fit fails
 * the call. Without them a server can still ask to be called again later (`requestState` alone),
 * and that works without the tool too. A server before `2026-07-28` pauses nothing.
 */
const pausable = (client: McpClient.McpClient, input: McpCallInput, maxBytes: number) => {
  if (client.protocolVersion !== latestMcpProtocolVersion) return Effect.succeed(undefined)

  const carried = carriedTool(input.server, input.tool, maxBytes)

  return input.elicitation === undefined ? Effect.orElseSucceed(carried, () => undefined) : carried
}

/**
 * Calls a tool with Effect's client and answers in Yolk's terms: `Complete`, the adapted result,
 * or `InputRequired`, a paused call the host stores, asks a person about and hands to
 * `resumeMcpTool`. A result that breaks its tool's output schema is a failure.
 */
export const callMcpTool = (client: McpClient.McpClient, input: McpCallInput) =>
  Effect.gen(function* () {
    const maxBytes = yield* mcpMaxInputRequiredBytes(input)
    const { args, digest } = yield* readArguments(input)

    const paused = yield* pausable(client, input, maxBytes)

    return yield* send(client, input, { tool: input.tool, paused, args, digest })
  })

const refusedResume = (
  server: string,
  reason: 'malformed' | 'mismatched_resume' | 'unsupported_era',
  message: string
) => Effect.fail(new McpInputRequiredError({ server, reason, message }))

/**
 * Goes on with a paused call: the same tool and arguments again, with what the server handed out
 * and the person's decisions. It may pause again. Refused before anything is sent when the call is
 * another one, when the decisions do not fit the forms, or when the server no longer speaks
 * `2026-07-28`.
 */
export const resumeMcpTool = (client: McpClient.McpClient, input: McpResumeInput) =>
  Effect.gen(function* () {
    const { inputRequired: pause, server, toolName } = input
    yield* mcpMaxInputRequiredBytes(input)
    const { args, digest } = yield* readArguments(input)

    if (toolName !== pause.mcpToolName) {
      return yield* refusedResume(
        server,
        'mismatched_resume',
        `The resume calls ${toolName}, but the pause is for ${pause.mcpToolName}`
      )
    }

    if (digest !== pause.argumentsDigest) {
      return yield* refusedResume(
        server,
        'mismatched_resume',
        'The resume sends other arguments than the paused call'
      )
    }

    const inputResponses = yield* toMcpInputResponses({
      server,
      inputRequired: pause,
      responses: input.responses
    })

    if (client.protocolVersion !== latestMcpProtocolVersion) {
      return yield* refusedResume(
        server,
        'unsupported_era',
        'The server no longer speaks a protocol with paused calls'
      )
    }

    const tool = yield* Schema.decodeUnknownEffect(McpSchema.Tool)(
      pause.tool ?? { name: toolName, inputSchema: { type: 'object' } }
    ).pipe(
      Effect.catch(() =>
        refusedResume(server, 'malformed', `The pause of ${toolName} carries no valid tool`)
      )
    )

    return yield* send(client, input, {
      tool,
      paused: pause.tool,
      args,
      digest,
      // Effect leaves out what is undefined, and a pause without forms takes no answers.
      continuation: {
        inputResponses: pause.elicitations.length === 0 ? undefined : inputResponses,
        requestState: pause.requestState
      }
    })
  })
