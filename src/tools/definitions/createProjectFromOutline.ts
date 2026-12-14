import { z } from 'zod';
import {
  createProjectFromOutline,
  type CreateProjectFromOutlineResult,
  type ProjectOutline,
} from '../primitives/createProjectFromOutline.js';
import type { ToolHandlerExtra } from './toolHandler.js';

const isoDatePattern =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const isoDate = z
  .string()
  .regex(isoDatePattern, 'Must be an ISO 8601 date or date-time with timezone')
  .refine(
    (value) => !Number.isNaN(Date.parse(value)),
    'Must be a valid ISO date',
  )
  .describe('ISO 8601 date or date-time')
  // Registry ids make the JSON Schema conversion publish these once as shared
  // definitions; task nodes are built per level and would otherwise repeat them.
  .meta({ id: 'OutlineDate' });

const coreFields = {
  name: z.string().trim().min(1).describe('Name shown in OmniFocus'),
  note: z.string().optional().describe('Optional note'),
  tagIds: z
    .array(z.string().trim().min(1))
    .max(100)
    .optional()
    .describe('Stable OmniFocus tag IDs; missing tags are never created')
    .meta({ id: 'OutlineTagIds' }),
  dueDate: isoDate.optional(),
  deferDate: isoDate.optional(),
  plannedDate: isoDate.optional(),
  flagged: z.boolean().optional(),
  estimatedMinutes: z.number().finite().nonnegative().optional(),
  sequential: z.boolean().optional(),
};

const repetitionSchema = z
  .object({
    ruleString: z
      .string()
      .min(1)
      .describe(
        'ICS recurrence rule, e.g. FREQ=WEEKLY;BYDAY=FR. Encode UNTIL/COUNT here.',
      ),
    scheduleType: z.enum(['Regularly', 'FromCompletion']).optional(),
    anchorDateKey: z.enum(['DueDate', 'DeferDate', 'PlannedDate']).optional(),
    catchUpAutomatically: z.boolean().optional(),
  })
  .strict()
  .describe(
    'Recurrence applied and verified inside the same creation transaction',
  )
  .meta({ id: 'OutlineRepetition' });

interface TaskNodeInput {
  name: string;
  note?: string;
  tagIds?: string[];
  dueDate?: string;
  deferDate?: string;
  plannedDate?: string;
  flagged?: boolean;
  estimatedMinutes?: number;
  sequential?: boolean;
  repetition?: {
    ruleString: string;
    scheduleType?: 'Regularly' | 'FromCompletion';
    anchorDateKey?: 'DueDate' | 'DeferDate' | 'PlannedDate';
    catchUpAutomatically?: boolean;
  };
  children?: TaskNodeInput[];
}

/** Deepest task level an outline may use (project tasks are level 1). */
const MAX_OUTLINE_DEPTH = 8;
const OUTLINE_DEPTH_MESSAGE = 'An outline may contain at most eight task levels';

/**
 * The task node accepted at a given level. Built level by level instead of
 * recursively, so validation never walks deeper than MAX_OUTLINE_DEPTH: at the
 * deepest level `children` must be empty, and because that array declares a
 * maximum, zod checks its length before looking inside it. A recursive schema
 * parsed every nested children array before the depth check ran, so a deep
 * enough chain of tasks overflowed the stack.
 */
function taskNodeAt(depth: number): z.ZodType<TaskNodeInput> {
  const children =
    depth >= MAX_OUTLINE_DEPTH
      ? z.array(z.unknown()).max(0, OUTLINE_DEPTH_MESSAGE)
      : z.array(taskNodeAt(depth + 1));
  return z
    .object({
      ...coreFields,
      repetition: repetitionSchema.optional(),
      children: children.optional(),
    })
    .strict() as z.ZodType<TaskNodeInput>;
}

const projectSchemaBase = z
  .object({
    ...coreFields,
    folderId: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe('Stable OmniFocus folder ID'),
    tasks: z.array(taskNodeAt(1)).optional(),
  })
  .strict();

function outlineBounds(project: z.infer<typeof projectSchemaBase>): {
  taskCount: number;
  maxDepth: number;
} {
  let taskCount = 0;
  let maxDepth = 0;
  const stack = (project.tasks || []).map((task) => ({ task, depth: 1 }));
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    taskCount += 1;
    maxDepth = Math.max(maxDepth, current.depth);
    for (const child of current.task.children || []) {
      stack.push({ task: child, depth: current.depth + 1 });
    }
  }
  return { taskCount, maxDepth };
}

const projectSchema = projectSchemaBase.superRefine((project, context) => {
  const bounds = outlineBounds(project);
  if (bounds.taskCount > 200) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['tasks'],
      message: 'An outline may contain at most 200 task nodes',
    });
  }
  if (bounds.maxDepth > MAX_OUTLINE_DEPTH) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['tasks'],
      message: OUTLINE_DEPTH_MESSAGE,
    });
  }
});

export const schema = z.object({ project: projectSchema }).strict();

/**
 * Success shape only. A failure returns `isError: true`, which the SDK exempts
 * from output validation.
 *
 * The handler already refuses a success without `projectId` and `items`, so
 * both are required here. `items` carries one entry per created object, which is
 * what lets an assistant reference any node of the new tree without re-reading
 * the database.
 */
export const outputSchema = z.object({
  projectId: z.string().describe('Stable OmniFocus ID of the created project'),
  taskCount: z.number().int().describe('Tasks created beneath the project'),
  items: z
    .array(
      z.object({
        id: z.string().describe('Stable OmniFocus ID of the created object'),
        type: z.enum(['project', 'task']),
        path: z
          .string()
          .describe('Position in the outline, e.g. "Launch > Draft outline"'),
        parentId: z.string().nullable(),
        verified: z
          .boolean()
          .describe('True when the object was read back after creation'),
      }),
    )
    .describe('Every created object, project first'),
  affectedPaths: z.array(z.string()).optional(),
});

/**
 * Maps a primitive result to the tool result. Exported so the mapping — in
 * particular that `structuredContent` satisfies `outputSchema` — is testable
 * without reaching OmniFocus.
 */
export function buildResult(result: CreateProjectFromOutlineResult) {
  if (!result.success || !result.projectId || !result.items) {
    const residual = result.residualProjectId
      ? `\nResidual project ID: ${result.residualProjectId}`
      : '';
    const recovery = result.recovery ? `\nRecovery: ${result.recovery}` : '';
    return {
      content: [
        {
          type: 'text' as const,
          text: `Failed to create project outline [${result.code || 'CREATE_FAILED'}]: ${result.error || 'Unknown error'}${residual}${recovery}`,
        },
      ],
      isError: true,
    };
  }

  const lines = result.items.map(
    (item) => `- ${item.path} (${item.type}: ${item.id})`,
  );
  return {
    content: [
      {
        type: 'text' as const,
        text: `Created and verified project ${result.projectId} with ${result.taskCount || 0} task(s).\n\n${lines.join('\n')}`,
      },
    ],
    structuredContent: {
      projectId: result.projectId,
      taskCount: result.taskCount ?? 0,
      items: result.items,
      ...(result.affectedPaths ? { affectedPaths: result.affectedPaths } : {}),
    },
  };
}

export async function handler(
  args: z.infer<typeof schema>,
  _extra: ToolHandlerExtra,
) {
  try {
    const result = await createProjectFromOutline(
      args.project as ProjectOutline,
    );
    return buildResult(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: 'text' as const,
          text: `Error creating project outline: ${message}`,
        },
      ],
      isError: true,
    };
  }
}
