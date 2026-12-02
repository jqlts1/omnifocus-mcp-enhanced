import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

interface FakeTask {
  id: { primaryKey: string };
  name: string;
  completed: boolean;
  completionDate: Date | null;
  dueDate?: Date | null;
  repetitionRule: { ruleString: string; firstDateAfterDate: (d: Date) => Date | null } | null;
  markComplete: (date?: Date) => void;
  markIncomplete: () => void;
}

interface RunOptions {
  existing?: FakeTask[];
  failOn?: string; // taskId that should throw on markComplete/markIncomplete
  corruptCompletion?: string; // taskId whose completion state won't match
  corruptDate?: string; // taskId whose completion date won't match
  failRestore?: boolean;
  /**
   * Model OmniJS clone semantics for repeating tasks: markComplete completes
   * and returns a new clone, while the original keeps its id and advances its
   * due date to the next occurrence.
   */
  cloneOnComplete?: boolean;
}

function runScript(
  items: Array<{ taskId: string; action: string; completionDate?: string }>,
  options: RunOptions = {},
): { result: any; tasks: FakeTask[] } {
  const script = readFileSync(
    new URL('../../utils/omnifocusScripts/batchCompleteTasks.js', import.meta.url),
    'utf8',
  );

  const tasks: FakeTask[] = options.existing || [
    {
      id: { primaryKey: 'task-1' },
      name: 'Task one',
      completed: false,
      completionDate: null,
      repetitionRule: null,
      markComplete() {},
      markIncomplete() {},
    },
    {
      id: { primaryKey: 'task-2' },
      name: 'Task two',
      completed: true,
      completionDate: new Date('2026-07-27T10:00:00.000Z'),
      repetitionRule: null,
      markComplete() {},
      markIncomplete() {},
    },
    {
      id: { primaryKey: 'task-repeat' },
      name: 'Weekly admin',
      completed: false,
      completionDate: null,
      repetitionRule: {
        ruleString: 'FREQ=WEEKLY;BYDAY=FR',
        firstDateAfterDate: () => new Date('2026-08-01T10:00:00.000Z'),
      },
      markComplete() {},
      markIncomplete() {},
    },
  ];

  let deleteCallCount = 0;
  const deletedIds: string[] = [];

  for (const task of tasks) {
    task.markComplete = function (date?: Date) {
      if (options.failOn === task.id.primaryKey) {
        throw new Error('simulated markComplete failure');
      }
      if (options.cloneOnComplete && this.repetitionRule) {
        const clone: FakeTask = {
          id: { primaryKey: `${this.id.primaryKey}-done` },
          name: this.name,
          completed: true,
          completionDate: date || new Date(),
          dueDate: this.dueDate ?? null,
          repetitionRule: null,
          markComplete() {},
          markIncomplete() {},
        };
        tasks.push(clone);
        this.dueDate = new Date('2026-08-08T10:00:00.000Z');
        return clone;
      }
      this.completed = true;
      this.completionDate = date || new Date();

      // Simulate repeating task generating a new instance
      if (this.repetitionRule && this.id.primaryKey === 'task-repeat') {
        const newTask: FakeTask = {
          id: { primaryKey: 'task-repeat-new' },
          name: this.name,
          completed: false,
          completionDate: null,
          repetitionRule: this.repetitionRule,
          markComplete() {},
          markIncomplete() {},
        };
        tasks.push(newTask);
      }

      if (options.corruptCompletion === this.id.primaryKey) {
        this.completed = false;
      }
      if (options.corruptDate === this.id.primaryKey) {
        this.completionDate = new Date('1999-01-01T00:00:00.000Z');
      }
    };

    task.markIncomplete = function () {
      if (options.failOn === task.id.primaryKey) {
        throw new Error('simulated markIncomplete failure');
      }
      if (options.failRestore && deleteCallCount > 0) {
        throw new Error('simulated restore failure');
      }
      this.completed = false;
      this.completionDate = null;
      if (options.corruptCompletion === this.id.primaryKey) {
        this.completed = true;
      }
    };
  }

  const raw = vm.runInNewContext(script, {
    injectedArgs: { items },
    flattenedTasks: tasks,
    Task: {
      byIdentifier: (id: string) => tasks.find((t) => t.id.primaryKey === id) || null,
    },
    deleteObject: (task: FakeTask) => {
      deleteCallCount += 1;
      deletedIds.push(task.id.primaryKey);
      const index = tasks.indexOf(task);
      if (index >= 0) tasks.splice(index, 1);
    },
    JSON,
    String,
    Date,
    Number,
    Array,
    Math,
  });

  return { result: JSON.parse(raw), tasks };
}

test('batch complete script marks tasks complete and verifies', () => {
  const run = runScript([
    { taskId: 'task-1', action: 'complete' },
    { taskId: 'task-2', action: 'incomplete' },
  ]);

  assert.equal(run.result.success, true);
  assert.equal(run.result.items[0].status, 'completed');
  assert.equal(run.result.items[1].status, 'incompleted');
  assert.equal(run.tasks[0].completed, true);
  assert.equal(run.tasks[1].completed, false);
});

test('batch complete script accepts completionDate', () => {
  const run = runScript([
    { taskId: 'task-1', action: 'complete', completionDate: '2026-07-28T18:00:00+08:00' },
  ]);

  assert.equal(run.result.success, true);
  assert.ok(run.tasks[0].completionDate);
  const diff = Math.abs(
    run.tasks[0].completionDate!.getTime() - new Date('2026-07-28T18:00:00+08:00').getTime(),
  );
  assert.ok(diff < 1000);
});

test('batch complete script reports unchanged for idempotent items', () => {
  const run = runScript([
    { taskId: 'task-1', action: 'incomplete' },
    { taskId: 'task-2', action: 'complete' },
  ]);

  assert.equal(run.result.success, true);
  assert.equal(run.result.items[0].status, 'unchanged');
  assert.equal(run.result.items[1].status, 'unchanged');
});

test('batch complete script reports generated task for repeating', () => {
  const run = runScript([{ taskId: 'task-repeat', action: 'complete' }]);

  assert.equal(run.result.success, true);
  assert.equal(run.result.items[0].generatedTaskId, 'task-repeat-new');
  assert.equal(run.result.items[0].nextOccurrence, '2026-08-01T10:00:00.000Z');
  assert.equal(run.tasks.length, 4); // original 3 + new instance
});

test('batch complete script restores on mid-batch failure', () => {
  const run = runScript(
    [
      { taskId: 'task-1', action: 'complete' },
      { taskId: 'task-2', action: 'incomplete' },
    ],
    { failOn: 'task-2' },
  );

  assert.equal(run.result.code, 'COMPLETION_FAILED_RESTORED');
  assert.equal(run.result.restored, true);
  assert.equal(run.tasks[0].completed, false); // restored
  assert.equal(run.tasks[1].completed, true); // never changed
});

test('batch complete script restores on verification mismatch', () => {
  const run = runScript(
    [
      { taskId: 'task-1', action: 'complete', completionDate: '2026-07-28T10:00:00.000Z' },
      { taskId: 'task-2', action: 'incomplete' },
    ],
    // A wrong completion date fails verification but leaves restore working;
    // corruptCompletion would also break the restore itself.
    { corruptDate: 'task-1' },
  );

  assert.equal(run.result.code, 'COMPLETION_VERIFICATION_FAILED_RESTORED');
  assert.equal(run.result.restored, true);
  assert.equal(run.tasks[0].completed, false); // restored
});

test('batch complete script deletes generated task on restore', () => {
  const run = runScript(
    [
      { taskId: 'task-repeat', action: 'complete' },
      { taskId: 'task-2', action: 'incomplete' },
    ],
    { failOn: 'task-2' },
  );

  assert.equal(run.result.code, 'COMPLETION_FAILED_RESTORED');
  assert.equal(run.result.restored, true);
  assert.equal(run.tasks.length, 3); // new instance was deleted
  assert.ok(!run.tasks.find((t) => t.id.primaryKey === 'task-repeat-new'));
  assert.equal(run.tasks.find((t) => t.id.primaryKey === 'task-repeat')?.completed, false);
});

// Regression: with clone semantics the original was recorded as the generated
// occurrence, so rollback deleted the task that owned the requested id.
test('batch complete script keeps the requested repeating task when rolling back a clone', () => {
  const due = new Date('2026-08-01T10:00:00.000Z');
  const run = runScript(
    [
      { taskId: 'task-repeat', action: 'complete' },
      { taskId: 'task-2', action: 'incomplete' },
    ],
    {
      failOn: 'task-2',
      cloneOnComplete: true,
      existing: [
        {
          id: { primaryKey: 'task-repeat' },
          name: 'Weekly admin',
          completed: false,
          completionDate: null,
          dueDate: due,
          repetitionRule: {
            ruleString: 'FREQ=WEEKLY;BYDAY=FR',
            firstDateAfterDate: () => new Date('2026-08-08T10:00:00.000Z'),
          },
          markComplete() {},
          markIncomplete() {},
        },
        {
          id: { primaryKey: 'task-2' },
          name: 'Task two',
          completed: true,
          completionDate: new Date('2026-07-27T10:00:00.000Z'),
          repetitionRule: null,
          markComplete() {},
          markIncomplete() {},
        },
      ],
    },
  );

  assert.equal(run.result.code, 'COMPLETION_FAILED_RESTORED', run.result.error);
  assert.equal(run.result.restored, true);
  const original = run.tasks.find((t) => t.id.primaryKey === 'task-repeat');
  assert.ok(original, 'the requested task must survive rollback');
  assert.equal(original.completed, false);
  assert.equal(original.dueDate?.toISOString(), due.toISOString());
  assert.ok(!run.tasks.find((t) => t.id.primaryKey === 'task-repeat-done'), 'clone deleted');
});

test('batch complete script reports the requested task as the next occurrence with clone semantics', () => {
  const run = runScript([{ taskId: 'task-repeat', action: 'complete' }], { cloneOnComplete: true });

  assert.equal(run.result.success, true, run.result.error);
  assert.equal(run.result.items[0].taskId, 'task-repeat');
  assert.equal(run.result.items[0].generatedTaskId, null);
  // The date OmniFocus advanced the requested task to, not a rule computation.
  assert.equal(run.result.items[0].nextOccurrence, '2026-08-08T10:00:00.000Z');
  assert.ok(run.tasks.find((t) => t.id.primaryKey === 'task-repeat'));
});

test('batch complete script reports an unconfirmed restore instead of claiming success', () => {
  const run = runScript(
    [
      { taskId: 'task-1', action: 'complete' },
      { taskId: 'task-2', action: 'incomplete' },
    ],
    { corruptCompletion: 'task-1', failOn: 'task-2' },
  );

  assert.equal(run.result.code, 'COMPLETION_RESTORE_UNCONFIRMED');
  assert.equal(run.result.restored, false);
  assert.match(run.result.error, /task-1: completion state not restored/);
});

test('batch complete script rejects missing task ID before writing', () => {
  const run = runScript([{ taskId: 'missing-task', action: 'complete' }]);

  assert.equal(run.result.code, 'INVALID_COMPLETION');
  assert.match(run.result.error, /not found/);
});

// Regression: reopening a completed task and rolling back accepted any
// completed state, even when the restored completion date differed.
test('batch complete script reports an unconfirmed restore when the completion date changes', () => {
  const run = runScript(
    [
      { taskId: 'task-2', action: 'incomplete' },
      { taskId: 'task-1', action: 'complete' },
    ],
    // task-1 fails, so task-2 is re-completed; corruptDate stores a different date.
    { failOn: 'task-1', corruptDate: 'task-2' },
  );

  assert.equal(run.result.code, 'COMPLETION_RESTORE_UNCONFIRMED');
  assert.equal(run.result.restored, false);
  assert.match(run.result.error, /task-2: completion date not restored/);
});
