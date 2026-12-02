  // OmniJS script to export active tasks from OmniFocus database - Optimized
  (() => {
      try {
        const startTime = new Date();
        
        // Helper function to format dates consistently or return null
        function formatDate(date) {
          if (!date) return null;
          return date.toISOString();
        }

        function getAddedDate(object) {
          try {
            if (object.added) {
              return formatDate(object.added);
            }
          } catch {
            // Continue to root-task fallback for objects that expose added elsewhere.
          }

          try {
            if (object.task && object.task.added) {
              return formatDate(object.task.added);
            }
          } catch {
            // Fall through to null.
          }

          return null;
        }
    
        // Helper function to safely get enum values - Simplified with direct mapping
        const taskStatusMap = {
          [Task.Status.Available]: "Available",
          [Task.Status.Blocked]: "Blocked",
          [Task.Status.Completed]: "Completed",
          [Task.Status.Dropped]: "Dropped",
          [Task.Status.DueSoon]: "DueSoon",
          [Task.Status.Next]: "Next",
          [Task.Status.Overdue]: "Overdue"
        };
        
        const projectStatusMap = {
          [Project.Status.Active]: "Active",
          [Project.Status.Done]: "Done",
          [Project.Status.Dropped]: "Dropped",
          [Project.Status.OnHold]: "OnHold"
        };
        
        const folderStatusMap = {
          [Folder.Status.Active]: "Active",
          [Folder.Status.Dropped]: "Dropped"
        };
        
        function getEnumValue(enumObj, mapObj) {
          if (enumObj === null || enumObj === undefined) return null;
          return mapObj[enumObj] || "Unknown";
        }

        const repetitionScheduleTypeMap = {
          [Task.RepetitionScheduleType.Regularly]: "Regularly",
          [Task.RepetitionScheduleType.FromCompletion]: "FromCompletion"
        };

        function serializeRepetition(item) {
          let rule = null;
          try {
            rule = item.repetitionRule || null;
          } catch (error) {
            rule = null;
          }
          if (!rule) return { isRepeating: false, ruleString: null, scheduleType: null };

          return {
            isRepeating: true,
            ruleString: rule.ruleString || null,
            scheduleType: getEnumValue(rule.scheduleType, repetitionScheduleTypeMap)
          };
        }

        function serializeAttachment(wrapper, index) {
          let preferredFilename = null;

          try {
            preferredFilename = wrapper.preferredFilename || null;
          } catch {
            preferredFilename = null;
          }

          return {
            id: `embedded-${index + 1}`,
            name: preferredFilename || `attachment-${index + 1}`,
            sizeBytes: null
          };
        }

        function serializeLinkedFileURL(fileUrl) {
          try {
            return fileUrl.toString();
          } catch {
            return null;
          }
        }
    
        // Create database export object using Maps for faster lookups
        const exportData = {
          exportDate: new Date().toISOString(),
          tasks: [],
          projects: {},
          folders: {},
          tags: {}
        };
    
        // hideCompleted: false asks for completed and dropped items too. The
        // formatter cannot show what this export leaves out, so the filter has
        // to be switched off here.
        const showCompleted =
          typeof injectedArgs !== "undefined" && injectedArgs.hideCompleted === false;

        // Filter active projects first to avoid unnecessary processing
        const activeProjects = flattenedProjects.filter(project =>
          showCompleted ||
          (project.status !== Project.Status.Done &&
          project.status !== Project.Status.Dropped)
        );

        // Pre-filter active tasks to avoid repeated filtering
        const activeTasks = flattenedTasks.filter(task =>
          showCompleted ||
          (task.taskStatus !== Task.Status.Completed &&
          task.taskStatus !== Task.Status.Dropped)
        );

        // Pre-filter active folders
        const activeFolders = flattenedFolders.filter(folder =>
          showCompleted || folder.status !== Folder.Status.Dropped
        );
        
        // Pre-filter active tags
        const activeTags = flattenedTags.filter(tag => tag.active);
        
        // Process projects in a single pass and store in Map for O(1) lookups
        const projectsMap = new Map();
        activeProjects.forEach(project => {
          try {
            const projectId = project.id.primaryKey;
            const projectData = {
              id: projectId,
              name: project.name,
              addedDate: getAddedDate(project),
              status: getEnumValue(project.status, projectStatusMap),
              folderID: project.parentFolder ? project.parentFolder.id.primaryKey : null,
              sequential: project.task.sequential || false,
              effectiveDueDate: formatDate(project.effectiveDueDate),
              effectiveDeferDate: formatDate(project.effectiveDeferDate),
              effectivePlannedDate: formatDate(project.effectivePlannedDate),
              dueDate: formatDate(project.dueDate),
              deferDate: formatDate(project.deferDate),
              plannedDate: formatDate(project.plannedDate),
              completedByChildren: project.completedByChildren,
              containsSingletonActions: project.containsSingletonActions,
              note: project.note || "",
              tasks: [] // Will be populated in the task loop
            };
            projectsMap.set(projectId, projectData);
            exportData.projects[projectId] = projectData;
          } catch (projectError) {
            // Silently handle project processing errors
          }
        });
    
        // Process folders in a single pass
        const foldersMap = new Map();
        activeFolders.forEach(folder => {
          try {
            const folderId = folder.id.primaryKey;
            const folderData = {
              id: folderId,
              name: folder.name,
              parentFolderID: folder.parent ? folder.parent.id.primaryKey : null,
              status: getEnumValue(folder.status, folderStatusMap),
              projects: [],
              subfolders: []
            };
            foldersMap.set(folderId, folderData);
            exportData.folders[folderId] = folderData;
          } catch (folderError) {
            // Silently handle folder processing errors
          }
        });
    
        // Process tags in a single pass
        const tagsMap = new Map();
        activeTags.forEach(tag => {
          try {
            const tagId = tag.id.primaryKey;
            const tagData = {
              id: tagId,
              name: tag.name,
              parentTagID: tag.parent ? tag.parent.id.primaryKey : null,
              active: tag.active,
              allowsNextAction: tag.allowsNextAction,
              tasks: []
            };
            tagsMap.set(tagId, tagData);
            exportData.tags[tagId] = tagData;
          } catch (tagError) {
            // Silently handle tag processing errors
          }
        });
    
        console.log("Building relationships and processing tasks simultaneously...");
        
        // Build folder relationships and project-folder relationships as we go
        foldersMap.forEach((folder, folderId) => {
          if (folder.parentFolderID && foldersMap.has(folder.parentFolderID)) {
            const parentFolder = foldersMap.get(folder.parentFolderID);
            if (!parentFolder.subfolders.includes(folder.id)) {
              parentFolder.subfolders.push(folder.id);
            }
          }
        });
    
        // Link every exported project to its folder here rather than from the
        // task loop: a project with no exported tasks (empty, or completed and
        // dropped with hideCompleted: false) would otherwise never be linked,
        // and the formatter renders nested projects only through this link.
        projectsMap.forEach((project) => {
          if (project.folderID && foldersMap.has(project.folderID)) {
            const folder = foldersMap.get(project.folderID);
            if (!folder.projects.includes(project.id)) {
              folder.projects.push(project.id);
            }
          }
        });

        console.log(`Processing ${activeTasks.length} active tasks...`);
        
        // Process tasks with an optimized approach
        // Process in batches of 100 to prevent UI freezing
        const BATCH_SIZE = 100;
        
        for (let i = 0; i < activeTasks.length; i += BATCH_SIZE) {
          const taskBatch = activeTasks.slice(i, i + BATCH_SIZE);
          
          taskBatch.forEach(task => {
            try {
              // Get task data with minimal processing
              const taskTags = task.tags.map(tag => tag.id.primaryKey);
              const projectID = task.containingProject ? task.containingProject.id.primaryKey : null;
              
              const taskData = {
                id: task.id.primaryKey,
                name: task.name,
                addedDate: getAddedDate(task),
                note: task.note || "",
                taskStatus: getEnumValue(task.taskStatus, taskStatusMap),
                flagged: task.flagged,
                dueDate: formatDate(task.dueDate),
                deferDate: formatDate(task.deferDate),
                plannedDate: formatDate(task.plannedDate),
                effectiveDueDate: formatDate(task.effectiveDueDate),
                effectiveDeferDate: formatDate(task.effectiveDeferDate),
                effectivePlannedDate: formatDate(task.effectivePlannedDate),
                estimatedMinutes: task.estimatedMinutes,
                completedByChildren: task.completedByChildren,
                sequential: task.sequential || false,
                tags: taskTags,
                projectID: projectID,
                parentTaskID: task.parent ? task.parent.id.primaryKey : null,
                children: task.children.map(child => child.id.primaryKey),
                inInbox: task.inInbox,
                attachments: (task.attachments || []).map((wrapper, index) => serializeAttachment(wrapper, index)),
                linkedFileURLs: (task.linkedFileURLs || [])
                  .map(fileUrl => serializeLinkedFileURL(fileUrl))
                  .filter(Boolean),
                repetition: serializeRepetition(task)
              };
    
              // Add task to export
              exportData.tasks.push(taskData);
    
              // Add task ID to associated project (if it exists)
              if (projectID && projectsMap.has(projectID)) {
                projectsMap.get(projectID).tasks.push(taskData.id);
              }
    
              // Add task ID to associated tags
              taskTags.forEach(tagID => {
                if (tagsMap.has(tagID)) {
                  tagsMap.get(tagID).tasks.push(taskData.id);
                }
              });
            } catch (taskError) {
              // Silently handle task processing errors
            }
          });
        }
    
        // Return the complete database export
        const jsonData = JSON.stringify(exportData);
        return jsonData;

      } catch (error) {
        return JSON.stringify({
          success: false,
          error: `Error exporting database: ${error}`
        });
      }
    }
  )();
