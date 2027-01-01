// Use-case landing pages (/use-cases/<slug>), one per real search phrase. Plain data, no React, so node tests can read it.
//
// Rules for this copy: describe only what the product does today (checked against the code on 2027-01-01: the Recall bot
// detects Zoom, Google Meet and Teams links in backend/src/services/recallService.ts, calendar auto-join for Google and
// Outlook, Slack / Notion / webhook delivery in IntegrationsSettings.tsx, Zoom link advice in lib/meetingLink.ts).
// No user counts, ratings, testimonials or awards. ASCII only. Photos are Unsplash License photos hotlinked with width params.

export interface UseCaseStep {
  title: string;
  body: string;
}

export interface UseCase {
  slug: string;
  /** <title>, at most 60 characters. */
  title: string;
  /** Meta description, at most 155 characters. */
  description: string;
  /** Short label for footers and link lists. */
  label: string;
  h1: string;
  intro: string;
  photo: { src: string; alt: string; credit: string; creditUrl: string };
  stepsHeading: string;
  steps: UseCaseStep[];
  pointsHeading: string;
  points: UseCaseStep[];
  tip?: { title: string; body: string };
  faq: { q: string; a: string }[];
}

const unsplash = (id: string) => `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=1200&h=800&q=75`;

const FREE_ANSWER =
  'Yes. MeetingMind is free, with every feature included: recording, transcripts, summaries, action items, questions across meetings and the meeting bot. Fair use and the per-file limits in our Terms apply. No credit card.';

const AFTER_THE_CALL: UseCaseStep[] = [
  {
    title: 'A transcript with speakers',
    body: 'Every word, split by speaker and timestamped. Rename speakers so the notes use real names.',
  },
  {
    title: 'A summary you can skim',
    body: 'Key points and decisions at the top, so you can catch up on an hour-long call in a minute or two.',
  },
  {
    title: 'Action items with owners',
    body: 'Who agreed to do what and by when, with a priority. Add the whole list to your todos in one tap.',
  },
  {
    title: 'Ask across meetings',
    body: 'Ask one meeting or all of them a question, like "what did we decide about pricing?", and get an answer with citations.',
  },
  {
    title: 'Sent where your team works',
    body: 'After each meeting, MeetingMind can send the summary and action items to Slack, Notion or your own webhook.',
  },
  {
    title: '30 languages',
    body: 'The spoken language is detected automatically, so a call in Spanish, German or Hindi gets a transcript in that language.',
  },
];

export const USE_CASES: UseCase[] = [
  {
    slug: 'zoom-meeting-notes',
    title: 'AI Meeting Notes for Zoom: Free Summaries | MeetingMind',
    description:
      'Send the MeetingMind bot to your Zoom call. Get a transcript, a summary and action items with owners when the meeting ends. Free, no credit card.',
    label: 'Zoom meeting notes',
    h1: 'AI meeting notes for Zoom, without typing a word.',
    intro:
      'Paste a Zoom invite link or connect your calendar, and the MeetingMind bot joins the call as a participant. When the meeting ends you get the transcript, a short summary and a list of who owes what.',
    photo: {
      src: unsplash('1616587226157-48e49175ee20'),
      alt: 'A woman on a video call on her laptop at a long wooden table',
      credit: 'LinkedIn Sales Solutions on Unsplash',
      creditUrl: 'https://unsplash.com/photos/VtKoSy_XzNU',
    },
    stepsHeading: 'How it works with Zoom',
    steps: [
      { title: 'Add the meeting', body: 'Paste the Zoom invite link, or connect Google or Outlook Calendar and switch on auto-join for the meeting.' },
      { title: 'The bot joins', body: 'It joins at the start time as a visible participant named Meeting Mind. Add a call you are already in and it joins right away.' },
      { title: 'Read the notes', body: 'When the call ends, the transcript, summary and action items are waiting in the web app and on Android.' },
    ],
    pointsHeading: 'What you get after every Zoom call',
    points: AFTER_THE_CALL,
    tip: {
      title: 'Tip for Zoom links',
      body: 'In Zoom, choose "Copy invite link" and paste that. It carries the passcode, so the bot can get in. MeetingMind warns you if a link looks like it will not work.',
    },
    faq: [
      {
        q: 'Do I need to install anything in Zoom?',
        a: 'No. The bot joins from the invite link like any other participant. You add the meeting in MeetingMind at meetingmind.org.',
      },
      {
        q: 'Will people in the meeting see the bot?',
        a: 'Yes. It joins as a participant named Meeting Mind, so everyone can see it. You are responsible for telling the people you record and for following the recording laws that apply to you.',
      },
      { q: 'Is MeetingMind free for Zoom?', a: FREE_ANSWER },
      {
        q: 'Can it join my recurring meetings automatically?',
        a: 'Yes. Connect Google or Outlook Calendar and switch on auto-join for the meetings you want. The bot joins each one at the start.',
      },
    ],
  },
  {
    slug: 'google-meet-notes',
    title: 'Google Meet Notes and Summaries with AI | MeetingMind',
    description:
      'Take notes in Google Meet automatically. The MeetingMind bot joins your Meet call and writes a transcript, summary and action items. Free to use.',
    label: 'Google Meet notes',
    h1: 'Google Meet notes that write themselves.',
    intro:
      'Connect Google Calendar or paste a meet.google.com link, and MeetingMind joins your Meet call. You stay in the conversation; the transcript, summary and action items show up when it is over.',
    photo: {
      src: unsplash('1752650733337-cb0189176fb9'),
      alt: 'A smiling woman waving to colleagues on a video call at her desk',
      credit: 'Vitaly Gariev on Unsplash',
      creditUrl: 'https://unsplash.com/photos/nSj0hdQUrW0',
    },
    stepsHeading: 'How it works with Google Meet',
    steps: [
      { title: 'Connect Google Calendar', body: 'Connect your Google Calendar and switch on auto-join for the Meet calls you want notes for. Or paste a Meet link.' },
      { title: 'The bot joins', body: 'At the start time the bot asks to join like any guest and shows up as Meeting Mind. The host lets it in.' },
      { title: 'Get the notes', body: 'After the call: transcript, summary, decisions and action items, in the browser and in the Android app.' },
    ],
    pointsHeading: 'What you get after every Meet call',
    points: AFTER_THE_CALL,
    tip: {
      title: 'Tip for Google Meet',
      body: 'If your Meet call only admits people from your organization, the host needs to admit the bot when it asks to join.',
    },
    faq: [
      {
        q: 'Does this work with a free Google account?',
        a: 'Yes. The bot joins from the Meet link, so it works with personal and Workspace Meet calls, as long as the host lets it in.',
      },
      {
        q: 'Will people in the meeting see the bot?',
        a: 'Yes. It joins as a participant named Meeting Mind. You are responsible for telling the people you record and for following the recording laws that apply to you.',
      },
      { q: 'Is it free?', a: FREE_ANSWER },
      {
        q: 'Can I ask questions about past meetings?',
        a: 'Yes. Ask one meeting or all of them, for example "what did the client say about the timeline?", and MeetingMind answers with citations to the transcript.',
      },
    ],
  },
  {
    slug: 'teams-meeting-notes',
    title: 'Microsoft Teams Meeting Notes with AI | MeetingMind',
    description:
      'Get AI notes for Microsoft Teams meetings. MeetingMind joins the call and sends back a transcript, summary and action items. Works with Outlook Calendar.',
    label: 'Teams meeting notes',
    h1: 'Notes for every Microsoft Teams meeting.',
    intro:
      'Connect Outlook Calendar or paste a Teams meeting link. MeetingMind joins the Teams call as a participant and turns it into a transcript, a summary and action items you can share.',
    photo: {
      src: unsplash('1781246212288-7fa538344718'),
      alt: 'Six colleagues with laptops around a conference table in a bright office',
      credit: 'Ngital on Unsplash',
      creditUrl: 'https://unsplash.com/photos/RdEFWm0N84o',
    },
    stepsHeading: 'How it works with Teams',
    steps: [
      { title: 'Connect Outlook', body: 'Connect your Outlook Calendar and switch on auto-join, or paste a Teams meeting link (work or personal Teams).' },
      { title: 'The bot joins', body: 'It joins the Teams call at the start as Meeting Mind. If your meeting has a lobby, the organizer admits it.' },
      { title: 'Share the outcome', body: 'Send the summary and action items to Slack, Notion or a webhook automatically, or export them from the app.' },
    ],
    pointsHeading: 'What you get after every Teams call',
    points: AFTER_THE_CALL,
    faq: [
      {
        q: 'Does it work with Teams meetings from other companies?',
        a: 'Yes, if the organizer admits the bot. It joins from the meeting link like an outside guest.',
      },
      {
        q: 'Will people in the meeting see the bot?',
        a: 'Yes. It joins as a participant named Meeting Mind. You are responsible for telling the people you record and for following the recording laws that apply to you.',
      },
      { q: 'Is it free?', a: FREE_ANSWER },
      {
        q: 'Can I use it for meetings in the room, too?',
        a: 'Yes. Record an in-person meeting with your phone or laptop microphone, or upload an audio file, and you get the same transcript and summary.',
      },
    ],
  },
  {
    slug: 'meeting-summary-action-items',
    title: 'AI Meeting Summary and Action Items Generator | MeetingMind',
    description:
      'Turn any meeting into a short summary and a list of action items with owners and due dates. Record, upload audio, or send a bot to Zoom, Meet or Teams.',
    label: 'Meeting summaries and action items',
    h1: 'A meeting summary and action items, right after the call.',
    intro:
      'MeetingMind turns a recording into the two things people actually need from a meeting: what was decided, and who is doing what by when. It works for online calls and for meetings in the room.',
    photo: {
      src: unsplash('1758876020337-2501eeb1ede5'),
      alt: 'A woman with glasses waving during a video call at her desk, notebook open beside her',
      credit: 'Vitaly Gariev on Unsplash',
      creditUrl: 'https://unsplash.com/photos/s2uH89aClpE',
    },
    stepsHeading: 'Three ways to get a summary',
    steps: [
      { title: 'Send the bot', body: 'Paste a Zoom, Google Meet or Microsoft Teams link, or let calendar auto-join handle it.' },
      { title: 'Record in the room', body: 'Use your phone or laptop microphone for an in-person meeting, a one-on-one or a lecture.' },
      { title: 'Upload audio', body: 'Already have a recording? Upload the file and get the same transcript, summary and action items.' },
    ],
    pointsHeading: 'What is in every summary',
    points: [
      { title: 'Key points', body: 'The handful of things that mattered, in plain sentences, not a wall of transcript.' },
      { title: 'Decisions', body: 'What the group agreed on, pulled out so nobody has to relisten to find it.' },
      { title: 'Action items', body: 'Each one with an owner, a due date when one was said, and a priority. Check them off in your todo list.' },
      { title: 'The full transcript', body: 'Split by speaker with timestamps, there when you need the exact words.' },
      { title: 'Answers with citations', body: 'Ask a follow-up question and get an answer that points back to where it was said.' },
      { title: 'Easy to share', body: 'Export the notes, or have them sent to Slack, Notion or a webhook after each meeting.' },
    ],
    faq: [
      {
        q: 'How long does the summary take?',
        a: 'MeetingMind starts as soon as the meeting ends: first the transcript, then the summary and action items. Longer recordings take longer.',
      },
      {
        q: 'Which meeting apps does it work with?',
        a: 'The bot joins Zoom, Google Meet and Microsoft Teams. For anything else, record with your microphone or upload the audio file.',
      },
      { q: 'Is it free?', a: FREE_ANSWER },
      {
        q: 'Where can I use it?',
        a: 'In your browser at meetingmind.org and in the Android app. Both use the same account, so your meetings are in both places.',
      },
    ],
  },
];

export function useCaseBySlug(slug: string): UseCase | undefined {
  return USE_CASES.find((u) => u.slug === slug);
}

export const useCasePath = (slug: string) => `/use-cases/${slug}`;
