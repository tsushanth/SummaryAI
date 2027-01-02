import Link from 'next/link';
import { RibbonMark } from '@/components/ui/ribbon-mark';
import { USE_CASES, useCasePath } from '@/lib/useCases';
import { playUrl } from '@/lib/playLinks';

/** Sibling site we link to (owner pairing 2027-01-01: MeetingMind <-> ScribeAI, both note takers). */
export const SCRIBEAI_URL = 'https://scribeai.online/?utm_source=meetingmind_web&utm_medium=referral&utm_campaign=footer';

/** Footer for the public marketing pages: product links, use cases, legal, and the related KreativeKoala app. */
export function SiteFooter() {
  return (
    <footer className="border-t border-border text-muted-foreground">
      <div className="mx-auto grid max-w-6xl gap-10 px-4 py-12 text-sm sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
        <div>
          <Link href="/" className="flex items-center gap-2 text-foreground">
            <RibbonMark className="h-5 w-5" />
            <span className="font-semibold">MeetingMind</span>
          </Link>
          <p className="mt-3 max-w-xs leading-relaxed">Free AI meeting notes for Android and the web.</p>
        </div>
        <nav aria-label="Use cases">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-foreground">Use cases</h2>
          <ul className="space-y-2">
            {USE_CASES.map((u) => (
              <li key={u.slug}>
                <Link href={useCasePath(u.slug)} className="rounded-sm hover:text-foreground">
                  {u.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Product">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-foreground">Product</h2>
          <ul className="space-y-2">
            <li><Link href="/auth" className="rounded-sm hover:text-foreground">Web app</Link></li>
            <li>
              <a href={playUrl('footer')} target="_blank" rel="noopener noreferrer" className="rounded-sm hover:text-foreground">
                Android app on Google Play
              </a>
            </li>
            <li><Link href="/privacy" className="rounded-sm hover:text-foreground">Privacy</Link></li>
            <li><Link href="/terms" className="rounded-sm hover:text-foreground">Terms</Link></li>
            <li><Link href="/delete-account" className="rounded-sm hover:text-foreground">Delete account</Link></li>
          </ul>
        </nav>
        <div>
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-foreground">More from KreativeKoala</h2>
          <p className="leading-relaxed">
            <a href={SCRIBEAI_URL} className="font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">
              Scribe AI
            </a>{' '}
            turns lectures, YouTube videos and PDFs into study notes, flashcards and quizzes.
          </p>
        </div>
      </div>
      <div className="border-t border-border">
        <p className="mx-auto max-w-6xl px-4 py-6 text-xs sm:px-6">&copy; {new Date().getFullYear()} MeetingMind, made by KreativeKoalaSolutions LLC</p>
      </div>
    </footer>
  );
}
