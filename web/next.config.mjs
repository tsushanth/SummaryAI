// Paths kept out of search results (X-Robots-Tag: noindex). Public pages with a canonical: /, /use-cases/*, /privacy, /terms, /delete-account.
const NOINDEX_PATHS = [
  '/auth', '/auth/:path*', '/subscription', '/subscription/:path*', '/admin', '/admin/:path*',
  '/recordings', '/recordings/:path*', '/meetings', '/meetings/:path*', '/chat', '/phone', '/phone/:path*',
  '/search', '/settings', '/settings/:path*', '/todos',
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  async redirects() {
    // The old Stripe checkout return URL; MeetingMind is free now and there is no checkout.
    return [
      { source: "/subscription/success", destination: "/recordings", permanent: false },
      // One host for search: www.meetingmind.org served the same pages (Search Console "Duplicate without user-selected canonical", 2026-12-20).
      { source: "/:path*", has: [{ type: "host", value: "www.meetingmind.org" }], destination: "https://meetingmind.org/:path*", permanent: true },
    ];
  },
  async headers() {
    // Public share pages: never cached, indexed, or leaked via Referer (the token is in the URL).
    return [
      {
        // Baseline hardening for every page. Listed first so the more specific rules below can override a key.
        source: '/:path*',
        headers: [
          { key: 'Strict-Transport-Security', value: 'max-age=15552000' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Content-Security-Policy', value: "object-src 'none'; base-uri 'self'; frame-ancestors 'self'" },
        ],
      },
      {
        source: '/share/:path*',
        headers: [
          { key: 'Cache-Control', value: 'no-store' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      // Sign-in, checkout, admin and the signed-in app answer 200 (or 307 to /auth) but are not search results.
      // /auth?next=... variants were duplicates with no canonical. The sitemap lists only the public pages (app/sitemap.ts).
      ...NOINDEX_PATHS.map((source) => ({ source, headers: [{ key: 'X-Robots-Tag', value: 'noindex' }] })),
      {
        // Landing-page screenshots: replaced by publishing new files, so a day of caching is plenty.
        source: '/landing/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' }],
      },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'mlofjzlmncgnhxbiuemf.supabase.co',
      },
      {
        protocol: 'https',
        hostname: 'lh3.googleusercontent.com',
      },
    ],
  },
};

export default nextConfig;
