import { Option } from 'effect'
import { assert, describe, expect, it } from '@effect/vitest'
import {
  AgentDone,
  AgentFailed,
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  DocumentPart,
  ImagePart,
  TextPart,
  idleAgentStatus,
  inlineBase64Source
} from '@yolk-sdk/agent/protocol'
import { agentTextContextBudget, contextBudgetStatus } from '@/lib/agents/context-budget'
import {
  formatContextPercent,
  formatTokenCount,
  formatUsageDetail,
  formatUsageSummary,
  totalAgentUsageTokens
} from './agent-usage-meter'
import {
  contentFromInput,
  FailedAttachment,
  ReadyDocumentAttachment,
  ReadyImageAttachment
} from './attachment-content'
import { canSaveEditedMessage, editDraftText, editKeyAction } from './message-edit-model'
import {
  matchingSlashCommands,
  normalizeSlashSelectionIndex,
  slashCommandHint,
  slashCommandInput,
  slashCommandMeta,
  type AgentCommandSummary
} from './slash-command-model'
import { isAgentTextBusy, isWorkflowResumeDisabled } from './workflow-ui-state'

const imageAttachment = ReadyImageAttachment({
  kind: 'image',
  id: 'image-1',
  name: 'image.png',
  mimeType: 'image/png',
  previewUrl: 'data:image/png;base64,abc',
  data: 'abc'
})

const secondImageAttachment = ReadyImageAttachment({
  kind: 'image',
  id: 'image-2',
  name: 'image-2.png',
  mimeType: 'image/png',
  previewUrl: 'data:image/png;base64,def',
  data: 'def'
})

const documentAttachment = ReadyDocumentAttachment({
  kind: 'document',
  id: 'document-1',
  name: 'brief.pdf',
  mimeType: 'application/pdf',
  data: 'cGRm'
})

const failedImageAttachment = FailedAttachment({
  kind: 'image',
  id: 'image-failed',
  name: 'bad.txt',
  mimeType: 'text/plain',
  reason: 'Unsupported file type.',
  file: new File(['bad'], 'bad.txt', { type: 'text/plain' })
})

const usage = AgentUsage.make({
  input: AgentInputUsage.make({ total: 1_200, cacheRead: 300 }),
  output: AgentOutputUsage.make({ total: 450, reasoning: 50 })
})

const commands: ReadonlyArray<AgentCommandSummary> = [
  {
    name: 'review',
    description: 'Review changes',
    hints: ['$ARGUMENTS'],
    arguments: [{ name: 'path', required: true }],
    access: 'read',
    fileRefs: true
  },
  { name: 'refactor', hints: ['$1'] },
  { name: 'test', hints: [] }
]

describe('agent playground', () => {
  it('builds text-only submit content', () => {
    expect(contentFromInput(' hello ', [])).toBe('hello')
  })

  it('builds multipart image submit content', () => {
    expect(contentFromInput(' describe ', [imageAttachment])).toEqual([
      TextPart.make({ text: 'describe' }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })
    ])
  })

  it('builds image-only submit content', () => {
    expect(contentFromInput('   ', [imageAttachment])).toEqual([
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })
    ])
  })

  it('builds multi-image submit content', () => {
    expect(contentFromInput(' compare ', [imageAttachment, secondImageAttachment])).toEqual([
      TextPart.make({ text: 'compare' }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
      ImagePart.make({ source: inlineBase64Source('def'), mimeType: 'image/png' })
    ])
  })

  it('omits failed images from submit content', () => {
    expect(contentFromInput(' describe ', [failedImageAttachment, imageAttachment])).toEqual([
      TextPart.make({ text: 'describe' }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })
    ])
  })

  it('builds PDF submit content', () => {
    expect(contentFromInput(' summarize ', [documentAttachment])).toEqual([
      TextPart.make({ text: 'summarize' }),
      DocumentPart.make({
        source: inlineBase64Source('cGRm'),
        mimeType: 'application/pdf',
        filename: 'brief.pdf'
      })
    ])
  })

  it('keeps attachment order in submit content', () => {
    expect(contentFromInput(' compare ', [documentAttachment, imageAttachment])).toEqual([
      TextPart.make({ text: 'compare' }),
      DocumentPart.make({
        source: inlineBase64Source('cGRm'),
        mimeType: 'application/pdf',
        filename: 'brief.pdf'
      }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })
    ])
  })

  it('formats token counts compactly', () => {
    expect(formatTokenCount(999)).toBe('999')
    expect(formatTokenCount(1_200)).toBe('1.2k')
    expect(formatTokenCount(12_300)).toBe('12k')
    expect(formatTokenCount(1_250_000)).toBe('1.3m')
  })

  it('formats usage totals and details', () => {
    expect(totalAgentUsageTokens(usage)).toBe(1_650)
    expect(formatUsageSummary(usage)).toBe('1.7k tokens')
    expect(formatUsageDetail(usage)).toBe('in 1.2k · out 450 · reasoning 50 · cached 300')
  })

  it('formats context budget progress', () => {
    expect(
      formatContextPercent(agentTextContextBudget.warningInputTokens, agentTextContextBudget)
    ).toBe('80%')
    expect(contextBudgetStatus(1, agentTextContextBudget)).toBe('normal')
    expect(
      contextBudgetStatus(agentTextContextBudget.warningInputTokens, agentTextContextBudget)
    ).toBe('warning')
    expect(
      contextBudgetStatus(agentTextContextBudget.compactionInputTokens, agentTextContextBudget)
    ).toBe('compact')
  })

  it('models message edit shortcuts', () => {
    expect(editKeyAction({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false })).toBe(
      'save'
    )
    expect(editKeyAction({ key: 'Enter', shiftKey: true, metaKey: false, ctrlKey: false })).toBe(
      'none'
    )
    expect(editKeyAction({ key: 'Escape', shiftKey: false, metaKey: false, ctrlKey: false })).toBe(
      'cancel'
    )
  })

  it('models message edit save state', () => {
    expect(editDraftText(' updated ')).toBe('updated')
    expect(
      canSaveEditedMessage({ currentText: 'hello', draftText: ' hello ', disabled: false })
    ).toBe(false)
    expect(
      canSaveEditedMessage({ currentText: 'hello', draftText: 'updated', disabled: false })
    ).toBe(true)
    expect(canSaveEditedMessage({ currentText: 'hello', draftText: '   ', disabled: false })).toBe(
      false
    )
    expect(
      canSaveEditedMessage({ currentText: 'hello', draftText: 'updated', disabled: true })
    ).toBe(false)
  })

  it('models slash command input', () => {
    expect(Option.isNone(slashCommandInput('hello'))).toBe(true)
    expect(Option.isSome(slashCommandInput('/review app/agent'))).toBe(true)
    expect(matchingSlashCommands('/re', commands)).toEqual([commands[0], commands[1]])
    expect(matchingSlashCommands('/test now', commands)).toEqual([commands[2]])
    expect(normalizeSlashSelectionIndex(-1, 3)).toBe(2)
    expect(normalizeSlashSelectionIndex(3, 3)).toBe(0)

    const [review] = commands
    assert(review !== undefined)
    expect(slashCommandHint(review)).toBe('<path>')
    expect(slashCommandMeta(review)).toBe('read · files')
  })

  it('models workflow resume busy state', () => {
    expect(isAgentTextBusy({ isRunning: false, isWaiting: false, isWorkflowResuming: false })).toBe(
      false
    )
    expect(isAgentTextBusy({ isRunning: true, isWaiting: false, isWorkflowResuming: false })).toBe(
      true
    )
    expect(isAgentTextBusy({ isRunning: false, isWaiting: true, isWorkflowResuming: false })).toBe(
      true
    )
    expect(isAgentTextBusy({ isRunning: false, isWaiting: false, isWorkflowResuming: true })).toBe(
      true
    )
    expect(isWorkflowResumeDisabled({ status: AgentDone.make({}), isTextBusy: false })).toBe(true)
    expect(
      isWorkflowResumeDisabled({ status: AgentFailed.make({ message: 'x' }), isTextBusy: false })
    ).toBe(false)
    expect(isWorkflowResumeDisabled({ status: idleAgentStatus, isTextBusy: true })).toBe(true)
  })
})
