// Cloudflare Web Analytics (RUM) beacon, server-rendered into the HTML of the PUBLIC pages only (lib/analytics.ts COUNTED_PATHS:
// /, /auth, /privacy, /terms, /delete-account). meetingmind.org is DNS-only on Cloudflare (served by Fly), so Cloudflare cannot
// inject the beacon itself. It adds to Gaugemint and PostHog and replaces neither. Cookieless; the token is public.
// "spa": false: the beacon would otherwise follow client-side route changes into the signed-in app pages (PostHog's surface),
// so it only counts full page loads of the page it was rendered on.
export const CLOUDFLARE_BEACON_TOKEN = '3a07797911e2432ab06781818580b2a2'; // gitleaks:allow (public beacon token, ships in page HTML)

export default function CloudflareBeacon() {
  return (
    <script
      defer
      src="https://static.cloudflareinsights.com/beacon.min.js"
      data-cf-beacon={JSON.stringify({ token: CLOUDFLARE_BEACON_TOKEN, spa: false })}
    />
  );
}
