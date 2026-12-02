import assert from 'node:assert/strict';
import test from 'node:test';
import { handler } from './batchAddItems.js';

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
