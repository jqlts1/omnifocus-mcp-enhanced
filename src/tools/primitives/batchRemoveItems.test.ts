import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

interface FakeTask {
  id: { primaryKey: string };
  name: string;
  children: FakeTask[];
}

interface FakeProject {
  id: { primaryKey: string };
  task: { id: { primaryKey: string } };
  name: string;
  flattenedTasks: FakeTask[];
}

function task(id: string, children: FakeTask[] = []): FakeTask {
  return { id: { primaryKey: id }, name: id, children };
}

function project(id: string, tasks: FakeTask[] = []): FakeProject {
  return {
    id: { primaryKey: id },
    task: { id: { primaryKey: `root-${id}` } },
    name: id,
    flattenedTasks: tasks,
  };
}

function runBatch(
  items: { id: string; itemType: 'task' | 'project' }[],
  tasks: FakeTask[],
  projects: FakeProject[],
  failId?: string,
) {
  const script = readFileSync(
    new URL(
      '../../utils/omnifocusScripts/batchRemoveItems.js',
      import.meta.url,
    ),
    'utf8',
  );
  const flattenedTasks = [...tasks];
  const flattenedProjects = [...projects];
  const undoStack: (() => void)[] = [];
  const document = {
    get canUndo() {
      return undoStack.length > 0;
    },
    undo() {
      const undo = undoStack.pop();
      if (!undo) throw new Error('Nothing to undo');
      undo();
    },
  };
  const pendingDeleted: {
    object: FakeTask | FakeProject;
    index: number;
    kind: 'task' | 'project';
  }[] = [];
  const removeTask = (item: FakeTask) => {
    const taskIndex = flattenedTasks.indexOf(item);
    if (taskIndex < 0) return;
    flattenedTasks.splice(taskIndex, 1);
    pendingDeleted.push({ object: item, index: taskIndex, kind: 'task' });
  };
  const removeTaskTree = (item: FakeTask) => {
    removeTask(item);
    item.children.forEach(removeTaskTree);
  };
  // Like OmniFocus: deleting a project or task also deletes everything inside
  // it, and deleting an object that is already gone is rejected.
  const deleteObject = (object: FakeTask | FakeProject) => {
    const id = object.id.primaryKey;
    if (id === failId) throw new Error('simulated delete failure');
    if (flattenedTasks.includes(object as FakeTask)) {
      removeTaskTree(object as FakeTask);
    } else {
      const projectIndex = flattenedProjects.findIndex(
        (item) => item === object,
      );
      if (projectIndex < 0) throw new Error(`object ${id} no longer exists`);
      flattenedProjects.splice(projectIndex, 1);
      pendingDeleted.push({ object, index: projectIndex, kind: 'project' });
      (object as FakeProject).flattenedTasks.forEach(removeTask);
    }
    undoStack.splice(0, undoStack.length, () => {
      for (let index = pendingDeleted.length - 1; index >= 0; index -= 1) {
        const deleted = pendingDeleted[index];
        if (deleted.kind === 'task') {
          flattenedTasks.splice(deleted.index, 0, deleted.object as FakeTask);
        } else {
          flattenedProjects.splice(
            deleted.index,
            0,
            deleted.object as FakeProject,
          );
        }
      }
      pendingDeleted.length = 0;
    });
  };

  const raw = vm.runInNewContext(script, {
    injectedArgs: { items },
    flattenedTasks,
    flattenedProjects,
    deleteObject,
    document,
    JSON,
    String,
    Set,
    Array,
  });
  return { result: JSON.parse(raw), flattenedTasks, flattenedProjects };
}

test('batch removal preflights every stable ID before deleting anything', () => {
  const first = task('first');
  const { result, flattenedTasks } = runBatch(
    [
      { id: 'first', itemType: 'task' },
      { id: 'missing', itemType: 'task' },
    ],
    [first],
    [],
  );

  assert.equal(result.success, false);
  assert.equal(flattenedTasks.includes(first), true);
});

test('batch removal deletes and verifies tasks and projects', () => {
  const child = task('child');
  const parent = task('parent', [child]);
  const alpha = project('alpha', [parent, child]);
  const { result, flattenedTasks, flattenedProjects } = runBatch(
    [
      { id: 'parent', itemType: 'task' },
      { id: 'alpha', itemType: 'project' },
    ],
    [parent, child],
    [alpha],
  );

  assert.equal(result.success, true);
  assert.equal(result.removedCount, 2);
  assert.equal(result.results[0].cascadeCount, 1);
  assert.equal(result.results[1].cascadeCount, 2);
  assert.equal(flattenedTasks.includes(parent), false);
  assert.equal(flattenedProjects.includes(alpha), false);
  assert.equal(
    result.results.every((item: { verified: boolean }) => item.verified),
    true,
  );
});

test('batch removal rolls back completed deletions when execution fails', () => {
  const first = task('first');
  const second = task('second');
  const { result, flattenedTasks } = runBatch(
    [
      { id: 'first', itemType: 'task' },
      { id: 'second', itemType: 'task' },
    ],
    [first, second],
    [],
    'second',
  );

  assert.equal(result.success, false);
  assert.match(result.error, /Completed deletions were restored/);
  assert.deepEqual(flattenedTasks, [first, second]);
});

// Regression: a project listed before one of its own tasks passed preflight,
// then deleting the task acted on a handle the project's cascade had already
// removed, so OmniFocus rejected it and a valid request was rolled back.
test('batch removal deletes a project once when one of its tasks is also requested', () => {
  const child = task('child');
  const parent = task('parent', [child]);
  const alpha = project('alpha', [parent, child]);
  const { result, flattenedTasks, flattenedProjects } = runBatch(
    [
      { id: 'alpha', itemType: 'project' },
      { id: 'child', itemType: 'task' },
    ],
    [parent, child],
    [alpha],
  );

  assert.equal(result.success, true, result.error);
  assert.equal(result.removedCount, 2);
  assert.deepEqual(flattenedTasks, []);
  assert.deepEqual(flattenedProjects, []);
  assert.equal(
    result.results.every((item: { verified: boolean }) => item.verified),
    true,
  );
});

test('batch removal deletes a parent task once when its subtask is also requested', () => {
  const child = task('child');
  const parent = task('parent', [child]);
  const other = task('other');
  const { result, flattenedTasks } = runBatch(
    [
      { id: 'parent', itemType: 'task' },
      { id: 'child', itemType: 'task' },
    ],
    [parent, child, other],
    [],
  );

  assert.equal(result.success, true, result.error);
  assert.deepEqual(flattenedTasks, [other]);
});

test('batch removal restores a covered task when the batch rolls back', () => {
  const child = task('child');
  const alpha = project('alpha', [child]);
  const second = task('second');
  const { result, flattenedTasks, flattenedProjects } = runBatch(
    [
      { id: 'alpha', itemType: 'project' },
      { id: 'child', itemType: 'task' },
      { id: 'second', itemType: 'task' },
    ],
    [child, second],
    [alpha],
    'second',
  );

  assert.equal(result.success, false);
  assert.match(result.error, /Completed deletions were restored/);
  assert.deepEqual(flattenedTasks, [child, second]);
  assert.deepEqual(flattenedProjects, [alpha]);
});

// Regression: the coverage preflight recomputed every other item's subtree for
// each requested task, re-reading large projects through the OmniJS bridge.
test('batch removal reads a project subtree a fixed number of times, however many tasks are requested', () => {
  const subtreeReadsFor = (looseCount: number) => {
    const inside = task('inside');
    const big = project('big', [inside]);
    let reads = 0;
    const backing = big.flattenedTasks;
    Object.defineProperty(big, 'flattenedTasks', {
      get() {
        reads += 1;
        return backing;
      },
    });
    const loose = Array.from({ length: looseCount }, (_, index) => task(`t${index}`));
    const { result } = runBatch(
      [{ id: 'big', itemType: 'project' }, ...loose.map((t) => ({ id: t.id.primaryKey, itemType: 'task' as const }))],
      [inside, ...loose],
      [big],
    );
    assert.equal(result.success, true, result.error);
    return reads;
  };

  assert.equal(subtreeReadsFor(20), subtreeReadsFor(1));
});
