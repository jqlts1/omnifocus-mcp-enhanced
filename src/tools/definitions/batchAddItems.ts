import { z } from 'zod';
import {
  batchAddItems,
  BatchAddItemsParams,
} from '../primitives/batchAddItems.js';
import type { ToolHandlerExtra } from './toolHandler.js';

export const schema = z.object({
  items: z
    .array(
      z.object({
        type: z
          .enum(['task', 'project'])
          .describe("Type of item to add ('task' or 'project')"),
        name: z.string().describe('The name of the item'),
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
    .describe('Array of items (tasks or projects) to add'),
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
      // Every item failed. Report each item's reason; the overall error is only
      // set when the batch failed before producing per-item results.
      const itemFailures = result.results
        .map((item, index) => {
          const requested = args.items[index];
          const label = requested
            ? `${requested.type}: "${requested.name}"`
            : `item ${index + 1}`;
          return `- ${label} - Error: ${item.error || 'Unknown error'}`;
        })
        .join('\n');
      const text = itemFailures
        ? `Failed to add any of the ${result.results.length} items:\n${itemFailures}`
        : `Failed to process batch operation: ${result.error || 'Unknown error'}`;
      return {
        content: [
          {
            type: 'text' as const,
            text,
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
