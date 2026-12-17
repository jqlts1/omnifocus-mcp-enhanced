/**
 * Bounds for tool error text. The client reads stdio messages into a fixed
 * buffer (10 MiB by default) and drops the connection when one is larger, so
 * an error that is too long reaches the caller as a disconnect instead of an
 * explanation. Every error a tool returns passes through these helpers.
 */

import { sanitizeString } from './utils/sanitize.js';

/** Validation issues listed in a validation error; the rest are counted. */
export const MAX_TOOL_ERROR_ISSUES = 20;
/** Upper bound on any tool error text. */
export const MAX_TOOL_ERROR_CHARS = 8_000;

interface IssueLike {
  message: string;
  path?: ReadonlyArray<PropertyKey>;
}

/**
 * One line of at most `max` characters. Control characters, including a lone
 * carriage return or a terminal escape, are shown escaped (\n, \r, \u001b) so
 * an issue never spans lines or rewrites the terminal. Sanitized after the cut,
 * which can split a surrogate pair such as an emoji.
 */
function oneLine(text: string, max: number): string {
  const flat = String(text).replace(/[\u0000-\u001f\u007f]/g, (char) =>
    char === '\n' ? '\\n' : char === '\r' ? '\\r' : char === '\t' ? '\\t' : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  return sanitizeString(flat.length > max ? `${flat.slice(0, max)}...` : flat);
}

/** The SDK's dot-path notation (a.b[0].c), with each key kept on one line. */
function dotPath(path: ReadonlyArray<PropertyKey>): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') {
      out += `[${segment}]`;
    } else {
      const key = oneLine(String(segment), 60);
      out += out ? `.${key}` : key;
    }
  }
  return out;
}

/**
 * A bounded validation message built from zod's structured issues: one line
 * per issue (message and path), the first MAX_TOOL_ERROR_ISSUES issues, and an
 * accurate count of the rest. Counting issues rather than lines keeps a
 * message that quotes a multi-line key from consuming the budget.
 */
export function formatValidationIssues(issues: readonly IssueLike[]): string {
  const kept = issues.slice(0, MAX_TOOL_ERROR_ISSUES).map((issue) => {
    const message = oneLine(issue.message, 200);
    return issue.path?.length ? `${message} at ${oneLine(dotPath(issue.path), 150)}` : message;
  });
  let text = kept.join('\n');
  if (issues.length > kept.length) {
    text += `\n... and ${issues.length - kept.length} more validation issues`;
  }
  return text;
}

/**
 * Upper bound on one item's error in a batch reply. A partly successful batch
 * is not an error result, so the overall cap does not apply to it.
 */
export const MAX_BATCH_ITEM_ERROR_CHARS = 2_000;

/** Characters kept from the end of a capped error. */
const TAIL_CHARS = 1_500;

/**
 * Cap any error text at `max` characters, keeping both ends. Handlers put
 * the explanation first and append what the caller needs to recover (a
 * residual project or task ID, recovery steps) last, so a long middle such as
 * a mismatch list is what gets cut. Runtime errors such as an osascript
 * failure keep their lines intact up to the cap and are not given a
 * validation label.
 */
export function boundErrorText(text: string, max: number = MAX_TOOL_ERROR_CHARS): string {
  const value = sanitizeString(String(text));
  if (value.length <= max) return value;
  // The marker fits inside the budget, so a capped error is never longer
  // than `max` (a marker is at most ~40 characters).
  const markerRoom = 64;
  // Either cut can split a surrogate pair; sanitizing drops the leftover half.
  const tail = sanitizeString(value.slice(value.length - TAIL_CHARS));
  const head = sanitizeString(value.slice(0, max - TAIL_CHARS - markerRoom));
  const marker = `\n... (${value.length - head.length - tail.length} characters omitted) ...\n`;
  return `${head}${marker}${tail}`;
}

/** Apply boundErrorText to every text item of an isError tool result. */
export function boundErrorResult<T>(result: T): T {
  const value = result as { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> };
  if (!value || value.isError !== true || !Array.isArray(value.content)) return result;
  return {
    ...value,
    content: value.content.map((item) =>
      item && item.type === 'text' && typeof item.text === 'string' ? { ...item, text: boundErrorText(item.text) } : item,
    ),
  } as T;
}
