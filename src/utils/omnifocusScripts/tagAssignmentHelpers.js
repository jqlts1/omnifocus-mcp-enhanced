// Shared tag assignment helpers for OmniJS scripts.
//
// Prepended to scripts registered in HELPER_BY_SCRIPT, so every declaration
// here is a top-level function in the evaluating context.
//
// Mutually exclusive tag groups: when a tag's parent has
// childrenAreMutuallyExclusive === true, sibling tags from that group must be
// removed before the new tag is added. Skipping that step produces task states
// the single-item tools forbid.
//
// OmniJS returns collections as TagArray, not Array, so Array.isArray is false
// for task.tags and tag.children. Guarding on Array.isArray silently yields an
// empty list against the real database, which is why every collection read here
// goes through tagToArray.

function tagFindByName(name) {
  if (typeof flattenedTags !== 'undefined' && flattenedTags.byName) {
    return flattenedTags.byName(name) || null;
  }
  if (typeof Tag !== 'undefined' && Tag.named) {
    return Tag.named(name) || null;
  }
  return null;
}

/** Stable identity for a tag. Leaf names repeat across groups; ids do not. */
function tagKey(tagObj) {
  return tagObj && tagObj.id && tagObj.id.primaryKey ? tagObj.id.primaryKey : null;
}

function tagFindById(id) {
  if (!id) return null;
  if (typeof Tag !== 'undefined' && Tag.byIdentifier) {
    return Tag.byIdentifier(id) || null;
  }
  if (typeof flattenedTags !== 'undefined') {
    const found = tagToArray(flattenedTags).filter(function (tagObj) {
      return tagKey(tagObj) === id;
    });
    return found.length > 0 ? found[0] : null;
  }
  return null;
}

/**
 * Resolve a tag name to exactly one tag. Returns { tag } (tag is null when no
 * tag has the name) or { error } when several tags share it, so a write never
 * lands on whichever duplicate happens to come first.
 *
 * Names compare case-insensitively, because the AppleScript add and edit paths
 * (`name = "..."`) ignore case by default. An exact-match check would let
 * "high" pass as unambiguous while AppleScript attached whichever "High" it
 * found first.
 */
function tagResolveUniqueByName(name) {
  if (typeof flattenedTags !== 'undefined' && typeof flattenedTags.length === 'number') {
    const wanted = String(name).toLowerCase();
    const matches = tagToArray(flattenedTags).filter(function (tagObj) {
      return tagObj && typeof tagObj.name === 'string' && tagObj.name.toLowerCase() === wanted;
    });
    if (matches.length > 1) {
      return {
        error: 'Ambiguous tag name: ' + name + ' matches ' + matches.length + ' tags; rename one so each name is unique',
      };
    }
    if (matches.length === 1) return { tag: matches[0] };
  }
  return { tag: tagFindByName(name) };
}

/** Copy an OmniJS collection (TagArray) or a plain Array into a real Array. */
function tagToArray(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection.slice();
  if (typeof collection.length !== 'number') return [];
  const copied = [];
  for (let index = 0; index < collection.length; index += 1) {
    copied.push(collection[index]);
  }
  return copied;
}

function tagCurrentTags(taskObj) {
  return tagToArray(taskObj.tags);
}

function tagNamesOf(taskObj) {
  return tagCurrentTags(taskObj).map(function (tag) {
    return tag && tag.name ? tag.name : String(tag);
  });
}

function tagIdsOf(taskObj) {
  return tagCurrentTags(taskObj)
    .map(tagKey)
    .filter(function (id) {
      return id !== null;
    });
}

function tagRemoveFromTask(taskObj, tagObj) {
  if (!tagObj) return;
  if (typeof taskObj.removeTag === 'function') {
    taskObj.removeTag(tagObj);
    return;
  }
  if (typeof taskObj.removeTags === 'function') {
    taskObj.removeTags([tagObj]);
  }
}

function tagAddToTask(taskObj, tagObj) {
  if (!tagObj) return;
  if (typeof taskObj.addTag === 'function') {
    taskObj.addTag(tagObj);
    return;
  }
  if (typeof taskObj.addTags === 'function') {
    taskObj.addTags([tagObj]);
  }
}

function tagClearOnTask(taskObj) {
  if (typeof taskObj.clearTags === 'function') {
    taskObj.clearTags();
    return;
  }
  if (typeof taskObj.removeTags === 'function') {
    const carried = tagToArray(taskObj.tags);
    if (carried.length > 0) taskObj.removeTags(carried);
  }
}

/**
 * Every sibling id in `tagObj`'s mutually exclusive group, independent of what
 * any task currently carries. Callers that need to predict the result of an
 * add use this to simulate the removal without touching the database. Ids, not
 * names: an unrelated tag elsewhere can share a sibling's leaf name.
 */
function tagExclusiveGroupSiblingIds(tagObj) {
  const ids = [];
  const ownId = tagKey(tagObj);
  if (!ownId) return ids;

  const parent = tagObj.parent;
  if (!parent || parent.childrenAreMutuallyExclusive !== true) return ids;

  tagToArray(parent.children).forEach(function (sibling) {
    const siblingId = tagKey(sibling);
    if (!siblingId || siblingId === ownId) return;
    ids.push(siblingId);
  });

  return ids;
}

/**
 * Remove any sibling of `tagObj` that the task currently carries, when the two
 * belong to a mutually exclusive group. Returns the removed sibling names.
 */
function tagRemoveExclusiveSiblings(taskObj, tagObj) {
  const removed = [];
  const groupIds = tagExclusiveGroupSiblingIds(tagObj);
  if (groupIds.length === 0) return removed;

  tagCurrentTags(taskObj)
    .slice()
    .forEach(function (carried) {
      const carriedId = tagKey(carried);
      if (!carriedId || groupIds.indexOf(carriedId) < 0) return;
      tagRemoveFromTask(taskObj, carried);
      removed.push(carried.name);
    });

  return removed;
}

/** Add one tag, honouring its exclusive group. Returns removed sibling names. */
function tagApplyToTask(taskObj, tagObj) {
  const removed = tagRemoveExclusiveSiblings(taskObj, tagObj);
  tagAddToTask(taskObj, tagObj);
  return removed;
}

/**
 * Replace the task's tags with exactly `tagObjects`, honouring exclusive groups
 * so a replace cannot produce a combination an add would have refused.
 */
function tagReplaceOnTask(taskObj, tagObjects) {
  tagClearOnTask(taskObj);
  tagObjects.forEach(function (tagObj) {
    tagApplyToTask(taskObj, tagObj);
  });
}

/**
 * Predict the tag ids a sequence of adds produces, starting from `startIds`.
 * Mirrors tagApplyToTask exactly so a caller can verify its own write.
 */
function tagSimulateAdds(startIds, tagObjects) {
  let ids = startIds.slice();
  tagObjects.forEach(function (tagObj) {
    const siblings = tagExclusiveGroupSiblingIds(tagObj);
    ids = ids.filter(function (id) {
      return siblings.indexOf(id) < 0;
    });
    const own = tagKey(tagObj);
    if (own !== null && ids.indexOf(own) < 0) ids.push(own);
  });
  return ids;
}

/** Display names for a list of tag ids, in the same order. */
function tagNamesForIds(ids) {
  return ids.map(function (id) {
    const tagObj = tagFindById(id);
    return tagObj && tagObj.name ? tagObj.name : id;
  });
}

/** Restore a task's tags to a snapshot of tag ids. */
function tagRestoreByIds(taskObj, ids) {
  tagClearOnTask(taskObj);
  (ids || []).forEach(function (id) {
    const tagObj = tagFindById(id);
    if (tagObj) tagAddToTask(taskObj, tagObj);
  });
}
