import { z } from 'zod';
import { dumpDatabase } from '../dumpDatabase.js';
import type { ToolHandlerExtra } from './toolHandler.js';

export const schema = z.object({
  hideCompleted: z
    .boolean()
    .optional()
    .describe(
      'Set to false to show completed and dropped tasks (default: true)',
    ),
  hideRecurringDuplicates: z
    .boolean()
    .optional()
    .describe(
      'Set to true to hide duplicate instances of recurring tasks (default: true)',
    ),
});

export async function handler(
  args: z.infer<typeof schema>,
  extra: ToolHandlerExtra,
) {
  try {
    const hideCompleted = args.hideCompleted !== false; // Default to true

    // Get raw database; completed and dropped items are only exported when
    // the caller asks to see them.
    const database = await dumpDatabase({ hideCompleted });

    // Format as compact report
    const formattedReport = formatCompactReport(database, {
      hideCompleted,
      hideRecurringDuplicates: args.hideRecurringDuplicates !== false, // Default to true
    });

    return {
      content: [
        {
          type: 'text' as const,
          text: formattedReport,
        },
      ],
    };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      content: [
        {
          type: 'text' as const,
          text: `Error generating report: ${reason}. Please ensure OmniFocus is running and that automation permission is granted, then try again.`,
        },
      ],
      isError: true,
    };
  }
}

// Function to format date in compact format (M/D)
function formatCompactDate(isoDate: string | null): string {
  if (!isoDate) return '';

  const date = new Date(isoDate);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

// Function to format the database in the compact report format
export function formatCompactReport(
  database: any,
  options: { hideCompleted: boolean; hideRecurringDuplicates: boolean },
): string {
  const { hideCompleted, hideRecurringDuplicates } = options;

  // Get current date for the header
  const today = new Date();
  const dateStr = today.toISOString().split('T')[0];

  let output = `# OMNIFOCUS [${dateStr}]\n\n`;

  // Add legend
  output += `FORMAT LEGEND:
F: Folder | P: Project | •: Task | 🚩: Flagged
Dates: [M/D] | [ADD:M/D] [DUE:M/D] [PLAN:M/D] [defer:M/D] | Duration: (30m) or (2h) | Tags: <tag1,tag2>
Status: #next #avail #block #due #over #compl #drop\n\n`;

  // Map of folder IDs to folder objects for quick lookup
  const folderMap = new Map();
  Object.values(database.folders).forEach((folder: any) => {
    folderMap.set(folder.id, folder);
  });

  // Get all tag names to compute minimum unique prefixes
  const allTagNames = Object.values(database.tags).map((tag: any) => tag.name);
  const tagPrefixMap = computeMinimumUniquePrefixes(allTagNames);

  // Completing a repeating task leaves a completed copy next to the still-open
  // task, and that copy keeps the repetition rule. hideRecurringDuplicates hides
  // a closed task only with that evidence: it repeats itself, with the same rule
  // as an open repeating task of the same name in the same place. A one-off task
  // that merely shares the name and placement stays visible.
  const isClosedTask = (task: any) =>
    Boolean(
      task.completed ||
        task.taskStatus === 'Completed' ||
        task.taskStatus === 'Dropped',
    );
  // The series key includes the schedule type (fixed vs from completion), so a
  // same-name task with the same rule text on a different schedule is a
  // separate series. When two open tasks still share a key, the metadata cannot
  // tell which one a closed copy came from, so nothing is hidden for that key.
  const seriesKey = (task: any) =>
    `${task.projectId || ''}\u0000${task.parentId || ''}\u0000${task.name}\u0000${task.repetitionRule || ''}\u0000${task.repetitionMethod || ''}`;
  const openSeriesCounts = new Map<string, number>();
  for (const task of database.tasks as any[]) {
    if (!task.isRepeating || isClosedTask(task)) continue;
    const key = seriesKey(task);
    openSeriesCounts.set(key, (openSeriesCounts.get(key) || 0) + 1);
  }
  const isRecurringDuplicate = (task: any) =>
    hideRecurringDuplicates &&
    isClosedTask(task) &&
    Boolean(task.isRepeating) &&
    openSeriesCounts.get(seriesKey(task)) === 1;

  // Function to get folder hierarchy path
  function getFolderPath(folderId: string): string[] {
    const path = [];
    let currentId = folderId;

    while (currentId) {
      const folder = folderMap.get(currentId);
      if (!folder) break;

      path.unshift(folder.name);
      currentId = folder.parentFolderID;
    }

    return path;
  }

  // Get root folders (no parent)
  const rootFolders = Object.values(database.folders).filter(
    (folder: any) => !folder.parentFolderID,
  );

  // Process folders recursively
  function processFolder(folder: any, level: number): string {
    const indent = '   '.repeat(level);
    let folderOutput = `${indent}F: ${folder.name}\n`;

    // Process subfolders
    if (folder.subfolders && folder.subfolders.length > 0) {
      for (const subfolderId of folder.subfolders) {
        const subfolder = database.folders[subfolderId];
        if (subfolder) {
          folderOutput += `${processFolder(subfolder, level + 1)}`;
        }
      }
    }

    // Process projects in this folder
    if (folder.projects && folder.projects.length > 0) {
      for (const projectId of folder.projects) {
        const project = database.projects[projectId];
        if (project) {
          folderOutput += processProject(project, level + 1);
        }
      }
    }

    return folderOutput;
  }

  // Process a project
  function processProject(project: any, level: number): string {
    const indent = '   '.repeat(level);

    // Skip if it's completed or dropped and we're hiding completed items
    if (
      hideCompleted &&
      (project.status === 'Done' || project.status === 'Dropped')
    ) {
      return '';
    }

    // Format project status info
    let statusInfo = '';
    if (project.status === 'OnHold') {
      statusInfo = ' [OnHold]';
    } else if (project.status === 'Dropped') {
      statusInfo = ' [Dropped]';
    }

    // Add due date if present
    if (project.addedDate) {
      const addedDateStr = formatCompactDate(project.addedDate);
      statusInfo += ` [ADD:${addedDateStr}]`;
    }

    if (project.dueDate) {
      const dueDateStr = formatCompactDate(project.dueDate);
      statusInfo += statusInfo
        ? ` [DUE:${dueDateStr}]`
        : ` [DUE:${dueDateStr}]`;
    }

    // Add planned date if present
    if (project.plannedDate) {
      const plannedDateStr = formatCompactDate(project.plannedDate);
      statusInfo += statusInfo
        ? ` [PLAN:${plannedDateStr}]`
        : ` [PLAN:${plannedDateStr}]`;
    }

    // Add flag if present
    const flaggedSymbol = project.flagged ? ' 🚩' : '';

    let projectOutput = `${indent}P: ${project.name}${flaggedSymbol}${statusInfo}\n`;

    // Process tasks in this project
    const projectTasks = database.tasks.filter(
      (task: any) => task.projectId === project.id && !task.parentId,
    );

    if (projectTasks.length > 0) {
      for (const task of projectTasks) {
        projectOutput += processTask(task, level + 1);
      }
    }

    return projectOutput;
  }

  // Process a task
  function processTask(task: any, level: number): string {
    const indent = '   '.repeat(level);

    // Skip if it's completed or dropped and we're hiding completed items
    if (
      hideCompleted &&
      (task.completed ||
        task.taskStatus === 'Completed' ||
        task.taskStatus === 'Dropped')
    ) {
      return '';
    }

    if (isRecurringDuplicate(task)) {
      return '';
    }

    // Flag symbol
    const flagSymbol = task.flagged ? '🚩 ' : '';

    // Format dates
    let dateInfo = '';
    if (task.addedDate) {
      const addedDateStr = formatCompactDate(task.addedDate);
      dateInfo += ` [ADD:${addedDateStr}]`;
    }
    if (task.dueDate) {
      const dueDateStr = formatCompactDate(task.dueDate);
      dateInfo += ` [DUE:${dueDateStr}]`;
    }
    if (task.deferDate) {
      const deferDateStr = formatCompactDate(task.deferDate);
      dateInfo += ` [defer:${deferDateStr}]`;
    }
    if (task.plannedDate) {
      const plannedDateStr = formatCompactDate(task.plannedDate);
      dateInfo += ` [PLAN:${plannedDateStr}]`;
    }

    // Format duration
    let durationStr = '';
    if (task.estimatedMinutes) {
      // Convert to hours if >= 60 minutes
      if (task.estimatedMinutes >= 60) {
        const hours = Math.floor(task.estimatedMinutes / 60);
        durationStr = ` (${hours}h)`;
      } else {
        durationStr = ` (${task.estimatedMinutes}m)`;
      }
    }

    // Format tags
    let tagsStr = '';
    if (task.tagNames && task.tagNames.length > 0) {
      // Use minimum unique prefixes for tag names
      const abbreviatedTags = task.tagNames.map((tag: string) => {
        return tagPrefixMap.get(tag) || tag;
      });

      tagsStr = ` <${abbreviatedTags.join(',')}>`;
    }

    // Format status
    let statusStr = '';
    switch (task.taskStatus) {
      case 'Next':
        statusStr = ' #next';
        break;
      case 'Available':
        statusStr = ' #avail';
        break;
      case 'Blocked':
        statusStr = ' #block';
        break;
      case 'DueSoon':
        statusStr = ' #due';
        break;
      case 'Overdue':
        statusStr = ' #over';
        break;
      case 'Completed':
        statusStr = ' #compl';
        break;
      case 'Dropped':
        statusStr = ' #drop';
        break;
    }

    let taskOutput = `${indent}• ${flagSymbol}${task.name}${dateInfo}${durationStr}${tagsStr}${statusStr}\n`;

    // Process subtasks
    if (task.childIds && task.childIds.length > 0) {
      const childTasks = database.tasks.filter((t: any) =>
        task.childIds.includes(t.id),
      );

      for (const childTask of childTasks) {
        taskOutput += processTask(childTask, level + 1);
      }
    }

    return taskOutput;
  }

  // Process all root folders
  for (const folder of rootFolders) {
    output += processFolder(folder, 0);
  }

  // Process projects not in any folder (if any)
  const rootProjects = Object.values(database.projects).filter(
    (project: any) => !project.folderID,
  );

  for (const project of rootProjects) {
    output += processProject(project, 0);
  }

  // Process inbox tasks (tasks not assigned to any project)
  const inboxTasks = database.tasks.filter(
    (task: any) =>
      !task.projectId &&
      !task.parentId &&
      !isRecurringDuplicate(task) &&
      !(
        hideCompleted &&
        (task.completed ||
          task.taskStatus === 'Completed' ||
          task.taskStatus === 'Dropped')
      ),
  );

  if (inboxTasks.length > 0) {
    output += 'INBOX:\n';
    for (const task of inboxTasks) {
      output += processTask(task, 1);
    }
  }

  return output;
}

// Compute minimum unique prefixes for all tags (minimum 3 characters)
function computeMinimumUniquePrefixes(tagNames: string[]): Map<string, string> {
  const prefixMap = new Map<string, string>();

  // For each tag name
  for (const tagName of tagNames) {
    // Start with minimum length of 3
    let prefixLength = 3;
    let isUnique = false;

    // Keep increasing prefix length until we find a unique prefix
    while (!isUnique && prefixLength <= tagName.length) {
      const prefix = tagName.substring(0, prefixLength);

      // Check if this prefix uniquely identifies the tag
      isUnique = tagNames.every((otherTag) => {
        // If it's the same tag, skip comparison
        if (otherTag === tagName) return true;

        // If the other tag starts with the same prefix, it's not unique
        return !otherTag.startsWith(prefix);
      });

      if (isUnique) {
        prefixMap.set(tagName, prefix);
      } else {
        prefixLength++;
      }
    }

    // If we couldn't find a unique prefix, use the full tag name
    if (!isUnique) {
      prefixMap.set(tagName, tagName);
    }
  }

  return prefixMap;
}
