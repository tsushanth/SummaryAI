/**
 * Name the language of a piece of text, cheaply and offline, so a prompt can say "the transcript is in Polish".
 *
 * Why this exists: a generic "write in the language of the content" line is enough for paragraph-length output, but a
 * short field (a reason, a title, a one-line point) next to English instructions anchors on English. Naming the language
 * fixes that. When the recording has a stored language we use it (outputLanguage.ts); this is the fallback for the paths
 * that have none (live insights, coaching, chat), where the client sent no language ("Auto").
 *
 * It is a heuristic and says so: it returns null whenever it is not clearly sure (short text, two close languages such as
 * Czech and Slovak or Danish and Norwegian, a mix with no clear majority). null means the caller falls back to the generic
 * line, never to a wrong name. Scripts that identify a language by themselves are matched first; Latin and Cyrillic
 * texts are scored on very common function words.
 */

const MAX_SAMPLE_CHARS = 4000;
const MIN_WORDS = 6;

/** Share of the letters that must belong to a script for it to decide the language (the rest is names, numbers, quotes). */
const SCRIPT_SHARE = 0.3;

const STOPWORDS: Record<string, string> = {
  English: 'the and of to in is that it for was on are with as be this have from or by not but what all were we when your can said there use an each which do how their if will up other about out many then them these so some her would make like him into time has look two more write go see number no way could people my than first water been call who its now find long down day did get come made may part',
  Spanish: 'el la los las de que y en un una es se no te lo le da su por son con para como pero mas este esta esto ese eso muy ya yo tu si porque cuando donde hay fue ser tiene tengo vamos bien tambien todo nos entonces ahora aqui hoy gracias al del sobre entre sin sus esta estan seran sera hace',
  French: 'le la les des du de un une est et en que qui pas ne pour dans sur au aux ce cette ces je tu il elle nous vous ils sont avec mais ou donc plus par fait tres bien aussi comme alors voila merci oui nous avons etre sur sous entre sans leur leurs cet ete sera seront',
  German: 'der die das und ist nicht ein eine einen zu den dem von mit auf fur ich sie wir es auch sich dass wie aber oder wenn noch nur schon bei nach aus sind war haben werden kann wird mehr dann ja doch jetzt gut danke im am zum zur uber unter zwischen ohne seine ihre dieser diese wird werden wurde',
  Portuguese: 'o a os as de que e em um uma nao se para com por mais mas como foi sao tem ser esta isso este essa muito ja eu voce nos ele ela tambem quando entao aqui obrigado obrigada vamos temos vai fazer',
  Italian: 'il lo la gli le di che e in un una non si per con sono ma come anche piu questo questa quello cosa del della dei delle al alla ho hai ha abbiamo era essere molto bene allora grazie poi quindi sono',
  Dutch: 'de het een en van ik je dat is niet op te zijn met voor als maar ook aan er dan nog bij uit wat wij ze heeft hebben wordt naar kan zo wel dit die ja goed dank hoe nu',
  Polish: 'i w nie na to sie z do jest ze jak co tak ale po czy tego tym tej jestem jestesmy byl bylo moze tylko juz przez dla ja ty my mamy mam bardzo dobrze dzieki wiec jeszcze albo czy bo gdy kiedy tutaj oraz ktory ktora ktore przed pod nad miedzy jego jej ich tym ten ta te o od przy bez wiec lub sa byc zostanie beda',
  Turkish: 'bir ve bu da de ne icin ile ben sen biz var yok ama gibi daha cok evet hayir olarak olan oldu degil mi mu ki sey simdi tamam tesekkur ederim sonra bunu bunun bana sana',
  Indonesian: 'yang dan di ke dari ini itu untuk dengan tidak akan pada juga saya kami kita ada atau sudah bisa karena apa kalau lebih sama mereka dalam oleh jadi belum masih harus nanti terima kasih ya sekarang bagaimana akan telah adalah antara sebuah seorang setiap tentang menjadi serta bahwa agar',
  Swedish: 'och att det som en ar inte pa for med den har jag vi du av ett om men har var kan ska sa till de man nar ocksa mycket bra tack ja nu',
  Danish: 'og at det som en er ikke pa for med den har jeg vi du af et om men var kan skal sa til de man nar ogsa meget godt tak ja nu',
  Norwegian: 'og at det som en er ikke pa for med den har jeg vi du av et om men var kan skal sa til de man nar ogsa veldig bra takk ja na',
  Czech: 'a v se na je to ze si s do jak ale ma jsem jsme jsou byl bylo byt tak uz jen pro nebo kdyz tady moc dobre diky tedy jeste muze podle',
  Romanian: 'si de la in nu o un ca ce pe este sa cu mai pentru dar sunt suntem am avem foarte bine multumesc atunci acum eu noi tu care din sau daca era fost',
  Hungarian: 'a az es hogy nem is egy van meg de ez azt volt mint csak vagy akkor itt nagyon jo koszonom mar fel ki be el mi ti ok',
  Finnish: 'ja on ei ett etta se oli mutta kun niin ole olen olemme joka tama kuin myos tai jos vain mita hyva kiitos nyt sitten mina me te he sita',
  Vietnamese: 'va la cua khong mot nhung cac co duoc cho den trong voi toi chung ta nay do da se rat khi nhu cung lai hay nhieu cam on vang',
  Russian: 'и в не на что это как он она мы вы они но так то все был была было есть для по из за от если уже только или еще когда очень да нет тоже вот мне нам наш можно будет надо хорошо спасибо о об для за из к от его ее их этот который также при над после до или без под между быть будет были будут свои',
  Ukrainian: 'і в не на що це як він вона ми ви вони але так то все був була було є для по з за від якщо вже тільки або ще коли дуже так ні теж ось мені нам наш можна буде треба добре дякую та о про для за із до від його її їх цей який також при над після або без під між бути буде були будуть',
  Bulgarian: 'и в не на че това как той тя ние вие те но така все беше има за по от ако вече само или още когато много да не също ето мен нам нашия може ще трябва добре благодаря са се',
};

// Words fold to lower case with accents removed for Latin text, so "dziękuję" is compared as "dziekuje" and so on.
function fold(word: string): string {
  return word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Letters that mark a language against its closest look-alikes. */
const LETTER_HINTS: Record<string, RegExp> = {
  Polish: /[ąęłńśźż]/gu,
  Czech: /[řěů]/gu,
  Romanian: /[ăşșțţ]/gu,
  Turkish: /[ğış]/gu,
  Hungarian: /[őű]/gu,
  Russian: /[ыэё]/gu,
  Ukrainian: /[іїєґ]/gu,
};

const LISTS: Array<{ name: string; set: Set<string>; script: 'latin' | 'cyrillic' }> = Object.entries(STOPWORDS).map(
  ([name, words]) => ({
    name,
    script: ['Russian', 'Ukrainian', 'Bulgarian'].includes(name) ? 'cyrillic' : 'latin',
    set: new Set(words.split(' ').map(fold)),
  })
);

function count(re: RegExp, text: string): number {
  return (text.match(re) ?? []).length;
}

/** The language of `text` as an English name ("Polish", "Japanese"), or null when it is not clear. */
export function detectLanguageName(text: string | null | undefined): string | null {
  if (!text) return null;
  const sample = text.slice(0, MAX_SAMPLE_CHARS);
  const letters = count(/\p{L}/gu, sample);
  if (letters < 20) return null;

  const share = (re: RegExp) => count(re, sample) / letters;

  // Scripts that decide the language by themselves.
  if (share(/[぀-ヿ]/gu) >= 0.05) return 'Japanese'; // kana, even when mixed with kanji
  if (share(/[가-힯]/gu) >= SCRIPT_SHARE) return 'Korean';
  if (share(/[一-鿿]/gu) >= SCRIPT_SHARE) return null; // Simplified or Traditional: the caller must not guess
  if (share(/[฀-๿]/gu) >= SCRIPT_SHARE) return 'Thai';
  if (share(/[֐-׿]/gu) >= SCRIPT_SHARE) return 'Hebrew';
  if (share(/[Ͱ-Ͽἀ-῿]/gu) >= SCRIPT_SHARE) return 'Greek';
  if (share(/[ऀ-ॿ]/gu) >= SCRIPT_SHARE) {
    // Hindi, Marathi and Nepali share the script: name Hindi only on clear Hindi function words.
    const hits = count(/(?:^|\s)(?:है|हैं|का|के|की|में|और|नहीं|यह|को|से|पर|था|थे)(?=\s|$|[।,.?!])/gu, sample);
    return hits >= 3 ? 'Hindi' : null;
  }
  if (share(/[؀-ۿ]/gu) >= SCRIPT_SHARE) {
    if (count(/[پچژگ]/gu, sample) >= 3) return null; // Persian
    if (count(/[ٹڈڑںے]/gu, sample) >= 3) return null; // Urdu
    return 'Arabic';
  }

  const cyrillic = share(/[Ѐ-ӿ]/gu) >= SCRIPT_SHARE;
  const words = (sample.match(/\p{L}+/gu) ?? []).map(fold);
  if (words.length < MIN_WORDS) return null;

  const scored = LISTS.filter((l) => (cyrillic ? l.script === 'cyrillic' : l.script === 'latin'))
    .map((l) => {
      const hits = words.reduce((n, w) => n + (l.set.has(w) ? 1 : 0), 0);
      // Letters only this language (among its look-alikes) uses settle close calls such as Polish/Czech or Russian/Ukrainian.
      const hint = LETTER_HINTS[l.name];
      const bonus = hint ? Math.min(5, count(hint, sample)) : 0;
      return { name: l.name, hits, score: hits + bonus };
    })
    .sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.hits < 3 || best.hits / words.length < 0.08) return null;
  // Close pairs (Danish/Norwegian, Czech/Slovak-like, Russian/Bulgarian) must be clearly apart, or we say nothing.
  if (next && next.score > 0 && best.score < next.score * 1.5) return null;
  return best.name;
}
