import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { registerPrompts } from '../context/prompts.js';
import { registerResources } from '../context/resources.js';
import { registerTools } from './registerTools.js';

/**
 * The READMEs advertise counts for tools, prompts, and resources. Those numbers
 * drifted before: the surface line claimed five prompts for several releases
 * while the server registered six, because `task_health_scan` was added without
 * touching the docs. Derive the counts from the server and assert the docs match.
 */

interface CountedServer {
  registerTool: (name: string) => void;
  registerPrompt: (name: string) => void;
  registerResource: (name: string) => void;
}

function countRegistrations(): {
  tools: number;
  toolsWithOutputSchema: number;
  prompts: number;
  resources: number;
} {
  let tools = 0;
  let toolsWithOutputSchema = 0;
  let prompts = 0;
  let resources = 0;

  const server = {
    registerTool: (_name: string, config?: { outputSchema?: unknown }) => {
      tools += 1;
      if (config && 'outputSchema' in config) toolsWithOutputSchema += 1;
    },
    registerPrompt: () => {
      prompts += 1;
    },
    registerResource: () => {
      resources += 1;
    },
  } as unknown as CountedServer;

  // The register functions take an McpServer; this stand-in only counts calls.
  registerTools(server as never);
  registerPrompts(server as never);
  registerResources(server as never);

  return { tools, toolsWithOutputSchema, prompts, resources };
}

function readDoc(name: string): string {
  // Compiled to dist/tools/, so the repo root is two levels up.
  return readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8');
}

test('both READMEs advertise the counts the server actually registers', () => {
  const counts = countRegistrations();

  const english = readDoc('README.md');
  const chinese = readDoc('README.zh.md');

  assert.match(
    english,
    new RegExp(
      `\\*\\*${counts.tools} tools \\(${counts.toolsWithOutputSchema} with structured output\\), ${counts.prompts} prompts, ${counts.resources} resources\\*\\*`,
    ),
    'README.md surface line must match the registered counts',
  );

  assert.match(
    chinese,
    new RegExp(
      `\\*\\*${counts.tools} 个工具（其中 ${counts.toolsWithOutputSchema} 个带结构化输出）、${counts.prompts} 个 Prompts、${counts.resources} 个 Resources\\*\\*`,
    ),
    'README.zh.md surface line must match the registered counts',
  );

  assert.match(
    english,
    new RegExp(`${counts.prompts} guided workflows`),
    'README.md prompt bullet must match the registered prompt count',
  );
  assert.match(
    chinese,
    new RegExp(`${counts.prompts} 个引导式工作流`),
    'README.zh.md prompt bullet must match the registered prompt count',
  );
});

test('the tool reference heading matches the registered tool count', () => {
  const counts = countRegistrations();

  assert.match(
    readDoc('README.md'),
    new RegExp(`Complete Tool Reference — ${counts.tools} Tools`),
  );
  assert.match(
    readDoc('README.zh.md'),
    new RegExp(`完整工具参考——${counts.tools} 个工具`),
  );
});

// The tarball ships README.md and README.zh.md but not docs/, so a relative link
// into docs/ is dead for anyone reading the README inside node_modules.
test('the READMEs link into docs with absolute URLs, not relative paths', () => {
  for (const name of ['README.md', 'README.zh.md']) {
    const relative = readDoc(name).match(/\]\(docs\/[^)]+\)/g);
    assert.equal(
      relative,
      null,
      `${name} must not link into docs/ with a relative path: ${relative?.join(', ')}`,
    );
  }
});

// The structured-output table and capability rows said 11 after v2.4.0 added
// output schemas to five more tools. Tie every advertised count to the server.
test('structured-output counts in the READMEs and cookbooks match the server', () => {
  const counts = countRegistrations();
  const withSchema = counts.toolsWithOutputSchema;
  const textOnly = counts.tools - withSchema;

  assert.match(readDoc('README.md'), new RegExp(`Structured output\\*\\* \\| ${withSchema} tools return`));
  assert.match(readDoc('README.zh.md'), new RegExp(`结构化输出\\*\\* \\| ${withSchema} 个工具`));

  const cookbook = readDoc('docs/cookbook.md');
  assert.match(cookbook, new RegExp(`${withSchema} of the ${counts.tools} tools return MCP`));
  assert.match(cookbook, new RegExp(`The remaining ${textOnly} tools still return text only`));
  const cookbookZh = readDoc('docs/cookbook.zh.md');
  assert.match(cookbookZh, new RegExp(`${counts.tools} 个工具中有 ${withSchema} 个`));
  assert.match(cookbookZh, new RegExp(`其余 ${textOnly} 个工具仍然只返回文本`));

  // Every tool with an output schema has a row in the payload table.
  for (const [name, doc, heading] of [
    ['docs/cookbook.md', cookbook, '## 📤 Structured Output'],
    ['docs/cookbook.zh.md', cookbookZh, '## 📤 结构化输出'],
  ]) {
    const start = doc.indexOf(heading);
    assert.ok(start >= 0, `${name} must keep its structured-output section`);
    const table = doc.slice(start).split('\n\n').find((block) => block.startsWith('|')) ?? '';
    const rows = table.split('\n').filter((line) => /^\| `[a-z_]+` \|/.test(line));
    assert.equal(rows.length, withSchema, `${name} structured-output table must list ${withSchema} tools`);
  }
});

// The cursor fingerprint binds subtask expansion, so the cookbooks must not
// tell callers they can change task-tree rendering between pages.
test('cookbooks describe subtask expansion as bound to the filter_tasks cursor', () => {
  const english = readDoc('docs/cookbook.md');
  assert.doesNotMatch(english, /task-tree rendering may change between pages/);
  assert.match(english, /`showSubtasks`, and `maxSubtaskDepth` while expansion is on, decide which matches are paginated/);
  const chinese = readDoc('docs/cookbook.zh.md');
  assert.doesNotMatch(chinese, /翻页时可以修改 `limit`、`outputMode` 和任务树展示参数/);
  assert.match(chinese, /`showSubtasks`（以及展开时的 `maxSubtaskDepth`）决定哪些匹配项参与分页/);
});

// The text-only paragraph must name exactly the tools that have no output
// schema, and must not promise that every creation returns an ID as data.
test('cookbooks name exactly the text-only tools', () => {
  const textOnly: string[] = [];
  registerTools({
    registerTool: (name: string, config?: { outputSchema?: unknown }) => {
      if (!(config && 'outputSchema' in config)) textOnly.push(name);
    },
  } as never);

  for (const name of ['docs/cookbook.md', 'docs/cookbook.zh.md']) {
    const doc = readDoc(name);
    const start = doc.search(/The remaining \d+ tools|其余 \d+ 个工具/);
    assert.ok(start >= 0, `${name} must keep its text-only paragraph`);
    const paragraph = doc.slice(start, doc.indexOf('\n\n', start));
    const named = [...new Set(paragraph.match(/`[a-z_]+`/g)?.map((t) => t.slice(1, -1)) ?? [])]
      .filter((t) => t !== 'add');
    assert.deepEqual(named.sort(), textOnly.slice().sort(), `${name} text-only list`);
    assert.doesNotMatch(paragraph, /Every tool that creates an object|所有创建对象的工具/);
  }
});

// The text-only paragraph used to claim every single-item write states the ID
// it affected; only append_to_note does. Keep the docs to what the text says.
test('cookbooks do not promise IDs in single-item write text', () => {
  for (const name of ['docs/cookbook.md', 'docs/cookbook.zh.md']) {
    const doc = readDoc(name);
    assert.doesNotMatch(doc, /whose text states the ID they\s+affected/, name);
    assert.doesNotMatch(doc, /其文本写明了受影响的 ID/, name);
  }
});

// batch_add_items reports items that exist after a later step failed; the
// payload table must list the fields that carry that.
test('cookbooks document the batch_add_items created fields', () => {
  assert.match(readDoc('docs/cookbook.md'), /\| `batch_add_items` \| `addedCount`, `createdCount`, `failedCount`/);
  assert.match(readDoc('docs/cookbook.zh.md'), /\| `batch_add_items` \| `addedCount`、`createdCount`、`failedCount`/);
});
