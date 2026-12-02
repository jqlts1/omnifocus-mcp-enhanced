import { executeAppleScript, executeOmniFocusScript } from '../../utils/scriptExecution.js';

type RunScript = (scriptPath: string, args?: any) => Promise<any>;

export interface ApplyTagsExclusiveResult {
  success: boolean;
  applied?: string[];
  removedSiblings?: string[];
  missing?: string[];
  error?: string;
}

/**
 * Apply tags to a task while respecting mutually exclusive tag groups.
 *
 * When a tag belongs to a mutually exclusive group (its parent tag has
 * childrenAreMutuallyExclusive === true), sibling tags from that group are
 * removed before the new tag is added.
 *
 * @param taskId OmniFocus task primary key
 * @param tagNames Tag names to apply
 * @param mode 'add' preserves existing tags; 'replace' clears existing tags first
 */
export async function applyTagsExclusive(
  taskId: string,
  tagNames: string[],
  mode: 'add' | 'replace' = 'add',
  runScript: RunScript = executeOmniFocusScript,
): Promise<ApplyTagsExclusiveResult> {
  let result: any = await runScript('@applyTagsExclusive.js', {
    taskId,
    tagNames,
    mode,
  });

  if (typeof result === 'string') {
    try {
      result = JSON.parse(result);
    } catch {
      return { success: false, error: result };
    }
  }

  // Only an explicit success counts. The JXA wrapper reports a failed
  // evaluation as { error } with no success field, which callers checking
  // success === false would otherwise treat as success.
  if (!result || result.success !== true) {
    return {
      success: false,
      error: (result && result.error) || 'unexpected response from the exclusive tag pass',
    };
  }

  return result as ApplyTagsExclusiveResult;
}

/**
 * Read-only check that every tag name resolves to at most one tag. The
 * AppleScript add and edit paths assign the first tag with a matching name, so
 * an ambiguous name must be rejected before they write anything.
 * Returns null when every name is unambiguous, otherwise the error text.
 */
export async function findAmbiguousTagNames(
  tagNames: string[],
  runScript: RunScript = executeOmniFocusScript,
): Promise<string | null> {
  const names = tagNames.filter((name) => typeof name === 'string' && name.length > 0);
  if (names.length === 0) return null;

  let result = await runScript('@checkTagNames.js', { tagNames: names });
  if (typeof result === 'string') {
    try {
      result = JSON.parse(result);
    } catch {
      return `Could not check tag names: ${result}`;
    }
  }
  if (!result || result.success === false) {
    return `Could not check tag names: ${result?.error || 'unknown error'}`;
  }
  // Fail closed: a reply without an ambiguity list is not proof the names are safe.
  if (!Array.isArray(result.ambiguous)) {
    return 'Could not check tag names: unexpected response from OmniFocus';
  }
  const ambiguous: string[] = result.ambiguous;
  return ambiguous.length > 0 ? ambiguous.join('; ') : null;
}

/**
 * Run the exclusive tag pass after an item was written, turning a rejection
 * (for example an osascript process failure) into an ordinary failure result.
 * A rejection escaping into the caller's parse-error handling would drop the
 * id of an item that already exists.
 */
export async function runExclusivePass(
  apply: typeof applyTagsExclusive,
  itemId: string,
  tagNames: string[],
  mode: 'add' | 'replace',
): Promise<ApplyTagsExclusiveResult> {
  try {
    return await apply(itemId, tagNames, mode);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * What the AppleScript add/edit primitives need to write tags. Injectable so
 * tests can exercise the real primitives without touching OmniFocus.
 */
export interface TagWriteDependencies {
  runAppleScript: (script: string) => Promise<string>;
  findAmbiguousTagNames: (tagNames: string[]) => Promise<string | null>;
  applyTagsExclusive: typeof applyTagsExclusive;
}

export function tagWriteDependencies(
  overrides: Partial<TagWriteDependencies> = {},
): TagWriteDependencies {
  return {
    runAppleScript: executeAppleScript,
    findAmbiguousTagNames: (tagNames) => findAmbiguousTagNames(tagNames),
    applyTagsExclusive,
    ...overrides,
  };
}

/**
 * Pure decision helper for tests: determine which sibling tags should be removed
 * when applying a tag from a mutually exclusive group.
 */
export function siblingsToRemove(
  parentExclusive: boolean,
  siblingNames: string[],
  currentTagNames: string[],
  targetTagName: string
): string[] {
  if (!parentExclusive) return [];
  return siblingNames.filter(name => name !== targetTagName && currentTagNames.includes(name));
}
