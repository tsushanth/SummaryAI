import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/config/index.js', () => ({ config: { ANTHROPIC_MODEL: 'm', SUMMARY_MODEL: 'm' } }));
vi.mock('../src/lib/llm.js', () => ({ instrumentAnthropic: (c: unknown) => c, withFeature: (_n: string, fn: () => unknown) => fn() }));
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: { from: vi.fn(), rpc: vi.fn() } }));

import { detectLanguageName } from '../src/lib/languageDetect.js';
import { buildFollowUpPrompt, buildChatPrompt } from '../src/services/intelligenceService.js';
import { buildDebriefPrompt } from '../src/services/voiceTools.js';

const SAMPLES: Record<string, string> = {
  Polish: 'Dobrze, mamy już budżet na ten kwartał i musimy jeszcze ustalić, kto jest odpowiedzialny za wdrożenie, bo termin jest bardzo krótki.',
  Russian: 'Да, у нас уже есть бюджет на этот квартал, и нам еще надо решить, кто будет отвечать за запуск, потому что срок очень короткий.',
  Ukrainian: 'Так, у нас вже є бюджет на цей квартал, і нам ще треба вирішити, хто буде відповідати за запуск, тому що строк дуже короткий.',
  Spanish: 'Bien, ya tenemos el presupuesto para este trimestre y todavía tenemos que decidir quién es el responsable del lanzamiento, porque el plazo es muy corto.',
  Indonesian: 'Baik, kita sudah punya anggaran untuk kuartal ini dan kita masih harus memutuskan siapa yang bertanggung jawab atas peluncuran, karena waktunya sangat singkat.',
  French: 'Bien, nous avons déjà le budget pour ce trimestre et nous devons encore décider qui est responsable du lancement, parce que le délai est très court.',
  German: 'Gut, wir haben das Budget für dieses Quartal schon und müssen noch entscheiden, wer für den Start verantwortlich ist, weil die Frist sehr kurz ist.',
  Portuguese: 'Bom, nós já temos o orçamento para este trimestre e ainda temos que decidir quem é o responsável pelo lançamento, porque o prazo é muito curto.',
  English: 'Okay, we already have the budget for this quarter and we still need to decide who is responsible for the launch, because the deadline is very short.',
  Japanese: '今四半期の予算はすでにありますが、締め切りがとても短いので、誰が立ち上げの責任者になるかをまだ決める必要があります。',
  Korean: '이번 분기 예산은 이미 있지만 마감이 매우 짧기 때문에 누가 출시를 책임질지 아직 정해야 합니다.',
  Hindi: 'ठीक है, हमारे पास इस तिमाही के लिए बजट है और हमें अभी यह तय करना है कि लॉन्च की जिम्मेदारी किसकी है, क्योंकि समय सीमा बहुत कम है।',
  Arabic: 'حسنا لدينا بالفعل ميزانية هذا الربع ولا يزال علينا أن نقرر من المسؤول عن الإطلاق لأن الموعد النهائي قصير جدا',
};

describe('detectLanguageName', () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    it(`names ${name}`, () => expect(detectLanguageName(text)).toBe(name));
  }

  it('says nothing for short, empty or numeric text', () => {
    for (const t of [null, undefined, '', 'ok', 'Tak, dobrze.', '12 34 56 78 90 12 34 56 78 90 12 34']) expect(detectLanguageName(t)).toBeNull();
  });

  it('names the majority language of a mixed meeting', () => {
    const mixed = `${SAMPLES.Polish} Musimy też przejrzeć roadmap, sprint backlog i deployment pipeline przed demo, bo klient jest bardzo wymagający.`;
    expect(detectLanguageName(mixed)).toBe('Polish');
  });

  it('says nothing for an even mix rather than guessing', () => {
    expect(detectLanguageName(`${SAMPLES.Spanish} ${SAMPLES.English}`)).toBeNull();
  });

  it('does not name Chinese (Simplified or Traditional is the caller\'s call)', () => {
    expect(detectLanguageName('我们已经有了这个季度的预算，但是还需要决定谁来负责发布，因为期限非常短，所以我们要尽快开始。')).toBeNull();
  });
});

describe('secondary prompts carry the language rule', () => {
  const base = { title: 'Sprint', keyPoints: ['a'], actionItems: [] };
  it('follow-up email names the stored language, even for an English-looking summary', () => {
    expect(buildFollowUpPrompt({ ...base, summary: 'x', languageCode: 'pl' }).system).toContain('in Polish');
  });
  it('follow-up email names the language of the summary when no code is stored', () => {
    expect(buildFollowUpPrompt({ ...base, summary: SAMPLES.Polish }).system).toContain('The summary is in Polish');
  });
  it('follow-up email keeps English English and the JSON contract', () => {
    const p = buildFollowUpPrompt({ ...base, summary: SAMPLES.English });
    expect(p.system).toContain('The summary is in English');
    expect(p.system).toContain('ONLY valid JSON');
    expect(p.user).toContain('{"subject": "...", "body": "..."}');
  });
  it('chat answers in the language of the question', () => {
    expect(buildChatPrompt('Co zdecydowano w sprawie budżetu?', []).system).toContain("language of the user's question");
  });
  it('debrief follows the transcript but keeps quotes verbatim', () => {
    const s = buildDebriefPrompt({ title: 't', turns: [SAMPLES.Spanish] }).system;
    expect(s).toContain('The transcript is in Spanish');
    expect(s).toContain('verbatim');
  });
});
