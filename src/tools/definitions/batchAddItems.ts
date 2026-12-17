import { z } from 'zod';
import {
  batchAddItems,
  BatchAddItemsParams,
} from '../primitives/batchAddItems.js';
import type { ToolHandlerExtra } from './toolHandler.js';

/**
 * Longest item name accepted. The reply repeats every name in its text and its
 * structured content, so an unbounded one could push a partly successful reply
 * past the client's 10 MiB message buffer and drop the connection after items
 * were created. 100 items at this limit, with their errors, stay below it.
 */
export const MAX_ITEM_NAME_CHARS = 4_000;

export const schema = z.object({
  items: z
    .array(
      // Strict, like every other tool input object: zod 4 publishes a default
      // (strip) object without additionalProperties: false, so a misspelled
      // item field would otherwise be dropped instead of rejected.
      z.strictObject({
        type: z
          .enum(['task', 'project'])
          .describe("Type of item to add ('task' or 'project')"),
        name: z.string().max(MAX_ITEM_NAME_CHARS).describe('The name of the item'),
        note: z.string().optional().describe('Additional notes for the item'),
        dueDate: z
          .string()
          .optional()
          .describe('The due date in ISO format (YYYY-MM-DD or full ISO date)'),
        deferDate: z
          .string()
          .optional()
          .describe(
            'The defer date in ISO format (YYYY-MM-DD or full ISO date)',
          ),
        plannedDate: z
          .string()
          .optional()
          .describe(
            'The planned date in ISO format (YYYY-MM-DD or full ISO date)',
          ),
        flagged: z
          .boolean()
          .optional()
          .describe('Whether the item is flagged or not'),
        estimatedMinutes: z
          .number()
          .optional()
          .describe('Estimated time to complete the item, in minutes'),
        tags: z
          .array(z.string())
          .max(100)
          .optional()
          .describe('Tags to assign to the item'),

        // Task-specific properties
        projectName: z
          .string()
          .optional()
          .describe(
            'For tasks: The project name for top-level tasks. Omit this when parentTaskId or parentTaskName is set.',
          ),
        parentTaskId: z
          .string()
          .optional()
          .describe(
            'For tasks: The parent task ID for subtasks. When this is set, do not also provide projectName.',
          ),
        parentTaskName: z
          .string()
          .optional()
          .describe(
            'For tasks: The parent task name for subtasks. Subtasks inherit project from their parent, so do not also provide projectName.',
          ),

        // Project-specific properties
        folderName: z
          .string()
          .optional()
          .describe(
            'For projects: The name of the folder to add the project to',
          ),
        sequential: z
          .boolean()
          .optional()
          .describe(
            'For projects: Whether tasks in the project should be sequential',
          ),
      }),
    )
    .max(100)
    .describe('Array of items (tasks or projects) to add, at most 100'),
});

/**
 * Success shape only. A failure returns `isError: true`, which the SDK exempts
 * from output validation.
 *
 * Unlike the other batch tools this one reports partial success, so each entry
 * carries its own `success` flag and either an `id` or an `error`.
 */
export const outputSchema = z.object({
  addedCount: z.number().int(),
  failedCount: z.number().int(),
  results: z
    .array(
      z.object({
        type: z.enum(['task', 'project']),
        name: z.string(),
        success: z.boolean(),
        id: z
          .string()
          .nullable()
          .describe('Stable ID of the created object, null when it failed'),
        error: z.string().nullable(),
      }),
    )
    .describe('One entry per requested item, in request order'),
});

export async function handler(
  args: z.infer<typeof schema>,
  extra: ToolHandlerExtra,
) {
  try {
    // Call the batchAddItems function
    const result = await batchAddItems(args.items as BatchAddItemsParams[]);

    if (result.success) {
      const successCount = result.results.filter((r) => r.success).length;
      const failureCount = result.results.filter((r) => !r.success).length;

      let message = `✅ Successfully added ${successCount} items.`;

      if (failureCount > 0) {
        message += ` ⚠️ Failed to add ${failureCount} items.`;
      }

      // Include details about added items
      const details = result.results
        .map((item, index) => {
          if (item.success) {
            const itemType = args.items[index].type;
            const itemName = args.items[index].name;
            return `- ✅ ${itemType}: "${itemName}" (id: ${item.id})`;
          } else {
            const itemType = args.items[index].type;
            const itemName = args.items[index].name;
            return `- ❌ ${itemType}: "${itemName}" - Error: ${item.error}`;
          }
        })
        .join('\n');

      return {
        content: [
          {
            type: 'text' as const,
            text: `${message}\n\n${details}`,
          },
        ],
        structuredContent: {
          addedCount: successCount,
          failedCount: failureCount,
          results: result.results.map((item, index) => ({
            type: args.items[index].type,
            name: args.items[index].name,
            success: item.success === true,
            id: item.id ?? null,
            error: item.error ?? null,
          })),
        },
      };
    } else {
      // Batch operation failed completely
      return {
        content: [
          {
            type: 'text' as const,
            text: `Failed to process batch operation: ${result.error}`,
          },
        ],
        isError: true,
      };
    }
  } catch (err: unknown) {
    const error = err as Error;
    console.error(`Tool execution error: ${error.message}`);
    return {
      content: [
        {
          type: 'text' as const,
          text: `Error processing batch operation: ${error.message}`,
        },
      ],
      isError: true,
    };
  }
}
