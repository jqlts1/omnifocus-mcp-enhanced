import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler, schema } from './getTasks.js';
import { getCustomPerspectiveTasks } from '../primitives/getCustomPerspectiveTasks.js';
import { getTasksByTag } from '../primitives/getTasksByTag.js';

const extra = undefined as never;

function stubTask(id: string) {
  return { id, name: `Task ${id}` };
}

function stubDependencies() {
  const calls: Array<{ method: string; args: unknown }> = [];
  return {
    calls,
    dependencies: {
      getInboxTasks: async (args: unknown) => {
        calls.push({ method: 'inbox', args });
        return { tasks: [stubTask('inbox-1')], text: 'inbox result' };
      },
      getFlaggedTasks: async (args: unknown) => {
        calls.push({ method: 'flagged', args });
        return { tasks: [stubTask('flagged-1')], text: 'flagged result' };
      },
      getForecastTasks: async (args: unknown) => {
        calls.push({ method: 'forecast', args });
        return {
          tasks: [stubTask('forecast-1')],
          groups: [{ date: '2026-08-04', tasks: [stubTask('forecast-1')] }],
          text: 'forecast result',
        };
      },
      getTasksByTag: async (args: unknown) => {
        calls.push({ method: 'tag', args });
        return {
          tasks: [stubTask('tag-1')],
          matchedTags: ['Work'],
          availableTags: [],
          text: 'tag result',
        };
      },
      getCustomPerspectiveTasks: async (args: unknown) => {
        calls.push({ method: 'custom', args });
        return {
          tasks: [stubTask('custom-1')],
          totalCount: 1,
          text: 'custom result',
        };
      },
    },
  };
}

test('get_tasks schema enforces source-specific arguments', () => {
  assert.equal(schema.safeParse({ source: 'tag' }).success, false);
  assert.equal(
    schema.safeParse({ source: 'custom', perspectiveName: 'Today' }).success,
    true,
  );
  assert.equal(
    schema.safeParse({ source: 'inbox', tagName: 'Work' }).success,
    false,
  );
  assert.equal(schema.safeParse({ source: 'forecast', days: 0 }).success, false);
});

test('get_tasks routes each source with normalized defaults', async () => {
  const { calls, dependencies } = stubDependencies();
  const handler = createHandler(dependencies);

  const scenarios = [
    { source: 'inbox' as const },
    { source: 'flagged' as const, projectFilter: 'Client' },
    { source: 'forecast' as const, days: 14, includeDeferredOnly: true },
    { source: 'tag' as const, tagName: 'Work', exactMatch: true },
    {
      source: 'custom' as const,
      perspectiveName: 'Today',
      displayMode: 'flat' as const,
      limit: 25,
    },
  ];

  for (const scenario of scenarios) {
    const result = await handler(scenario, extra);
    assert.equal('isError' in result, false);
  }

  assert.deepEqual(calls, [
    {
      method: 'inbox',
      args: {
        hideCompleted: true,
        showSubtasks: false,
        maxSubtaskDepth: undefined,
      },
    },
    {
      method: 'flagged',
      args: {
        hideCompleted: true,
        projectFilter: 'Client',
        showSubtasks: false,
        maxSubtaskDepth: undefined,
      },
    },
    {
      method: 'forecast',
      args: {
        days: 14,
        hideCompleted: true,
        includeDeferredOnly: true,
        showSubtasks: false,
        maxSubtaskDepth: undefined,
      },
    },
    {
      method: 'tag',
      args: {
        tagName: 'Work',
        hideCompleted: true,
        exactMatch: true,
        showSubtasks: false,
        maxSubtaskDepth: undefined,
      },
    },
    {
      method: 'custom',
      args: {
        perspectiveName: 'Today',
        hideCompleted: true,
        limit: 25,
        displayMode: 'flat',
        showHierarchy: false,
        groupByProject: true,
      },
    },
  ]);
});

test('get_tasks returns validation errors before invoking a primitive', async () => {
  const { calls, dependencies } = stubDependencies();
  const handler = createHandler(dependencies);

  const result = await handler({ source: 'tag' }, extra);

  assert.equal('isError' in result && result.isError, true);
  assert.match(result.content[0].text, /tagName is required/);
  assert.deepEqual(calls, []);
});

// Regression: the custom primitive caught its own failure and returned an empty
// read, so a mistyped perspective name looked like an empty perspective.
test('get_tasks custom source reports a failed perspective read as isError', async () => {
  const { dependencies } = stubDependencies();
  const handler = createHandler({
    ...dependencies,
    getCustomPerspectiveTasks: (options) =>
      getCustomPerspectiveTasks(options, async () => ({
        success: false,
        error: 'Perspective not found: Todya',
      })),
  });

  const result = await handler({ source: 'custom', perspectiveName: 'Todya' }, extra);

  assert.equal('isError' in result && result.isError, true);
  assert.equal('structuredContent' in result, false);
  assert.match(result.content[0].text, /Perspective not found: Todya/);
});

test('get_tasks tag source leaves out availableTags when tasks matched', async () => {
  const { dependencies } = stubDependencies();
  const handler = createHandler({
    ...dependencies,
    getTasksByTag: (options) =>
      getTasksByTag(options, async () => ({
        tasks: [{ id: 'tag-1', name: 'Tagged' }],
        matchedTags: ['Work'],
        availableTags: ['Home', 'Work', 'Errands'],
      })),
  });

  const result = await handler({ source: 'tag', tagName: 'Work' }, extra);

  assert.ok('structuredContent' in result);
  assert.equal('availableTags' in result.structuredContent, false);
  assert.deepEqual((result.structuredContent as Record<string, unknown>).matchedTags, ['Work']);
});

test('get_tasks custom source returns success for an existing empty perspective', async () => {
  const { dependencies } = stubDependencies();
  const handler = createHandler({
    ...dependencies,
    getCustomPerspectiveTasks: (options) =>
      getCustomPerspectiveTasks(options, async () => ({ success: true, taskMap: {}, count: 0 })),
  });

  const result = await handler({ source: 'custom', perspectiveName: 'Today' }, extra);

  assert.equal('isError' in result, false);
  assert.ok('structuredContent' in result);
  assert.deepEqual(result.structuredContent.tasks, []);
  assert.equal(result.structuredContent.count, 0);
});
