import { Predicate } from 'effect'
import type * as Schema from 'effect/Schema'

/*
 * The reverse of the conversion, for its property test only: what canary.197 would have saved for
 * a value saved now. Written the other way round on purpose. The conversion goes by tag and
 * position; this one renames every key wherever it stands, outside what belongs to a tool or host,
 * which works because the new names are never ambiguous.
 */

/** New name to old, all at once (`turn` becomes `run` while `step` becomes `turn`). */
const oldKeys = new Map([
  ['executionStep', 'executionTurn'],
  ['step', 'turn'],
  ['steps', 'turns'],
  ['turn', 'run'],
  ['hasTurnOutput', 'hasRunOutput'],
  ['stepStart', 'turnStart'],
  ['closedThroughStep', 'closedThroughTurn'],
  ['turnId', 'runId'],
  ['roundId', 'turnId'],
  ['roundStartMessageId', 'turnStartMessageId'],
  ['subagentTurnId', 'subagentRunId'],
  ['parentTurnId', 'parentRunId']
])

const oldTags = new Map([
  ['StepStart', 'TurnStart'],
  ['StepEnd', 'TurnEnd'],
  ['TurnStarted', 'RunStarted'],
  ['TurnCompleted', 'RunCompleted'],
  ['TurnAwaitingInput', 'RunAwaitingInput'],
  ['TurnFailed', 'RunFailed'],
  ['TurnInterrupted', 'RunInterrupted'],
  ['RoundDeleted', 'TurnDeleted']
])

const oldSubagentKeys = new Map([
  ['subagent_turn_id', 'subagent_run_id'],
  ['parent_turn_id', 'parent_run_id'],
  ['host_run_id', 'workflow_run_id'],
  ['steps', 'turns']
])

/** Fields that hold a tool's, a provider's or the host's own JSON. */
export const opaqueKeys: ReadonlySet<string> = new Set([
  'params',
  'annotations',
  'providerMetadata',
  'instruction',
  'data',
  'schema',
  'x_host'
])

export const isJsonObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value)

const renamed = (keys: ReadonlyMap<string, string>, key: string) => keys.get(key) ?? key

/** The start of every id the property test gives content that is not Yolk's. */
export const foreignId = 'theirs'

const isSubagentContent = (value: Schema.Json): value is Schema.JsonObject => {
  const id = isJsonObject(value) ? value['subagent_turn_id'] : undefined

  return Predicate.isString(id) && !id.startsWith(foreignId)
}

/**
 * A chat part that shows a provider's own result: a `ToolResult` part anywhere but in a system
 * message, where the chat puts a host's.
 */
const isProviderPartAt = (holder: Schema.JsonObject, key: string, part: Schema.JsonObject) =>
  Predicate.isTagged(part, 'ToolResult') &&
  ((key === 'parts' && 'role' in holder && holder['role'] !== 'system') ||
    (key === 'value' && Predicate.isTagged(holder, 'Some')))

/** The old names of a part, its content left as it is and where it is. */
const keepingContent = (part: Schema.JsonObject): Schema.Json => {
  const content = part['structuredContent']
  const old = toOldNames(content === undefined ? part : { ...part, structuredContent: null })

  return content === undefined || !isJsonObject(old) ? old : { ...old, structuredContent: content }
}

const isProviderResult = (value: Schema.JsonObject) =>
  Predicate.isTagged(value, 'ProviderToolResult') || Predicate.isTagged(value, 'ProviderCompleted')

const oldSubagentContent = (content: Schema.JsonObject): Schema.Json =>
  Object.fromEntries(
    Object.entries(content).map(([key, value]) => [
      renamed(oldSubagentKeys, key),
      key !== 'result'
        ? value
        : isSubagentContent(value)
          ? oldSubagentContent(value)
          : toOldNames(value)
    ])
  )

export const toOldNames = (value: Schema.Json): Schema.Json => {
  if (Array.isArray(value)) return value.map(toOldNames)

  if (!isJsonObject(value)) return value

  return Object.fromEntries(
    Object.entries(value).map(([key, current]) => {
      if (opaqueKeys.has(key)) return [key, current]

      if (key === '_tag' && Predicate.isString(current)) return [key, renamed(oldTags, current)]

      if (key === 'abortReason' && current === 'max_steps') return [key, 'max_turns']

      if (isJsonObject(current) && isProviderPartAt(value, key, current)) {
        return [key, keepingContent(current)]
      }

      if (key === 'parts' && Array.isArray(current)) {
        return [
          key,
          current.map(part =>
            isJsonObject(part) && isProviderPartAt(value, key, part)
              ? keepingContent(part)
              : toOldNames(part)
          )
        ]
      }

      // A provider's own tool result is never Yolk's.
      if (key === 'result' && isProviderResult(value)) return [key, current]

      if (key === 'structuredContent') {
        return [key, isSubagentContent(current) ? oldSubagentContent(current) : current]
      }

      return [renamed(oldKeys, key), toOldNames(current)]
    })
  )
}
