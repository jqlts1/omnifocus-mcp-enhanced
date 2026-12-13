import assert from 'node:assert/strict';
import test from 'node:test';

import {
  boundErrorResult,
  boundErrorText,
  formatValidationIssues,
  MAX_TOOL_ERROR_CHARS,
  MAX_TOOL_ERROR_ISSUES,
} from './toolErrors.js';

test('formatValidationIssues lists the first issues with paths and counts the rest', () => {
  const issues = Array.from({ length: 1_000 }, (_, index) => ({ message: `bad ${index}`, path: ['items', index, 'name'] }));
  const text = formatValidationIssues(issues);
  const lines = text.split('\n');
  assert.equal(lines.length, MAX_TOOL_ERROR_ISSUES + 1);
  assert.equal(lines[0], 'bad 0 at items[0].name');
  assert.equal(lines.at(-1), '... and 980 more validation issues');
});

test('formatValidationIssues keeps each issue on one line', () => {
  const text = formatValidationIssues([{ message: 'Unrecognized key: "a\nb"', path: ['items', 0] }]);
  assert.equal(text, 'Unrecognized key: "a\\nb" at items[0]');
});

test('boundErrorText leaves runtime errors intact under the cap and labels nothing as validation', () => {
  const runtime = Array.from({ length: 50 }, (_, index) => `Command failed: osascript line ${index}`).join('\n');
  assert.equal(boundErrorText(runtime), runtime);
  const long = 'x'.repeat(MAX_TOOL_ERROR_CHARS * 3);
  const bounded = boundErrorText(long);
  assert.ok(bounded.length <= MAX_TOOL_ERROR_CHARS + 40);
  assert.match(bounded, /more characters\)$/);
  assert.doesNotMatch(bounded, /validation/);
});

test('boundErrorResult bounds only isError text results', () => {
  const big = 'y'.repeat(MAX_TOOL_ERROR_CHARS * 2);
  const error = boundErrorResult({ isError: true, content: [{ type: 'text', text: big }] });
  assert.ok((error.content[0].text as string).length <= MAX_TOOL_ERROR_CHARS + 40);
  const ok = { content: [{ type: 'text', text: big }] };
  assert.equal(boundErrorResult(ok), ok);
});
