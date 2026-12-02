import { cp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

const source = 'src/utils/omnifocusScripts';
const destination = 'dist/utils/omnifocusScripts';
const scripts = [
  'applyTagsExclusive.js',
  'batchCompleteTasks.js',
  'batchEditItems.js',
  'batchMoveTasks.js',
  'batchRemoveItems.js',
  'checkTagNames.js',
  'createProjectFromOutline.js',
  'duplicateTask.js',
  'filterTasks.js',
  'flaggedTasks.js',
  'forecastTasks.js',
  'getCustomPerspectiveTasks.js',
  'getFolder.js',
  'getPerspectiveRules.js',
  'getProjects.js',
  'getProjectsDueForReview.js',
  'getTaskById.js',
  'inboxTasks.js',
  'listFolders.js',
  'listProjects.js',
  'listTags.js',
  'markProjectsReviewed.js',
  'omnifocusDump.js',
  'perspectiveRuleHelpers.js',
  'readTaskAttachment.js',
  'setRepetitionRule.js',
  'tagAssignmentHelpers.js',
  'taskNotifications.js',
  'tasksByTag.js',
  'taskTreeHelpers.js',
  'updatePerspectiveRules.js',
];

await rm(destination, { recursive: true, force: true });
await mkdir(destination, { recursive: true });
await Promise.all(
  scripts.map((script) => cp(join(source, script), join(destination, script))),
);
