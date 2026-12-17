import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';

import { schema } from './createProjectFromOutline.js';

const strict = z.strictObject(schema.shape);

/** A chain of `depth` nested tasks: level 1 holds level 2, and so on. */
function chain(depth: number): object {
  let node: object = { name: 'leaf' };
  for (let level = 1; level < depth; level += 1) node = { name: `task ${level}`, children: [node] };
  return node;
}

// The task node schema was recursive, so zod parsed every nested children array
// before the eight-level check ran and a deep enough chain overflowed the stack.
// It is now built level by level and stops at the eighth level.
test('create_project_from_outline rejects a deep outline without walking it', () => {
  const deep = strict.safeParse({ project: { name: 'p', tasks: [chain(5_000)] } });
  assert.equal(deep.success, false);
  assert.ok(deep.error!.issues.some((issue) => /at most eight task levels/.test(issue.message)));
  assert.ok(deep.error!.issues.length <= 2, `${deep.error!.issues.length} issues`);

  assert.equal(strict.safeParse({ project: { name: 'p', tasks: [chain(8)] } }).success, true);
  const nine = strict.safeParse({ project: { name: 'p', tasks: [chain(9)] } });
  assert.equal(nine.success, false);
  assert.ok(nine.error!.issues.some((issue) => /at most eight task levels/.test(issue.message)));
});

// Repeated field schemas are published once as shared definitions; without
// them the per-level schema grew from about 3 KB to about 14 KB.
test('create_project_from_outline publishes a compact depth-limited schema', () => {
  const json = JSON.stringify(z.toJSONSchema(strict, { io: 'input', target: 'draft-7' }));
  assert.ok(json.length < 10_000, `published schema is ${json.length} bytes`);
});

// The planner called itself one level deeper even for a task with no
// children, so an outline with exactly eight levels, which the schema accepts,
// was rejected as exceeding eight levels before anything was written.
test('buildProjectOutlinePlan accepts eight task levels and rejects a ninth', async () => {
  const { buildProjectOutlinePlan } = await import('../primitives/createProjectFromOutline.js');
  const eight = buildProjectOutlinePlan({ name: 'p', tasks: [chain(8)] } as never);
  assert.equal(eight.tasks.length, 8);
  assert.throws(() => buildProjectOutlinePlan({ name: 'p', tasks: [chain(9)] } as never), /exceeds eight task levels/);
});

// Each plan node and the project spread their whole input, so the nested
// children stayed in the plan next to the flattened list.
test('the execution plan holds each task once', async () => {
  const { buildProjectOutlinePlan } = await import('../primitives/createProjectFromOutline.js');
  const plan = buildProjectOutlinePlan({ name: 'Launch', tasks: [chain(8)] } as never);
  assert.equal(plan.tasks.length, 8);
  assert.ok(!('tasks' in plan.project));
  assert.ok(plan.tasks.every((node) => !('children' in node)));
  assert.equal(JSON.stringify(plan).split('"name":"leaf"').length - 1, 1);
});
