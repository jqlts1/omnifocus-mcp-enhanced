export interface TaskTag {
  id?: string;
  name: string;
  path?: string;
  ancestorIds?: string[];
}


export interface TaskTreeNode {
  id: string;
  name: string;
  note?: string;
  taskStatus?: string;
  flagged?: boolean;
  dueDate?: string | null;
  deferDate?: string | null;
  plannedDate?: string | null;
  estimatedMinutes?: number | null;
  projectId?: string | null;
  projectName?: string | null;
  parentId?: string | null;
  inInbox?: boolean;
  isRepeating?: boolean;
  // Forecast reads annotate whether the group date came from the due date.
  isDue?: boolean;
  tags?: TaskTag[];
  // Present only on the custom-perspective read, which serializes its own node
  // type. Optional here so every task-shaped read returns one shape.
  completed?: boolean;
  dropped?: boolean;
  completionDate?: string | null;
  creationDate?: string | null;
  // Filter reads expose these names for their completion/creation/modification filters.
  completedDate?: string | null;
  createdDate?: string | null;
  modifiedDate?: string | null;
  childrenCount?: number;
  children?: TaskTreeNode[];
  childrenTruncated?: boolean;
}

/**
 * What a task-shaped read returns: the tasks the rendered text describes, plus
 * that text. The structured half exists so callers do not have to recover IDs by
 * parsing prose; the text half is byte-identical to what these reads always
 * returned.
 */
export interface TaskReadResult {
  tasks: TaskTreeNode[];
  text: string;
}

export interface TaskTreeFormatOptions {
  showSubtasks?: boolean;
  numberTopLevel?: boolean;
  bullet?: string;
  forceFlag?: boolean;
  matchedTags?: string[];
}

export function subtaskCountLabel(count: number): string {
  return `[${count} ${count === 1 ? 'subtask' : 'subtasks'}]`;
}

function statusIcon(status?: string): string {
  const icons: Record<string, string> = {
    Available: '⚪',
    Next: '🔵',
    Blocked: '🔴',
    DueSoon: '🟡',
    Overdue: '🔴',
    Completed: '✅',
    Dropped: '⚫',
  };
  return icons[status || ''] || '⚪';
}

function metadata(task: TaskTreeNode, includeProject = false): string {
  const parts: string[] = [];
  if (task.dueDate)
    parts.push(`DUE: ${new Date(task.dueDate).toLocaleDateString()}`);
  if (task.deferDate)
    parts.push(`DEFER: ${new Date(task.deferDate).toLocaleDateString()}`);
  if (task.plannedDate)
    parts.push(`PLAN: ${new Date(task.plannedDate).toLocaleDateString()}`);
  if (task.taskStatus && task.taskStatus !== 'Available')
    parts.push(task.taskStatus);
  if (task.estimatedMinutes) parts.push(`⏱${task.estimatedMinutes}m`);
  if (includeProject) parts.push(task.projectName || 'Inbox');
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

function formatChild(
  task: TaskTreeNode,
  prefix: string,
  isLast: boolean,
  options: TaskTreeFormatOptions,
): string {
  const branch = isLast ? '└──' : '├──';
  const count = task.childrenCount || 0;
  let output = `${prefix}${branch} ${statusIcon(task.taskStatus)} `;
  if (task.flagged) output += '🚩 ';
  output += `${task.name}${metadata(task)} ${subtaskCountLabel(count)}\n`;

  const continuation = prefix + (isLast ? '    ' : '│   ');
  if (task.note && task.note.trim()) {
    output += `${continuation}📝 ${task.note.trim()}\n`;
  }

  if (task.tags && task.tags.length > 0) {
    output += `${continuation}🏷 ${task.tags.map((tag) => tag.path || tag.name).join(', ')}\n`;
  }

  if (options.showSubtasks && task.children && task.children.length > 0) {
    task.children.forEach((child, index) => {
      output += formatChild(
        child,
        continuation,
        index === task.children!.length - 1,
        options,
      );
    });
  }

  if (task.childrenTruncated && count > (task.children?.length || 0)) {
    output += `${continuation}… ${count - (task.children?.length || 0)} subtask(s) not expanded\n`;
  }

  return output;
}

export function formatTaskTreeNode(
  task: TaskTreeNode,
  topLevelPrefix: string,
  options: TaskTreeFormatOptions = {},
): string {
  const count = task.childrenCount || 0;
  let output = topLevelPrefix;
  if (options.forceFlag || task.flagged) output += '🚩 ';
  output += `${task.name}${metadata(task)} ${subtaskCountLabel(count)}\n`;

  if (task.note && task.note.trim()) {
    output += `   📝 ${task.note.trim()}\n`;
  }

  if (task.tags && task.tags.length > 0) {
    const matched = new Set(options.matchedTags || []);
    const names = task.tags.map((tag) => {
      const displayName = tag.path || tag.name;
      return matched.has(tag.name) ? `**${displayName}**` : displayName;
    });
    output += `   🏷 ${names.join(', ')}\n`;
  }

  if (options.showSubtasks && task.children && task.children.length > 0) {
    output += `   │\n`;
    task.children.forEach((child, index) => {
      output += formatChild(
        child,
        '   ',
        index === task.children!.length - 1,
        options,
      );
    });
  }

  if (task.childrenTruncated && count > (task.children?.length || 0)) {
    output += `   … ${count - (task.children?.length || 0)} subtask(s) not expanded\n`;
  }

  return output;
}

function collectDescendantIds(task: TaskTreeNode, ids: Set<string>): void {
  for (const child of task.children || []) {
    ids.add(child.id);
    collectDescendantIds(child, ids);
  }
}

/**
 * Drop a top-level task only when the expanded tree of another task that stays
 * at the top level already renders it. Deduplicating against every expanded
 * copy would also count copies inside trees that were themselves dropped: with
 * a depth limit, a grandchild rendered only under a dropped middle task would
 * disappear from the result entirely.
 */
export function dedupeExpandedTopLevelTasks(
  tasks: TaskTreeNode[],
  showSubtasks: boolean,
): TaskTreeNode[] {
  if (!showSubtasks) return tasks;

  // Index each rendered descendant id to the top-level trees that render it, so
  // deciding a task only looks at those trees instead of scanning every root.
  const renderers = new Map<string, TaskTreeNode[]>();
  for (const task of tasks) {
    const ids = new Set<string>();
    collectDescendantIds(task, ids);
    for (const id of ids) {
      const list = renderers.get(id);
      if (list) list.push(task);
      else renderers.set(id, [task]);
    }
  }

  // A tree only contains its own descendants, so containment is acyclic; the
  // visiting guard only protects against malformed input.
  const kept = new Map<TaskTreeNode, boolean>();
  const visiting = new Set<TaskTreeNode>();
  const isKept = (task: TaskTreeNode): boolean => {
    const known = kept.get(task);
    if (known !== undefined) return known;
    if (visiting.has(task)) return true;
    visiting.add(task);
    const rendered = (renderers.get(task.id) || []).some(
      (other) => other !== task && other.id !== task.id && isKept(other),
    );
    visiting.delete(task);
    kept.set(task, !rendered);
    return !rendered;
  };

  return tasks.filter(isKept);
}
