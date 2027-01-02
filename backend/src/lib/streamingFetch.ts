/**
 * Node's fetch keeps a full copy of a request body while sending it, in case the request has to be repeated after a redirect
 * or an authentication challenge (it tees the stream, and the unread half buffers everything). With these two options it is
 * never repeated, so no copy is kept. Measured with an 800 MB body: 92 MB of RSS instead of 875 (Node 20; 22 and 24 alike).
 */
export const NO_BODY_COPY = { redirect: 'error', window: null } as const;

/** fetch for the Supabase client: the options above for streamed uploads, everything else untouched. */
export const fetchWithoutBodyCopy: typeof fetch = (input, init) =>
  fetch(input, init?.body instanceof ReadableStream ? { ...init, ...NO_BODY_COPY } : init);
