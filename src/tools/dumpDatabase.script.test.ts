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

interface DumpFixtures {
  tasks?: unknown[];
  projects?: unknown[];
  folders?: unknown[];
}

/** Run omnifocusDump.js the way executeOmniFocusScript does, with optional injected args. */
function runDump(args?: Record<string, unknown>, fixtures: DumpFixtures = {}) {
  const script = readFileSync(
    new URL('../utils/omnifocusScripts/omnifocusDump.js', import.meta.url),
    'utf8',
  );
  const preamble = args ? `const injectedArgs = ${JSON.stringify(args)};\n` : '';
  const raw = vm.runInNewContext(preamble + script, {
    Task: { Status: TaskStatus, RepetitionScheduleType: { Regularly: 'Regularly', FromCompletion: 'FromCompletion' } },
    Project: { Status: ProjectStatus },
    Folder: { Status: FolderStatus },
    flattenedTasks: fixtures.tasks ?? [
      fakeTask('open', TaskStatus.Available),
      fakeTask('done', TaskStatus.Completed),
      fakeTask('dropped', TaskStatus.Dropped),
    ],
    flattenedProjects: fixtures.projects ?? [
      fakeProject('active', ProjectStatus.Active),
      fakeProject('finished', ProjectStatus.Done),
    ],
    flattenedFolders: fixtures.folders ?? [],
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

// Regression: projects were linked to folders only while processing their
// tasks, so a project with no exported tasks (here an empty completed one under
// hideCompleted: false) was exported but never rendered inside its folder.
test('dump script links a project without exported tasks to its folder', () => {
  const folder = { id: { primaryKey: 'work' }, name: 'Work', parent: null, status: FolderStatus.Active };
  const emptyDone = { ...fakeProject('archived', ProjectStatus.Done), parentFolder: folder };
  const withTask = { ...fakeProject('live', ProjectStatus.Active), parentFolder: folder };
  const task = { ...fakeTask('t1', TaskStatus.Available), containingProject: withTask, inInbox: false };

  const data = runDump(
    { hideCompleted: false },
    { tasks: [task], projects: [emptyDone, withTask], folders: [folder] },
  );

  assert.deepEqual(data.folders.work.projects.slice().sort(), ['archived', 'live']);
  assert.deepEqual(data.projects.archived.tasks, []);
});
