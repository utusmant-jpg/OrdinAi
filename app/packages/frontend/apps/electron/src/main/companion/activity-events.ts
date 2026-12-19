import type { CompanionPhoneActivity } from '../../shared/ordin-companion';
import type { CompanionCommand } from './command-executor';
import type { CompanionWorkspaceSnapshot } from './projection';
import { automaticThreadTitle } from './workspace-commands';

type Row = Record<string, unknown>;
type ActivitySeed = Omit<
  CompanionPhoneActivity,
  'id' | 'deviceId' | 'deviceName' | 'occurredAt'
> & { id?: string };

function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter(record) : [];
}
function text(value: unknown, max = 240) {
  if (typeof value !== 'string') return undefined;
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  if (!clean) return undefined;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}
function id(value: unknown) {
  return text(value, 128);
}
function countText(count: number, singular: string, plural = singular + 's') {
  return count + ' ' + (count === 1 ? singular : plural);
}
function objectField(value: unknown, key: string) {
  if (!record(value)) return undefined;
  const child = value[key];
  return record(child) ? child : undefined;
}
function stateRows(state: CompanionWorkspaceSnapshot['state'], key: string) {
  return rows((state as Row)[key]);
}
function projectRow(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown
) {
  const wanted = id(projectId);
  return stateRows(state, 'projects').find(project => project.id === wanted);
}
function projectName(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown
) {
  return text(projectRow(state, projectId)?.name);
}
function threadRow(
  state: CompanionWorkspaceSnapshot['state'],
  threadId: unknown
) {
  const wanted = id(threadId);
  return stateRows(state, 'threads').find(thread => thread.id === wanted);
}
function fileRow(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown,
  fileId: unknown
) {
  const wantedProject = id(projectId);
  const wantedFile = id(fileId);
  return stateRows(state, 'files').find(
    file =>
      file.id === wantedFile &&
      (!wantedProject || file.projectId === wantedProject)
  );
}
function workflowRow(
  state: CompanionWorkspaceSnapshot['state'],
  workflowId: unknown
) {
  const wanted = id(workflowId);
  return stateRows(state, 'workflows').find(workflow => workflow.id === wanted);
}
function folderName(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown,
  folderId: unknown
) {
  const project = projectRow(state, projectId);
  const wanted = id(folderId);
  const folders = rows(project?.exhibitFolders).length
    ? rows(project?.exhibitFolders)
    : rows(project?.folders);
  return text(folders.find(folder => folder.id === wanted)?.name);
}
function exhibitRow(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown,
  exhibitId: unknown
) {
  const project = projectRow(state, projectId);
  const wanted = id(exhibitId);
  return rows(project?.hearingExhibits).find(exhibit => exhibit.id === wanted);
}
function withProject(
  state: CompanionWorkspaceSnapshot['state'],
  projectId: unknown,
  event: ActivitySeed
): ActivitySeed {
  const name = projectName(state, projectId);
  return {
    ...event,
    ...(name ? { projectName: name } : {}),
  };
}
function reviewOperationDetail(operations: unknown) {
  if (!Array.isArray(operations)) return undefined;
  const labels: Record<string, [string, string]> = {
    rename: ['rename', 'renames'],
    'upsert-row': ['row addition', 'row additions'],
    'remove-row': ['row removal', 'row removals'],
    'upsert-column': ['question edit', 'question edits'],
    'remove-column': ['question removal', 'question removals'],
    'upsert-cell': ['cell answer', 'cell answers'],
    'remove-cell': ['cell removal', 'cell removals'],
  };
  const counts = new Map<string, number>();
  for (const operation of operations) {
    if (!record(operation) || typeof operation.op !== 'string') continue;
    counts.set(operation.op, (counts.get(operation.op) ?? 0) + 1);
  }
  const parts = [...counts.entries()].map(([op, count]) => {
    const label = labels[op] ?? ['operation', 'operations'];
    return countText(count, label[0], label[1]);
  });
  return parts.length ? parts.join(' · ') : undefined;
}
function threadSubject(
  state: CompanionWorkspaceSnapshot['state'],
  thread: Row | undefined
) {
  const full = threadRow(state, thread?.id);
  if (
    full &&
    typeof full.title === 'string' &&
    full.title === automaticThreadTitle(full)
  )
    return undefined;
  return text(thread?.title);
}
function binderActionLabel(type: string) {
  switch (type) {
    case 'verify-outline':
      return 'Verified hearing outline';
    case 'pin-hearing-exhibit':
      return 'Pinned hearing exhibit';
    case 'update-hearing-exhibit':
      return 'Updated hearing exhibit';
    case 'reorder-hearing-exhibits':
      return 'Reordered hearing exhibits';
    case 'remove-hearing-exhibit':
      return 'Removed hearing exhibit';
    case 'present-hearing-exhibit':
      return 'Presented hearing exhibit';
    case 'blank-presentation':
      return 'Blanked presentation';
    case 'close-presentation':
      return 'Closed presentation';
    default:
      return 'Completed binder action';
  }
}

/** Builds the bounded public activity description for one successful command. */
export function companionCommandActivity(
  command: CompanionCommand,
  result: Row,
  state: CompanionWorkspaceSnapshot['state'],
  runId?: string
): ActivitySeed | undefined {
  const runFields = runId ? { runId } : {};
  if (command.type === 'create-project') {
    const project = objectField(result, 'project');
    const projectId = id(project?.id);
    return {
      kind: 'matter-created',
      action: 'Created matter',
      ...(text(project?.name) ? { subject: text(project?.name) } : {}),
      ...(projectId ? { projectId } : {}),
      ...(text(project?.name) ? { projectName: text(project?.name) } : {}),
    };
  }
  if (command.type === 'update-project') {
    const project = objectField(result, 'project');
    const projectId = id(command.projectId) ?? id(project?.id);
    const input = record(command.input) ? command.input : {};
    const fields = ['name', 'jurisdiction', 'hearingTitle', 'hearingDate']
      .filter(field => Object.prototype.hasOwnProperty.call(input, field))
      .map(field =>
        field === 'hearingTitle'
          ? 'hearing title'
          : field === 'hearingDate'
            ? 'hearing date'
            : field
      );
    return withProject(state, projectId, {
      kind: 'matter-updated',
      action: 'Updated matter',
      ...(text(project?.name) || projectName(state, projectId)
        ? { subject: text(project?.name) ?? projectName(state, projectId) }
        : {}),
      detail: fields.length
        ? 'Changed ' + fields.join(', ')
        : 'Matter details changed',
      ...(projectId ? { projectId } : {}),
    });
  }
  if (command.type === 'record-capture-import') {
    const file = objectField(result, 'file');
    const projectId = id(command.projectId);
    const fileId = id(file?.id);
    const bytes = typeof file?.size === 'number' ? file.size : 0;
    const input = record(command.input) ? command.input : {};
    const uploadId = id(input.uploadId);
    return withProject(state, projectId, {
      ...(uploadId ? { id: 'capture-upload:' + uploadId } : {}),
      kind: 'capture-uploaded',
      action: 'Imported phone capture',
      ...(text(file?.name) ? { subject: text(file?.name) } : {}),
      ...(bytes ? { detail: countText(bytes, 'byte') } : {}),
      ...(projectId ? { projectId } : {}),
      ...(fileId ? { fileId } : {}),
    });
  }
  if (command.type === 'create-thread') {
    const thread = objectField(result, 'thread');
    const projectId = id(command.projectId);
    return withProject(state, projectId, {
      kind: 'thread-created',
      action: 'Created chat',
      ...(text(thread?.title) ? { subject: text(thread?.title) } : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(thread?.id) ? { threadId: id(thread?.id) } : {}),
    });
  }
  if (command.type === 'save-thread-prompt') {
    const thread = objectField(result, 'thread');
    const projectId = id(thread?.projectId);
    const subject = threadSubject(state, thread);
    return withProject(state, projectId, {
      kind: 'thread-updated',
      action: 'Saved prompt',
      ...(subject ? { subject } : {}),
      detail: 'Unsent prompt kept',
      ...(projectId ? { projectId } : {}),
      ...(id(thread?.id) ? { threadId: id(thread?.id) } : {}),
    });
  }
  if (command.type === 'update-quick-actions') {
    const count = Array.isArray(result.quickActions)
      ? result.quickActions.length
      : 0;
    return {
      kind: 'workspace-updated',
      action: 'Updated saved prompts',
      detail: countText(count, 'saved prompt'),
    };
  }
  if (command.type === 'patch-thread') {
    const thread = objectField(result, 'thread');
    const projectId = id(thread?.projectId);
    const input = record(command.input) ? command.input : {};
    const hasTitle = Object.prototype.hasOwnProperty.call(input, 'title');
    const hasDraft = Object.prototype.hasOwnProperty.call(input, 'draft');
    const hasAttachments = Object.prototype.hasOwnProperty.call(
      input,
      'attachments'
    );
    const hasModel = Object.prototype.hasOwnProperty.call(
      input,
      'modelOverride'
    );
    const hasContext =
      Object.prototype.hasOwnProperty.call(input, 'projectId') ||
      Object.prototype.hasOwnProperty.call(input, 'botId');
    const singularAction = hasTitle
      ? 'Renamed chat'
      : hasDraft
        ? 'Autosaved chat draft'
        : hasAttachments
          ? 'Changed chat file references'
          : hasContext
            ? 'Changed chat context'
            : 'Changed chat model';
    const subject = threadSubject(state, thread);
    return withProject(state, projectId, {
      kind: 'thread-updated',
      action:
        [hasTitle, hasDraft, hasAttachments, hasModel, hasContext].filter(
          Boolean
        ).length === 1
          ? singularAction
          : 'Updated chat',
      ...(subject ? { subject } : {}),
      detail: hasDraft
        ? 'Unsent draft saved'
        : hasAttachments
          ? 'Unsent file references changed'
          : hasContext
            ? 'Chat matter or bot changed'
            : hasModel
              ? 'Chat model choice changed'
              : 'Chat details changed',
      ...(projectId ? { projectId } : {}),
      ...(id(thread?.id) ? { threadId: id(thread?.id) } : {}),
    });
  }
  if (command.type === 'delete-thread') {
    const thread = objectField(result, 'thread');
    const projectId = id(thread?.projectId);
    return withProject(state, projectId, {
      kind: 'thread-deleted',
      action: 'Deleted chat',
      detail: 'Chat and its messages removed',
      ...(projectId ? { projectId } : {}),
    });
  }
  if (command.type === 'file-action') {
    const action = record(command.action) ? command.action : {};
    const type = text(action.type, 80) ?? '';
    const projectId = id(command.projectId);
    const affected = Array.isArray(result.affectedFileIds)
      ? result.affectedFileIds.filter(item => typeof item === 'string')
      : [];
    const fileId = affected.length === 1 ? id(affected[0]) : undefined;
    const file = fileRow(state, projectId, fileId);
    const count =
      affected.length ||
      (Array.isArray(action.fileIds) ? action.fileIds.length : 1);
    const eventAction =
      type === 'move'
        ? 'Moved ' + countText(count, 'file')
        : type === 'remove-evidence-mark'
          ? 'Removed evidence mark'
          : type === 'evidence-mark'
            ? 'Saved evidence mark'
            : 'Updated files';
    const target =
      type === 'move'
        ? action.folderId === null
          ? 'To Uncategorized'
          : folderName(state, projectId, action.folderId)
            ? 'To ' + folderName(state, projectId, action.folderId)
            : 'To an exhibit folder'
        : undefined;
    return withProject(state, projectId, {
      kind: 'files-updated',
      action: eventAction,
      ...(text(file?.name)
        ? { subject: text(file?.name) }
        : projectName(state, projectId)
          ? { subject: projectName(state, projectId) }
          : {}),
      ...(target ? { detail: target } : {}),
      ...(projectId ? { projectId } : {}),
      ...(fileId ? { fileId } : {}),
    });
  }
  if (command.type === 'create-review') {
    const review = objectField(result, 'review');
    const projectId = id(review?.projectId);
    return withProject(state, projectId, {
      kind: 'review-created',
      action: 'Created review',
      ...(text(review?.name) ? { subject: text(review?.name) } : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(review?.id) ? { reviewId: id(review?.id) } : {}),
    });
  }
  if (command.type === 'patch-review') {
    const review = objectField(result, 'review');
    const projectId = id(review?.projectId);
    return withProject(state, projectId, {
      kind: 'review-updated',
      action: 'Updated review',
      ...(text(review?.name) ? { subject: text(review?.name) } : {}),
      ...(reviewOperationDetail(command.operations)
        ? { detail: reviewOperationDetail(command.operations) }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(review?.id) ? { reviewId: id(review?.id) } : {}),
    });
  }
  if (command.type === 'create-finding') {
    const finding = objectField(result, 'finding');
    const projectId = id(command.projectId);
    return withProject(state, projectId, {
      kind: 'finding-updated',
      action: 'Created finding',
      ...(text(finding?.element) ? { subject: text(finding?.element) } : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(finding?.id) ? { findingId: id(finding?.id) } : {}),
      ...(id(finding?.fileId) ? { fileId: id(finding?.fileId) } : {}),
    });
  }
  if (
    command.type === 'create-statement-pair' ||
    command.type === 'review-statement-pair'
  ) {
    const pair = objectField(result, 'pair');
    const projectId = id(command.projectId);
    return withProject(state, projectId, {
      kind: 'finding-updated',
      action:
        command.type === 'create-statement-pair'
          ? 'Compared witness statements'
          : 'Updated statement comparison',
      ...(text(pair?.witness) ? { subject: text(pair?.witness) } : {}),
      ...(text(pair?.assessment, 80)
        ? { detail: text(pair?.assessment, 80) }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(pair?.priorFindingId)
        ? { findingId: id(pair?.priorFindingId) }
        : {}),
    });
  }
  if (command.type === 'attach-finding-authority') {
    const authority = objectField(result, 'authority');
    const finding = objectField(result, 'finding');
    const projectId = id(command.projectId);
    return withProject(state, projectId, {
      kind: 'finding-updated',
      action: 'Attached research authority',
      ...(text(authority?.citation)
        ? { subject: text(authority?.citation) }
        : {}),
      ...(text(finding?.element) ? { detail: text(finding?.element) } : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(command.findingId) ? { findingId: id(command.findingId) } : {}),
    });
  }
  if (command.type === 'record-packet-audit') {
    const input = record(command.input) ? command.input : {};
    const projectId = id(command.projectId);
    return withProject(state, projectId, {
      kind: 'draft-updated',
      action:
        input.action === 'packet-exported'
          ? 'Exported packet draft'
          : 'Previewed packet draft',
      ...(text(input.subject) ? { subject: text(input.subject) } : {}),
      ...(projectId ? { projectId } : {}),
    });
  }
  if (command.type === 'patch-finding') {
    const finding = objectField(result, 'finding');
    const projectId = id(command.projectId);
    const status = text(finding?.status, 40);
    const direction = text(finding?.direction, 40);
    return withProject(state, projectId, {
      kind: 'finding-updated',
      action: 'Updated finding',
      ...(text(finding?.element) ? { subject: text(finding?.element) } : {}),
      ...([status, direction].filter(Boolean).length
        ? { detail: [status, direction].filter(Boolean).join(' · ') }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(finding?.id) ? { findingId: id(finding?.id) } : {}),
      ...(id(finding?.fileId) ? { fileId: id(finding?.fileId) } : {}),
    });
  }
  if (command.type === 'patch-draft') {
    const projectId = id(command.projectId);
    const hasDraft = Object.prototype.hasOwnProperty.call(command, 'draft');
    const hasMotion = Object.prototype.hasOwnProperty.call(
      command,
      'motionDraft'
    );
    const detail =
      hasDraft && hasMotion
        ? 'Case and motion drafts changed'
        : hasMotion
          ? 'Motion draft changed'
          : 'Case draft changed';
    return withProject(state, projectId, {
      kind: 'draft-updated',
      action: 'Updated matter drafting',
      ...(projectName(state, projectId)
        ? { subject: projectName(state, projectId) }
        : {}),
      detail,
      ...(projectId ? { projectId } : {}),
    });
  }
  if (command.type === 'plea-offer-decision') {
    const offer = objectField(result, 'offer');
    const projectId = id(command.projectId);
    const instruction = text(offer?.clientInstruction, 40);
    return withProject(state, projectId, {
      kind: 'plea-offer-updated',
      action: 'Recorded plea instruction',
      ...(text(offer?.title) || text(offer?.summary)
        ? { subject: text(offer?.title) ?? text(offer?.summary) }
        : {}),
      ...(instruction ? { detail: 'Instruction: ' + instruction } : {}),
      ...(projectId ? { projectId } : {}),
      ...(id(offer?.id) ? { offerId: id(offer?.id) } : {}),
    });
  }
  if (command.type === 'chat-message') {
    const threadId = id(result.threadId) ?? id(command.threadId);
    const thread = threadRow(state, threadId);
    const projectId = id(thread?.projectId) ?? id(command.projectId);
    return withProject(state, projectId, {
      kind: 'chat-message-completed',
      action: 'Completed chat message',
      ...(text(thread?.title) ? { subject: text(thread?.title) } : {}),
      detail: '2 messages added',
      ...(projectId ? { projectId } : {}),
      ...(threadId ? { threadId } : {}),
      ...runFields,
    });
  }
  if (command.type === 'evidence-process') {
    const projectId = id(command.projectId);
    const fileId = id(command.fileId);
    const resultFile = objectField(result, 'file');
    const processing = objectField(result, 'processing');
    const file = fileRow(state, projectId, fileId);
    const observations = Array.isArray(result.observations)
      ? result.observations.length
      : 0;
    return withProject(state, projectId, {
      kind: 'evidence-process-completed',
      action: 'Processed evidence',
      ...(text(resultFile?.name) || text(file?.name)
        ? { subject: text(resultFile?.name) ?? text(file?.name) }
        : {}),
      ...(text(processing?.mode, 40)
        ? {
            detail:
              'Mode: ' +
              text(processing?.mode, 40) +
              (observations
                ? ' · ' + countText(observations, 'observation')
                : ''),
          }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(fileId ? { fileId } : {}),
      ...runFields,
    });
  }
  if (command.type === 'binder-action') {
    const action = record(command.action) ? command.action : {};
    const type = text(action.type, 80) ?? '';
    const projectId = id(command.projectId);
    const exhibitId = id(result.exhibitId) ?? id(action.exhibitId);
    const exhibit = exhibitRow(state, projectId, exhibitId);
    const status = text(action.status, 40);
    return withProject(state, projectId, {
      kind: 'binder-action-completed',
      action: binderActionLabel(type),
      ...(text(exhibit?.label)
        ? { subject: text(exhibit?.label) }
        : projectName(state, projectId)
          ? { subject: projectName(state, projectId) }
          : {}),
      ...(status ? { detail: 'Status: ' + status } : {}),
      ...(projectId ? { projectId } : {}),
      ...(exhibitId ? { exhibitId } : {}),
      ...(id(action.fileId) ? { fileId: id(action.fileId) } : {}),
      ...runFields,
    });
  }
  if (command.type === 'workflow-run') {
    const workflow = workflowRow(state, command.workflowId);
    const threadId = id(result.threadId);
    const thread = threadRow(state, threadId);
    const input = record(command.input) ? command.input : {};
    const projectId = id(thread?.projectId) ?? id(input.projectId);
    return withProject(state, projectId, {
      kind: 'workflow-run-completed',
      action: 'Completed workflow run',
      ...(text(workflow?.name) || text(thread?.title)
        ? { subject: text(workflow?.name) ?? text(thread?.title) }
        : {}),
      ...(projectId ? { projectId } : {}),
      ...(threadId ? { threadId } : {}),
      ...runFields,
    });
  }
  if (command.type === 'research-run') {
    const input = record(command.input) ? command.input : {};
    const projectId = id(input.projectId);
    const sources = Array.isArray(result.sources) ? result.sources.length : 0;
    return withProject(state, projectId, {
      kind: 'research-run-completed',
      action: 'Completed research run',
      ...(text(input.provider, 80)
        ? { subject: text(input.provider, 80) }
        : {}),
      ...(sources ? { detail: countText(sources, 'source') } : {}),
      ...(projectId ? { projectId } : {}),
      ...runFields,
    });
  }
  return undefined;
}
