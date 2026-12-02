import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { applyTagsExclusive, findAmbiguousTagNames, type TagWriteDependencies } from './applyTagsExclusive.js';
import { addOmniFocusTask } from './addOmniFocusTask.js';
import { addProject } from './addProject.js';
import { editItem } from './editItem.js';

const AMBIGUOUS = 'Ambiguous tag name: High matches 2 tags; rename one so each name is unique';

/** Dependencies that record every write, with an ambiguous "High". */
function recordingDeps(overrides: Partial<TagWriteDependencies> = {}) {
  const calls = { appleScript: 0, exclusive: 0 };
  const deps: Partial<TagWriteDependencies> = {
    findAmbiguousTagNames: async (names) => (names.includes('High') ? AMBIGUOUS : null),
    runAppleScript: async () => {
      calls.appleScript += 1;
      return JSON.stringify({ success: true, taskId: 'task-1', projectId: 'project-1', id: 'task-1', name: 'x' });
    },
    applyTagsExclusive: async () => {
      calls.exclusive += 1;
      return { success: true, applied: [], removedSiblings: [], missing: [] };
    },
    ...overrides,
  };
  return { deps, calls };
}

test('checkTagNames script reports a name shared by several tags and nothing else', () => {
  const dir = new URL('../../utils/omnifocusScripts/', import.meta.url);
  const source =
    readFileSync(new URL('tagAssignmentHelpers.js', dir), 'utf8') +
    '\n' +
    readFileSync(new URL('checkTagNames.js', dir), 'utf8');
  const tags = [
    { id: { primaryKey: 'energy-high' }, name: 'High' },
    { id: { primaryKey: 'priority-high' }, name: 'High' },
    { id: { primaryKey: 'energy-low' }, name: 'Low' },
  ];
  const flattenedTags = Object.assign(tags.slice(), {
    byName: (name: string) => tags.find((t) => t.name === name) || null,
  });
  const raw = vm.runInNewContext(source, {
    injectedArgs: { tagNames: ['Low', 'High', 'High', 'Missing'] },
    flattenedTags,
    JSON,
    String,
    Array,
  });
  const result = JSON.parse(String(raw));
  assert.equal(result.success, true);
  assert.deepEqual(result.ambiguous, [AMBIGUOUS]);
});

test('findAmbiguousTagNames skips the script for no tags and joins reported errors', async () => {
  let ran = 0;
  assert.equal(await findAmbiguousTagNames([], async () => { ran += 1; return {}; }), null);
  assert.equal(ran, 0);
  const error = await findAmbiguousTagNames(['High'], async () =>
    JSON.stringify({ success: true, ambiguous: [AMBIGUOUS] }),
  );
  assert.equal(error, AMBIGUOUS);
  assert.match(
    (await findAmbiguousTagNames(['High'], async () => ({ success: false, error: 'denied' }))) || '',
    /Could not check tag names: denied/,
  );
});

// Regression: the ambiguity check ran in applyTagsExclusive after the AppleScript
// had already created the item and attached the first "High".
test('add_omnifocus_task rejects an ambiguous tag name before creating the task', async () => {
  const { deps, calls } = recordingDeps();
  const result = await addOmniFocusTask({ name: 'Plan week', tags: ['High'] }, deps);
  assert.equal(result.success, false);
  assert.match(result.error || '', /Ambiguous tag name: High/);
  assert.equal(calls.appleScript, 0);
  assert.equal(calls.exclusive, 0);
});

test('add_project rejects an ambiguous tag name before creating the project', async () => {
  const { deps, calls } = recordingDeps();
  const result = await addProject({ name: 'Q1', tags: ['High'] }, deps);
  assert.equal(result.success, false);
  assert.match(result.error || '', /Ambiguous tag name: High/);
  assert.equal(calls.appleScript, 0);
});

test('edit_item rejects an ambiguous tag name before clearing or changing tags', async () => {
  for (const field of ['replaceTags', 'addTags', 'removeTags'] as const) {
    const { deps, calls } = recordingDeps();
    const result = await editItem({ itemType: 'task', id: 'task-1', [field]: ['Low', 'High'] }, deps);
    assert.equal(result.success, false, field);
    assert.match(result.error || '', /Ambiguous tag name: High/, field);
    assert.equal(calls.appleScript, 0, field);
  }
});

test('unambiguous tags still go through the write and the exclusive pass', async () => {
  const { deps, calls } = recordingDeps();
  const result = await addOmniFocusTask({ name: 'Plan week', tags: ['Low'] }, deps);
  assert.equal(result.success, true, result.error);
  assert.equal(calls.appleScript, 1);
  assert.equal(calls.exclusive, 1);
});

// Defense in depth: a failed exclusive pass must not be reported as success.
test('a failed exclusive tag pass is surfaced as an error by every caller', async () => {
  const failing: Partial<TagWriteDependencies> = {
    findAmbiguousTagNames: async () => null,
    applyTagsExclusive: async () => ({ success: false, error: 'simulated exclusivity failure' }),
  };

  const task = await addOmniFocusTask({ name: 'Plan week', tags: ['Low'] }, recordingDeps(failing).deps);
  assert.equal(task.success, false);
  assert.match(task.error || '', /Created task task-1, but applying its tags failed: simulated exclusivity failure/);

  const project = await addProject({ name: 'Q1', tags: ['Low'] }, recordingDeps(failing).deps);
  assert.equal(project.success, false);
  assert.match(project.error || '', /Created project project-1, but applying its tags failed/);

  for (const field of ['replaceTags', 'addTags'] as const) {
    const edit = await editItem({ itemType: 'task', id: 'task-1', [field]: ['Low'] }, recordingDeps(failing).deps);
    assert.equal(edit.success, false, field);
    assert.match(edit.error || '', /Edited task-1, but applying its tags failed/, field);
  }
});

// Regression: the pre-check compared names exactly, but AppleScript `name = "..."`
// ignores case, so "high" passed the check and AppleScript attached whichever
// "High" it found first.
test('checkTagNames script compares names case-insensitively like AppleScript', () => {
  const dir = new URL('../../utils/omnifocusScripts/', import.meta.url);
  const source =
    readFileSync(new URL('tagAssignmentHelpers.js', dir), 'utf8') +
    '\n' +
    readFileSync(new URL('checkTagNames.js', dir), 'utf8');
  const run = (tags: Array<{ id: { primaryKey: string }; name: string }>, tagNames: string[]) => {
    const flattenedTags = Object.assign(tags.slice(), {
      byName: (name: string) => tags.find((t) => t.name === name) || null,
    });
    return JSON.parse(String(vm.runInNewContext(source, {
      injectedArgs: { tagNames },
      flattenedTags,
      JSON,
      String,
      Array,
    })));
  };

  const twoHighs = [
    { id: { primaryKey: 'energy-high' }, name: 'High' },
    { id: { primaryKey: 'priority-high' }, name: 'High' },
  ];
  assert.equal(run(twoHighs, ['high']).ambiguous.length, 1);

  // Names that differ only by case are also ambiguous to AppleScript.
  const caseVariants = [
    { id: { primaryKey: 'a' }, name: 'Urgent' },
    { id: { primaryKey: 'b' }, name: 'urgent' },
  ];
  assert.equal(run(caseVariants, ['Urgent']).ambiguous.length, 1);

  assert.deepEqual(run([{ id: { primaryKey: 'c' }, name: 'Home' }], ['home']).ambiguous, []);
});

test('findAmbiguousTagNames fails closed when the reply has no ambiguity list', async () => {
  const error = await findAmbiguousTagNames(['High'], async () => ({ success: true }));
  assert.match(error || '', /Could not check tag names: unexpected response/);
});

// Regression: the de-duplication map was a plain object, so "constructor",
// "toString" and similar names read as already checked and skipped the check.
test('checkTagNames script checks names that collide with Object.prototype keys', () => {
  const dir = new URL('../../utils/omnifocusScripts/', import.meta.url);
  const source =
    readFileSync(new URL('tagAssignmentHelpers.js', dir), 'utf8') +
    '\n' +
    readFileSync(new URL('checkTagNames.js', dir), 'utf8');
  for (const name of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    const tags = [
      { id: { primaryKey: `${name}-1` }, name },
      { id: { primaryKey: `${name}-2` }, name },
    ];
    const flattenedTags = Object.assign(tags.slice(), {
      byName: (n: string) => tags.find((t) => t.name === n) || null,
    });
    const result = JSON.parse(String(vm.runInNewContext(source, {
      injectedArgs: { tagNames: [name] },
      flattenedTags,
      JSON,
      String,
      Array,
      Set,
    })));
    assert.equal(result.ambiguous.length, 1, name);
  }
});

// Regression: the JXA wrapper reports a failed evaluation as { error } with no
// success field, which passed the callers' success === false checks.
test('applyTagsExclusive treats a reply without success: true as a failure', async () => {
  const wrapperError = await applyTagsExclusive('task-1', ['Low'], 'add', async () => ({ error: 'denied' }));
  assert.deepEqual(wrapperError, { success: false, error: 'denied' });
  const empty = await applyTagsExclusive('task-1', ['Low'], 'add', async () => ({}));
  assert.equal(empty.success, false);
  const ok = await applyTagsExclusive('task-1', ['Low'], 'add', async () =>
    JSON.stringify({ success: true, applied: ['Low'], removedSiblings: [], missing: [] }));
  assert.equal(ok.success, true);
});

// Regression: the precheck also rejected ambiguous names in addTags/removeTags,
// which the script ignores when replaceTags is non-empty, blocking a valid edit.
test('edit_item prechecks only the tag lists the script will use', async () => {
  const checked: string[][] = [];
  const { deps } = recordingDeps({
    findAmbiguousTagNames: async (names) => {
      checked.push(names.slice());
      return names.includes('High') ? AMBIGUOUS : null;
    },
  });
  const replacing = await editItem(
    { itemType: 'task', id: 'task-1', replaceTags: ['Low'], addTags: ['High'], removeTags: ['High'] },
    deps,
  );
  assert.equal(replacing.success, true, replacing.error);
  assert.deepEqual(checked[0], ['Low']);

  const adding = await editItem({ itemType: 'task', id: 'task-1', addTags: ['Low'], removeTags: ['High'] }, deps);
  assert.equal(adding.success, false);
  assert.deepEqual(checked[1], ['Low', 'High']);
});

// Regression: project edits ignore tag fields, but the precheck still rejected
// an ambiguous name in them and blocked the rename.
test('edit_item does not precheck tag fields on a project edit', async () => {
  let checked = 0;
  const { deps } = recordingDeps({
    findAmbiguousTagNames: async () => {
      checked += 1;
      return AMBIGUOUS;
    },
  });
  const result = await editItem({ itemType: 'project', id: 'project-1', newName: 'Renamed', addTags: ['High'] }, deps);
  assert.equal(result.success, true, result.error);
  assert.equal(checked, 0);
});

// Regression: a rejected exclusive pass (e.g. an osascript process failure)
// fell into the parse-error handler, which discarded the created id, so a
// batch could report nothing created and invite a duplicate retry.
test('a rejected exclusive tag pass keeps the created id in every caller', async () => {
  const rejecting = { applyTagsExclusive: async () => { throw new Error('osascript exited 1'); } };

  const { deps: taskDeps } = recordingDeps(rejecting);
  const task = await addOmniFocusTask({ name: 'x', tags: ['Low'] }, taskDeps);
  assert.equal(task.success, false);
  assert.equal(task.created, true);
  assert.equal(task.taskId, 'task-1');
  assert.match(task.error || '', /osascript exited 1/);

  const { deps: projectDeps } = recordingDeps(rejecting);
  const project = await addProject({ name: 'x', tags: ['Low'] }, projectDeps);
  assert.equal(project.created, true);
  assert.equal(project.projectId, 'project-1');

  const { deps: editDeps } = recordingDeps(rejecting);
  const edit = await editItem({ itemType: 'task', id: 'task-1', addTags: ['Low'] }, editDeps);
  assert.equal(edit.success, false);
  assert.match(edit.error || '', /Edited task-1, but applying its tags failed: osascript exited 1/);
});

// Regression: when the tag step failed, the early return skipped the confirmed
// repetition, leaving a one-off task and an error that never mentioned it.
test('add_omnifocus_task still applies the confirmed repetition when the tag step fails', async () => {
  let ruleWrites = 0;
  const { deps } = recordingDeps({
    applyTagsExclusive: async () => ({ success: false, error: 'denied' }),
  });
  const result = await addOmniFocusTask(
    { name: 'Weekly review', tags: ['Low'], repetition: { ruleString: 'FREQ=WEEKLY' } },
    {
      ...deps,
      setRepetitionRule: async () => {
        ruleWrites += 1;
        return { success: true, ruleString: 'FREQ=WEEKLY', scheduleType: 'REGULARLY', anchorDateKey: 'DUE', catchUpAutomatically: false, nextOccurrence: null };
      },
      removeItem: async () => ({ success: true }),
    } as never,
  );
  assert.equal(ruleWrites, 1);
  assert.equal(result.success, false);
  assert.equal(result.created, true);
  assert.equal(result.repetition?.ruleString, 'FREQ=WEEKLY');
  assert.match(result.error || '', /with its repetition rule, but applying its tags failed: denied/);
});
