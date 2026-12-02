import { createHash } from 'node:crypto';
import type { FilterTasksOptions } from './filterTasks.js';

const CURSOR_VERSION = 1;
const MAX_CURSOR_BYTES = 2048;

export type CursorSortValue = string | number | boolean | null;

export interface FilterTasksContinuation {
  sortBy: string;
  sortOrder: 'asc' | 'desc';
  lastValue: CursorSortValue;
  lastId: string;
  /**
   * Set when a long string sort value had to be cut to keep the cursor within
   * MAX_CURSOR_BYTES. lastValue then holds a prefix; the OmniJS script recovers
   * the exact value from the boundary task (lastId) and checks it against
   * lastValueLength and lastValueHash.
   */
  lastValueTruncated?: true;
  lastValueLength?: number;
  lastValueHash?: string;
}

interface FilterTasksCursorPayload extends FilterTasksContinuation {
  version: number;
  fingerprint: string;
}

const outputControls = new Set([
  'cursor',
  'limit',
  'outputMode',
  'showSubtasks',
  'maxSubtaskDepth',
]);

function canonicalize(value: unknown, key?: string): unknown {
  if (Array.isArray(value)) {
    const values = value.map(item => canonicalize(item));
    return key === 'taskStatus' || key === 'tagFilter'
      ? values.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : values;
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([childKey, item]) => [childKey, canonicalize(item, childKey)]),
    );
  }
  return value;
}

export function filterTasksQueryFingerprint(options: FilterTasksOptions): string {
  const query: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!outputControls.has(key) && value !== undefined) query[key] = value;
  }
  query.perspective = options.perspective || 'all';
  query.exactTagMatch = options.exactTagMatch ?? false;
  query.sortBy = options.sortBy || 'name';
  query.sortOrder = options.sortOrder || 'asc';
  // Subtask expansion decides which matches are paginated as top-level items
  // (a match rendered inside an expanded ancestor is not), so a continuation
  // must not change it. Normalized like omnifocusMcpSerializeTask reads them.
  query.showSubtasks = options.showSubtasks === true;
  if (query.showSubtasks) {
    const depth = options.maxSubtaskDepth;
    query.maxSubtaskDepth =
      depth === undefined || depth === null ? null : Math.max(0, Math.floor(Number(depth)));
  }
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(query)))
    .digest('base64url');
}

function isSortValue(value: unknown): value is CursorSortValue {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function isSortSpecificValue(sortBy: string, value: CursorSortValue): boolean {
  if (value === null) return true;
  if (sortBy === 'flagged') return typeof value === 'number' && (value === 0 || value === 1);
  return typeof value === 'string';
}

/**
 * FNV-1a over UTF-16 code units, as 8 hex digits. filterTasks.js carries an
 * identical copy (cursorValueHash); the two must stay in sync.
 */
export function cursorValueHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function encodePayload(payload: FilterTasksCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function encodeFilterTasksCursor(
  options: FilterTasksOptions,
  continuation: FilterTasksContinuation,
): string {
  const payload: FilterTasksCursorPayload = {
    version: CURSOR_VERSION,
    fingerprint: filterTasksQueryFingerprint(options),
    ...continuation,
  };
  const cursor = encodePayload(payload);
  if (cursor.length <= MAX_CURSOR_BYTES) return cursor;

  // Every cursor the server issues must be accepted by decodeFilterTasksCursor,
  // so cut a long string sort value to a prefix and let the script recover the
  // exact value from the boundary task.
  const full = continuation.lastValue;
  if (typeof full !== 'string') {
    throw new Error('filter_tasks cursor exceeds the maximum size');
  }
  let prefixLength = full.length;
  while (prefixLength > 0) {
    prefixLength = Math.floor((prefixLength * MAX_CURSOR_BYTES) / cursor.length * 0.9);
    let prefix = full.slice(0, prefixLength);
    // Do not leave half of a surrogate pair at the end.
    if (/[\uD800-\uDBFF]$/.test(prefix)) prefix = prefix.slice(0, -1);
    const truncated = encodePayload({
      ...payload,
      lastValue: prefix,
      lastValueTruncated: true,
      lastValueLength: full.length,
      lastValueHash: cursorValueHash(full),
    });
    if (truncated.length <= MAX_CURSOR_BYTES) return truncated;
  }
  throw new Error('filter_tasks cursor exceeds the maximum size');
}

export function decodeFilterTasksCursor(
  cursor: string,
  options: FilterTasksOptions,
): FilterTasksContinuation {
  if (!cursor || Buffer.byteLength(cursor, 'utf8') > MAX_CURSOR_BYTES) {
    throw new Error('Invalid filter_tasks cursor: empty or too large');
  }

  let payload: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('invalid base64url');
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.toString('base64url') !== cursor.replace(/=+$/, '')) {
      throw new Error('non-canonical base64url');
    }
    payload = JSON.parse(decoded.toString('utf8'));
  } catch {
    throw new Error('Invalid filter_tasks cursor: malformed encoding');
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid filter_tasks cursor: malformed payload');
  }
  const value = payload as Partial<FilterTasksCursorPayload>;
  if (value.version !== CURSOR_VERSION) {
    throw new Error('Invalid filter_tasks cursor: unsupported version');
  }
  if (
    typeof value.fingerprint !== 'string' ||
    typeof value.sortBy !== 'string' ||
    (value.sortOrder !== 'asc' && value.sortOrder !== 'desc') ||
    !isSortValue(value.lastValue) ||
    typeof value.lastId !== 'string' ||
    value.lastId.length === 0
  ) {
    throw new Error('Invalid filter_tasks cursor: incomplete payload');
  }
  if (value.fingerprint !== filterTasksQueryFingerprint(options)) {
    throw new Error('Invalid filter_tasks cursor: query or sorting changed');
  }
  const requestedSortBy = options.sortBy || 'name';
  const requestedSortOrder = options.sortOrder || 'asc';
  if (value.sortBy !== requestedSortBy || value.sortOrder !== requestedSortOrder) {
    throw new Error('Invalid filter_tasks cursor: query or sorting changed');
  }
  if (!isSortSpecificValue(value.sortBy, value.lastValue)) {
    throw new Error('Invalid filter_tasks cursor: sort value has the wrong type');
  }

  const continuation: FilterTasksContinuation = {
    sortBy: value.sortBy,
    sortOrder: value.sortOrder,
    lastValue: value.lastValue,
    lastId: value.lastId,
  };
  if (value.lastValueTruncated !== undefined) {
    if (
      value.lastValueTruncated !== true ||
      typeof value.lastValue !== 'string' ||
      !Number.isInteger(value.lastValueLength) ||
      (value.lastValueLength as number) <= value.lastValue.length ||
      typeof value.lastValueHash !== 'string' ||
      !/^[0-9a-f]{8}$/.test(value.lastValueHash)
    ) {
      throw new Error('Invalid filter_tasks cursor: incomplete payload');
    }
    continuation.lastValueTruncated = true;
    continuation.lastValueLength = value.lastValueLength;
    continuation.lastValueHash = value.lastValueHash;
  }
  return continuation;
}
