import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const TaskStatus = {
  Available: 'Available',
  Blocked: 'Blocked',
  Completed: 'Completed',
  Dropped: 'Dropped',
  DueSoon: 'DueSoon',
  Next: 'Next',
  Overdue: 'Overdue',
};
const ProjectStatus = { Active: 'Active', Done: 'Done', Dropped: 'Dropped', OnHold: 'OnHold' };
const FolderStatus = { Active: 'Active', Dropped: 'Dropped' };

function fakeTask(id: string, taskStatus: string) {
  return {
    id: { primaryKey: id },
    name: `Task ${id}`,
    added: null,
    note: '',
    taskStatus,
    flagged: false,
    dueDate: null,
    deferDate: null,
    plannedDate: null,
    effectiveDueDate: null,
    effectiveDeferDate: null,
    effectivePlannedDate: null,
    estimatedMinutes: null,
    completedByChildren: false,
    sequential: false,
    tags: [],
    containingProject: null,
    parent: null,
    children: [],
    inInbox: true,
    attachments: [],
    linkedFileURLs: [],
    repetitionRule: null,
  };
}

function fakeProject(id: string, status: string) {
  return {
    id: { primaryKey: id },
    name: `Project ${id}`,
    added: null,
    status,
    parentFolder: null,
    task: { sequential: false },
    effectiveDueDate: null,
    effectiveDeferDate: null,
    effectivePlannedDate: null,
    dueDate: null,
    deferDate: null,
    plannedDate: null,
    completedByChildren: false,
    containsSingletonActions: false,
    note: '',
  };
}

/** Run omnifocusDump.js the way executeOmniFocusScript does, with optional injected args. */
function runDump(args?: Record<string, unknown>) {
  const script = readFileSync(
    new URL('../utils/omnifocusScripts/omnifocusDump.js', import.meta.url),
    'utf8',
  );
  const preamble = args ? `const injectedArgs = ${JSON.stringify(args)};\n` : '';
  const raw = vm.runInNewContext(preamble + script, {
    Task: { Status: TaskStatus, RepetitionScheduleType: { Regularly: 'Regularly', FromCompletion: 'FromCompletion' } },
    Project: { Status: ProjectStatus },
    Folder: { Status: FolderStatus },
    flattenedTasks: [
      fakeTask('open', TaskStatus.Available),
      fakeTask('done', TaskStatus.Completed),
      fakeTask('dropped', TaskStatus.Dropped),
    ],
    flattenedProjects: [fakeProject('active', ProjectStatus.Active), fakeProject('finished', ProjectStatus.Done)],
    flattenedFolders: [],
    flattenedTags: [],
    console: { log() {} },
    JSON,
    Map,
    Date,
    String,
  });
  return JSON.parse(String(raw));
}

test('dump script leaves out completed and dropped items by default', () => {
  const data = runDump({ hideCompleted: true });
  assert.deepEqual(data.tasks.map((task: any) => task.id), ['open']);
  assert.deepEqual(Object.keys(data.projects), ['active']);
});

test('dump script exports completed and dropped items when hideCompleted is false', () => {
  const data = runDump({ hideCompleted: false });
  assert.deepEqual(data.tasks.map((task: any) => task.id), ['open', 'done', 'dropped']);
  assert.deepEqual(Object.keys(data.projects), ['active', 'finished']);
});

test('dump script keeps the filtered view when no args are injected', () => {
  const data = runDump();
  assert.deepEqual(data.tasks.map((task: any) => task.id), ['open']);
});
