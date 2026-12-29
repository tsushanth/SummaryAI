'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { Mail } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { getAttendeeRecap, setAttendeeRecap, type AttendeeRecapState } from '@/lib/api/attendeeRecap';

// PROPOSED TEXT, PENDING OWNER APPROVAL (2026-12-29). Same wording as the Android strings attendee_recap_*.
const TITLE = 'Email the recap to attendees';
const HINT =
  'When on, after a meeting from your calendar is summarized, Meeting Mind emails the summary and action items to the people invited (up to 15). Replies come to you, and anyone can unsubscribe.';

/**
 * Settings card: the attendee recap on/off switch. Renders nothing unless the server says the feature is available for
 * this account, so it stays hidden while ATTENDEE_RECAP_ENABLED is off (and also if the setting cannot be loaded).
 */
export function AttendeeRecapCard() {
  const { data, mutate } = useSWR('attendee-recap', getAttendeeRecap, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  if (!data?.available) return null;
  const checked = data.enabled === true;

  const toggle = async () => {
    if (saving) return;
    setSaveFailed(false);
    setSaving(true);
    const next = !checked;
    // Show the new value at once; put the old one back if the save fails
    void mutate({ ...data, enabled: next } as AttendeeRecapState, { revalidate: false });
    try {
      const stored = await setAttendeeRecap(next);
      void mutate(stored, { revalidate: false });
    } catch {
      void mutate({ ...data, enabled: checked } as AttendeeRecapState, { revalidate: false });
      setSaveFailed(true);
    }
    setSaving(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-5 w-5" aria-hidden="true" />
          {TITLE}
        </CardTitle>
        <CardDescription id="attendee-recap-hint">{HINT}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center gap-3">
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-labelledby="attendee-recap-label"
            aria-describedby="attendee-recap-hint"
            disabled={saving}
            onClick={toggle}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 ${
              checked ? 'bg-primary' : 'bg-muted'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-5 w-5 rounded-full bg-background shadow transition-transform ${
                checked ? 'translate-x-5' : 'translate-x-0.5'
              }`}
            />
          </button>
          <span id="attendee-recap-label" className="text-sm font-medium text-foreground">
            {checked ? 'On' : 'Off'}
          </span>
        </div>
        {saveFailed && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            Could not save your change. Check your connection and try again.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
