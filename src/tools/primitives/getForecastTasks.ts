import { executeOmniFocusScript } from '../../utils/scriptExecution.js';
import { dedupeExpandedTopLevelTasks, formatTaskTreeNode, TaskReadResult, TaskTreeNode } from './taskTreeFormatter.js';

export interface GetForecastTasksOptions {
  days?: number;
  hideCompleted?: boolean;
  includeDeferredOnly?: boolean;
  showSubtasks?: boolean;
  maxSubtaskDepth?: number;
}

export function parseLocalDateKey(dateKey: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) {
    throw new Error(`Invalid forecast date: ${dateKey}`);
  }

  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (
    date.getFullYear() !== Number(match[1]) ||
    date.getMonth() !== Number(match[2]) - 1 ||
    date.getDate() !== Number(match[3])
  ) {
    throw new Error(`Invalid forecast date: ${dateKey}`);
  }

  return date;
}

export function getForecastDateCategory(taskDate: Date, now = new Date()): 'overdue' | 'today' | 'tomorrow' | 'future' {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  if (taskDate < today) return 'overdue';
  if (taskDate.getTime() === today.getTime()) return 'today';
  if (taskDate.getTime() === tomorrow.getTime()) return 'tomorrow';
  return 'future';
}

export interface ForecastGroup {
  date: string;
  tasks: TaskTreeNode[];
}

type ForecastTask = TaskTreeNode & { isDue?: boolean };

/**
 * The top-level tasks to show in each forecast date group. With subtasks
 * expanded, a task is dropped only when an expanded copy of it already appears
 * under another task in the same date group with the same due/defer
 * classification. A child due tomorrow stays in tomorrow's group even when it
 * is also shown under its parent in today's group.
 */
export function selectForecastGroupTasks(
  tasksByDate: Record<string, ForecastTask[]>,
  showSubtasks: boolean,
): Record<string, ForecastTask[]> {
  const selected: Record<string, ForecastTask[]> = {};
  for (const date of Object.keys(tasksByDate)) {
    const groupTasks = tasksByDate[date] || [];
    const kept = new Set<string>();
    for (const isDue of [true, false]) {
      const sameClassification = groupTasks.filter((task) => !!task.isDue === isDue);
      dedupeExpandedTopLevelTasks(sameClassification, showSubtasks).forEach((task) => kept.add(task.id));
    }
    selected[date] = groupTasks.filter((task) => kept.has(task.id));
  }
  return selected;
}

export interface GetForecastTasksResult extends TaskReadResult {
  /** The same tasks the text shows, kept grouped by their forecast date. */
  groups: ForecastGroup[];
}

export async function getForecastTasks(options: GetForecastTasksOptions = {}): Promise<GetForecastTasksResult> {
  const { days = 7, hideCompleted = true, includeDeferredOnly = false, showSubtasks = false, maxSubtaskDepth } = options;
  
  try {
    // Execute the forecast tasks script
    const result = await executeOmniFocusScript('@forecastTasks.js', { 
      days: days,
      hideCompleted: hideCompleted,
      includeDeferredOnly,
      showSubtasks,
      maxSubtaskDepth
    });
    
    if (typeof result === 'string') {
      return { tasks: [], groups: [], text: result };
    }
    
    // If result is an object, format it
    if (result && typeof result === 'object') {
      const data = result as any;
      
      if (data.error) {
        throw new Error(data.error);
      }
      
      // Format the forecast tasks
      const groups: ForecastGroup[] = [];
      let output = `# 📅 FORECAST - Next ${days} days\n\n`;
      
      if (data.tasksByDate && typeof data.tasksByDate === 'object') {
        const dates = Object.keys(data.tasksByDate).sort();
        const displayedByDate = selectForecastGroupTasks(data.tasksByDate, showSubtasks);
        
        if (dates.length === 0) {
          output += "🎉 No tasks due in the forecast period - enjoy the calm!\n";
        } else {
          dates.forEach(dateStr => {
            const tasks = displayedByDate[dateStr];
            if (!tasks || tasks.length === 0) return;
            groups.push({ date: dateStr, tasks });
            
            const taskDate = parseLocalDateKey(dateStr);
            const category = getForecastDateCategory(taskDate);
            
            let dateHeader = '';
            if (category === 'overdue') {
              dateHeader = `## ⚠️ OVERDUE - ${taskDate.toLocaleDateString()}`;
            } else if (category === 'today') {
              dateHeader = `## 🔥 TODAY - ${taskDate.toLocaleDateString()}`;
            } else if (category === 'tomorrow') {
              dateHeader = `## ⏰ TOMORROW - ${taskDate.toLocaleDateString()}`;
            } else {
              const dayOfWeek = taskDate.toLocaleDateString('en-US', { weekday: 'long' });
              dateHeader = `## 📅 ${dayOfWeek} - ${taskDate.toLocaleDateString()}`;
            }
            
            output += `${dateHeader}\n`;
            
            tasks.forEach((task: TaskTreeNode & { isDue?: boolean }) => {
              const typeIndicator = task.isDue ? '📅' : '🚀'; // Due vs Deferred
              output += formatTaskTreeNode(task, `• ${typeIndicator} `, { showSubtasks });
            });
            
            output += '\n';
          });
          
          // Summary
          const totalTasks = dates.reduce((sum, date) => sum + data.tasksByDate[date].length, 0);
          output += `📊 **Summary**: ${totalTasks} task${totalTasks === 1 ? '' : 's'} in forecast\n`;
        }
      } else {
        output += "No forecast data available\n";
      }
      
      return {
        tasks: groups.flatMap((group) => group.tasks),
        groups,
        text: output,
      };
    }
    
    return { tasks: [], groups: [], text: 'Unexpected result format from OmniFocus' };
    
  } catch (error) {
    console.error("Error in getForecastTasks:", error);
    throw new Error(`Failed to get forecast tasks: ${error instanceof Error ? error.message : 'Unknown error'}`);
  }
}
