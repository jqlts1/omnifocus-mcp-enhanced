import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { normalizeObjectSchema, safeParse, safeParseAsync } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { boundErrorText, formatValidationIssues } from './toolErrors.js';
import { getPackageVersion } from './version.js';

import { registerPrompts } from './context/prompts.js';
import { registerResources } from './context/resources.js';
import { registerTools } from './tools/registerTools.js';

/**
 * Largest combined number of array elements and object members one tools/call
 * may carry. The SDK enforces it before validation, so an oversized payload is
 * refused up front instead of producing one validation issue per element: zod
 * only checks an array's length early when the schema declares a maximum.
 *
 * Measured with zod 4.6.7, the worst malformed payload at the cap is a rule
 * document for manage_perspectives (two issues per node), at roughly 200 MB of
 * heap and a fifth of a second before it is rejected; a simple malformed array
 * costs about 60 MB. Valid requests stay well inside it: a full
 * create_project_from_outline call is about 23,000 elements, a full
 * batch_edit_items call about 21,000, and a saved perspective's rule document,
 * whose reference lists have no bound, fits with about 33,000 references.
 */
export const MAX_TOOL_INPUT_ELEMENTS = 100_000;

/** The SDK's element count: every array element and object member, recursively. */
function inputElementCount(value: unknown, max: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    const children = Array.isArray(node) ? node : Object.values(node as Record<string, unknown>);
    for (const child of children) {
      if (++count > max) return count;
      if (child !== null && typeof child === 'object') stack.push(child);
    }
  }
  return count;
}

/**
 * Parse tool input synchronously when possible. zod 4.6.7's async object
 * parser hands every collected issue to a single push call, which overflows
 * the call stack past roughly 140,000 issues (70,000 empty perspective rules,
 * well under the input cap). The synchronous parser handles a flat array of
 * that size, but it still overflows when such an array sits inside another
 * element, because each element's issues are pushed in one call too; the
 * caller handles that RangeError. No tool schema here has async refinements,
 * but a schema that does is still parsed asynchronously.
 */
async function parseToolInput(schema: unknown, input: unknown) {
  try {
    return safeParse(schema as never, input);
  } catch (error) {
    if (error instanceof Error && /async|Promise/i.test(error.message)) {
      return safeParseAsync(schema as never, input);
    }
    throw error;
  }
}

type ToolInputValidator = (
  tool: { inputSchema?: unknown },
  args: unknown,
  toolName: string,
) => Promise<unknown>;

/**
 * Bound every tool error the server returns. The SDK's validateToolInput and
 * createToolError are marked private in its type declarations, so they are
 * replaced on this server instance; the createServer tests fail if a future
 * SDK renames them.
 *
 * Input validation is reimplemented with the same element cap and parse, but
 * the message is built from zod's structured issues by formatValidationIssues
 * instead of joining every issue: 35,000 bad rules otherwise yield a 15 MB
 * message. createToolError then caps any remaining error text by length only,
 * so runtime errors are not relabelled as validation issues.
 */
function boundToolErrors(server: McpServer): void {
  const internals = server as unknown as {
    validateToolInput?: ToolInputValidator;
    createToolError?: (message: string) => unknown;
  };
  const sdkCreateToolError = internals.createToolError;
  if (typeof internals.validateToolInput !== 'function' || typeof sdkCreateToolError !== 'function') {
    console.error('OmniFocus MCP: SDK validation hooks not found; tool error messages are not bounded');
    return;
  }

  internals.validateToolInput = async (tool, args, toolName) => {
    if (inputElementCount(args, MAX_TOOL_INPUT_ELEMENTS) > MAX_TOOL_INPUT_ELEMENTS) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid arguments for tool ${toolName}: arguments contain more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
      );
    }
    if (!tool.inputSchema) return undefined;
    const schema = normalizeObjectSchema(tool.inputSchema as never) ?? tool.inputSchema;
    // Like the SDK: a tools/call may omit arguments, which means an empty object.
    let result: Awaited<ReturnType<typeof parseToolInput>>;
    try {
      result = await parseToolInput(schema, args ?? {});
    } catch (error) {
      // zod exhausted the stack collecting issues: the arguments are malformed
      // throughout. Report that as a bounded validation error rather than a
      // bare stack error; there are too many issues to list paths.
      if (error instanceof RangeError) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `Input validation error: Invalid arguments for tool ${toolName}: too many validation issues to list; check that every element matches the tool's input schema`,
        );
      }
      throw error;
    }
    if (!result.success) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Input validation error: Invalid arguments for tool ${toolName}: ${formatValidationIssues((result.error as { issues: Parameters<typeof formatValidationIssues>[0] }).issues)}`,
      );
    }
    return result.data;
  };

  internals.createToolError = (message: string) =>
    sdkCreateToolError.call(server, boundErrorText(String(message)));
}

export function createServer(): McpServer {
  const server = new McpServer(
    {
      name: 'OmniFocus MCP',
      version: getPackageVersion(),
    },
    { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
  );
  boundToolErrors(server);

  registerTools(server);

  // Register prompts (guided review workflows) and resources (live snapshots)
  registerPrompts(server);
  registerResources(server);

  return server;
}
