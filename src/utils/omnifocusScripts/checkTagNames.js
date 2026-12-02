// Read-only pre-check: report tag names that match more than one tag.
// Runs before the AppleScript add/edit paths write anything, because those
// paths assign the first tag with a given name. Prepended with
// tagAssignmentHelpers.js (see HELPER_BY_SCRIPT).
(() => {
  try {
    const args = (typeof injectedArgs !== 'undefined') ? injectedArgs : {};
    const tagNames = Array.isArray(args.tagNames) ? args.tagNames : [];
    const ambiguous = [];
    const seen = {};
    tagNames.forEach(name => {
      if (seen[name]) return;
      seen[name] = true;
      const lookup = tagResolveUniqueByName(name);
      if (lookup.error) ambiguous.push(lookup.error);
    });
    return JSON.stringify({ success: true, ambiguous });
  } catch (error) {
    return JSON.stringify({ success: false, error: String(error) });
  }
})();
