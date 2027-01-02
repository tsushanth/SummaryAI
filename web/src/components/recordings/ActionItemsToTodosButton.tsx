'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ListChecks, ListPlus, Loader2 } from 'lucide-react';
import { mutate } from 'swr';
import { Button, buttonVariants } from '@/components/ui/button';
import { actionItemsToTodos } from '@/lib/api/intelligence';
import { actionItemsButtonMode, actionItemsMessage, recordingHasTodos } from '@/lib/actionItemsTodos';

/**
 * Creates todos from the summary's action items. Once the recording has to-dos (`actionItemTodosAt` stamped by the
 * backend, which makes them automatically, or a press here found some) it becomes a link to the to-dos instead.
 */
export function ActionItemsToTodosButton({
  recordingId,
  actionItemTodosAt,
}: {
  recordingId: string;
  actionItemTodosAt?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  const [madeThisSession, setMadeThisSession] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const run = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await actionItemsToTodos(recordingId);
      setMessage({ text: actionItemsMessage(res.todos.length, res.skipped), error: false });
      if (recordingHasTodos(res)) setMadeThisSession(true);
      // Refresh any cached todo lists (keys all start with 'todos')
      void mutate((key) => Array.isArray(key) && key[0] === 'todos');
    } catch {
      setMessage({ text: 'Could not add action items to todos', error: true });
    } finally {
      setBusy(false);
    }
  };

  const mode = actionItemsButtonMode(actionItemTodosAt, madeThisSession);

  return (
    <div className="mt-3">
      {mode === 'view' ? (
        <Link href="/todos" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          <ListChecks className="mr-2 h-4 w-4" aria-hidden="true" />
          View in my todos
        </Link>
      ) : (
        <Button variant="outline" size="sm" onClick={run} disabled={busy}>
          {busy ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <ListPlus className="mr-2 h-4 w-4" aria-hidden="true" />
          )}
          {busy ? 'Adding...' : 'Add to my todos'}
        </Button>
      )}
      {message && (
        <p
          role={message.error ? 'alert' : 'status'}
          className={message.error ? 'mt-2 text-sm text-destructive' : 'mt-2 text-sm text-muted-foreground'}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
