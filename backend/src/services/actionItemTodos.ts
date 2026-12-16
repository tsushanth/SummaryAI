/**
 * Summary action items -> to-dos. One function for both ways in:
 *  - the button: POST /api/recordings/:id/action-items-to-todos (routes/intelligence.ts)
 *  - automatically, right after a summary is stored (processingService: uploads, meeting bots, phone calls, re-processing;
 *    routes/intelligence.ts: regenerate-summary).
 *
 * Rule for the automatic path (owner decision 2026-12-16, simplest rule that never brings back a deleted to-do):
 *  - It runs at most once per recording. `recordings.action_item_todos_at` (migration 046) is claimed atomically
 *    (`UPDATE ... WHERE action_item_todos_at IS NULL`), so two runs at once, a re-summarise or a re-process never add
 *    anything again. A to-do the person deleted therefore stays deleted. A re-summarise that rewords the items does not
 *    add near-duplicates either; the person can still press the button to add the new wording.
 *  - It does not run when the recording already has to-dos linked to it (e.g. made with the button before this
 *    change), for the same reason.
 *  - Zero action items: nothing is created and nothing is claimed, so a later re-summarise that does find items still
 *    creates them.
 *  - It never throws: a failure is logged and the claim is released, so the button (or a later re-summarise) can retry.
 *  - Without migration 046 (the column does not exist yet) it creates nothing and logs once per call.
 *
 * The button follows the same once-per-recording rule (buttonTodosFromActionItems):
 *  - `action_item_todos_at` set (the automatic path or an earlier press made them): it creates nothing and returns the
 *    recording's existing to-dos. Title matching alone is not enough here: a re-summarise rewords the items (verified in
 *    production on 2026-12-16: a press after two re-summarises made 5 near-duplicates), and a deleted to-do stays deleted.
 *  - Not set (recordings summarised before this change, the automatic path failed, or migration 046 missing): it adds
 *    the items that are not yet a to-do of this recording (matched on every wording the title may have, see
 *    actionTitleForms), as it always did, then stamps the column.
 */
import { v4 as uuidv4 } from 'uuid';

import { supabaseAdmin } from '../lib/supabase.js';
import { actionTitleForms, displayActionItem, type SpeakerNames } from '../lib/speakers.js';
import { normalizeActionItems } from './summaryService.js';

/** Accept YYYY-MM-DD or a full ISO date; anything else (e.g. "next week") becomes null. */
export function toIsoDueDate(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}/.test(value.trim())) return null;
  const d = new Date(value.trim());
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface ActionItemTodosResult {
  /** To-dos created by this call. */
  created: any[];
  /** Action items that already were a to-do of this recording. */
  skipped: number;
  /** Every to-do of this person linked to this recording after the call (existing and created). */
  all: any[];
  /** Number of action items in the summary. */
  items: number;
}

const titleKey = (title: string) => title.slice(0, 500).trim().toLowerCase();

async function loadActionItems(recordingId: string) {
  const { data: summary, error } = await supabaseAdmin
    .from('summaries')
    .select('action_items')
    .eq('recording_id', recordingId)
    .maybeSingle();
  if (error) throw new Error(`summary read failed: ${error.message}`);
  return normalizeActionItems(summary?.action_items);
}

async function linkedTodos(recordingId: string, userId: string): Promise<any[]> {
  const { data, error } = await supabaseAdmin
    .from('todos')
    .select('*')
    .eq('user_id', userId)
    .eq('recording_id', recordingId);
  if (error) throw new Error(`todos read failed: ${error.message}`);
  return data ?? [];
}

/**
 * Creates a to-do for every action item of the recording's summary that is not one yet. Same columns as the button
 * always wrote: title (the summary's own language, speaker names as the person reads them), priority, assignee,
 * due date (only a real date). Throws on a database error; the caller decides what that means.
 */
export async function createTodosFromActionItems(recordingId: string, userId: string): Promise<ActionItemTodosResult> {
  const items = await loadActionItems(recordingId);
  const existing = await linkedTodos(recordingId, userId);
  if (items.length === 0) return { created: [], skipped: 0, all: existing, items: 0 };

  const have = new Set(existing.map((t: { title: string }) => titleKey(String(t.title ?? ''))));
  // A to-do is a copy people read, so it is saved with names or numbers from 1.
  const { data: tr } = await supabaseAdmin.from('transcripts').select('speaker_names').eq('recording_id', recordingId).maybeSingle();
  const names: SpeakerNames = tr?.speaker_names;

  const seen = new Set<string>();
  const rows: any[] = [];
  for (const item of items) {
    if (actionTitleForms(item.task, names).some((t) => have.has(titleKey(t)))) continue;
    const shown = displayActionItem(item, names);
    const title = shown.task.slice(0, 500);
    // The same task twice in one summary becomes one to-do.
    if (seen.has(titleKey(title))) continue;
    seen.add(titleKey(title));
    rows.push({
      id: uuidv4(),
      user_id: userId,
      recording_id: recordingId,
      title,
      priority: shown.priority,
      assignee: shown.assignee,
      due_date: toIsoDueDate(shown.due_date),
      is_completed: false,
    });
  }

  if (rows.length === 0) return { created: [], skipped: items.length, all: existing, items: items.length };
  const { data: created, error } = await supabaseAdmin.from('todos').insert(rows).select();
  if (error || !created) throw new Error(`todos insert failed: ${error?.message ?? 'no rows returned'}`);
  return { created, skipped: items.length - rows.length, all: [...existing, ...created], items: items.length };
}

/** True when to-dos were already made for this recording (column set). False when not, or when it cannot be read. */
async function todosAlreadyMade(recordingId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin.from('recordings').select('action_item_todos_at').eq('id', recordingId).maybeSingle();
    return !error && !!data?.action_item_todos_at;
  } catch {
    return false;
  }
}

/** The button. See the header for the rule. Throws on a database error while creating. */
export async function buttonTodosFromActionItems(recordingId: string, userId: string): Promise<ActionItemTodosResult> {
  if (await todosAlreadyMade(recordingId)) {
    const items = await loadActionItems(recordingId);
    return { created: [], skipped: items.length, all: await linkedTodos(recordingId, userId), items: items.length };
  }
  const result = await createTodosFromActionItems(recordingId, userId);
  if (result.items > 0) await markActionItemTodosDone(recordingId);
  return result;
}

/** Best effort: marks the recording so the automatic path leaves it alone. Never throws. */
export async function markActionItemTodosDone(recordingId: string): Promise<void> {
  try {
    await supabaseAdmin
      .from('recordings')
      .update({ action_item_todos_at: new Date().toISOString() })
      .eq('id', recordingId)
      .is('action_item_todos_at', null);
  } catch {
    /* column missing or database down: the title match still stops duplicates */
  }
}

export type AutoTodosOutcome =
  | 'created'
  | 'no_action_items'
  | 'already_done'
  | 'has_todos'
  | 'migration_missing'
  | 'failed';

/**
 * The automatic path. Called after the summary is stored; never throws and never rejects, so callers can `void` it.
 * Returns what happened, for logs and tests.
 */
export async function autoCreateTodosFromActionItems(recordingId: string, userId: string): Promise<AutoTodosOutcome> {
  let claimed = false;
  try {
    const items = await loadActionItems(recordingId);
    if (items.length === 0) return 'no_action_items';

    const { data: won, error: claimError } = await supabaseAdmin
      .from('recordings')
      .update({ action_item_todos_at: new Date().toISOString() })
      .eq('id', recordingId)
      .is('action_item_todos_at', null)
      .select('id');
    if (claimError) {
      if (/action_item_todos_at/.test(String(claimError.message))) {
        console.warn(`[auto-todos] ${recordingId}: migration 046 not applied, no to-dos created`);
        return 'migration_missing';
      }
      throw new Error(`claim failed: ${claimError.message}`);
    }
    if (!won || (Array.isArray(won) && won.length === 0)) return 'already_done';
    claimed = true;

    // To-dos already linked (the button before this change, or a voice debrief): leave the recording alone.
    if ((await linkedTodos(recordingId, userId)).length > 0) return 'has_todos';

    const r = await createTodosFromActionItems(recordingId, userId);
    console.log(`[auto-todos] ${recordingId}: created ${r.created.length} to-dos from ${r.items} action items`);
    return 'created';
  } catch (e) {
    console.error(`[auto-todos] ${recordingId}: failed, summary unaffected:`, e instanceof Error ? e.message : e);
    if (claimed) {
      // Release the claim so the button or a later re-summarise can try again.
      try {
        await supabaseAdmin.from('recordings').update({ action_item_todos_at: null }).eq('id', recordingId);
      } catch { /* logged above */ }
    }
    return 'failed';
  }
}
