/** What `supabaseAdmin.storage.from(bucket).download(path)` returns: awaitable as a Blob, or read through `.asStream()`. */
type Result = { data: Blob | null; error: unknown };
export function downloadOf(result: Result): Promise<Result> & { asStream(): Promise<{ data: ReadableStream | null; error: unknown }> } {
  return Object.assign(Promise.resolve(result), {
    asStream: async () => ({ data: result.data ? result.data.stream() : null, error: result.error }),
  });
}
