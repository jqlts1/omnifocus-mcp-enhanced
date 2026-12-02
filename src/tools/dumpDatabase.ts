import {
  OmnifocusDatabase,
  OmnifocusTask,
  OmnifocusProject,
  OmnifocusFolder,
  OmnifocusTag,
} from '../types.js';
import { executeOmniFocusScript } from '../utils/scriptExecution.js';
import {
  RawTaskAttachment,
  normalizeTaskAttachments,
} from './primitives/taskAttachments.js';

import fs from 'fs';
// Define interfaces for the data returned from the script
interface OmnifocusDumpTask {
  id: string;
  name: string;
  addedDate?: string | null;
  note?: string;
  taskStatus: string;
  flagged: boolean;
  dueDate: string | null;
  deferDate: string | null;
  plannedDate: string | null;
  effectiveDueDate: string | null;
  effectiveDeferDate: string | null;
  effectivePlannedDate: string | null;
  estimatedMinutes: number | null;
  completedByChildren: boolean;
  sequential: boolean;
  tags: string[];
  projectID: string | null;
  parentTaskID: string | null;
  children: string[];
  inInbox: boolean;
  repetition?: {
    isRepeating: boolean;
    ruleString: string | null;
    scheduleType: string | null;
  };
  attachments?: RawTaskAttachment[];
  linkedFileURLs?: string[];
}

interface OmnifocusDumpProject {
  id: string;
  name: string;
  addedDate?: string | null;
  status: string;
  folderID: string | null;
  sequential: boolean;
  effectiveDueDate: string | null;
  effectiveDeferDate: string | null;
  effectivePlannedDate: string | null;
  dueDate: string | null;
  deferDate: string | null;
  plannedDate: string | null;
  completedByChildren: boolean;
  containsSingletonActions: boolean;
  note: string;
  tasks: string[];
}

interface OmnifocusDumpFolder {
  id: string;
  name: string;
  parentFolderID: string | null;
  status: string;
  projects: string[];
  subfolders: string[];
}

interface OmnifocusDumpTag {
  id: string;
  name: string;
  parentTagID: string | null;
  active: boolean;
  allowsNextAction: boolean;
  tasks: string[];
}

interface OmnifocusDumpData {
  exportDate: string;
  tasks: OmnifocusDumpTask[];
  projects: Record<string, OmnifocusDumpProject>;
  folders: Record<string, OmnifocusDumpFolder>;
  tags: Record<string, OmnifocusDumpTag>;
}

export function normalizeOmnifocusDumpData(
  data: OmnifocusDumpData | null | undefined,
): OmnifocusDatabase {
  // Create an empty database if no data returned
  if (!data) {
    return {
      exportDate: new Date().toISOString(),
      tasks: [],
      projects: {},
      folders: {},
      tags: {},
    };
  }

  // Initialize the database object
  const database: OmnifocusDatabase = {
    exportDate: data.exportDate,
    tasks: [],
    projects: {},
    folders: {},
    tags: {},
  };

  // Process tasks
  if (data.tasks && Array.isArray(data.tasks)) {
    // Convert the tasks to our OmnifocusTask format
    database.tasks = data.tasks.map((task: OmnifocusDumpTask) => {
      // Get tag names from the tag IDs
      const tagNames = (task.tags || []).map((tagId: string) => {
        return data.tags[tagId]?.name || 'Unknown Tag';
      });

      return {
        id: String(task.id),
        name: String(task.name),
        note: String(task.note || ''),
        flagged: Boolean(task.flagged),
        completed: task.taskStatus === 'Completed',
        completionDate: null, // Not available in the new format
        dropDate: null, // Not available in the new format
        taskStatus: String(task.taskStatus),
        active:
          task.taskStatus !== 'Completed' && task.taskStatus !== 'Dropped',
        addedDate: task.addedDate || null,
        dueDate: task.dueDate,
        deferDate: task.deferDate,
        plannedDate: task.plannedDate,
        estimatedMinutes: task.estimatedMinutes
          ? Number(task.estimatedMinutes)
          : null,
        tags: task.tags || [],
        tagNames: tagNames,
        parentId: task.parentTaskID || null,
        containingProjectId: task.projectID || null,
        projectId: task.projectID || null,
        childIds: task.children || [],
        hasChildren: (task.children && task.children.length > 0) || false,
        sequential: Boolean(task.sequential),
        completedByChildren: Boolean(task.completedByChildren),
        isRepeating: Boolean(task.repetition?.isRepeating),
        repetitionMethod: task.repetition?.scheduleType ?? null,
        repetitionRule: task.repetition?.ruleString ?? null,
        attachments: normalizeTaskAttachments(
          task.attachments,
          task.linkedFileURLs,
        ),
        linkedFileURLs: task.linkedFileURLs || [],
        notifications: [], // Default empty array
        shouldUseFloatingTimeZone: false, // Default value
      };
    });
  }

  // Process projects
  if (data.projects) {
    for (const [id, project] of Object.entries(data.projects)) {
      database.projects[id] = {
        id: String(project.id),
        name: String(project.name),
        addedDate: project.addedDate || null,
        status: String(project.status),
        folderID: project.folderID || null,
        sequential: Boolean(project.sequential),
        effectiveDueDate: project.effectiveDueDate,
        effectiveDeferDate: project.effectiveDeferDate,
        effectivePlannedDate: project.effectivePlannedDate,
        dueDate: project.dueDate,
        deferDate: project.deferDate,
        plannedDate: project.plannedDate,
        completedByChildren: Boolean(project.completedByChildren),
        containsSingletonActions: Boolean(project.containsSingletonActions),
        note: String(project.note || ''),
        tasks: project.tasks || [],
        flagged: false, // Default value
        estimatedMinutes: null, // Default value
        nextReviewDate: null,
        lastReviewDate: null,
        reviewInterval: null,
      };
    }
  }

  // Process folders
  if (data.folders) {
    for (const [id, folder] of Object.entries(data.folders)) {
      database.folders[id] = {
        id: String(folder.id),
        name: String(folder.name),
        parentFolderID: folder.parentFolderID || null,
        status: String(folder.status),
        projects: folder.projects || [],
        subfolders: folder.subfolders || [],
      };
    }
  }

  // Process tags
  if (data.tags) {
    for (const [id, tag] of Object.entries(data.tags)) {
      database.tags[id] = {
        id: String(tag.id),
        name: String(tag.name),
        parentTagID: tag.parentTagID || null,
        active: Boolean(tag.active),
        allowsNextAction: Boolean(tag.allowsNextAction),
        tasks: tag.tasks || [],
      };
    }
  }

  return database;
}

/**
 * Accept only a successful export. The JXA wrapper reports failures such as a
 * denied Automation permission as `{ error }`, the OmniJS script as
 * `{ success: false, error }`, and unparseable output arrives as a string.
 * Normalizing any of those would turn the failure into an empty database.
 */
export function assertDumpData(data: unknown): OmnifocusDumpData {
  if (typeof data === 'string') {
    throw new Error(`OmniFocus export returned unexpected output: ${data.slice(0, 200)}`);
  }
  if (!data || typeof data !== 'object') {
    throw new Error('OmniFocus export returned no data');
  }
  const record = data as Record<string, unknown>;
  if (record.success === false || typeof record.error === 'string') {
    throw new Error(String(record.error || 'OmniFocus export failed'));
  }
  if (
    !Array.isArray(record.tasks) ||
    !record.projects ||
    typeof record.projects !== 'object' ||
    !record.folders ||
    typeof record.folders !== 'object' ||
    !record.tags ||
    typeof record.tags !== 'object'
  ) {
    throw new Error('OmniFocus export returned an incomplete database');
  }
  return data as OmnifocusDumpData;
}

export interface DumpDatabaseOptions {
  /** false also exports completed and dropped tasks, projects, and folders. */
  hideCompleted?: boolean;
}

// Main function to dump the database
export async function dumpDatabase(
  options: DumpDatabaseOptions = {},
): Promise<OmnifocusDatabase> {
  try {
    // Execute the OmniFocus script
    const raw = await executeOmniFocusScript('@omnifocusDump.js', {
      hideCompleted: options.hideCompleted !== false,
    });
    const data = assertDumpData(raw);
    // wait 1 second
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return normalizeOmnifocusDumpData(data);
  } catch (error) {
    console.error('Error in dumpDatabase:', error);
    throw error;
  }
}
