import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';

import { inputShape } from './managePerspectives.js';
import { friendlyToNative, MAX_RULE_DEPTH, nativeToFriendly, validateRuleDocument } from '../primitives/perspectiveRuleDsl.js';

const schema = z.strictObject(inputShape);

// A plain union kept every variant's errors, about 31 issues per malformed
// rule node. The node is now one discriminated union on type, so a malformed
// node costs at most three issues and a large malformed document stays cheap.
test('manage_perspectives reports at most three issues per malformed rule node', () => {
  const malformed = [
    {},
    { type: 'bogus' },
    { match: 'any', rules: [{}] },
    { type: 'date' },
    { type: 'date', when: {} },
    { type: 'date', when: { other: 1 } },
    { type: 'date', when: { on: 1 } },
    { type: 'date', when: { between: {} } },
  ];
  for (const bad of malformed) {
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
    assert.ok(issues <= 3 * nodes, `${JSON.stringify(bad)}: ${issues} issues for ${nodes} nodes`);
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

/** A rule tree `depth` groups deep with `leaves` copies of `leaf` at the bottom. */
function nested(depth: number, leaves: number, leaf: object): object {
  let node: object = { match: 'any', rules: Array.from({ length: leaves }, () => leaf) };
  for (let level = 1; level < depth; level += 1) node = { match: 'any', rules: [node] };
  return node;
}

// A recursive schema walked as deep as the input went: every issue repeated its
// full path (a 100-level tree with 1,000 bad leaves cost about 200 MB) and
// past about 1,000 levels validation overflowed the stack. The schema now stops
// at MAX_RULE_DEPTH, the limit validateRuleDocument already enforces.
test('manage_perspectives stops validating at the rule depth limit', () => {
  const deep = schema.safeParse({
    action: 'update',
    name: 'x',
    rules: { match: 'any', rules: [nested(1_000, 5_000, { type: 'bogus' })] },
  });
  assert.equal(deep.success, false);
  assert.ok(deep.error!.issues.length <= 2, `${deep.error!.issues.length} issues`);
  assert.ok(deep.error!.issues.every((issue) => issue.path.length <= 2 * 12), 'paths stay short');

  const leaf = { type: 'search', terms: ['x'] };
  // Groups at depths 1-9 hold a leaf at depth 10: allowed, as in validateRuleDocument.
  const atLimit = schema.safeParse({ action: 'update', name: 'x', rules: { match: 'any', rules: [nested(9, 1, leaf)] } });
  assert.equal(atLimit.success, true, JSON.stringify(atLimit.error?.issues));
  // A group at depth 10 is rejected, with a message that names the nesting limit.
  const tooDeep = schema.safeParse({ action: 'update', name: 'x', rules: { match: 'any', rules: [nested(10, 1, leaf)] } });
  assert.equal(tooDeep.success, false);
  assert.ok(
    tooDeep.error!.issues.some((issue) => /rule nesting exceeds 10 levels/.test(issue.message)),
    JSON.stringify(tooDeep.error!.issues),
  );

  // An empty group at depth 10 is rejected too, as validateRuleDocument does.
  const emptyGroupAt10 = schema.safeParse({
    action: 'update',
    name: 'x',
    rules: { match: 'any', rules: [nested(9, 1, { match: 'any', rules: [] })] },
  });
  assert.equal(emptyGroupAt10.success, false);
  assert.ok(emptyGroupAt10.error!.issues.some((issue) => /rule nesting exceeds 10 levels/.test(issue.message)));

  // The handler's own validator draws the line in the same place.
  assert.deepEqual(validateRuleDocument({ match: 'any', rules: [nested(9, 1, leaf)] }), []);
  assert.ok(validateRuleDocument({ match: 'any', rules: [nested(10, 1, leaf)] }).some((error) => /nesting exceeds/.test(error)));
});

// Each depth level refers to the leaf variants through shared definitions
// instead of repeating all ten, which kept the published schema at ~15 KB
// rather than ~61 KB. Tool schemas are sent to the model with every request.
test('manage_perspectives publishes a compact depth-limited schema', () => {
  const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }));
  assert.ok(json.length < 20_000, `published schema is ${json.length} bytes`);
});

// get returns a null name for a tag, project, or folder that no longer exists,
// and the update schema rejected it, so that perspective could not be edited.
test('manage_perspectives accepts back a document with an unresolved reference', () => {
  const native = [{ actionHasAnyOfTags: ['tag-1', 'gone-1'] }];
  const rules = nativeToFriendly(native, 'all', { 'tag-1': 'Work' });
  const result = schema.safeParse({ action: 'update', name: 'x', rules });
  assert.equal(result.success, true, JSON.stringify(result.error?.issues));
  assert.deepEqual(friendlyToNative(result.data!.rules as typeof rules).rules, native);
  // A null name identifies nothing on its own, so the handler still refuses it.
  assert.ok(
    validateRuleDocument({ match: 'all', rules: [{ type: 'tagged-any', refs: [{ name: null }] }] }).some((error) =>
      /needs an "id" or a "name"/.test(error),
    ),
  );
});

// The date predicates were a plain union, so one malformed date rule kept the
// errors of all seven and reported only "Invalid input".
test('manage_perspectives checks a date rule against the predicate it names', () => {
  const parse = (when: unknown) =>
    schema.safeParse({
      action: 'update',
      name: 'x',
      rules: { match: 'any', rules: [{ type: 'date', field: 'due', when }] },
    });
  const span = { amount: 2, unit: 'week' };
  for (const when of [
    'today',
    'tomorrow',
    'yesterday',
    { on: 'next monday' },
    { inThePast: span },
    { inTheNext: span },
    { between: { after: null, before: 'today' } },
  ]) {
    const result = parse(when);
    assert.equal(result.success, true, JSON.stringify(result.error?.issues));
    assert.deepEqual((result.data!.rules!.rules[0] as { when: unknown }).when, when);
  }

  const problems = (when: unknown) =>
    parse(when).error!.issues.map((issue) => `${issue.path.slice(4).join('.')}: ${issue.message}`);
  for (const when of [undefined, null, 'someday', {}, []]) {
    assert.match(problems(when).join(), /^: must be today, tomorrow, yesterday, or an object with on/);
  }
  assert.match(problems({ inThePast: { amount: -1, unit: 'week' } }).join(), /^inThePast\.amount: /);
  assert.match(problems({ on: 'today', inTheNext: span }).join(), /^: Unrecognized key: "inTheNext"/);

  // Clients still see every predicate in the published schema.
  const json = JSON.stringify(z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }));
  for (const key of ['on', 'inThePast', 'inTheNext', 'between']) assert.match(json, new RegExp(`"required":\\["${key}"\\]`));
});

// get expanded one more level of groups than update accepts, so a saved
// perspective nested exactly that deep was returned in a form update refused.
test('manage_perspectives accepts back a saved perspective nested past the limit', () => {
  for (const depth of [MAX_RULE_DEPTH - 1, MAX_RULE_DEPTH, MAX_RULE_DEPTH + 2]) {
    let rule: Record<string, unknown> = { actionAvailability: 'available' };
    for (let level = 0; level < depth; level += 1) {
      rule = { aggregateType: 'any', aggregateRules: [rule] };
    }
    const rules = nativeToFriendly([rule], 'all');
    const result = schema.safeParse({ action: 'update', name: 'x', rules });
    assert.equal(result.success, true, `${depth} groups: ${JSON.stringify(result.error?.issues)}`);
    assert.deepEqual(validateRuleDocument(rules), []);
    assert.deepEqual(friendlyToNative(rules).rules, [rule]);
  }
});
