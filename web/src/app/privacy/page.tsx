import type { Metadata } from 'next';
import { posthogKey } from '@/lib/analytics';
import CloudflareBeacon from '@/components/analytics/CloudflareBeacon';

export const metadata: Metadata = {
  title: 'Privacy Policy - Meeting Mind',
  description: 'Meeting Mind Privacy Policy - How we collect, use, and protect your information.',
  alternates: { canonical: '/privacy' },
};

// The PostHog sentences ship only in a build that has the PostHog key, the same condition that switches PostHog on (lib/analytics.ts posthogKey).
const POSTHOG_ON = !!posthogKey({ NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY });

export default function PrivacyPage() {
  return (
    <div className="min-h-screen bg-background text-foreground py-16">
      <div className="max-w-[900px] mx-auto px-6">
        <h1 className="text-3xl md:text-4xl font-bold mb-2">Privacy Policy</h1>
        <p className="text-muted-foreground text-sm mb-12">Last updated: 2026-12-26</p>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Introduction</h2>
          <p className="text-muted-foreground leading-relaxed">
            Kreative Koala (&quot;we,&quot; &quot;our,&quot; or &quot;us&quot;) operates the Meeting Mind Android app and
            web app (meetingmind.org). This Privacy Policy explains how we collect, use, and protect your information.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Information We Collect</h2>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Information You Provide</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Account Information:</strong> Email address and password (stored securely via Supabase authentication). If you sign in with Google, your Google account email and name.</li>
            <li><strong>Content:</strong> Audio you record or upload, audio of phone calls you place through the app, the recording of a meeting our bot joins at your request (audio, and video where the meeting platform provides it), and the transcripts, summaries, action items, and questions and answers generated from them.</li>
            <li><strong>Calendar information, if you connect a calendar:</strong> the meeting link, start and end time, time zone, and an event identifier.</li>
            <li><strong>Meeting invitees, only if you turn on the attendee recap email:</strong> when the summary of a meeting from your connected calendar is ready, we read that event&apos;s invite list and use the attendees&apos; email addresses only to send each of them the recap. We do not store the addresses; we keep only a one-way hash of each one, so a recap is not sent twice, sending limits apply and unsubscribes are honored. Every recap email has an unsubscribe link.</li>
            <li><strong>Phone numbers, if you use the phone feature:</strong> your verified number and the number you call, with call times and duration.</li>
            <li><strong>Sharing and email:</strong> the settings of any share link you create and the recipient addresses you enter when you email a summary.</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Information Collected Automatically</h3>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li><strong>Analytics (Android):</strong> app usage events and device identifiers collected through Firebase Analytics.</li>
            <li><strong>Website visits (the public pages of this site):</strong> we count visits with Gaugemint, our own analytics. It sets no cookies and stores no IP address. It records the page address, the referring page, your browser and your country.</li>
            <li><strong>Page speed on the public pages (Cloudflare Web Analytics):</strong> Cloudflare measures how fast the public pages load and counts page loads. It sets no cookies and does not identify you. It receives the page address, the referring page, your browser and device type, page load timings and and your IP address, which it uses for approximate location and not to track you. It does not run on the signed-in website.</li>
            {POSTHOG_ON && (
              <li><strong>Product analytics on the signed-in website (PostHog):</strong> When you are signed in on the website, we use PostHog to count which pages are opened and which errors happen. PostHog receives your Meeting Mind account ID (not your email address), the address of each page you open, error details, your browser and device type, your approximate location worked out from your IP address, and, if you arrived through a link with a source tag, the source tag, the name of the site that referred you and the first page you opened. It stores an identifier in your browser, in a cookie and in local storage. It does not record your screen, and it does not receive your recordings, transcripts, summaries or what you type. We do not run PostHog on the public pages of the website.</li>
            )}
            <li><strong>Website steps:</strong> when you sign up and use this website, we count a few steps (page opened, sign-up started and finished, recording started and finished, summary viewed). They carry a random identifier kept in your browser and, once you sign up, are linked to your account with the page or campaign that brought you here. They hold no audio, text or file names, and are not sent when your browser asks not to be tracked (Do Not Track or Global Privacy Control).</li>
            <li><strong>Android app steps:</strong> The Android app also sends a few recording steps to our server (record tapped, microphone allowed or not, recording started, held back as too short or silent, upload finished or failed), and counts of whether a few features worked (which screens and features were used, whether live captions showed text or which kind of error stopped them, and whether a Play purchase went through or why it did not: cancelled, pending or an error). They carry a random identifier created on your phone and the app version and, when you are signed in, are linked to your account. They hold no audio, caption text, transcript, product or file names.</li>
            <li><strong>Country, for phone calls:</strong> When the app checks whether phone calls are available, and when you use them, it sends the country of your SIM card and mobile network, or your device&apos;s region setting if there is neither. We use it to decide whether to offer calling, and we keep the country with our counts of how the phone feature is used.</li>
            <li><strong>Error reports:</strong> error details, app version, device make and model, operating system version, and an account identifier.</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">How We Use Your Information</h2>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li>Provide the app&apos;s functionality</li>
            <li>Transcribe your audio recordings using AI speech-to-text services</li>
            <li>Generate AI-powered summaries, action items, and Q&amp;A from your transcripts</li>
            <li>Join meetings and place calls that you ask for</li>
            <li>Send account emails and emails you ask us to send</li>
            <li>Email you about new features; you can unsubscribe at any time</li>
            <li>Fix errors and understand how the app and website are used</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Third-Party Services</h2>
          <p className="text-muted-foreground leading-relaxed mb-4">
            Meeting Mind uses the following third-party services to provide its features.
          </p>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Audio Transcription</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Deepgram</strong> (deepgram.com) &mdash; receives your audio and converts speech to text with speaker identification and timestamps</li>
            <li><strong>Soniox</strong> (soniox.com) &mdash; may also receive your audio and convert speech to text, when we use Soniox as the transcription provider or run it alongside Deepgram to compare results. Deepgram remains a transcription provider while it is in use, including as a fallback.</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">AI Summaries &amp; Q&amp;A</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Anthropic</strong> (anthropic.com) &mdash; receives transcript text and your questions, and generates summaries, action items, answers, follow-up drafts and live insights using Claude models</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Meeting Bot</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Recall.ai</strong> (recall.ai) &mdash; runs the bot that joins meetings you request, records them and live-transcribes them. The live transcript of a meeting may instead be produced by Soniox from the meeting audio streamed from Recall.ai.</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Phone Calls</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Twilio</strong> (twilio.com) &mdash; phone number verification, calling infrastructure and call recording</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Authentication &amp; Storage</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Supabase</strong> (supabase.com) &mdash; provides authentication, database, and file storage services</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Email</h3>
          <ul className="list-disc list-inside text-muted-foreground mb-4 space-y-2">
            <li><strong>Resend</strong> (resend.com) &mdash; delivers emails you ask us to send, such as a recording summary</li>
          </ul>

          <h3 className="text-lg font-medium text-foreground/80 mb-3">Analytics, Sign-in and Calendar</h3>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li><strong>Google Firebase Analytics</strong> &mdash; usage analytics in the Android app</li>
            <li><strong>Cloudflare Web Analytics</strong> (cloudflare.com) &mdash; page speed and page-load counts on the public pages, as described above</li>
            {POSTHOG_ON && <li><strong>PostHog</strong> (posthog.com) &mdash; product analytics on the signed-in website, as described above</li>}
            <li><strong>Meta and TikTok</strong> &mdash; The Android app includes the Meta SDK and the TikTok Business SDK for advertising measurement. They receive app events, such as the screens you open, sign-up and purchase events, and when a recording is started, finished or uploaded, together with device identifiers, including your Android advertising ID where your phone provides one, and your approximate location through your IP address.</li>
            <li><strong>Google and Microsoft</strong> &mdash; Google sign-in, and read-only calendar access if you connect Google Calendar or Outlook</li>
            <li><strong>Slack, Notion or a webhook you set up</strong> &mdash; receive a recording&apos;s title, summary and action items only if you turn on that integration</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Storage and Security</h2>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li>Your account, records and audio files are stored with Supabase</li>
            <li>All data transmission is encrypted using HTTPS/TLS</li>
            <li>Calendar access tokens and integration secrets are additionally encrypted by us</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Sharing</h2>
          <p className="text-muted-foreground mb-3">We do not sell your personal information. We share data with:</p>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li><strong>The service providers listed above,</strong> for the purposes described there.</li>
            <li><strong>Legal Requirements:</strong> When required by law</li>
            <li><strong>Business Transfers:</strong> In connection with a merger or acquisition</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Your Rights</h2>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li><strong>Access:</strong> Request a copy of your personal data</li>
            <li><strong>Delete:</strong> Delete recordings, or delete your account and its data (see Data Retention below)</li>
            <li><strong>Export:</strong> Export your transcripts and summaries from the web app</li>
            <li><strong>Other controls:</strong> Revoke share links, disconnect your calendar, and remove integrations</li>
          </ul>
          <p className="text-muted-foreground mt-4">
            To exercise these rights, contact us at{' '}
            <a href="mailto:privacy@kreativekoala.llc" className="text-primary hover:underline">
              privacy@kreativekoala.llc
            </a>
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Data Retention</h2>
          <ul className="list-disc list-inside text-muted-foreground space-y-2">
            <li>We keep your recordings, transcripts, summaries and questions until you delete them or delete your account.</li>
            <li>When you delete a recording made by the meeting bot, we also delete the text captured live during that meeting.</li>
            <li>
              When you delete a meeting the bot joined, we keep only the start and end time of the bot&apos;s call and your account
              ID, so that the minutes still count towards your monthly bot time. We keep no title, participants, audio or text of
              it, and we delete these times when you delete your account.
            </li>
            <li>
              When you delete your account, we delete, in this order: your audio, video and export files from storage;
              the meeting media Recall.ai holds for your meeting bot recordings; any phone call recording still held at Twilio;
              your database records (recordings, transcripts, summaries, questions and answers, meetings, bot runs and kept bot call times, phone
              numbers, share links, folders, calendar connections, integration settings and profile); and finally your sign-in account.
            </li>
            <li>If deleting at one of those providers fails, your account is still deleted and we retry that deletion automatically.</li>
            <li>Account deletion does not delete data held by other providers (for example Deepgram, Soniox, Anthropic and Resend), emails already sent, or content already sent to Slack, Notion or a webhook you set up, and it does not revoke calendar access you granted in your Google or Microsoft account. Those providers keep data under their own terms.</li>
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Children&apos;s Privacy</h2>
          <p className="text-muted-foreground leading-relaxed">
            The App is not intended for children under 13. We do not knowingly collect information from children under 13.
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-xl font-semibold mb-4">Changes to This Policy</h2>
          <p className="text-muted-foreground leading-relaxed">
            We may update this Privacy Policy from time to time. Changes will be posted on this page with an updated date.
          </p>
        </section>

        <section>
          <h2 className="text-xl font-semibold mb-4">Contact Us</h2>
          <p className="text-muted-foreground">
            Questions? Email us at{' '}
            <a href="mailto:privacy@kreativekoala.llc" className="text-primary hover:underline">
              privacy@kreativekoala.llc
            </a>
          </p>
        </section>
      </div>
      <CloudflareBeacon />
    </div>
  );
}
