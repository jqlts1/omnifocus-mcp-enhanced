import assert from 'node:assert/strict';
import test from 'node:test';
import { getCustomPerspectiveTasks } from './getCustomPerspectiveTasks.js';
import type { TaskTreeNode } from './taskTreeFormatter.js';

/** A perspective with one parent task, its subtask, and an unrelated task. */
function perspectiveResult() {
  return {
    success: true,
    count: 3,
    taskMap: {
      parent: { id: 'parent', name: 'Plan trip', projectName: 'Travel', parent: null },
      child: { id: 'child', name: 'Book flights', projectName: 'Travel', parent: 'parent' },
      other: { id: 'other', name: 'Call bank', projectName: 'Admin', parent: null },
    },
  };
}

function collectIds(tasks: TaskTreeNode[], into: string[] = []): string[] {
  tasks.forEach((task) => {
    into.push(task.id);
    collectIds((task.children as TaskTreeNode[] | undefined) || [], into);
  });
  return into;
}

// Regression: structured tasks mapped every visible node with its children, so
// a subtask appeared at the top level and again under its parent.
for (const displayMode of ['project_tree', 'task_tree'] as const) {
  test(`custom perspective ${displayMode} lists each task id exactly once`, async () => {
    const result = await getCustomPerspectiveTasks(
      { perspectiveName: 'Trip', displayMode },
      async () => perspectiveResult(),
    );

    assert.deepEqual(collectIds(result.tasks).sort(), ['child', 'other', 'parent']);
    assert.equal(result.tasks.length, 2);
    const parent = result.tasks.find((task) => task.id === 'parent');
    assert.deepEqual(
      ((parent?.children as TaskTreeNode[] | undefined) || []).map((task) => task.id),
      ['child'],
    );
  });
}

test('custom perspective flat mode lists tasks once and honours limit', async () => {
  const all = await getCustomPerspectiveTasks(
    { perspectiveName: 'Trip', displayMode: 'flat' },
    async () => perspectiveResult(),
  );
  assert.deepEqual(collectIds(all.tasks).sort(), ['child', 'other', 'parent']);

  const limited = await getCustomPerspectiveTasks(
    { perspectiveName: 'Trip', displayMode: 'flat', limit: 1 },
    async () => perspectiveResult(),
  );
  assert.equal(limited.tasks.length, 1);
  assert.deepEqual(collectIds(limited.tasks), [limited.tasks[0].id]);
  assert.equal(limited.totalCount, 3);
});
