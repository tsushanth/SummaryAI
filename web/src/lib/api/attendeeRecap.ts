import { apiClient } from './client';

/**
 * Body of GET and PUT /api/attendee-recap (backend routes/attendeeRecap.ts). `available` is false while the server switch
 * (ATTENDEE_RECAP_ENABLED / ATTENDEE_RECAP_TESTER_IDS) is off for this account; the settings card is then not shown at all.
 */
export interface AttendeeRecapState {
  available: boolean;
  enabled: boolean;
}

export function getAttendeeRecap(): Promise<AttendeeRecapState> {
  return apiClient<AttendeeRecapState>('/api/attendee-recap');
}

export function setAttendeeRecap(enabled: boolean): Promise<AttendeeRecapState> {
  return apiClient<AttendeeRecapState>('/api/attendee-recap', {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });
}
