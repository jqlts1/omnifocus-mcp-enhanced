import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeFilterTasksCursor,
  encodeFilterTasksCursor,
  filterTasksQueryFingerprint,
  cursorValueHash,
} from './filterTasksCursor.js';

const query = {
  flagged: true,
  taskStatus: ['Next', 'Available'],
  sortBy: 'dueDate',
  sortOrder: 'asc' as const,
  limit: 20,
  outputMode: 'compact' as const,
};

test('filter cursor round trips continuation metadata', () => {
  const cursor = encodeFilterTasksCursor(query, {
    sortBy: 'dueDate',
    sortOrder: 'asc',
    lastValue: '2026-07-27T10:00:00.000Z',
    lastId: 'task-1',
  });
  assert.deepEqual(decodeFilterTasksCursor(cursor, query), {
    sortBy: 'dueDate',
    sortOrder: 'asc',
    lastValue: '2026-07-27T10:00:00.000Z',
    lastId: 'task-1',
  });
});

test('filter cursor fingerprint normalizes defaults and set-like arrays', () => {
  assert.equal(
    filterTasksQueryFingerprint(query),
    filterTasksQueryFingerprint({
      flagged: true,
      taskStatus: ['Available', 'Next'],
      sortBy: 'dueDate',
      sortOrder: 'asc',
      perspective: 'all',
      exactTagMatch: false,
      limit: 5,
      outputMode: 'detailed',
      showSubtasks: false,
    }),
  );
});

// Regression: showSubtasks changes which matches are paginated as top-level
// items, yet a cursor from an expanded page was accepted with expansion off,
// which could skip a child that sorts before its parent.
test('filter cursor rejects continuations that change subtask expansion', () => {
  const expanded = { ...query, showSubtasks: true, maxSubtaskDepth: 2 };
  const cursor = encodeFilterTasksCursor(expanded, {
    sortBy: 'dueDate', sortOrder: 'asc', lastValue: null, lastId: 'task-1',
  });
  assert.doesNotThrow(() => decodeFilterTasksCursor(cursor, { ...expanded, limit: 5 }));
  assert.throws(() => decodeFilterTasksCursor(cursor, { ...expanded, showSubtasks: false }), /query or sorting changed/);
  assert.throws(() => decodeFilterTasksCursor(cursor, { ...expanded, maxSubtaskDepth: 0 }), /query or sorting changed/);
  // Depth is irrelevant while expansion is off.
  const flat = encodeFilterTasksCursor(query, {
    sortBy: 'dueDate', sortOrder: 'asc', lastValue: null, lastId: 'task-1',
  });
  assert.doesNotThrow(() => decodeFilterTasksCursor(flat, { ...query, maxSubtaskDepth: 3 }));
});

test('filter cursor rejects changed membership and sorting', () => {
  const cursor = encodeFilterTasksCursor(query, {
    sortBy: 'dueDate', sortOrder: 'asc', lastValue: null, lastId: 'task-1',
  });
  assert.throws(() => decodeFilterTasksCursor(cursor, { ...query, flagged: false }), /query or sorting changed/);
  assert.throws(() => decodeFilterTasksCursor(cursor, { ...query, sortOrder: 'desc' }), /query or sorting changed/);
  const payload = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  payload.sortBy = 'name';
  const tampered = Buffer.from(JSON.stringify(payload)).toString('base64url');
  assert.throws(() => decodeFilterTasksCursor(tampered, query), /query or sorting changed/);
});

test('filter cursor rejects malformed, incomplete, unknown, and oversized values', () => {
  assert.throws(() => decodeFilterTasksCursor('not-json', query), /malformed/);
  assert.throws(() => decodeFilterTasksCursor('%%%%', query), /malformed/);
  assert.throws(
    () => decodeFilterTasksCursor(Buffer.from(JSON.stringify({ version: 1 })).toString('base64url'), query),
    /incomplete/,
  );
  assert.throws(
    () => decodeFilterTasksCursor(Buffer.from(JSON.stringify({ version: 99 })).toString('base64url'), query),
    /unsupported version/,
  );
  assert.throws(() => decodeFilterTasksCursor('a'.repeat(2049), query), /too large/);
  const wrongType = encodeFilterTasksCursor(query, {
    sortBy: 'dueDate', sortOrder: 'asc', lastValue: 1, lastId: 'task-1',
  });
  assert.throws(() => decodeFilterTasksCursor(wrongType, query), /wrong type/);
});

// Regression: a page ending on a task with a long name produced a cursor the
// decoder then rejected as too large.
test('filter cursor stays within the accepted size for very long sort values', () => {
  const nameQuery = { ...query, sortBy: 'name' as const };
  const longValue = 'x'.repeat(5000) + 'tail';
  const cursor = encodeFilterTasksCursor(nameQuery, {
    sortBy: 'name', sortOrder: 'asc', lastValue: longValue, lastId: 'task-long',
  });
  assert.ok(cursor.length <= 2048, `cursor length ${cursor.length}`);

  const decoded = decodeFilterTasksCursor(cursor, nameQuery);
  assert.equal(decoded.lastId, 'task-long');
  assert.equal(decoded.lastValueTruncated, true);
  assert.equal(decoded.lastValueLength, longValue.length);
  assert.equal(decoded.lastValueHash, cursorValueHash(longValue));
  assert.ok(longValue.startsWith(decoded.lastValue as string));
});

test('filter cursor keeps short sort values untruncated', () => {
  const nameQuery = { ...query, sortBy: 'name' as const };
  const cursor = encodeFilterTasksCursor(nameQuery, {
    sortBy: 'name', sortOrder: 'asc', lastValue: 'short', lastId: 'task-1',
  });
  assert.equal(decodeFilterTasksCursor(cursor, nameQuery).lastValueTruncated, undefined);
});
