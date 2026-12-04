import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';

import { inputShape } from './managePerspectives.js';

const schema = z.strictObject(inputShape);

// A plain union kept every variant's errors, about 31 issues per malformed
// rule node. The node is now one discriminated union on type, so a malformed
// node costs one or two issues and a large malformed document stays cheap.
test('manage_perspectives reports at most two issues per malformed rule node', () => {
  for (const bad of [{}, { type: 'bogus' }, { match: 'any', rules: [{}] }]) {
    const nodes = 1_000;
    const result = schema.safeParse({
      action: 'update',
      name: 'x',
      rules: { match: 'any', rules: Array.from({ length: nodes }, () => bad) },
    });
    assert.equal(result.success, false);
    let issues = 0;
    const count = (issue: any) => {
      issues += 1;
      for (const branch of issue.errors ?? []) branch.forEach(count);
    };
    result.error!.issues.forEach(count);
    assert.ok(issues <= 2 * nodes, `${JSON.stringify(bad)}: ${issues} issues for ${nodes} nodes`);
  }
});

test('manage_perspectives still accepts leaf and group rule nodes', () => {
  const result = schema.safeParse({
    action: 'update',
    name: 'x',
    rules: {
      match: 'all',
      rules: [
        { type: 'tagged-any', refs: [{ id: 'tag-1', name: 'Work' }] },
        { match: 'any', rules: [{ type: 'search', terms: ['report'] }] },
      ],
    },
  });
  assert.equal(result.success, true, JSON.stringify(result.error?.issues));
});

test('manage_perspectives publishes a group type as absent in JSON Schema', () => {
  const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }));
  assert.match(json, /"type":\{"not":\{\}\}/);
  assert.match(json, /"tagged-any"/);
});
