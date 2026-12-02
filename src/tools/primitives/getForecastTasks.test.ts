import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import {
  getForecastDateCategory,
  parseLocalDateKey,
  selectForecastGroupTasks,
} from './getForecastTasks.js';

function node(id: string, isDue: boolean, children: any[] = []): any {
  return { id, name: id, isDue, children, childrenCount: children.length };
}

// Regression: dedupe ran across all dates, so a child due tomorrow vanished
// from tomorrow's group because an expanded copy appeared under its parent in
// today's group.
test('forecast keeps a child in its own date group when its parent is in another', () => {
  const childCopy = node('child', true);
  const groups = selectForecastGroupTasks(
    {
      '2026-08-01': [node('parent', true, [childCopy])],
      '2026-08-02': [node('child', true)],
    },
    true,
  );
  assert.deepEqual(groups['2026-08-01'].map((task) => task.id), ['parent']);
  assert.deepEqual(groups['2026-08-02'].map((task) => task.id), ['child']);
});

test('forecast drops a child shown under its parent in the same group and classification', () => {
  const groups = selectForecastGroupTasks(
    { '2026-08-01': [node('parent', true, [node('child', true)]), node('child', true)] },
    true,
  );
  assert.deepEqual(groups['2026-08-01'].map((task) => task.id), ['parent']);
});

test('forecast keeps a deferred child listed apart from a due parent on the same date', () => {
  const groups = selectForecastGroupTasks(
    { '2026-08-01': [node('parent', true, [node('child', false)]), node('child', false)] },
    true,
  );
  assert.deepEqual(groups['2026-08-01'].map((task) => task.id), ['parent', 'child']);
});

// Regression: with maxSubtaskDepth 1 the root renders the middle task but not
// the grandchild, and the middle task is dropped as a duplicate. The grandchild
// was then deduplicated against the dropped middle task's tree and vanished.
test('forecast keeps a grandchild that no retained tree renders', () => {
  const groups = selectForecastGroupTasks(
    {
      '2026-08-01': [
        node('root', true, [node('middle', true)]),
        node('middle', true, [node('grandchild', true)]),
        node('grandchild', true),
      ],
    },
    true,
  );
  assert.deepEqual(groups['2026-08-01'].map((task) => task.id), ['root', 'grandchild']);
});

test('parseLocalDateKey preserves local calendar components', () => {
  const date = parseLocalDateKey('2026-06-20');

  assert.equal(date.getFullYear(), 2026);
  assert.equal(date.getMonth(), 5);
  assert.equal(date.getDate(), 20);
  assert.equal(date.getHours(), 0);
});

test('parseLocalDateKey rejects invalid calendar dates', () => {
  assert.throws(() => parseLocalDateKey('2026-02-30'), /Invalid forecast date/);
  assert.throws(() => parseLocalDateKey('06/20/2026'), /Invalid forecast date/);
});

test('getForecastDateCategory uses calendar-day arithmetic across DST', () => {
  const now = new Date(2026, 2, 7, 12);
  const tomorrow = new Date(2026, 2, 8);

  assert.equal(getForecastDateCategory(tomorrow, now), 'tomorrow');
  assert.equal(getForecastDateCategory(new Date(2026, 2, 7), now), 'today');
  assert.equal(getForecastDateCategory(new Date(2026, 2, 6), now), 'overdue');
  assert.equal(getForecastDateCategory(new Date(2026, 2, 9), now), 'future');
});

test('forecast OmniJS groups tasks by their local calendar date', () => {
  const dueDate = new Date();
  dueDate.setDate(dueDate.getDate() + 1);
  dueDate.setHours(12, 0, 0, 0);
  const expectedKey = [
    dueDate.getFullYear(),
    String(dueDate.getMonth() + 1).padStart(2, '0'),
    String(dueDate.getDate()).padStart(2, '0')
  ].join('-');
  const script = readFileSync(
    new URL('../../utils/omnifocusScripts/forecastTasks.js', import.meta.url),
    'utf8'
  );
  const taskStatus = {
    Available: 'available',
    Blocked: 'blocked',
    Completed: 'completed',
    Dropped: 'dropped',
    DueSoon: 'dueSoon',
    Next: 'next',
    Overdue: 'overdue'
  };
  const result = vm.runInNewContext(script, {
    days: 7,
    hideCompleted: true,
    includeDeferredOnly: false,
    Task: { Status: taskStatus },
    flattenedTasks: [{
      id: { primaryKey: 'task-1' },
      name: 'Local date task',
      note: '',
      taskStatus: taskStatus.Available,
      flagged: false,
      dueDate,
      deferDate: null,
      plannedDate: null,
      estimatedMinutes: null,
      containingProject: null,
      inInbox: true,
      tags: []
    }],
    console: { log() {}, error() {} }
  });
  const parsed = JSON.parse(result);

  assert.deepEqual(Object.keys(parsed.tasksByDate), [expectedKey]);
});
