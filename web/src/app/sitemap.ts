import type { MetadataRoute } from 'next';
import { USE_CASES, useCasePath } from '@/lib/useCases';

const BASE = 'https://meetingmind.org';
const PATHS = ['/', ...USE_CASES.map((u) => useCasePath(u.slug)), '/privacy', '/terms', '/delete-account'];

export default function sitemap(): MetadataRoute.Sitemap {
  return PATHS.map((path) => ({ url: path === '/' ? `${BASE}/` : `${BASE}${path}` }));
}
