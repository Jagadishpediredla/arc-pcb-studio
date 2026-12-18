import { artifactManager } from './ArtifactManager';

export interface PlanStepItem {
  id?: string;
  step?: string;
  text?: string;
  title?: string;
  content?: string;
  status?: 'pending' | 'in_progress' | 'in-progress' | 'completed' | 'done';
}

export interface SyncPlanOptions {
  plan?: Array<PlanStepItem | string>;
  explanation?: string;
  action?: 'clear' | 'reset' | 'update';
}

/**
 * Maps and synchronizes the AI agent's `update_plan` tool calls
 * directly to `task.md` via ArtifactManager, powering the Tasks View
 * in the Command Panel Dock with real-time checkpoints.
 */
export async function syncPlanToTaskArtifact(
  options: SyncPlanOptions | Array<PlanStepItem | string>
): Promise<{ success: boolean; markdown: string; explanation: string }> {
  const normalized: SyncPlanOptions = Array.isArray(options) 
    ? { plan: options } 
    : (options || {});

  const { plan = [], explanation = 'Plan updated', action } = normalized;

  // Handle explicit clear or reset
  if (action === 'clear' || action === 'reset' || (Array.isArray(plan) && plan.length === 0 && action)) {
    const blank = `# Task Tracker\n\n## In Progress\n\n## Pending\n\n## Completed\n`;
    try {
      await artifactManager.saveTask(blank, 'Task list cleared');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('artifact-updated', { detail: { name: 'task.md' } }));
      }
      return { success: true, markdown: blank, explanation: 'Tasks cleared' };
    } catch (e: any) {
      console.warn('[taskPlanSync] Failed to clear task.md:', e);
      return { success: false, markdown: blank, explanation: e?.message || 'Failed to clear task.md' };
    }
  }

  const inProgress: string[] = [];
  const pending: string[] = [];
  const completed: string[] = [];

  for (const item of plan) {
    if (!item) continue;
    let text = '';
    let status = 'pending';

    if (typeof item === 'string') {
      text = item.trim();
      // Detect markdown prefixes like - [x], - [/], - [ ]
      if (text.startsWith('- [x]') || text.startsWith('- [X]')) {
        status = 'completed';
        text = text.replace(/^- \[[xX]\]\s*/, '');
      } else if (text.startsWith('- [/]')) {
        status = 'in_progress';
        text = text.replace(/^- \[\/\]\s*/, '');
      } else if (text.startsWith('- [ ]')) {
        status = 'pending';
        text = text.replace(/^- \[[ ]\]\s*/, '');
      }
    } else {
      text = (item.step || item.text || item.title || item.content || '').trim();
      status = (item.status || 'pending').toLowerCase();
    }

    if (!text) continue;

    if (status === 'completed' || status === 'done') {
      completed.push(text);
    } else if (status === 'in_progress' || status === 'in-progress' || status === 'active') {
      inProgress.push(text);
    } else {
      pending.push(text);
    }
  }

  // Build markdown structure recognized by TasksView.tsx
  const lines: string[] = ['# Task Tracker', ''];

  lines.push('## In Progress');
  for (const t of inProgress) {
    lines.push(`- [/] ${t}`);
  }
  lines.push('');

  lines.push('## Pending');
  for (const t of pending) {
    lines.push(`- [ ] ${t}`);
  }
  lines.push('');

  lines.push('## Completed');
  for (const t of completed) {
    lines.push(`- [x] ${t}`);
  }
  lines.push('');

  const markdown = lines.join('\n');

  try {
    await artifactManager.saveTask(markdown, explanation);
    // Explicitly dispatch event in case TasksView is mounted
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('artifact-updated', { detail: { name: 'task.md' } }));
    }
    return { success: true, markdown, explanation };
  } catch (e: any) {
    console.warn('[taskPlanSync] Failed to save task.md via ArtifactManager:', e);
    return { success: false, markdown, explanation: e?.message || 'Failed to save task.md' };
  }
}
