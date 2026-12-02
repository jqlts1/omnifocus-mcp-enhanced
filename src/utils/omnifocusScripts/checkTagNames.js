// Read-only pre-check: report tag names that match more than one tag.
// Runs before the AppleScript add/edit paths write anything, because those
// paths assign the first tag with a given name. Prepended with
// tagAssignmentHelpers.js (see HELPER_BY_SCRIPT).
(() => {
  try {
    const args = (typeof injectedArgs !== 'undefined') ? injectedArgs : {};
    const tagNames = Array.isArray(args.tagNames) ? args.tagNames : [];
    const ambiguous = [];
    // A Set, not a plain object: names such as "constructor" are already
    // truthy keys on Object.prototype and would skip the check.
    const seen = new Set();
    tagNames.forEach(name => {
      if (seen.has(name)) return;
      seen.add(name);
      const lookup = tagResolveUniqueByName(name);
      if (lookup.error) ambiguous.push(lookup.error);
    });
    return JSON.stringify({ success: true, ambiguous });
  } catch (error) {
    return JSON.stringify({ success: false, error: String(error) });
  }
})();
