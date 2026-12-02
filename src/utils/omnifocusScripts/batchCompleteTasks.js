// Batch complete or mark incomplete tasks with preflight, verification, and restoration.
(() => {
  const args = typeof injectedArgs !== "undefined" ? injectedArgs : {};
  const items = args.items || [];

  function fail(code, error, extra) {
    return JSON.stringify({ success: false, code, error, ...(extra || {}) });
  }

  function primaryKey(object) {
    try {
      return object && object.id ? object.id.primaryKey : null;
    } catch (_error) {
      return null;
    }
  }

  function findById(collection, id) {
    return collection.find((item) => primaryKey(item) === id) || null;
  }

  function completionSnapshot(task) {
    try {
      const completed = !!task.completed;
      const completionDate = completed && task.completionDate
        ? task.completionDate.toISOString()
        : null;
      return { completed, completionDate };
    } catch (_error) {
      return { completed: false, completionDate: null };
    }
  }

  function repetitionSnapshot(task) {
    try {
      const rule = task.repetitionRule || null;
      if (!rule) return null;
      return { ruleString: rule.ruleString || "" };
    } catch (_error) {
      return null;
    }
  }

  const SCHEDULE_FIELDS = ["dueDate", "deferDate", "plannedDate"];

  // A repeating task advances its own dates when completed, so restoring it
  // needs the pre-batch schedule as well as the completion flag.
  function scheduleSnapshot(task) {
    const snapshot = {};
    for (const field of SCHEDULE_FIELDS) {
      try {
        const value = task[field];
        snapshot[field] = value ? value.toISOString() : null;
      } catch (_error) {
        snapshot[field] = null;
      }
    }
    return snapshot;
  }

  function restoreSchedule(task, snapshot) {
    for (const field of SCHEDULE_FIELDS) {
      try {
        const value = snapshot[field] ? new Date(snapshot[field]) : null;
        const current = task[field] ? task[field].toISOString() : null;
        if (current !== snapshot[field]) task[field] = value;
      } catch (_error) {
        // Continue; verifyRestored reports any field left wrong.
      }
    }
  }

  function sameSchedule(a, b) {
    return SCHEDULE_FIELDS.every((field) => (a[field] || null) === (b[field] || null));
  }

  function lookupTask(id) {
    let task = null;
    try {
      if (typeof Task !== "undefined" && Task.byIdentifier) task = Task.byIdentifier(id);
    } catch (_error) {
      task = null;
    }
    if (!task && typeof flattenedTasks !== "undefined") task = findById(flattenedTasks, id);
    return task || null;
  }

  function deleteTask(task) {
    try {
      deleteObject(task);
      return true;
    } catch (_error) {
      return false;
    }
  }

  function restoreCompletionState(task, snapshot) {
    try {
      if (snapshot.completed) {
        if (snapshot.completionDate) {
          const date = new Date(snapshot.completionDate);
          task.markComplete(date);
        } else {
          task.markComplete();
        }
      } else {
        task.markIncomplete();
      }
      return true;
    } catch (_error) {
      return false;
    }
  }

  try {
    if (!items || items.length === 0) {
      return fail("INVALID_COMPLETION", "items array is required");
    }

    // Preflight: resolve all task IDs and check current states
    const plan = [];
    for (const item of items) {
      if (!item.taskId) {
        return fail("INVALID_COMPLETION", "every item must have a taskId");
      }

      let task = null;
      if (typeof Task !== "undefined" && Task.byIdentifier) {
        task = Task.byIdentifier(item.taskId);
      }
      if (!task && typeof flattenedTasks !== "undefined") {
        task = findById(flattenedTasks, item.taskId);
      }
      if (!task) {
        return fail("INVALID_COMPLETION", `Task not found: ${item.taskId}`);
      }

      const before = completionSnapshot(task);
      const repetition = repetitionSnapshot(task);
      const schedule = repetition ? scheduleSnapshot(task) : null;

      let targetCompleted;
      if (item.action === "complete") {
        targetCompleted = true;
      } else if (item.action === "incomplete") {
        targetCompleted = false;
      } else {
        return fail("INVALID_COMPLETION", `Invalid action for ${item.taskId}: ${item.action}`);
      }

      // Check idempotence
      if (before.completed === targetCompleted) {
        plan.push({
          task,
          taskId: item.taskId,
          action: "unchanged",
          before,
          repetition,
          targetCompleted,
        });
        continue;
      }

      // Validate completionDate
      let completionDate = null;
      if (item.completionDate !== undefined) {
        if (item.action !== "complete") {
          return fail(
            "INVALID_COMPLETION",
            `completionDate only valid with action=complete for ${item.taskId}`,
          );
        }
        completionDate = new Date(item.completionDate);
        if (Number.isNaN(completionDate.getTime())) {
          return fail(
            "INVALID_COMPLETION",
            `Invalid completionDate for ${item.taskId}: ${item.completionDate}`,
          );
        }
      }

      plan.push({
        task,
        taskId: item.taskId,
        action: item.action,
        before,
        repetition,
        schedule,
        targetCompleted,
        completionDate,
      });
    }

    // Undo steps 0..lastIndex in reverse, then confirm every requested id is
    // back in its pre-batch state before claiming a restore.
    function rollback(lastIndex, code, message) {
      const residual = [];
      for (let restore = lastIndex; restore >= 0; restore -= 1) {
        const step = plan[restore];
        if (step.action === "unchanged") continue;

        if (step.action === "complete" && step.advancedInPlace) {
          // Delete only a clone this batch is known to have created.
          if (step.createdTask) {
            if (!deleteTask(step.createdTask)) residual.push(primaryKey(step.createdTask));
          } else {
            residual.push(primaryKey(step.completedTask));
          }
          restoreSchedule(step.task, step.schedule);
          if (!!step.task.completed !== step.before.completed) {
            restoreCompletionState(step.task, step.before);
          }
          continue;
        }

        restoreCompletionState(step.task, step.before);
        if (step.schedule) restoreSchedule(step.task, step.schedule);
        if (step.createdTask && !deleteTask(step.createdTask)) {
          residual.push(primaryKey(step.createdTask));
        }
      }

      const unconfirmed = [];
      for (let check = 0; check <= lastIndex; check += 1) {
        const step = plan[check];
        if (step.action === "unchanged") continue;
        const current = lookupTask(step.taskId);
        if (!current) {
          unconfirmed.push(`${step.taskId}: no longer exists`);
          continue;
        }
        const restoredState = completionSnapshot(current);
        if (restoredState.completed !== step.before.completed) {
          unconfirmed.push(`${step.taskId}: completion state not restored`);
          continue;
        }
        // A task that was completed before the batch must also keep its
        // original completion date, not the time of the rollback.
        if (step.before.completed && step.before.completionDate) {
          const expected = new Date(step.before.completionDate).getTime();
          const actual = restoredState.completionDate
            ? new Date(restoredState.completionDate).getTime()
            : null;
          if (actual === null || Math.abs(actual - expected) > 1000) {
            unconfirmed.push(`${step.taskId}: completion date not restored`);
            continue;
          }
        }
        if (step.schedule && !sameSchedule(scheduleSnapshot(current), step.schedule)) {
          unconfirmed.push(`${step.taskId}: schedule not restored`);
        }
      }

      if (unconfirmed.length > 0 || residual.length > 0) {
        return fail(
          "COMPLETION_RESTORE_UNCONFIRMED",
          `${message}. Restore could not be confirmed${unconfirmed.length ? `: ${unconfirmed.join("; ")}` : ""}`,
          {
            restored: false,
            residualTaskIds: residual.filter(Boolean),
            recovery: "Check the listed tasks in OmniFocus; residual task IDs were created by this batch and may need to be deleted by hand.",
          },
        );
      }

      return fail(code, message, { restored: true });
    }

    // Execute all actions
    const results = [];
    const generatedTasks = [];

    for (let index = 0; index < plan.length; index += 1) {
      const step = plan[index];
      if (step.action === "unchanged") {
        results.push({
          taskId: primaryKey(step.task),
          status: "unchanged",
          before: step.before,
        });
        continue;
      }

      try {
        if (step.action === "complete") {
          const taskIdsBefore = step.repetition && typeof flattenedTasks !== "undefined"
            ? new Set(flattenedTasks.map((task) => primaryKey(task)))
            : null;
          const returnedTask = step.completionDate
            ? step.task.markComplete(step.completionDate)
            : step.task.markComplete();

          if (step.repetition && returnedTask && returnedTask !== step.task) {
            // OmniJS completes a clone of a repeating task and returns it; the
            // requested task keeps its id and advances to the next occurrence.
            step.completedTask = returnedTask;
            step.advancedInPlace = true;
            const cloneId = primaryKey(returnedTask);
            if (taskIdsBefore && cloneId && !taskIdsBefore.has(cloneId)) {
              step.createdTask = returnedTask;
            }
          } else {
            step.completedTask = step.task;
            if (step.repetition && taskIdsBefore && typeof flattenedTasks !== "undefined") {
              const generated = flattenedTasks.find(
                (task) => !taskIdsBefore.has(primaryKey(task)),
              ) || null;
              if (generated) {
                step.createdTask = generated;
                generatedTasks.push({ originalTaskId: step.taskId, generated });
              }
            }
          }
        } else if (step.action === "incomplete") {
          step.task.markIncomplete();
        }

        results.push({
          taskId: step.taskId,
          action: step.action,
          before: step.before,
        });
      } catch (error) {
        return rollback(
          index - 1,
          "COMPLETION_FAILED_RESTORED",
          `Failed to ${step.action} task ${step.taskId}: ${String(error)}`,
        );
      }
    }

    // Verify all results
    const verified = [];
    const mismatches = [];

    for (const result of results) {
      if (result.status === "unchanged") {
        verified.push({
          taskId: result.taskId,
          status: "unchanged",
        });
        continue;
      }

      // Use the original task reference from the plan, not a lookup
      const step = plan.find((candidate) => candidate.taskId === result.taskId);
      if (!step) {
        mismatches.push(`${result.taskId}: task not found in plan`);
        continue;
      }

      // For repeating tasks that were completed, use the completed clone reference
      const task = step.completedTask || step.task;
      if (!task) {
        mismatches.push(`${result.taskId}: task reference lost`);
        continue;
      }

      const after = completionSnapshot(task);

      if (after.completed !== step.targetCompleted) {
        mismatches.push(`${result.taskId}: expected ${step.targetCompleted ? "completed" : "incomplete"}, got ${after.completed ? "completed" : "incomplete"}`);
        continue;
      }

      if (step.action === "complete" && step.completionDate) {
        const expectedTime = step.completionDate.getTime();
        const actualTime = after.completionDate ? new Date(after.completionDate).getTime() : null;
        if (!actualTime || Math.abs(actualTime - expectedTime) > 1000) {
          mismatches.push(`${result.taskId}: completionDate mismatch`);
          continue;
        }
      }

      // Find generated task if any (new incomplete instance from repeating task)
      let generatedTaskId = null;
      let nextOccurrence = null;
      const gen = generatedTasks.find((candidate) => candidate.originalTaskId === result.taskId);
      // With clone semantics the requested task itself is the next occurrence.
      const nextTask = gen ? gen.generated : (step.advancedInPlace ? step.task : null);
      if (gen) generatedTaskId = primaryKey(gen.generated);
      if (nextTask) {
        // Report the date OmniFocus actually scheduled on the next occurrence.
        // Computing it from the rule relative to now can disagree with the
        // anchor OmniFocus advanced to; the rule is only a fallback for a next
        // task that carries no dates.
        const scheduled = scheduleSnapshot(nextTask);
        nextOccurrence = scheduled.dueDate || scheduled.deferDate || scheduled.plannedDate || null;
        if (!nextOccurrence) {
          try {
            const rule = nextTask.repetitionRule;
            if (rule) {
              const next = rule.firstDateAfterDate(new Date());
              nextOccurrence = next ? next.toISOString() : null;
            }
          } catch (_error) {
            nextOccurrence = null;
          }
        }
      }

      verified.push({
        taskId: result.taskId,
        status: step.action === "complete" ? "completed" : "incompleted",
        completionDate: after.completionDate,
        generatedTaskId,
        nextOccurrence,
      });
    }

    if (mismatches.length > 0) {
      return rollback(
        plan.length - 1,
        "COMPLETION_VERIFICATION_FAILED_RESTORED",
        `Verification failed: ${mismatches.join("; ")}`,
      );
    }

    return JSON.stringify({
      success: true,
      items: verified,
    });
  } catch (error) {
    return fail("INVALID_COMPLETION", error && error.message ? error.message : String(error));
  }
})();
