import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createServer, MAX_TOOL_INPUT_ELEMENTS } from './createServer.js';
import { DEAD_RULE_KEYS } from './tools/primitives/perspectiveRuleDsl.js';
import { MAX_TOOL_ERROR_CHARS } from './toolErrors.js';

async function connectedClient(): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer().connect(serverTransport);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientTransport);
  return client;
}

/** The tool error text, whether the SDK throws or returns an isError result. */
async function callError(client: Client, args: Record<string, unknown>): Promise<string> {
  try {
    const result = await client.callTool({ name: 'count_tasks', arguments: args });
    assert.equal(result.isError, true, 'the call must fail validation');
    return String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
  } catch (error) {
    return String((error as Error).message);
  }
}

// GHSA-mrhx-c7xc-m3w5: zod collects one issue per failing array element and only
// checks length early when the schema declares a maximum. The element cap makes
// the SDK refuse an oversized payload before any element is validated. Values are
// deliberately invalid, so no call ever reaches OmniFocus.
test('createServer refuses an oversized tool payload before validating elements', async () => {
  const client = await connectedClient();
  try {
    const oversized = await callError(client, {
      taskStatus: Array.from({ length: MAX_TOOL_INPUT_ELEMENTS + 1 }, () => 0),
    });
    assert.match(oversized, new RegExp(`more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`));

    // Below the cap, ordinary validation still reports the bad values.
    const small = await callError(client, { taskStatus: [0] });
    assert.doesNotMatch(small, /maximum of \d+ elements/);
    assert.match(small, /taskStatus/);
  } finally {
    await client.close();
  }
});

/** The SDK's element count: every array element and object member, recursively. */
function elementCount(value: unknown): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    const children = Array.isArray(node) ? node : Object.values(node);
    count += children.length;
    for (const child of children) if (child !== null && typeof child === 'object') stack.push(child);
  }
  return count;
}

// The largest valid request is a full outline: 200 task nodes, each with every
// field, a repetition rule and 100 tag IDs. It must pass the cap and reach
// validation. An extra unknown argument makes validation (not the cap) reject
// it, so the handler never runs and nothing reaches OmniFocus.
test('the input cap admits a maximal create_project_from_outline request', async () => {
  const node = (index: number) => ({
    name: `Task ${index}`,
    note: 'n',
    tagIds: Array.from({ length: 100 }, (_, tag) => `tag-${tag}`),
    dueDate: '2026-12-31',
    deferDate: '2026-12-01',
    plannedDate: '2026-12-15',
    flagged: true,
    estimatedMinutes: 30,
    sequential: false,
    repetition: { ruleString: 'FREQ=WEEKLY', scheduleType: 'Regularly', anchorDateKey: 'DueDate', catchUpAutomatically: false },
  });
  const args = {
    project: {
      // The tool has no dryRun, so an empty name also fails validation and
      // keeps this from writing even if strict validation ever regressed.
      name: '',
      tasks: Array.from({ length: 200 }, (_, index) => node(index)),
    },
    __rejectBeforeHandler: true,
  };
  const elements = elementCount(args);
  assert.ok(elements > 10_000 && elements < MAX_TOOL_INPUT_ELEMENTS, `outline has ${elements} elements`);

  const client = await connectedClient();
  try {
    let message = '';
    try {
      const result = await client.callTool({ name: 'create_project_from_outline', arguments: args });
      assert.equal(result.isError, true, 'the unknown argument must fail validation');
      message = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      message = String((error as Error).message);
    }
    assert.doesNotMatch(message, /maximum of \d+ elements/);
    assert.match(message, /Unrecognized key/);
  } finally {
    await client.close();
  }
});

// The mutation tools' lists are bounded, so the cap admits every valid
// request to them: tag-name lists hold at most 100 names and batch_add_items
// at most 100 items (the documented batch size). Read filters such as
// tagFilter stay unbounded, and the global cap still applies to them.
test('tag-name lists and batch_add_items are bounded in the published schemas', async () => {
  const client = await connectedClient();
  try {
    const { tools } = await client.listTools();
    const schemaOf = (name: string) => tools.find((tool) => tool.name === name)!.inputSchema as any;
    const bounded: Array<[string, (schema: any) => any]> = [
      ['add_omnifocus_task.tags', (s) => s.properties.tags],
      ['add_project.tags', (s) => s.properties.tags],
      ['edit_item.addTags', (s) => s.properties.addTags],
      ['edit_item.removeTags', (s) => s.properties.removeTags],
      ['edit_item.replaceTags', (s) => s.properties.replaceTags],
      ['batch_add_items.items', (s) => s.properties.items],
      ['batch_add_items.items[].tags', (s) => s.properties.items.items.properties.tags],
      ['batch_edit_items.items[].addTags', (s) => s.properties.items.items.properties.addTags],
      ['batch_edit_items.items[].removeTags', (s) => s.properties.items.items.properties.removeTags],
      ['batch_edit_items.items[].replaceTags', (s) => s.properties.items.items.properties.replaceTags],
    ];
    for (const [label, pick] of bounded) {
      const tool = label.split('.')[0];
      assert.equal(pick(schemaOf(tool))?.maxItems, 100, label);
    }
  } finally {
    await client.close();
  }
});

test('a maximal batch_edit_items request passes the cap and reaches validation', async () => {
  const item = (index: number) => ({
    taskId: `task-${index}`,
    name: `Task ${index}`,
    note: 'n',
    dueDate: '2026-12-31',
    deferDate: '2026-12-01',
    plannedDate: '2026-12-15',
    flagged: true,
    estimatedMinutes: 30,
    addTags: Array.from({ length: 100 }, (_, tag) => `add-${tag}`),
    removeTags: Array.from({ length: 100 }, (_, tag) => `remove-${tag}`),
  });
  // The unknown argument makes validation reject the call, so the handler never runs.
  // dryRun and the unknown key each keep this from writing, even if strict
  // validation ever regressed.
  const args = { items: Array.from({ length: 100 }, (_, index) => item(index)), dryRun: true, __rejectBeforeHandler: true };
  const elements = elementCount(args);
  assert.ok(elements > 20_000 && elements < MAX_TOOL_INPUT_ELEMENTS, `batch edit has ${elements} elements`);

  const client = await connectedClient();
  try {
    let message = '';
    try {
      const result = await client.callTool({ name: 'batch_edit_items', arguments: args });
      assert.equal(result.isError, true);
      message = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      message = String((error as Error).message);
    }
    assert.doesNotMatch(message, /maximum of \d+ elements/);
    assert.match(message, /Unrecognized key/);
  } finally {
    await client.close();
  }
});

// A saved perspective's reference lists have no bound, so manage_perspectives
// get can return a large rule document that update must accept back unchanged.
// The unknown argument makes validation reject the call before any write.
test('the input cap admits a large saved perspective sent back to update', async () => {
  const refs = Array.from({ length: 17_000 }, (_, index) => ({ id: `tag-${index}`, name: `Tag ${index}` }));
  const args = {
    action: 'update',
    name: 'Large perspective',
    rules: { match: 'any', rules: [{ type: 'tagged-any', refs }] },
    // dryRun and the unknown key each keep this from writing, even if strict
    // validation ever regressed.
    dryRun: true,
    __rejectBeforeHandler: true,
  };
  const elements = elementCount(args);
  assert.ok(elements > 50_000 && elements < MAX_TOOL_INPUT_ELEMENTS, `perspective update has ${elements} elements`);

  const client = await connectedClient();
  try {
    let message = '';
    try {
      const result = await client.callTool({ name: 'manage_perspectives', arguments: args });
      assert.equal(result.isError, true);
      message = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      message = String((error as Error).message);
    }
    assert.doesNotMatch(message, /maximum of \d+ elements/);
    assert.match(message, /Unrecognized key/);
  } finally {
    await client.close();
  }
});

// The SDK joins every validation issue into one message. 35,000 rules with an
// unknown type stay under the input cap but produce one issue each, listing
// every allowed rule type; unbounded, the message passes the client's 10 MiB
// stdio buffer and the client drops the connection. dryRun keeps it from writing.
test('createServer bounds a tool error with many validation issues', async () => {
  const args = {
    action: 'update',
    name: 'x',
    rules: { match: 'any', rules: Array.from({ length: 35_000 }, () => ({ type: 'bogus' })) },
    dryRun: true,
  };
  assert.ok(elementCount(args) < MAX_TOOL_INPUT_ELEMENTS);

  const client = await connectedClient();
  try {
    let message = '';
    try {
      const result = await client.callTool({ name: 'manage_perspectives', arguments: args });
      assert.equal(result.isError, true);
      message = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      message = String((error as Error).message);
    }
    assert.ok(message.length <= MAX_TOOL_ERROR_CHARS + 100, `error is ${message.length} characters`);
    assert.match(message, /at rules\.rules\[0\]\.type/);
    assert.match(message, /and \d+ more validation issues/);
  } finally {
    await client.close();
  }
});

/** The text of a failed tool call, whether the SDK throws or returns isError. */
async function errorText(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true, `${name} must fail`);
    return String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
  } catch (error) {
    return String((error as Error).message);
  }
}

// A quoted unknown key keeps its line break. Counting lines let one multi-line
// key exhaust the issue budget and misreport the omitted count; issues are now
// counted from zod's structured list and kept on one line each. The invalid
// type keeps the call from ever creating a task.
test('a multi-line unknown key counts as one validation issue', async () => {
  const client = await connectedClient();
  try {
    const key = Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n');
    const message = await errorText(client, 'batch_add_items', {
      items: [{ type: 'bogus', name: 'x', [key]: true }],
    });
    assert.doesNotMatch(message, /more validation issues/);
    assert.match(message, /line 0\\nline 1/);
    assert.match(message, /at items\[0\]/);
  } finally {
    await client.close();
  }
});

// A handler's own isError result bypassed the SDK's error path. A dry-run update
// whose raw rules each carry dead native keys passes the schema, and the rule
// validator then reported every error at once. dryRun keeps it from writing.
test('a handler error for a large invalid rule document stays bounded', async () => {
  const native = Object.fromEntries(DEAD_RULE_KEYS.map((key) => [key, true]));
  const message = await (async () => {
    const client = await connectedClient();
    try {
      return await errorText(client, 'manage_perspectives', {
        action: 'update',
        name: 'x',
        dryRun: true,
        rules: { match: 'any', rules: Array.from({ length: 5_000 }, () => ({ type: 'raw', native })) },
      });
    } finally {
      await client.close();
    }
  })();
  assert.ok(message.length <= MAX_TOOL_ERROR_CHARS + 100, `error is ${message.length} characters`);
  assert.match(message, /more rule errors/);
});

// arguments is optional in tools/call. The SDK validates `args ?? {}`; the
// bounded replacement first passed undefined, so a call without arguments to a
// tool whose arguments are all optional failed validation instead of running
// with its defaults. A stand-in tool keeps this from touching OmniFocus.
test('a tool call without arguments validates as an empty object', async () => {
  const { z } = await import('zod');
  const server = createServer();
  let received: unknown = 'not called';
  server.registerTool(
    'test_all_optional',
    { description: 'test', inputSchema: z.strictObject({ limit: z.number().optional() }) },
    async (args: unknown) => {
      received = args;
      return { content: [{ type: 'text' as const, text: 'ok' }] };
    },
  );
  server.registerTool(
    'test_required',
    { description: 'test', inputSchema: z.strictObject({ id: z.string() }) },
    async () => ({ content: [{ type: 'text' as const, text: 'ran' }] }),
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientTransport);
  try {
    const ok = await client.callTool({ name: 'test_all_optional' });
    assert.notEqual(ok.isError, true, JSON.stringify(ok.content));
    assert.deepEqual(received, {});

    const missing = await errorText(client, 'test_required', {});
    assert.match(missing, /Input validation error/);
    let noArgs = '';
    try {
      const result = await client.callTool({ name: 'test_required' });
      assert.equal(result.isError, true);
      noArgs = String((result.content as Array<{ text?: string }>)[0]?.text ?? '');
    } catch (error) {
      noArgs = String((error as Error).message);
    }
    assert.match(noArgs, /Input validation error/);
  } finally {
    await client.close();
  }
});

// zod 4.6.7's async object parser hands every collected issue to one push
// call, which overflowed the stack past roughly 140,000 issues: 99,000 empty
// rules (two issues each, under the input cap) returned a bare stack error
// with no paths. Input is now parsed synchronously. dryRun keeps it from writing.
test('a very broad malformed rule array still gets a bounded validation message', async () => {
  const args = {
    action: 'update',
    name: 'x',
    dryRun: true,
    rules: { match: 'any', rules: Array.from({ length: 99_000 }, () => ({})) },
  };
  assert.ok(elementCount(args) < MAX_TOOL_INPUT_ELEMENTS);
  const client = await connectedClient();
  try {
    const message = await errorText(client, 'manage_perspectives', args);
    assert.doesNotMatch(message, /Maximum call stack/);
    assert.match(message, /Input validation error/);
    assert.match(message, /at rules\.rules\[0\]/);
    assert.match(message, /and 197980 more validation issues/);
  } finally {
    await client.close();
  }
});

// The synchronous parser still overflowed when the broad malformed array sat
// inside a group, because each element's issues are pushed in one call. That
// RangeError now becomes a bounded validation error. dryRun keeps it from writing.
test('a broad malformed rule array inside a group still gets a bounded validation error', async () => {
  const args = {
    action: 'update',
    name: 'x',
    dryRun: true,
    rules: { match: 'any', rules: [{ match: 'any', rules: Array.from({ length: 99_000 }, () => ({})) }] },
  };
  assert.ok(elementCount(args) < MAX_TOOL_INPUT_ELEMENTS);
  const client = await connectedClient();
  try {
    const message = await errorText(client, 'manage_perspectives', args);
    assert.doesNotMatch(message, /Maximum call stack/);
    assert.match(message, /Input validation error/);
    assert.ok(message.length <= MAX_TOOL_ERROR_CHARS);
  } finally {
    await client.close();
  }
});
