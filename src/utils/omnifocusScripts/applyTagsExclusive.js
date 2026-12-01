// OmniJS script to apply tags to a task while respecting mutually exclusive tag groups.
// Group resolution lives in tagAssignmentHelpers.js so this script and
// batchEditItems.js share one implementation.
(() => {
  try {
    const args = (typeof injectedArgs !== 'undefined') ? injectedArgs : {};
    const taskId = args.taskId;
    const tagNames = Array.isArray(args.tagNames) ? args.tagNames : [];
    const mode = args.mode || 'add';

    if (!taskId) {
      return JSON.stringify({ success: false, error: 'taskId is required' });
    }

    // Resolve the task by identifier.
    let task = null;
    if (typeof Task !== 'undefined' && Task.byIdentifier) {
      task = Task.byIdentifier(taskId);
    }
    if (!task && typeof flattenedTasks !== 'undefined') {
      task = flattenedTasks.find(t => t.id && t.id.primaryKey === taskId) || null;
    }
    if (!task) {
      return JSON.stringify({ success: false, error: 'Task not found: ' + taskId });
    }

    const applied = [];
    const removedSiblings = [];
    const missing = [];

    // Resolve every name before writing, so an ambiguous name fails the whole
    // request instead of leaving a half-applied (or, in replace mode, cleared)
    // tag set.
    const resolved = [];
    for (const name of tagNames) {
      const lookup = tagResolveUniqueByName(name);
      if (lookup.error) {
        return JSON.stringify({ success: false, error: lookup.error });
      }
      if (!lookup.tag) {
        missing.push(name);
        continue;
      }
      resolved.push({ name, tag: lookup.tag });
    }

    // For replace mode, clear existing tags first.
    if (mode === 'replace') {
      tagClearOnTask(task);
    }

    resolved.forEach(entry => {
      tagApplyToTask(task, entry.tag).forEach(siblingName => {
        removedSiblings.push(siblingName);
      });
      applied.push(entry.name);
    });

    return JSON.stringify({ success: true, applied, removedSiblings, missing });
  } catch (error) {
    return JSON.stringify({ success: false, error: String(error) });
  }
})();
