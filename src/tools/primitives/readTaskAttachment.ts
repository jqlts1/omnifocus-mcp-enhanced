import { readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { executeOmniFocusScript } from '../../utils/scriptExecution.js';
import { getTaskById } from './getTaskById.js';
import { TaskAttachmentInfo, normalizeEmbeddedAttachment, selectTaskAttachment } from './taskAttachments.js';

export interface ReadTaskAttachmentParams {
  taskId?: string;
  taskName?: string;
  attachmentId?: string;
  attachmentName?: string;
}

export interface ReadTaskAttachmentResult {
  success: boolean;
  attachment?: TaskAttachmentInfo;
  content?: {
    base64?: string;
    text?: string;
  };
  error?: string;
}

interface EmbeddedAttachmentScriptResult {
  success: boolean;
  /** The wrapper the script actually read, resolved in the same evaluation. */
  attachment?: {
    id?: string;
    name?: string;
  };
  content?: {
    base64?: string;
  };
  error?: string;
}

function isLikelyTextMimeType(mimeType: string | null): boolean {
  return mimeType?.startsWith('text/') === true || mimeType === 'application/json';
}

function decodeTextContent(buffer: Buffer): string {
  return buffer.toString('utf8');
}

export function resolveLinkedAttachmentPath(
  url: string,
  homeDirectory = homedir(),
  canonicalize: (path: string) => string = realpathSync
): string {
  const parsedUrl = new URL(url);
  if (parsedUrl.protocol !== 'file:') {
    throw new Error('Linked attachment URL must use the file protocol');
  }

  const attachmentPath = canonicalize(resolve(fileURLToPath(parsedUrl)));
  const homePath = canonicalize(resolve(homeDirectory));
  const relativePath = relative(homePath, attachmentPath);

  if (relativePath === '' || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error('Linked attachments must be located inside the user home directory');
  }

  return attachmentPath;
}

export function validateReadTaskAttachmentParams(params: ReadTaskAttachmentParams): { valid: boolean; error?: string } {
  if (!params.taskId && !params.taskName) {
    return {
      valid: false,
      error: 'Either taskId or taskName must be provided'
    };
  }

  if (!params.attachmentId && !params.attachmentName) {
    return {
      valid: false,
      error: 'Either attachmentId or attachmentName must be provided'
    };
  }

  return { valid: true };
}

async function readLinkedAttachment(attachment: TaskAttachmentInfo): Promise<ReadTaskAttachmentResult> {
  if (!attachment.url) {
    return {
      success: false,
      error: 'Linked attachment is missing a file URL'
    };
  }

  const buffer = await readFile(resolveLinkedAttachmentPath(attachment.url));

  return {
    success: true,
    attachment,
    content: isLikelyTextMimeType(attachment.mimeType)
      ? { text: decodeTextContent(buffer) }
      : { base64: buffer.toString('base64') }
  };
}

/**
 * Arguments for the embedded reader: the canonical task id plus the caller's
 * own selector. An embedded attachment id is only its array position, so
 * passing the position resolved during the metadata lookup could read a
 * different wrapper if an earlier attachment was removed in between. The
 * reader instead resolves the selector and reads the bytes in one OmniJS
 * evaluation, with the same rules as selectTaskAttachment (an id wins; names
 * are trimmed and case-insensitive).
 */
export function embeddedAttachmentScriptArgs(
  taskId: string,
  selector: { attachmentId?: string; attachmentName?: string }
): { taskId: string; attachmentId?: string; attachmentName?: string } {
  return selector.attachmentId
    ? { taskId, attachmentId: selector.attachmentId }
    : { taskId, attachmentName: selector.attachmentName };
}

/**
 * Build the returned metadata from the wrapper the script actually read, so the
 * bytes and the name/MIME type always describe the same attachment. Size from
 * the earlier lookup is kept only when it still describes that wrapper.
 */
export function embeddedAttachmentFromScript(
  scriptResult: EmbeddedAttachmentScriptResult,
  lookedUp: TaskAttachmentInfo
): TaskAttachmentInfo | null {
  const read = scriptResult.attachment;
  if (!read || !read.id || !read.name) return null;
  const attachment = normalizeEmbeddedAttachment({ id: read.id, name: read.name }, 0);
  if (attachment.id === lookedUp.id && attachment.name === lookedUp.name) {
    attachment.sizeBytes = lookedUp.sizeBytes;
  }
  return attachment;
}

export async function readEmbeddedAttachment(
  taskId: string,
  lookedUp: TaskAttachmentInfo,
  selector: { attachmentId?: string; attachmentName?: string },
  runScript: (scriptPath: string, args?: any) => Promise<any> = executeOmniFocusScript
): Promise<ReadTaskAttachmentResult> {
  const scriptResult = await runScript(
    '@readTaskAttachment.js',
    embeddedAttachmentScriptArgs(taskId, selector)
  ) as EmbeddedAttachmentScriptResult;

  if (!scriptResult.success || !scriptResult.content?.base64) {
    return {
      success: false,
      error: scriptResult.error || 'Embedded attachment content could not be read'
    };
  }

  const attachment = embeddedAttachmentFromScript(scriptResult, lookedUp);
  if (!attachment) {
    return {
      success: false,
      error: 'Embedded attachment could not be identified; the selection may have changed. Retry the read.'
    };
  }

  return {
    success: true,
    attachment,
    content: {
      base64: scriptResult.content.base64
    }
  };
}

export async function readTaskAttachment(
  params: ReadTaskAttachmentParams
): Promise<ReadTaskAttachmentResult> {
  const validation = validateReadTaskAttachmentParams(params);
  if (!validation.valid) {
    return {
      success: false,
      error: validation.error
    };
  }

  const taskResult = await getTaskById({
    taskId: params.taskId,
    taskName: params.taskName
  });

  if (!taskResult.success || !taskResult.task) {
    return {
      success: false,
      error: taskResult.error || 'Task not found'
    };
  }

  const attachment = selectTaskAttachment(taskResult.task.attachments, {
    attachmentId: params.attachmentId,
    attachmentName: params.attachmentName
  });

  if (!attachment) {
    return {
      success: false,
      error: 'Attachment not found on task'
    };
  }

  if (attachment.source === 'linked') {
    return readLinkedAttachment(attachment);
  }

  return readEmbeddedAttachment(taskResult.task.id, attachment, {
    attachmentId: params.attachmentId,
    attachmentName: params.attachmentName
  });
}
