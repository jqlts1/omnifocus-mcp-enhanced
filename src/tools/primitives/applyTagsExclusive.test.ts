import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { siblingsToRemove } from './applyTagsExclusive.js';

test('siblingsToRemove returns empty when group is not exclusive', () => {
  const result = siblingsToRemove(false, ['High', 'Medium', 'Low'], ['High'], 'Medium');
  assert.deepEqual(result, []);
});

test('siblingsToRemove returns empty when tag has no parent group', () => {
  const result = siblingsToRemove(true, [], ['High'], 'Medium');
  assert.deepEqual(result, []);
});

test('siblingsToRemove removes current siblings but not target', () => {
  const result = siblingsToRemove(true, ['High', 'Medium', 'Low'], ['High', 'Low'], 'Medium');
  assert.deepEqual(result, ['High', 'Low']);
});

test('siblingsToRemove ignores siblings not currently applied', () => {
  const result = siblingsToRemove(true, ['High', 'Medium', 'Low'], ['Low'], 'Medium');
  assert.deepEqual(result, ['Low']);
});

interface ScriptTag {
  id: { primaryKey: string };
  name: string;
  parent: ScriptTag | null;
  children: ScriptTag[];
  childrenAreMutuallyExclusive?: boolean;
}

function scriptTag(id: string, name: string, parent: ScriptTag | null = null): ScriptTag {
  const value: ScriptTag = { id: { primaryKey: id }, name, parent, children: [] };
  if (parent) parent.children.push(value);
  return value;
}

/** Energy / High, Energy / Low and Priority / High: two tags share the leaf "High". */
function sharedLeafTags() {
  const energy = scriptTag('energy', 'Energy');
  energy.childrenAreMutuallyExclusive = true;
  const priority = scriptTag('priority', 'Priority');
  priority.childrenAreMutuallyExclusive = true;
  const energyHigh = scriptTag('energy-high', 'High', energy);
  const energyLow = scriptTag('energy-low', 'Low', energy);
  const priorityHigh = scriptTag('priority-high', 'High', priority);
  return { all: [energy, energyHigh, energyLow, priority, priorityHigh], energyHigh, energyLow, priorityHigh };
}

function runApplyScript(args: Record<string, unknown>, tags: ScriptTag[], carried: ScriptTag[]) {
  const dir = new URL('../../utils/omnifocusScripts/', import.meta.url);
  const source =
    readFileSync(new URL('tagAssignmentHelpers.js', dir), 'utf8') +
    '\n' +
    readFileSync(new URL('applyTagsExclusive.js', dir), 'utf8');
  const taskObj = {
    id: { primaryKey: 'task-1' },
    tags: carried.slice(),
    addTag(candidate: ScriptTag) {
      if (!this.tags.some((t) => t.id.primaryKey === candidate.id.primaryKey)) this.tags.push(candidate);
    },
    removeTag(candidate: ScriptTag) {
      this.tags = this.tags.filter((t) => t.id.primaryKey !== candidate.id.primaryKey);
    },
    clearTags() {
      this.tags = [];
    },
  };
  const flattenedTags = Object.assign(tags.slice(), {
    byName: (name: string) => tags.find((t) => t.name === name) || null,
  });
  const raw = vm.runInNewContext(source, {
    injectedArgs: { taskId: 'task-1', ...args },
    flattenedTags,
    Task: { byIdentifier: (id: string) => (id === 'task-1' ? taskObj : null) },
    JSON,
    String,
    Array,
  });
  return { result: JSON.parse(String(raw)), ids: taskObj.tags.map((t) => t.id.primaryKey) };
}

test('applyTagsExclusive script keeps an unrelated tag that shares a sibling leaf name', () => {
  const tags = sharedLeafTags();
  const run = runApplyScript({ tagNames: ['Low'], mode: 'add' }, tags.all, [tags.priorityHigh]);
  assert.equal(run.result.success, true);
  assert.deepEqual(run.ids, ['priority-high', 'energy-low']);
  assert.deepEqual(run.result.removedSiblings, []);
});

test('applyTagsExclusive script rejects an ambiguous name before clearing in replace mode', () => {
  const tags = sharedLeafTags();
  const run = runApplyScript({ tagNames: ['Low', 'High'], mode: 'replace' }, tags.all, [tags.priorityHigh]);
  assert.equal(run.result.success, false);
  assert.match(run.result.error, /Ambiguous tag name: High matches 2 tags/);
  assert.deepEqual(run.ids, ['priority-high']);
});
