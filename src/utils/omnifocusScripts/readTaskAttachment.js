(() => {
  const taskId = injectedArgs && injectedArgs.taskId ? injectedArgs.taskId : null;
  const taskName = injectedArgs && injectedArgs.taskName ? injectedArgs.taskName : null;
  const attachmentId = injectedArgs && injectedArgs.attachmentId ? injectedArgs.attachmentId : null;
  const attachmentName = injectedArgs && injectedArgs.attachmentName ? injectedArgs.attachmentName : null;

  function readWrapperContents(wrapper) {
    try {
      if (wrapper.regularFileContents && typeof wrapper.regularFileContents.toBase64 === 'function') {
        return wrapper.regularFileContents.toBase64();
      }
    } catch {
      // Fall through to alternate accessor
    }

    try {
      if (wrapper.contents && typeof wrapper.contents.toBase64 === 'function') {
        return wrapper.contents.toBase64();
      }
    } catch {
      // Nothing else to do
    }

    return null;
  }

  try {
    if ((!taskId && !taskName) || (!attachmentId && !attachmentName)) {
      throw new Error('taskId/taskName and attachmentId/attachmentName are required');
    }

    const task = flattenedTasks.find(candidate => {
      if (taskId) {
        return candidate.id.primaryKey === taskId;
      }

      return candidate.name === taskName;
    });

    if (!task) {
      throw new Error('Task not found');
    }

    const wrappers = task.attachments || [];
    let targetWrapper = null;
    let resolvedAttachmentId = null;
    let resolvedAttachmentName = null;

    for (let index = 0; index < wrappers.length; index += 1) {
      const wrapper = wrappers[index];
      let name = null;

      try {
        name = wrapper.preferredFilename || null;
      } catch {
        name = null;
      }

      const generatedId = `embedded-${index + 1}`;
      // Trim before the positional fallback, exactly as the attachment listing
      // does, so a whitespace-only filename is read under the same
      // "attachment-N" name it was listed under.
      const trimmedName = name ? String(name).trim() : '';
      const generatedName = trimmedName || `attachment-${index + 1}`;

      // An id is the sole selector when given, matching selectTaskAttachment;
      // a name lookup is trimmed and case-insensitive, also matching it.
      const matches = attachmentId
        ? generatedId === attachmentId
        : generatedName.toLowerCase() === String(attachmentName || '').trim().toLowerCase();

      if (matches) {
        targetWrapper = wrapper;
        resolvedAttachmentId = generatedId;
        resolvedAttachmentName = generatedName;
        break;
      }
    }

    if (!targetWrapper) {
      throw new Error('Embedded attachment not found');
    }

    const base64 = readWrapperContents(targetWrapper);

    if (!base64) {
      throw new Error('Attachment content could not be read');
    }

    return JSON.stringify({
      success: true,
      attachment: {
        id: resolvedAttachmentId,
        name: resolvedAttachmentName,
        source: 'embedded'
      },
      content: {
        base64
      }
    });
  } catch (error) {
    return JSON.stringify({
      success: false,
      error: error && error.message ? error.message : String(error)
    });
  }
})();
