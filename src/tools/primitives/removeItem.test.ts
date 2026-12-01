import assert from 'node:assert/strict';
import test from 'node:test';
import { generateAppleScript } from './removeItem.js';

test('removeItem treats a supplied id as authoritative and never falls back to name', () => {
  const script = generateAppleScript({ itemType: 'task', id: 'stale-id', name: 'Weekly review' });

  assert.match(script, /flattened task where id = "stale-id"/);
  assert.match(script, /No task found with id: stale-id/);
  assert.doesNotMatch(script, /where name = "Weekly review"/);
});

test('removeItem by name only deletes when exactly one item matches', () => {
  const script = generateAppleScript({ itemType: 'project', name: 'Home' });

  assert.match(script, /set nameMatches to \(every flattened project where name = "Home"\)/);
  assert.match(script, /if nameMatchCount = 1 then/);
  assert.match(script, /Ambiguous project name: Home\. Multiple matches found; please use id\./);
  assert.doesNotMatch(script, /set foundItem to first flattened project where name/);
});

test('removeItem errors when neither id nor name provided', () => {
  const script = generateAppleScript({ itemType: 'task' });
  assert.match(script, /Either id or name must be provided/);
});
