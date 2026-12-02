import assert from 'node:assert/strict';
import test from 'node:test';
import * as dumpDatabaseModule from './dumpDatabase.js';

const formatCompactReport = (dumpDatabaseModule as any).formatCompactReport;

test('formatCompactReport includes root inbox tasks in dedicated INBOX section', () => {
  assert.equal(typeof formatCompactReport, 'function');

  const output = formatCompactReport(
    {
      exportDate: '2026-02-12T00:00:00.000Z',
      tasks: [
        {
          id: 'task-inbox-1',
          name: 'Pay electricity bill',
          projectId: null,
          parentId: null,
          childIds: [],
          completed: false,
          taskStatus: 'Available',
          flagged: false,
          dueDate: null,
          deferDate: null,
          plannedDate: null,
          estimatedMinutes: null,
          tagNames: []
        }
      ],
      projects: {},
      folders: {},
      tags: {}
    },
    {
      hideCompleted: true,
      hideRecurringDuplicates: true
    }
  );

  assert.match(output, /INBOX:/);
  assert.match(output, /Pay electricity bill/);
});

test('formatCompactReport respects hideCompleted for inbox tasks', () => {
  assert.equal(typeof formatCompactReport, 'function');

  const database = {
    exportDate: '2026-02-12T00:00:00.000Z',
    tasks: [
      {
        id: 'task-inbox-completed',
        name: 'Archive notes',
        projectId: null,
        parentId: null,
        childIds: [],
        completed: true,
        taskStatus: 'Completed',
        flagged: false,
        dueDate: null,
        deferDate: null,
        plannedDate: null,
        estimatedMinutes: null,
        tagNames: []
      }
    ],
    projects: {},
    folders: {},
    tags: {}
  };

  const hiddenOutput = formatCompactReport(database, {
    hideCompleted: true,
    hideRecurringDuplicates: true
  });

  assert.doesNotMatch(hiddenOutput, /Archive notes/);

  const visibleOutput = formatCompactReport(database, {
    hideCompleted: false,
    hideRecurringDuplicates: true
  });

  assert.match(visibleOutput, /Archive notes/);
});

test('formatCompactReport hideRecurringDuplicates toggles completed copies of an open repeating task', () => {
  const base = {
    projectId: null,
    parentId: null,
    childIds: [],
    flagged: false,
    dueDate: null,
    deferDate: null,
    plannedDate: null,
    estimatedMinutes: null,
    tagNames: [],
  };
  const database = {
    exportDate: '2026-02-12T00:00:00.000Z',
    tasks: [
      { ...base, id: 'repeat-open', name: 'Weekly review', completed: false, taskStatus: 'Available', isRepeating: true },
      { ...base, id: 'repeat-done-1', name: 'Weekly review', completed: true, taskStatus: 'Completed', isRepeating: true },
      { ...base, id: 'one-off-done', name: 'File taxes', completed: true, taskStatus: 'Completed', isRepeating: false },
    ],
    projects: {},
    folders: {},
    tags: {},
  };

  const hidden = formatCompactReport(database, { hideCompleted: false, hideRecurringDuplicates: true });
  assert.equal((hidden.match(/Weekly review/g) || []).length, 1);
  assert.doesNotMatch(hidden, /Weekly review #compl/);
  assert.match(hidden, /File taxes #compl/);

  const shown = formatCompactReport(database, { hideCompleted: false, hideRecurringDuplicates: false });
  assert.equal((shown.match(/Weekly review/g) || []).length, 2);
  assert.match(shown, /Weekly review #compl/);
});

// Regression: a completed one-off task was hidden as a "recurring duplicate"
// whenever an open repeating task with the same name shared its project and
// parent. Only a closed copy that repeats with the same rule is a duplicate.
test('formatCompactReport keeps a completed one-off task that shares a repeating task name', () => {
  const base = {
    projectId: null,
    parentId: null,
    childIds: [],
    flagged: false,
    dueDate: null,
    deferDate: null,
    plannedDate: null,
    estimatedMinutes: null,
    tagNames: [],
  };
  const database = {
    exportDate: '2026-02-12T00:00:00.000Z',
    tasks: [
      { ...base, id: 'open', name: 'Pay rent', completed: false, taskStatus: 'Available', isRepeating: true, repetitionRule: 'FREQ=MONTHLY' },
      { ...base, id: 'copy', name: 'Pay rent', completed: true, taskStatus: 'Completed', isRepeating: true, repetitionRule: 'FREQ=MONTHLY' },
      { ...base, id: 'one-off', name: 'Pay rent', completed: true, taskStatus: 'Completed', isRepeating: false, repetitionRule: null },
      { ...base, id: 'other-rule', name: 'Pay rent', completed: true, taskStatus: 'Dropped', isRepeating: true, repetitionRule: 'FREQ=WEEKLY' },
    ],
    projects: {},
    folders: {},
    tags: {},
  };

  const output = formatCompactReport(database, { hideCompleted: false, hideRecurringDuplicates: true });
  // Only the closed copy from the same monthly series is hidden; the open task,
  // the one-off, and the copy from a different series remain.
  assert.equal((output.match(/Pay rent/g) || []).length, 3);
  assert.equal((output.match(/Pay rent #compl/g) || []).length, 1);
  assert.equal((output.match(/Pay rent #drop/g) || []).length, 1);
});

test('formatCompactReport includes planned date marker for tasks', () => {
  assert.equal(typeof formatCompactReport, 'function');
  const plannedDate = '2026-02-20T12:00:00.000Z';
  const plannedLocal = new Date(plannedDate);
  const plannedMarker = `PLAN:${plannedLocal.getMonth() + 1}/${plannedLocal.getDate()}`;

  const output = formatCompactReport(
    {
      exportDate: '2026-02-12T00:00:00.000Z',
      tasks: [
        {
          id: 'task-plan-1',
          name: 'Prepare proposal',
          projectId: null,
          parentId: null,
          childIds: [],
          completed: false,
          taskStatus: 'Available',
          flagged: false,
          dueDate: null,
          deferDate: null,
          plannedDate,
          estimatedMinutes: null,
          tagNames: []
        }
      ],
      projects: {},
      folders: {},
      tags: {}
    },
    {
      hideCompleted: true,
      hideRecurringDuplicates: true
    }
  );

  assert.match(output, new RegExp(plannedMarker));
});

test('formatCompactReport includes added date markers for tasks and projects', () => {
  assert.equal(typeof formatCompactReport, 'function');
  const taskAddedDate = '2026-02-10T12:00:00.000Z';
  const projectAddedDate = '2026-02-01T12:00:00.000Z';
  const taskAddedLocal = new Date(taskAddedDate);
  const projectAddedLocal = new Date(projectAddedDate);
  const taskMarker = `ADD:${taskAddedLocal.getMonth() + 1}/${taskAddedLocal.getDate()}`;
  const projectMarker = `ADD:${projectAddedLocal.getMonth() + 1}/${projectAddedLocal.getDate()}`;

  const output = formatCompactReport(
    {
      exportDate: '2026-02-12T00:00:00.000Z',
      tasks: [
        {
          id: 'task-added-1',
          name: 'Review quarterly goals',
          projectId: 'project-added-1',
          parentId: null,
          childIds: [],
          completed: false,
          taskStatus: 'Available',
          flagged: false,
          addedDate: taskAddedDate,
          dueDate: null,
          deferDate: null,
          plannedDate: null,
          estimatedMinutes: null,
          tagNames: []
        }
      ],
      projects: {
        'project-added-1': {
          id: 'project-added-1',
          name: 'Quarterly planning',
          status: 'Active',
          folderID: null,
          flagged: false,
          addedDate: projectAddedDate
        }
      },
      folders: {},
      tags: {}
    },
    {
      hideCompleted: true,
      hideRecurringDuplicates: true
    }
  );

  assert.match(output, new RegExp(`P: Quarterly planning \\[${projectMarker}\\]`));
  assert.match(output, new RegExp(`Review quarterly goals \\[${taskMarker}\\]`));
});

// Regression: two same-name tasks with the same rule text but different
// schedule types (fixed vs from completion) shared a series key, so a closed
// copy from one series could be hidden as a duplicate of the other.
test('formatCompactReport tells repeating series apart by schedule type', () => {
  const base = {
    projectId: null,
    parentId: null,
    childIds: [],
    flagged: false,
    dueDate: null,
    deferDate: null,
    plannedDate: null,
    estimatedMinutes: null,
    tagNames: [],
    isRepeating: true,
    repetitionRule: 'FREQ=WEEKLY',
  };
  const report = (tasks: any[]) =>
    formatCompactReport(
      { exportDate: '2026-02-12T00:00:00.000Z', tasks, projects: {}, folders: {}, tags: {} },
      { hideCompleted: false, hideRecurringDuplicates: true },
    );

  // Open series repeats on a fixed schedule; the closed copy repeated from completion.
  const differentSchedule = report([
    { ...base, id: 'open', name: 'Water plants', completed: false, taskStatus: 'Available', repetitionMethod: 'Regularly' },
    { ...base, id: 'closed', name: 'Water plants', completed: true, taskStatus: 'Completed', repetitionMethod: 'FromCompletion' },
  ]);
  assert.equal((differentSchedule.match(/Water plants #compl/g) || []).length, 1);

  // Two open series share every field, so a matching closed copy cannot be
  // attributed to either and stays visible.
  const indistinguishable = report([
    { ...base, id: 'open-a', name: 'Water plants', completed: false, taskStatus: 'Available', repetitionMethod: 'Regularly' },
    { ...base, id: 'open-b', name: 'Water plants', completed: false, taskStatus: 'Available', repetitionMethod: 'Regularly' },
    { ...base, id: 'closed', name: 'Water plants', completed: true, taskStatus: 'Completed', repetitionMethod: 'Regularly' },
  ]);
  assert.equal((indistinguishable.match(/Water plants #compl/g) || []).length, 1);

  // A single matching open series still hides its closed copy.
  const sameSeries = report([
    { ...base, id: 'open', name: 'Water plants', completed: false, taskStatus: 'Available', repetitionMethod: 'Regularly' },
    { ...base, id: 'closed', name: 'Water plants', completed: true, taskStatus: 'Completed', repetitionMethod: 'Regularly' },
  ]);
  assert.equal((sameSeries.match(/Water plants #compl/g) || []).length, 0);
});
