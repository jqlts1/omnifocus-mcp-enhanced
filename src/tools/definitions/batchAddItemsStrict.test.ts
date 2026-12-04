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
