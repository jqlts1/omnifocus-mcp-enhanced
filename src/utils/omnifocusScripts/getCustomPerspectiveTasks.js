// 通过自定义透视名称获取任务（支持层级关系）
// 基于用户提供的优秀代码改进

(() => {
  let perspectiveName = null;
  let window = null;
  let originalPerspective = null;
  let targetPerspective = null;

  try {
    // 获取注入的参数
    perspectiveName = injectedArgs && injectedArgs.perspectiveName ? injectedArgs.perspectiveName : null;

    if (!perspectiveName) {
      throw new Error("透视名称不能为空");
    }

    // 通过名称获取自定义透视
    targetPerspective = Perspective.Custom.byName(perspectiveName);
    if (!targetPerspective) {
      throw new Error(`未找到名为 "${perspectiveName}" 的自定义透视`);
    }

    window = document.windows[0];
    if (!window) {
      throw new Error("OmniFocus 没有可用窗口");
    }

    originalPerspective = window.perspective;
    window.perspective = targetPerspective;

    // 用于存储所有任务，key为任务ID（支持层级关系）
    let taskMap = {};

    // 遍历内容树，收集任务信息（含层级关系）
    let rootNode = window.content.rootNode;

    const tagPathCache = {};
    function serializeTag(tag) {
      const leafId = tag && tag.id ? tag.id.primaryKey : null;
      if (leafId && tagPathCache[leafId]) return tagPathCache[leafId];

      const chain = [];
      const visited = {};
      let current = tag;
      let depth = 0;
      while (current && depth < 64) {
        let id = null;
        let name = null;
        let parent = null;
        try {
          id = current.id ? current.id.primaryKey : null;
          name = current.name || null;
          parent = current.parent || null;
        } catch (_error) {
          break;
        }
        if (id && visited[id]) break;
        if (id) visited[id] = true;
        if (name) chain.push({ id, name });
        current = parent;
        depth += 1;
      }

      chain.reverse();
      const leaf = chain.length > 0 ? chain[chain.length - 1] : { id: leafId, name: tag.name || "" };
      const result = {
        id: leafId || leaf.id,
        name: leaf.name,
        path: chain.length > 0 ? chain.map((item) => item.name).join(" / ") : leaf.name,
        ancestorIds: chain.slice(0, -1).map((item) => item.id).filter((id) => !!id),
      };
      if (leafId) tagPathCache[leafId] = result;
      return result;
    }

    function collectTasks(node, parentId) {
      if (node.object && node.object instanceof Task) {
        let t = node.object;
        let id = t.id.primaryKey;

        // 记录任务信息（包含层级关系）
        taskMap[id] = {
          id: id,
          name: t.name,
          note: t.note || "",
          project: t.containingProject ? t.containingProject.name : (t.project ? t.project.name : null),
          tags: t.tags ? t.tags.map(serializeTag) : [],
          dueDate: t.dueDate ? t.dueDate.toISOString() : null,
          deferDate: t.deferDate ? t.deferDate.toISOString() : null,
          plannedDate: t.plannedDate ? t.plannedDate.toISOString() : null,
          completed: t.completed,
          dropped: !!(Task.Status && t.taskStatus === Task.Status.Dropped),
          flagged: t.flagged,
          estimatedMinutes: t.estimatedMinutes || null,
          repetitionRule: t.repetitionRule ? t.repetitionRule.toString() : null,
          creationDate: t.added ? t.added.toISOString() : null,
          completionDate: t.completionDate ? t.completionDate.toISOString() : null,
          parent: parentId,     // 父任务ID
          children: [],         // 子任务ID列表，后面补充
        };

        // 递归收集子任务
        node.children.forEach(childNode => {
          if (childNode.object && childNode.object instanceof Task) {
            let childId = childNode.object.id.primaryKey;
            taskMap[id].children.push(childId);
            collectTasks(childNode, id);
          } else {
            collectTasks(childNode, id);
          }
        });
      } else {
        // 不是任务节点，递归子节点
        node.children.forEach(childNode => collectTasks(childNode, parentId));
      }
    }

    // 开始收集任务（根任务的parent为null）
    if (rootNode && rootNode.children) {
      rootNode.children.forEach(node => collectTasks(node, null));
    }

    // 计算任务总数
    const taskCount = Object.keys(taskMap).length;

    // 返回结果（包含层级结构）
    const result = {
      success: true,
      perspectiveName: perspectiveName,
      perspectiveId: targetPerspective.identifier,
      count: taskCount,
      taskMap: taskMap
    };

    return JSON.stringify(result);

  } catch (error) {
    // 错误处理
    const errorResult = {
      success: false,
      error: error.message || String(error),
      perspectiveName: perspectiveName || null,
      perspectiveId: null,
      count: 0,
      taskMap: {}
    };

    return JSON.stringify(errorResult);
  } finally {
    // Restore only when the window is still showing the perspective selected
    // by this script. If the user changed it during collection, preserve that.
    if (window && originalPerspective && window.perspective === targetPerspective) {
      try {
        window.perspective = originalPerspective;
      } catch (_restoreError) {
        // The read result remains valid even if OmniFocus rejects UI restoration.
      }
    }
  }
})();