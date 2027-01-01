// JSON-LD for the public pages. Only facts that are true and visible on the site: no ratings, review counts or user numbers.
// Price 0 is real: MeetingMind is free (landing page "MeetingMind is free.", llms.txt Pricing).

export const SITE_URL = 'https://meetingmind.org';
export const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.kreativekoala.meetingmind';

export const ORGANIZATION_LD = {
  '@type': 'Organization',
  '@id': 'https://kreativekoala.llc/#organization',
  name: 'KreativeKoalaSolutions LLC',
  url: 'https://kreativekoala.llc',
};

export const APP_LD = {
  '@type': 'WebApplication',
  '@id': `${SITE_URL}/#app`,
  name: 'MeetingMind',
  alternateName: 'Meeting Mind',
  url: `${SITE_URL}/`,
  description:
    'AI meeting notes: records meetings in person or through a bot that joins Zoom, Google Meet and Microsoft Teams, then writes a transcript, a summary and action items.',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web, Android',
  browserRequirements: 'Requires a modern web browser',
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
  installUrl: PLAY_STORE_URL,
  publisher: { '@id': ORGANIZATION_LD['@id'] },
  featureList: [
    'Meeting bot for Zoom, Google Meet and Microsoft Teams',
    'Calendar auto-join for Google and Outlook calendars',
    'In-person recording and audio upload',
    'Transcripts with speakers and timestamps in 30 languages',
    'AI summaries, decisions and action items',
    'Questions across meetings with citations',
    'Send notes to Slack, Notion or a webhook',
  ],
};

/** Serialise for a <script type="application/ld+json"> tag. */
export function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

export function graph(...nodes: object[]): object {
  return { '@context': 'https://schema.org', '@graph': nodes };
}
