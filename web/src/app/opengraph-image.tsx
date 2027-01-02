import { ImageResponse } from 'next/og';

// Social share card for every public page (1200x630), rendered once at build time.
export const alt = 'MeetingMind: free AI meeting notes, summaries and action items';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const BARS = ['#4A4DCB', '#0B7A75', '#B4501A', '#A33A5B'];

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '72px 80px',
          background: '#FBF8F3',
          color: '#1B1A1F',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', gap: 6 }}>
              <div style={{ width: 34, height: 10, borderRadius: 5, background: BARS[0] }} />
              <div style={{ width: 18, height: 10, borderRadius: 5, background: BARS[1] }} />
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <div style={{ width: 16, height: 10, borderRadius: 5, background: BARS[2] }} />
              <div style={{ width: 36, height: 10, borderRadius: 5, background: BARS[0] }} />
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <div style={{ width: 28, height: 10, borderRadius: 5, background: BARS[3] }} />
              <div style={{ width: 24, height: 10, borderRadius: 5, background: BARS[1] }} />
            </div>
          </div>
          <div style={{ fontSize: 40, fontWeight: 700 }}>MeetingMind</div>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          <div style={{ fontSize: 76, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>Meetings you can skim</div>
          <div style={{ fontSize: 76, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>instead of relive.</div>
          <div style={{ marginTop: 28, fontSize: 32, color: '#55525C' }}>
            AI notes for Zoom, Google Meet, Teams and in-person meetings
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', gap: 12 }}>
            {['Transcript', 'Summary', 'Action items'].map((t, i) => (
              <div
                key={t}
                style={{
                  display: 'flex',
                  padding: '10px 22px',
                  borderRadius: 999,
                  border: `3px solid ${BARS[i]}`,
                  fontSize: 26,
                  fontWeight: 600,
                }}
              >
                {t}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 28, fontWeight: 600, color: '#4A4DCB' }}>Free - meetingmind.org</div>
        </div>
      </div>
    ),
    size,
  );
}
