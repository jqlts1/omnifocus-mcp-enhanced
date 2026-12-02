import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  embeddedAttachmentScriptArgs,
  readEmbeddedAttachment,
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

// The reader receives the canonical task id and the caller's own selector, so
// it resolves and reads the wrapper in a single OmniJS evaluation. An id wins
// over a name, as in selectTaskAttachment.
test('embeddedAttachmentScriptArgs passes the canonical task id and the caller selector', () => {
  assert.deepEqual(
    embeddedAttachmentScriptArgs('task-1', { attachmentId: 'embedded-2', attachmentName: 'a.pdf' }),
    { taskId: 'task-1', attachmentId: 'embedded-2' },
  );
  assert.deepEqual(
    embeddedAttachmentScriptArgs('task-1', { attachmentName: 'Invoice.pdf' }),
    { taskId: 'task-1', attachmentName: 'Invoice.pdf' },
  );
});

// Regression: an embedded id is an array position. The primitive resolved
// "invoice.pdf" to embedded-2 during the metadata lookup, then asked the reader
// for embedded-2. If an earlier attachment was removed in between, the reader
// returned the next file's bytes under Invoice.pdf's name and MIME type.
test('readEmbeddedAttachment returns bytes and metadata from the same wrapper after a shift', async () => {
  const lookedUp = embeddedAttachment('embedded-2', 'Invoice.pdf');
  // a.pdf was removed after the lookup, so Invoice.pdf is now the first wrapper.
  const runScript = async (_path: string, args: Record<string, unknown>) =>
    runEmbeddedReader(args, ['Invoice.pdf', 'c.png']);

  const result = await readEmbeddedAttachment('task-1', lookedUp, { attachmentName: 'invoice.pdf' }, runScript);

  assert.equal(result.success, true);
  assert.equal(result.content?.base64, 'bytes-of-Invoice.pdf');
  assert.equal(result.attachment?.name, 'Invoice.pdf');
  assert.equal(result.attachment?.id, 'embedded-1');
  assert.equal(result.attachment?.mimeType, 'application/pdf');
});

test('readEmbeddedAttachment describes the wrapper it read when an id now points elsewhere', async () => {
  const lookedUp = embeddedAttachment('embedded-2', 'Invoice.pdf');
  const runScript = async (_path: string, args: Record<string, unknown>) =>
    runEmbeddedReader(args, ['Invoice.pdf', 'c.png']);

  const result = await readEmbeddedAttachment('task-1', lookedUp, { attachmentId: 'embedded-2' }, runScript);

  assert.equal(result.success, true);
  assert.equal(result.content?.base64, 'bytes-of-c.png');
  assert.equal(result.attachment?.name, 'c.png');
  assert.equal(result.attachment?.mimeType, 'image/png');
});

test('readEmbeddedAttachment fails when the reader does not identify the wrapper', async () => {
  const lookedUp = embeddedAttachment('embedded-1', 'Invoice.pdf');
  const runScript = async () => ({ success: true, content: { base64: 'xyz' } });

  const result = await readEmbeddedAttachment('task-1', lookedUp, { attachmentName: 'Invoice.pdf' }, runScript);

  assert.equal(result.success, false);
  assert.match(result.error || '', /could not be identified/);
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

// Regression: a whitespace-only filename was listed as "attachment-N" but the
// reader matched and returned the raw whitespace, so a lookup by the listed
// name failed and the reply normalized to the wrong position.
test('embedded reader reads a whitespace-only filename under its listed fallback name', () => {
  const byName = runEmbeddedReader({ taskId: 'task-1', attachmentName: 'attachment-2' }, ['a.pdf', '   ']);
  assert.equal(byName.success, true);
  assert.equal(byName.attachment?.id, 'embedded-2');
  assert.equal(byName.attachment?.name, 'attachment-2');

  const byId = runEmbeddedReader({ taskId: 'task-1', attachmentId: 'embedded-2' }, ['a.pdf', '   ']);
  assert.equal(byId.attachment?.name, 'attachment-2');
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
