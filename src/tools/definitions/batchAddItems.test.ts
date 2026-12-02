import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBatchAddResponse, handler, outputSchema } from './batchAddItems.js';

// Regression: when every item failed, the handler ignored the per-item errors
// and reported "Failed to process batch operation: undefined".
test('batch_add_items reports each item reason when every item fails', async () => {
  // Both items fail validation before anything reaches OmniFocus.
  const result = await handler(
    {
      items: [
        { type: 'task', name: 'First child', projectName: 'Demo', parentTaskName: 'Parent' },
        { type: 'task', name: 'Second child', projectName: 'Demo', parentTaskId: 'abc' },
      ],
    } as any,
    {} as any,
  );

  assert.equal(result.isError, true);
  const text = result.content[0].text;
  assert.doesNotMatch(text, /undefined/);
  assert.match(text, /Failed to add any of the 2 items/);
  assert.match(text, /task: "First child" - Error: Item 1 \("First child"\): Do not provide projectName/);
  assert.match(text, /task: "Second child" - Error: Item 2 \("Second child"\): Do not provide projectName/);
});


// Regression: when every item was created but then failed the exclusive tag
// pass, the tool said it failed to add any items, inviting a duplicating retry.
test('batch_add_items reports created-but-failed items as created, with their ids', () => {
  const args = {
    items: [
      { type: 'task' as const, name: 'Tagged task', tags: ['Low'] },
      { type: 'project' as const, name: 'Tagged project', tags: ['Low'] },
    ],
  };
  const response = buildBatchAddResponse(args, {
    success: true,
    results: [
      { success: false, created: true, id: 'task-1', error: 'Created task task-1, but applying its tags failed: denied' },
      { success: false, created: true, id: 'project-1', error: 'Created project project-1, but applying its tags failed: denied' },
    ],
  });

  assert.equal(response.isError, undefined);
  const text = response.content[0].text;
  assert.doesNotMatch(text, /Failed to add any/);
  assert.match(text, /2 items were created but a later step failed; they exist in OmniFocus, so do not retry them/);
  assert.match(text, /task: "Tagged task" created \(id: task-1\)/);

  assert.ok('structuredContent' in response);
  const structured = (response as any).structuredContent;
  assert.equal(structured.addedCount, 0);
  assert.equal(structured.createdCount, 2);
  assert.equal(structured.failedCount, 2);
  assert.deepEqual(
    structured.results.map((r: any) => [r.created, r.id]),
    [[true, 'task-1'], [true, 'project-1']],
  );
  outputSchema.parse(structured);
});

test('batch_add_items still reports a total failure when nothing was created', () => {
  const response = buildBatchAddResponse(
    { items: [{ type: 'task' as const, name: 'Rejected' }] },
    { success: false, results: [{ success: false, created: false, error: 'Ambiguous tag name: High matches 2 tags' }] },
  );
  assert.equal(response.isError, true);
  assert.match(response.content[0].text, /Failed to add any of the 1 items/);
});
