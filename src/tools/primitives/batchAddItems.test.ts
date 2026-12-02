import assert from 'node:assert/strict';
import test from 'node:test';
import { batchAddItems } from './batchAddItems.js';

test('batchAddItems returns a clear validation error when a subtask also includes projectName', async () => {
  const result = await batchAddItems([
    {
      type: 'task',
      name: 'Child task',
      projectName: 'Demo Project',
      parentTaskName: 'Parent task'
    }
  ]);

  assert.equal(result.success, false);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].success, false);
  assert.match(
    result.results[0].error || '',
    /Item 1 \("Child task"\): Do not provide projectName when parentTaskId or parentTaskName is set/
  );
});


// Regression: an item created and then failed in the exclusive tag pass was
// reported like an item that was never created, with its id only in the text.
test('batchAddItems keeps the id of an item created before a later step failed', async () => {
  const result = await batchAddItems(
    [
      { type: 'task', name: 'Tagged task', tags: ['Low'] },
      { type: 'project', name: 'Tagged project', tags: ['Low'] },
      { type: 'task', name: 'Rejected', tags: ['High'] },
    ],
    {
      addOmniFocusTask: async (params) =>
        params.name === 'Rejected'
          ? { success: false, error: 'Ambiguous tag name: High matches 2 tags' }
          : { success: false, taskId: 'task-1', created: true, error: 'Created task task-1, but applying its tags failed: denied' },
      addProject: async () => ({
        success: false,
        projectId: 'project-1',
        created: true,
        error: 'Created project project-1, but applying its tags failed: denied',
      }),
    },
  );

  assert.equal(result.success, true, 'created items make the batch a partial success');
  assert.deepEqual(
    result.results.map((r) => ({ success: r.success, created: r.created, id: r.id })),
    [
      { success: false, created: true, id: 'task-1' },
      { success: false, created: true, id: 'project-1' },
      { success: false, created: false, id: undefined },
    ],
  );
});
