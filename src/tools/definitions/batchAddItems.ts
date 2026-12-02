import { z } from 'zod';
import {
  batchAddItems,
  BatchAddItemsParams,
  type BatchResult,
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
 * carries its own `success` flag and either an `id` or an `error`. An item can
 * also be created and then fail a later step (for example the exclusive tag
 * pass): it then has `success: false`, `created: true`, its `id`, and the error.
 * Never retry an entry with `created: true`; the object already exists.
 */
export const outputSchema = z.object({
  addedCount: z.number().int().describe('Items created with every step succeeding'),
  createdCount: z
    .number()
    .int()
    .describe('Items that now exist in OmniFocus, including those where a later step failed'),
  failedCount: z.number().int().describe('Items with success false, created or not'),
  results: z
    .array(
      z.object({
        type: z.enum(['task', 'project']),
        name: z.string(),
        success: z.boolean(),
        created: z
          .boolean()
          .describe('True when the object exists in OmniFocus, even if a later step failed'),
        id: z
          .string()
          .nullable()
          .describe('Stable ID of the created object; set whenever created is true, else null'),
        error: z.string().nullable(),
      }),
    )
    .describe('One entry per requested item, in request order'),
});

type BatchAddArgs = z.infer<typeof schema>;

/** Build the tool response from a batch result. Exposed for testing. */
export function buildBatchAddResponse(args: BatchAddArgs, result: BatchResult) {
  if (!result.success) {
    // Nothing was created. Report each item's reason; the overall error is only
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
      content: [{ type: 'text' as const, text }],
      isError: true,
    };
  }

  const addedCount = result.results.filter((r) => r.success).length;
  const createdCount = result.results.filter((r) => r.created).length;
  const failedCount = result.results.filter((r) => !r.success).length;
  const createdWithErrors = createdCount - addedCount;
  const notCreated = failedCount - createdWithErrors;

  let message = `✅ Successfully added ${addedCount} items.`;
  if (createdWithErrors > 0) {
    message += ` ⚠️ ${createdWithErrors} items were created but a later step failed; they exist in OmniFocus, so do not retry them.`;
  }
  if (notCreated > 0) {
    message += ` ⚠️ Failed to add ${notCreated} items.`;
  }

  const details = result.results
    .map((item, index) => {
      const itemType = args.items[index].type;
      const itemName = args.items[index].name;
      if (item.success) {
        return `- ✅ ${itemType}: "${itemName}" (id: ${item.id})`;
      }
      if (item.created) {
        return `- ⚠️ ${itemType}: "${itemName}" created (id: ${item.id}), but: ${item.error}`;
      }
      return `- ❌ ${itemType}: "${itemName}" - Error: ${item.error}`;
    })
    .join('\n');

  return {
    content: [{ type: 'text' as const, text: `${message}\n\n${details}` }],
    structuredContent: {
      addedCount,
      createdCount,
      failedCount,
      results: result.results.map((item, index) => ({
        type: args.items[index].type,
        name: args.items[index].name,
        success: item.success === true,
        created: item.created === true,
        id: item.created ? item.id ?? null : null,
        error: item.error ?? null,
      })),
    },
  };
}

export async function handler(
  args: BatchAddArgs,
  extra: ToolHandlerExtra,
) {
  try {
    const result = await batchAddItems(args.items as BatchAddItemsParams[]);
    return buildBatchAddResponse(args, result);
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
