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
 * largest documented request (100 batch items with their fields and tags) is
 * a few thousand elements.
 */
export const MAX_TOOL_INPUT_ELEMENTS = 10_000;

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
