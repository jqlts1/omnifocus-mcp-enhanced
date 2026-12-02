import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  embeddedAttachmentScriptArgs,
  resolveLinkedAttachmentPath,
} from './readTaskAttachment.js';
import type { TaskAttachmentInfo } from './taskAttachments.js';

function embeddedAttachment(id: string, name: string): TaskAttachmentInfo {
  return {
    id,
    name,
    kind: 'file',
    mimeType: null,
    sizeBytes: null,
    source: 'embedded',
    isImage: false,
  };
}

/** Run readTaskAttachment.js against one task carrying the given wrappers. */
function runEmbeddedReader(
  args: Record<string, unknown>,
  filenames: string[],
): { success: boolean; attachment?: { id: string; name: string }; content?: { base64: string } } {
  const script = readFileSync(
    new URL('../../utils/omnifocusScripts/readTaskAttachment.js', import.meta.url),
    'utf8',
  );
  const wrappers = filenames.map((preferredFilename) => ({
    preferredFilename,
    regularFileContents: { toBase64: () => `bytes-of-${preferredFilename}` },
  }));
  const raw = vm.runInNewContext(script, {
    injectedArgs: args,
    flattenedTasks: [
      { id: { primaryKey: 'task-1' }, name: 'Receipts', attachments: wrappers },
    ],
    JSON,
    String,
  });
  return JSON.parse(String(raw));
}

// Regression: the primitive selected the attachment (case-insensitive name,
// id wins), then re-ran the raw selectors in OmniJS (case-sensitive name, id or
// name wins), so the bytes could come from a different attachment than the
// metadata. The reader now receives only the resolved canonical ids.
test('embeddedAttachmentScriptArgs passes only the resolved task and attachment ids', () => {
  assert.deepEqual(
    embeddedAttachmentScriptArgs('task-1', embeddedAttachment('embedded-2', 'Invoice.pdf')),
    { taskId: 'task-1', attachmentId: 'embedded-2' },
  );
});

test('embedded reader treats an attachment id as the only selector', () => {
  const result = runEmbeddedReader(
    { taskId: 'task-1', attachmentId: 'embedded-2', attachmentName: 'a.pdf' },
    ['a.pdf', 'b.pdf'],
  );

  assert.equal(result.success, true);
  assert.equal(result.attachment?.id, 'embedded-2');
  assert.equal(result.content?.base64, 'bytes-of-b.pdf');
});

test('embedded reader matches an attachment name case-insensitively', () => {
  const result = runEmbeddedReader(
    { taskId: 'task-1', attachmentName: 'invoice.PDF' },
    ['notes.txt', 'Invoice.pdf'],
  );

  assert.equal(result.success, true);
  assert.equal(result.attachment?.id, 'embedded-2');
});

const identity = (path: string) => path;

test('resolveLinkedAttachmentPath allows files inside the user home directory', () => {
  assert.equal(
    resolveLinkedAttachmentPath('file:///Users/example/Documents/task.txt', '/Users/example', identity),
    '/Users/example/Documents/task.txt'
  );
});

test('resolveLinkedAttachmentPath rejects files outside the user home directory', () => {
  assert.throws(
    () => resolveLinkedAttachmentPath('file:///etc/passwd', '/Users/example', identity),
    /inside the user home directory/
  );
});

test('resolveLinkedAttachmentPath rejects non-file URLs', () => {
  assert.throws(
    () => resolveLinkedAttachmentPath('https://example.com/task.txt', '/Users/example', identity),
    /file protocol/
  );
});

test('resolveLinkedAttachmentPath checks canonical paths to prevent symlink escapes', () => {
  const canonicalize = (path: string) => path.endsWith('/linked-secret') ? '/etc/passwd' : path;

  assert.throws(
    () => resolveLinkedAttachmentPath('file:///Users/example/linked-secret', '/Users/example', canonicalize),
    /inside the user home directory/
  );
});
