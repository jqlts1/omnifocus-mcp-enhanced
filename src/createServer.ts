import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getPackageVersion } from './version.js';

import { registerPrompts } from './context/prompts.js';
import { registerResources } from './context/resources.js';
import { registerTools } from './tools/registerTools.js';

/**
 * Largest combined number of array elements and object members one tools/call
 * may carry. The SDK enforces it before validation, so an oversized payload is
 * refused up front instead of producing one validation issue per element: zod
 * only checks an array's length early when the schema declares a maximum. The
 * largest valid request is a full create_project_from_outline call: 200 task
 * nodes, each with every field, a repetition rule and 100 tag IDs, which is
 * about 24,000 elements. The cap leaves room above that while keeping a
 * malicious payload far below the size that exhausts memory.
 */
export const MAX_TOOL_INPUT_ELEMENTS = 50_000;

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
