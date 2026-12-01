import assert from 'node:assert/strict';
import test from 'node:test';
import * as dumpDatabaseModule from './dumpDatabase.js';

// Read through the namespace so this file still builds against a module that
// lacks the validator, and fails at run time instead.
const assertDumpData = (dumpDatabaseModule as any).assertDumpData as (data: unknown) => unknown;

const emptyExport = {
  exportDate: '2026-12-01T00:00:00.000Z',
  tasks: [],
  projects: {},
  folders: {},
  tags: {},
};

test('assertDumpData surfaces a denied Automation permission from the JXA wrapper', () => {
  assert.equal(typeof assertDumpData, 'function');
  assert.throws(
    () => assertDumpData({ error: 'Not authorized to send Apple events to OmniFocus. (-1743)' }),
    /Not authorized to send Apple events/,
  );
});

test('assertDumpData surfaces a failure reported by the OmniJS export', () => {
  assert.equal(typeof assertDumpData, 'function');
  assert.throws(
    () => assertDumpData({ success: false, error: 'Error exporting database: boom' }),
    /Error exporting database: boom/,
  );
});

test('assertDumpData rejects unparseable output, missing data, and partial exports', () => {
  assert.equal(typeof assertDumpData, 'function');
  assert.throws(() => assertDumpData('execution error: OmniFocus got an error'), /unexpected output/);
  assert.throws(() => assertDumpData(null), /no data/);
  assert.throws(() => assertDumpData({ tasks: [] }), /incomplete database/);
});

test('assertDumpData accepts a successful export even when it is empty', () => {
  assert.equal(typeof assertDumpData, 'function');
  assert.equal(assertDumpData(emptyExport), emptyExport);
});
