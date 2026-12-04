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
 * Each validation issue costs about 0.5 KB of heap, so a malformed payload at
 * the cap costs roughly 130 MB and a tenth of a second before it is rejected.
 * Valid requests stay well inside it: a full create_project_from_outline call
 * is about 23,000 elements, a full batch_edit_items call about 21,000, and a
 * saved perspective's rule document, whose reference lists have no bound, can
 * carry tens of thousands of references and still be sent back unchanged.
 */
export const MAX_TOOL_INPUT_ELEMENTS = 250_000;

export function createServer(): McpServer {
  const server = new McpServer(
    {
      name: 'OmniFocus MCP',
      version: getPackageVersion(),
    },
    { maxToolInputElements: MAX_TOOL_INPUT_ELEMENTS },
  );

  registerTools(server);

  // Register prompts (guided review workflows) and resources (live snapshots)
  registerPrompts(server);
  registerResources(server);

  return server;
}
