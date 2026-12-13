import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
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

/** Validation issues kept in a tool error; the rest are counted, not listed. */
export const MAX_TOOL_ERROR_ISSUES = 20;
/** Upper bound on a tool error message, whatever its issues look like. */
export const MAX_TOOL_ERROR_CHARS = 8_000;

/**
 * Bound a tool error message. The SDK joins every validation issue into one
 * message, and an input under the cap can still yield tens of thousands of
 * issues (each invalid enum value repeats the list of allowed values). A
 * message past the client's stdio buffer (10 MiB by default) makes the client
 * drop the connection instead of showing the error, so keep the first issues
 * and count the rest.
 */
/** Shorten one long issue line, keeping its trailing ` at <path>`. */
function shortenIssueLine(line: string): string {
  if (line.length <= 300) return line;
  const at = line.lastIndexOf(' at ');
  if (at > 0 && line.length - at <= 150) {
    return `${line.slice(0, Math.min(at, 200))}...${line.slice(at)}`;
  }
  return `${line.slice(0, 300)}...`;
}

export function boundToolErrorMessage(message: string): string {
  const lines = message.split('\n');
  const kept = lines.slice(0, MAX_TOOL_ERROR_ISSUES).map(shortenIssueLine);
  let text = kept.join('\n');
  if (text.length > MAX_TOOL_ERROR_CHARS) {
    text = `${text.slice(0, MAX_TOOL_ERROR_CHARS)}\n... (truncated)`;
  }
  // Appended after the length cap so the count of omitted issues always shows.
  if (lines.length > kept.length) {
    text += `\n... and ${lines.length - kept.length} more validation issues`;
  }
  return text;
}

/**
 * Route every tool error result through boundToolErrorMessage. The SDK builds
 * tool error results in McpServer.createToolError, which its type declarations
 * mark private; the createServer tests fail if a future SDK renames it.
 */
function boundToolErrors(server: McpServer): void {
  const internals = server as unknown as { createToolError?: (message: string) => unknown };
  const sdkCreateToolError = internals.createToolError;
  if (typeof sdkCreateToolError !== 'function') {
    console.error('OmniFocus MCP: SDK createToolError not found; tool error messages are not bounded');
    return;
  }
  internals.createToolError = (message: string) =>
    sdkCreateToolError.call(server, boundToolErrorMessage(String(message)));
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
