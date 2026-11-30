/**
 * Fetches the free DB-IP "IP to Country Lite" file (no account, no key) into a local directory. Only used when
 * USER_COUNTRY_IP_DB=auto. A file already on disk for the month is reused. The download goes to a temporary name and is
 * renamed only when complete, so a cut connection never leaves a half file under the real name.
 */
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DBIP_FREE_BASE, MAX_DOWNLOAD_BYTES, dbipFileNames } from './geoCountry.js';

export interface DownloadDeps {
  fetchImpl: typeof fetch;
  now: () => Date;
  dir: string;
  timeoutMs?: number;
}

/** Path of a usable range file in `dir` (downloading it when needed). Throws when neither this month's nor last month's file can be had. */
export async function ensureDbipFile(deps: DownloadDeps): Promise<string> {
  await mkdir(deps.dir, { recursive: true });
  let lastError = 'no file name';
  for (const name of dbipFileNames(deps.now())) {
    const dest = join(deps.dir, name);
    try {
      const st = await stat(dest);
      if (st.size > 1_000_000) return dest;
    } catch { /* not on disk yet */ }
    try {
      const res = await deps.fetchImpl(DBIP_FREE_BASE + name, { signal: AbortSignal.timeout(deps.timeoutMs ?? 120_000), redirect: 'follow' });
      if (!res.ok) { lastError = `${name}: HTTP ${res.status}`; continue; }
      const declared = Number(res.headers.get('content-length') ?? 0);
      if (declared > MAX_DOWNLOAD_BYTES) { lastError = `${name}: too large`; continue; }
      const body = Buffer.from(await res.arrayBuffer());
      if (body.length > MAX_DOWNLOAD_BYTES || body.length < 1_000_000) { lastError = `${name}: unexpected size`; continue; }
      const tmp = `${dest}.part`;
      await writeFile(tmp, body);
      await rename(tmp, dest);
      return dest;
    } catch (e) {
      lastError = `${name}: ${e instanceof Error ? e.name : 'error'}`;
    }
  }
  throw new Error(`country file unavailable (${lastError})`);
}
