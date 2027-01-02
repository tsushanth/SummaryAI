import OpengraphImage from './opengraph-image';

// Same card as the Open Graph image (config repeated here: Next reads these exports statically).
export const alt = 'MeetingMind: free AI meeting notes, summaries and action items';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

export default function TwitterImage() {
  return OpengraphImage();
}
