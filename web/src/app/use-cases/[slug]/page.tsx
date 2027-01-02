import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, Lightbulb } from 'lucide-react';
import { RibbonMark } from '@/components/ui/ribbon-mark';
import { SiteFooter } from '@/components/marketing/SiteFooter';
import CloudflareBeacon from '@/components/analytics/CloudflareBeacon';
import { USE_CASES, useCaseBySlug, useCasePath } from '@/lib/useCases';
import { APP_LD, ORGANIZATION_LD, SITE_URL, graph, jsonLd } from '@/lib/structuredData';
import { playUrl } from '@/lib/playLinks';

export const dynamicParams = false;

const OG_IMAGE = { url: '/opengraph-image', width: 1200, height: 630, alt: 'MeetingMind: free AI meeting notes, summaries and action items' };

export function generateStaticParams() {
  return USE_CASES.map((u) => ({ slug: u.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }): Metadata {
  const u = useCaseBySlug(params.slug);
  if (!u) return {};
  const path = useCasePath(u.slug);
  return {
    title: u.title,
    description: u.description,
    alternates: { canonical: path },
    // A page-level openGraph replaces the inherited one, so the shared card (app/opengraph-image.tsx) is named again here.
    openGraph: { title: u.title, description: u.description, url: path, siteName: 'MeetingMind', type: 'website', images: [OG_IMAGE] },
    twitter: { card: 'summary_large_image', title: u.title, description: u.description, images: [OG_IMAGE] },
  };
}

const BARS = ['#4A4DCB', '#0B7A75', '#B4501A', '#A33A5B'];

export default function UseCasePage({ params }: { params: { slug: string } }) {
  const u = useCaseBySlug(params.slug);
  if (!u) notFound();
  const url = `${SITE_URL}${useCasePath(u.slug)}`;
  const others = USE_CASES.filter((o) => o.slug !== u.slug);

  const ld = graph(
    ORGANIZATION_LD,
    APP_LD,
    {
      '@type': 'WebPage',
      '@id': `${url}#page`,
      url,
      name: u.title,
      description: u.description,
      isPartOf: { '@type': 'WebSite', name: 'MeetingMind', url: `${SITE_URL}/` },
      about: { '@id': APP_LD['@id'] },
      primaryImageOfPage: u.photo.src,
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'MeetingMind', item: `${SITE_URL}/` },
        { '@type': 'ListItem', position: 2, name: u.label, item: url },
      ],
    },
    {
      '@type': 'FAQPage',
      mainEntity: u.faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    },
  );

  return (
    <div className="min-h-screen bg-background text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(ld) }} />
      <nav aria-label="Primary" className="sticky top-0 z-50 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5 rounded-md">
            <RibbonMark className="h-7 w-7" />
            <span className="text-lg font-semibold tracking-tight">MeetingMind</span>
          </Link>
          <div className="flex items-center gap-3 sm:gap-4">
            <Link href="/auth" className="hidden min-h-[44px] items-center rounded-sm text-[15px] text-muted-foreground hover:text-foreground sm:flex">
              Sign in
            </Link>
            <Link
              href="/auth"
              className="inline-flex h-11 items-center rounded-md bg-primary px-5 text-[15px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Start free
            </Link>
          </div>
        </div>
      </nav>

      <main>
        {/* Hero with a real photo */}
        <section>
          <div className="mx-auto grid max-w-6xl items-center gap-10 px-4 pb-14 pt-10 sm:px-6 sm:pt-16 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-14">
            <div>
              <p className="text-sm font-semibold uppercase tracking-wide text-primary">{u.label}</p>
              <h1 className="mt-3 text-[2.25rem] font-semibold leading-[1.08] tracking-tight sm:text-5xl">{u.h1}</h1>
              <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground">{u.intro}</p>
              <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
                <Link
                  href="/auth"
                  className="inline-flex h-12 items-center gap-2 rounded-md bg-primary px-7 text-[15px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
                >
                  Start free <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <a
                  href={playUrl('hero')}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center rounded-sm text-[15px] font-semibold underline decoration-2 underline-offset-4 hover:text-primary"
                >
                  Get the Android app
                </a>
                <p className="text-sm text-muted-foreground">Free to use. No credit card.</p>
              </div>
            </div>
            <figure className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={u.photo.src} alt={u.photo.alt} width={1200} height={800} className="h-auto w-full object-cover" loading="eager" decoding="async" />
              <figcaption className="px-4 py-2 text-xs text-muted-foreground">
                Photo:{' '}
                <a href={u.photo.creditUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
                  {u.photo.credit}
                </a>
              </figcaption>
            </figure>
          </div>
        </section>

        {/* Steps */}
        <section className="border-t border-border bg-card">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16">
            <h2 className="text-3xl font-semibold tracking-tight">{u.stepsHeading}</h2>
            <ol className="mt-10 grid gap-8 sm:grid-cols-3">
              {u.steps.map((s, i) => (
                <li key={s.title}>
                  <span
                    className="inline-flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold text-white"
                    style={{ backgroundColor: BARS[i % BARS.length] }}
                  >
                    {i + 1}
                  </span>
                  <h3 className="mt-3 text-lg font-semibold">{s.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{s.body}</p>
                </li>
              ))}
            </ol>
            {u.tip && (
              <div className="mt-10 flex max-w-3xl gap-3 rounded-lg border border-border bg-background p-4">
                <Lightbulb className="mt-0.5 h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
                <p className="text-[15px] leading-relaxed">
                  <span className="font-semibold">{u.tip.title}.</span>{' '}
                  <span className="text-muted-foreground">{u.tip.body}</span>
                </p>
              </div>
            )}
          </div>
        </section>

        {/* What you get */}
        <section className="border-t border-border">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-16">
            <h2 className="text-3xl font-semibold tracking-tight">{u.pointsHeading}</h2>
            <ul className="mt-10 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
              {u.points.map((p, i) => (
                <li key={p.title} className="border-l-[3px] pl-4" style={{ borderLeftColor: BARS[i % BARS.length] }}>
                  <h3 className="text-base font-semibold">{p.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{p.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* FAQ (visible; mirrors the FAQPage JSON-LD) */}
        <section className="border-t border-border bg-card">
          <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6 sm:py-16">
            <h2 className="text-3xl font-semibold tracking-tight">Questions</h2>
            <div className="mt-8 divide-y divide-border border-y border-border">
              {u.faq.map((f) => (
                <details key={f.q} className="group py-4" open>
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold">
                    <span>{f.q}</span>
                    <span className="text-muted-foreground transition-transform group-open:rotate-45" aria-hidden="true">+</span>
                  </summary>
                  <p className="pt-2 text-[15px] leading-relaxed text-muted-foreground">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Closing CTA + related pages */}
        <section className="border-t border-border">
          <div className="mx-auto max-w-6xl px-4 py-14 text-center sm:px-6 sm:py-16">
            <h2 className="text-3xl font-semibold tracking-tight">Your next meeting, already written up.</h2>
            <Link
              href="/auth"
              className="mt-8 inline-flex h-12 items-center rounded-md bg-primary px-8 text-[15px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Start free
            </Link>
            <p className="mt-10 text-sm text-muted-foreground">
              Also see:{' '}
              {others.map((o, i) => (
                <span key={o.slug}>
                  <Link href={useCasePath(o.slug)} className="underline underline-offset-4 hover:text-foreground">
                    {o.label}
                  </Link>
                  {i < others.length - 1 ? ' - ' : ''}
                </span>
              ))}
            </p>
          </div>
        </section>
      </main>

      <SiteFooter />
      <CloudflareBeacon />
    </div>
  );
}
