import { addOmniFocusTask, AddOmniFocusTaskParams } from './addOmniFocusTask.js';
import { addProject, AddProjectParams } from './addProject.js';

// Define the parameters for the batch operation
export type BatchAddItemsParams = {
  type: 'task' | 'project';
  name: string;
  note?: string;
  dueDate?: string;
  deferDate?: string;
  plannedDate?: string;
  flagged?: boolean;
  estimatedMinutes?: number;
  tags?: string[];
  projectName?: string; // For tasks
  parentTaskId?: string; // For subtasks
  parentTaskName?: string; // For subtasks (alternative to ID)
  folderName?: string; // For projects
  sequential?: boolean; // For projects
};

// Define the result type for individual operations
export type ItemResult = {
  success: boolean;
  /**
   * True when the object exists in OmniFocus: always for a success, and also
   * when a step after creation failed. id is set whenever created is true.
   */
  created: boolean;
  id?: string;
  error?: string;
};

// Define the result type for the batch operation
export type BatchResult = {
  /** True when at least one item was created, even if a later step failed. */
  success: boolean;
  results: ItemResult[];
  error?: string;
};

export interface BatchAddDependencies {
  addOmniFocusTask: typeof addOmniFocusTask;
  addProject: typeof addProject;
}

function validateBatchItem(item: BatchAddItemsParams, index: number): string | undefined {
  if (item.type !== 'task') {
    return undefined;
  }

  if (item.parentTaskId && item.parentTaskName) {
    return `Item ${index + 1} ("${item.name}"): Use only one parent reference. Provide parentTaskId or parentTaskName, not both.`;
  }

  if ((item.parentTaskId || item.parentTaskName) && item.projectName) {
    return `Item ${index + 1} ("${item.name}"): Do not provide projectName when parentTaskId or parentTaskName is set. Subtasks inherit project from their parent.`;
  }

  return undefined;
}

/**
 * Add multiple items (tasks or projects) to OmniFocus
 */
export async function batchAddItems(
  items: BatchAddItemsParams[],
  dependencies: BatchAddDependencies = { addOmniFocusTask, addProject },
): Promise<BatchResult> {
  try {
    // Results array to track individual operation outcomes
    const results: ItemResult[] = [];
    
    // Process each item in sequence
    for (const [index, item] of items.entries()) {
      try {
        const validationError = validateBatchItem(item, index);
        if (validationError) {
          results.push({
            success: false,
            created: false,
            error: validationError
          });
          continue;
        }

        if (item.type === 'task') {
          // Extract task-specific params
          const taskParams: AddOmniFocusTaskParams = {
            name: item.name,
            note: item.note,
            dueDate: item.dueDate,
            deferDate: item.deferDate,
            plannedDate: item.plannedDate,
            flagged: item.flagged,
            estimatedMinutes: item.estimatedMinutes,
            tags: item.tags,
            projectName: item.projectName,
            parentTaskId: item.parentTaskId,
            parentTaskName: item.parentTaskName
          };
          
          // Add task
          const taskResult = await dependencies.addOmniFocusTask(taskParams);
          const taskCreated = taskResult.success || (taskResult.created === true && !!taskResult.taskId);
          results.push({
            success: taskResult.success,
            created: taskCreated,
            id: taskCreated ? taskResult.taskId : undefined,
            error: taskResult.error
          });
        } else if (item.type === 'project') {
          // Extract project-specific params
          const projectParams: AddProjectParams = {
            name: item.name,
            note: item.note,
            dueDate: item.dueDate,
            deferDate: item.deferDate,
            plannedDate: item.plannedDate,
            flagged: item.flagged,
            estimatedMinutes: item.estimatedMinutes,
            tags: item.tags,
            folderName: item.folderName,
            sequential: item.sequential
          };
          
          // Add project
          const projectResult = await dependencies.addProject(projectParams);
          const projectCreated = projectResult.success || (projectResult.created === true && !!projectResult.projectId);
          results.push({
            success: projectResult.success,
            created: projectCreated,
            id: projectCreated ? projectResult.projectId : undefined,
            error: projectResult.error
          });
        } else {
          // Invalid type
          results.push({
            success: false,
            created: false,
            error: `Invalid item type: ${(item as any).type}`
          });
        }
      } catch (itemError: any) {
        // Handle individual item errors
        results.push({
          success: false,
          created: false,
          error: itemError.message || "Unknown error processing item"
        });
      }
    }
    
    // The batch succeeded if anything now exists in OmniFocus. An item created
    // before a later step failed counts: reporting "nothing added" for it would
    // invite a retry that duplicates it.
    const overallSuccess = results.some(result => result.created);
    
    return {
      success: overallSuccess,
      results: results
    };
  } catch (error: any) {
    console.error("Error in batchAddItems:", error);
    return {
      success: false,
      results: [],
      error: error.message || "Unknown error in batchAddItems"
    };
  }
} 
