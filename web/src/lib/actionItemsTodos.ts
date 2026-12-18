/**
 * State of the "Add to my todos" button under a summary's action items.
 *
 * Backend v97 makes to-dos from the action items automatically, once per recording, and stamps
 * `recordings.action_item_todos_at`. A press after that creates nothing and returns the recording's to-dos in
 * `recording_todos`. So once the recording has to-dos the button opens them instead of adding.
 */

export type ActionItemsButtonMode = 'add' | 'view';

export function actionItemsButtonMode(
  actionItemTodosAt: string | null | undefined,
  todosMadeThisSession: boolean
): ActionItemsButtonMode {
  return todosMadeThisSession || !!actionItemTodosAt ? 'view' : 'add';
}

/** True when the button's answer shows the recording now has to-dos (made by this press or earlier). */
export function recordingHasTodos(res: { todos?: unknown[] | null; recording_todos?: unknown[] | null }): boolean {
  return (res.todos?.length ?? 0) > 0 || (res.recording_todos?.length ?? 0) > 0;
}

/** Message shown after a press. */
export function actionItemsMessage(added: number, skipped: number): string {
  if (added === 0) return 'All action items are already in your todos';
  if (skipped > 0) return `Added ${added} to your todos (${skipped} already there)`;
  return `Added ${added} to your todos`;
}
