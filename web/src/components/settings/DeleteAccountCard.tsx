'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Loader2, Trash2 } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog } from '@/components/ui/dialog';
import { useAuth } from '@/components/auth/AuthProvider';
import { useSubscription } from '@/hooks/useSubscription';
import { deleteAccount } from '@/lib/api/account';
import {
  DELETE_CONFIRM_WORD,
  deleteAccountGate,
  deleteAccountThenSignOut,
  isDeleteConfirmed,
} from '@/lib/accountDelete';

/**
 * Danger zone: permanently delete the account after typing DELETE. Signs out and goes to the landing page.
 * Deletion is refused while the user has a Stripe subscription that can still charge, and while the billing
 * status is unknown (loading or failed to load); see deleteAccountGate.
 */
export function DeleteAccountCard() {
  const { signOut } = useAuth();
  const { subscription, isLoading, error: subscriptionError } = useSubscription();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = deleteAccountGate({ isLoading, error: subscriptionError, subscription });

  const close = () => {
    if (busy) return;
    setOpen(false);
    setTyped('');
    setError(null);
  };

  const confirm = async () => {
    if (!gate.canDelete || !isDeleteConfirmed(typed)) return;
    setBusy(true);
    setError(null);
    const result = await deleteAccountThenSignOut({ remove: deleteAccount, signOut });
    if (result.ok) {
      // Full navigation so no signed-in client state survives
      window.location.assign('/');
    } else {
      setBusy(false);
      setError(result.message);
    }
  };

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-destructive">Delete account</CardTitle>
          <CardDescription>Permanently delete your account and everything in it</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" className="text-destructive" onClick={() => setOpen(true)}>
            <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
            Delete my account
          </Button>
        </CardContent>
      </Card>

      <Dialog open={open} onClose={close} title="Delete your account?">
        <div className="space-y-3 text-sm text-muted-foreground">
          <p>
            This permanently deletes your account and your data: recordings and their audio files, transcripts,
            summaries, to-dos, calendar connections and settings. It cannot be undone. The same account is used in the
            mobile apps, so it is deleted there too.
          </p>
          {gate.state === 'stripe_subscription' && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-destructive">
              {gate.message}{' '}
              <Link href="/subscription" className="underline underline-offset-2">
                Go to Billing to cancel it
              </Link>
              .
            </p>
          )}
          {(gate.state === 'checking' || gate.state === 'check_failed') && (
            <p role="status" className="rounded-md bg-muted p-3 text-foreground">
              {gate.message}
            </p>
          )}
          {gate.state === 'allowed' && gate.storeNotice && (
            <p role="alert" className="rounded-md bg-destructive/10 p-3 text-destructive">
              {gate.storeNotice}
            </p>
          )}
          {gate.canDelete && (
            <label className="block">
              <span className="mb-1 block text-foreground">
                Type <strong>{DELETE_CONFIRM_WORD}</strong> to confirm
              </span>
              <Input
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                disabled={busy}
              />
            </label>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="mt-6 flex justify-end gap-2">
          <Button variant="outline" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={busy || !gate.canDelete || !isDeleteConfirmed(typed)}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Delete account
          </Button>
        </div>
      </Dialog>
    </>
  );
}
