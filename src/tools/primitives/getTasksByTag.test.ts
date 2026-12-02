import assert from 'node:assert/strict';
import test from 'node:test';
import { getTasksByTag, MAX_TAG_SUGGESTIONS } from './getTasksByTag.js';

const allTags = Array.from({ length: 80 }, (_, index) => `Tag ${String(index).padStart(2, '0')}`);

// Regression: tasksByTag.js always lists every active tag, and the primitive
// passed it through, so every tag read carried the full tag list.
test('getTasksByTag omits tag suggestions when tasks matched', async () => {
  const result = await getTasksByTag({ tagName: 'Work' }, async () => ({
    tasks: [{ id: 'task-1', name: 'Write report' }],
    matchedTags: ['Work'],
    availableTags: allTags,
  }));

  assert.equal(result.tasks.length, 1);
  assert.deepEqual(result.availableTags, []);
});

test('getTasksByTag returns capped suggestions when nothing matched', async () => {
  const result = await getTasksByTag({ tagName: 'Wrok' }, async () => ({
    tasks: [],
    matchedTags: [],
    availableTags: allTags,
  }));

  assert.equal(result.tasks.length, 0);
  assert.equal(result.availableTags.length, MAX_TAG_SUGGESTIONS);
  assert.equal(result.availableTags[0], 'Tag 00');
});
