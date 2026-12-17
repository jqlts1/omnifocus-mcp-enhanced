import assert from 'node:assert/strict';
import test from 'node:test';

// zod 4 publishes a default (strip) object without additionalProperties: false,
// so a misspelled item field (notes for note) was dropped instead of rejected.
test('batch_add_items rejects unknown item fields and publishes a strict item schema', async () => {
  const { z } = await import('zod');
  const { schema } = await import('./batchAddItems.js');
  const valid = { items: [{ type: 'task', name: 'Write report', note: 'draft first' }] };
  assert.equal(schema.safeParse(valid).success, true);

  const typo = schema.safeParse({ items: [{ type: 'task', name: 'Write report', notes: 'draft first' }] });
  assert.equal(typo.success, false);
  assert.ok(typo.error?.issues.some((issue) => issue.code === 'unrecognized_keys'));

  const json = z.toJSONSchema(schema, { io: 'input', target: 'draft-7' }) as any;
  assert.equal(json.properties.items.items.additionalProperties, false);
});

// A multi-megabyte name is repeated in the reply's text and structured content,
// so a partly successful batch could exceed the client's 10 MiB message buffer.
test('batch_add_items bounds item names and per-item errors', async () => {
  const { MAX_ITEM_NAME_CHARS, schema } = await import('./batchAddItems.js');
  const { batchAddItems } = await import('../primitives/batchAddItems.js');
  const { MAX_BATCH_ITEM_ERROR_CHARS } = await import('../../toolErrors.js');
  const named = (length: number) => ({ items: [{ type: 'task', name: 'x'.repeat(length) }] });
  assert.equal(schema.safeParse(named(MAX_ITEM_NAME_CHARS)).success, true);
  assert.equal(schema.safeParse(named(MAX_ITEM_NAME_CHARS + 1)).success, false);

  // Conflicting parents fail validation, so this never reaches OmniFocus.
  const name = 'x'.repeat(MAX_ITEM_NAME_CHARS);
  const result = await batchAddItems([{ type: 'task', name, parentTaskId: 'a', parentTaskName: 'b' }]);
  const error = result.results[0].error!;
  assert.ok(error.length <= MAX_BATCH_ITEM_ERROR_CHARS, `${error.length} characters`);
  assert.match(error, /Provide parentTaskId or parentTaskName, not both\.$/);

  // Control characters are the worst case: JSON writes each as six bytes. Every
  // name and error appears once in the text and once in the structured content.
  const worst = 100 * 2 * 6 * (MAX_ITEM_NAME_CHARS + MAX_BATCH_ITEM_ERROR_CHARS);
  assert.ok(worst < 10 * 1024 * 1024, `${worst} bytes`);
});
