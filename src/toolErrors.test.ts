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
  assert.ok(bounded.length <= MAX_TOOL_ERROR_CHARS, `${bounded.length}`);
  assert.match(bounded, /characters omitted/);
  assert.doesNotMatch(bounded, /validation/);
});

test('boundErrorResult bounds only isError text results', () => {
  const big = 'y'.repeat(MAX_TOOL_ERROR_CHARS * 2);
  const error = boundErrorResult({ isError: true, content: [{ type: 'text', text: big }] });
  assert.ok((error.content[0].text as string).length <= MAX_TOOL_ERROR_CHARS);
  const ok = { content: [{ type: 'text', text: big }] };
  assert.equal(boundErrorResult(ok), ok);
});

// A failed outline with an unconfirmed rollback lists one mismatch per task,
// then the residual project ID and recovery steps. Cutting only the end lost
// the ID the caller needs to find and remove the leftover project.
test('boundErrorText keeps the recovery details at the end of a long error', () => {
  const mismatches = Array.from({ length: 200 }, (_, index) => `task ${index}: expected flagged, found unflagged`).join('; ');
  const text = `Failed to create project outline [ROLLBACK_UNCONFIRMED]: Verification failed: ${mismatches}\nResidual project ID: pAbC123\nRecovery: Delete project pAbC123 in OmniFocus before retrying.`;
  assert.ok(text.length > MAX_TOOL_ERROR_CHARS);
  const bounded = boundErrorText(text);
  assert.ok(bounded.length <= MAX_TOOL_ERROR_CHARS);
  assert.match(bounded, /^Failed to create project outline \[ROLLBACK_UNCONFIRMED\]/);
  assert.match(bounded, /Residual project ID: pAbC123/);
  assert.match(bounded, /Recovery: Delete project pAbC123/);
});

// The kept head and tail used to fill the whole budget before the marker was
// added, so an error just over the cap came back longer than the cap.
test('boundErrorText never returns more than MAX_TOOL_ERROR_CHARS', () => {
  for (const length of [MAX_TOOL_ERROR_CHARS + 1, MAX_TOOL_ERROR_CHARS + 50, MAX_TOOL_ERROR_CHARS * 10, 10_000_000]) {
    const bounded = boundErrorText('z'.repeat(length));
    assert.ok(bounded.length <= MAX_TOOL_ERROR_CHARS, `${length} -> ${bounded.length}`);
  }
});

// Only LF and CRLF were escaped, so a lone carriage return (or a terminal
// escape) in an unknown argument name could split or rewrite an issue line.
test('formatValidationIssues escapes every control character', () => {
  const text = formatValidationIssues([{ message: 'Unrecognized key: "first\rsecond\u001b[2K\u007f"', path: ['items', 0] }]);
  assert.equal(text, 'Unrecognized key: "first\\rsecond\\u001b[2K\\u007f" at items[0]');
  assert.doesNotMatch(text, /[\u0000-\u001f\u007f]/);
});

// A cut at a fixed offset could land inside an emoji and leave half of its
// surrogate pair, which the API's JSON parser rejects (see utils/sanitize.ts).
test('shortened error text never ends in half a surrogate pair', () => {
  const isolated = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  const emoji = '\u{1F600}';
  // One pad is odd and one even, so each cut falls inside a pair for one of them.
  for (const pad of ['', 'x']) {
    const issue = { message: pad + emoji.repeat(300), path: [pad + emoji.repeat(90)] };
    assert.doesNotMatch(formatValidationIssues([issue]), isolated);
    for (const text of [pad + emoji.repeat(9_000), emoji.repeat(9_000) + pad]) {
      const bounded = boundErrorText(text);
      assert.doesNotMatch(bounded, isolated);
      assert.ok(bounded.length <= MAX_TOOL_ERROR_CHARS);
      const omitted = Number(/\((\d+) characters omitted\)/.exec(bounded)![1]);
      const marker = /\n\.\.\. \(\d+ characters omitted\) \.\.\.\n/.exec(bounded)![0];
      assert.equal(bounded.length - marker.length + omitted, text.length);
    }
  }
});
