/**
 * Which encoding a file of plain text is in, which it does not say.
 *
 * Any bytes are text in most encodings, and a wrong guess does not fail: it is
 * a whole book of letters nobody wrote. So the text is read in each encoding
 * books are found in, and the one in which it looks like writing is taken:
 * common characters of a language rather than rare ones, letters in the order
 * of capitals and small ones, no characters that are no text.
 */

/** Byte-order marks decide the encoding outright. */
const MARKS: ReadonlyArray<readonly [readonly number[], string]> = [
  [[0xef, 0xbb, 0xbf], "utf-8"],
  [[0xff, 0xfe], "utf-16le"],
  [[0xfe, 0xff], "utf-16be"],
];

/**
 * In the order a tie is settled. GB18030 covers GBK and GB2312; the Western
 * page comes before the Central European one, which has most of its letters.
 */
const LEGACY = [
  "gb18030",
  "big5",
  "shift_jis",
  "euc-jp",
  "euc-kr",
  "windows-1251",
  "koi8-r",
  "ibm866",
  "windows-1252",
  "windows-1250",
  "windows-1254",
  "windows-1253",
  "windows-1255",
  "windows-1256",
  "windows-874",
] as const;

/** How much of a file is looked at, from its first byte that is not ASCII. */
const SAMPLE_BYTES = 64 * 1024;

/** The characters running text is mostly made of: Chinese in both writings, Japanese, Korean, Russian, Greek. */
const COMMON = new Set(
  "的一是不了在人有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日" +
    "情己最女现前期它头老很给名间知世什两次使身者被高已亲此话常与活正感见明问力尔点文几公特做外孩相西果走将月十向声车全信重三机工物气每并别真打太新比才便夫再书第章回水像眼等体却加电界门利海受听表德少代员许先口由死安写性马光白或住难望教命花结乐色更东神记处让母父应直字场平报友关放至张认接告入笑内英军候民岁往何度山觉路带万男边风解叫任金快原吃变通师立象数四失满战远格士音轻目条呢" +
    "這個們來為國說時會對於著過發後裡種經麼學現當沒動還進樣開從實與無" +
    "長見月間東今金入高円外気山話女北書先名水電校語木聞食車何読私思言" +
    "이다는을의에가고하지은로를한도기서어나사리그자있아만라수니들대해시일게인정과보면주장전으부여것제상원화구성스소조내요" +
    "оеаинтсрвлкмдпуяыьгзб" +
    "αοιετσνηυρπκμλςάέήίόύώ" +
    "านรอกเงมยลวดทสตะปบคหแจพชขใไ่้ัีิืำุู็์",
);

/**
 * The Chinese characters an encoding puts first, as the ones in daily use: lead
 * and trail bytes of GB 2312's, Big5's and JIS X 0208's first level.
 */
const FIRST_LEVEL: Record<string, readonly [lead: readonly [number, number], trail: readonly [number, number]]> = {
  gb18030: [
    [0xb0, 0xd7],
    [0xa1, 0xfe],
  ],
  big5: [
    [0xa4, 0xc6],
    [0x40, 0xfe],
  ],
  shift_jis: [
    [0x88, 0x97],
    [0x40, 0xfc],
  ],
  "euc-jp": [
    [0xb0, 0xcf],
    [0xa1, 0xfe],
  ],
};
const firstLevels = new Map<string, ReadonlySet<string>>();
function firstLevel(encoding: string): ReadonlySet<string> {
  const known = firstLevels.get(encoding);
  if (known) return known;
  // Unicode has them in no such order.
  const characters = new Set(
    encoding.startsWith("utf-16") ? [...firstLevel("gb18030"), ...firstLevel("big5")] : undefined,
  );
  const ranges = FIRST_LEVEL[encoding];
  if (ranges) {
    const [[lead, lastLead], [trail, lastTrail]] = ranges;
    const decoder = new TextDecoder(encoding);
    for (let high = lead; high <= lastLead; high++)
      for (let low = trail; low <= lastTrail; low++) characters.add(decoder.decode(Uint8Array.of(high, low)));
  }
  firstLevels.set(encoding, characters);
  return characters;
}
/** What only the Central European page has where the Western one has no letter; its others may be either's. */
const CENTRAL = new Set("ąĄłŁśŚźŹżŻľĽşŞťŤ");
const TURKISH = new Set("üöçşığâîûÜÖÇŞİĞ");
/** Letters of two languages of the North, where other Western text has nothing. */
const RARE_WESTERN = new Set("ðþýÐÞÝ");

const isLower = (char: string) => char !== char.toUpperCase();
const isUpper = (char: string) => char !== char.toLowerCase();
const isLetter = (char: string) => /\p{L}/u.test(char);
const isLatin = (char: string) => /[A-Za-z]/.test(char);

function valueOf(char: string, before: string, after: string, encoding: string): number {
  const code = char.codePointAt(0)!;
  if (code === 0xfffd) return -3;
  if (code < 0xa0) return -2;
  // Words are in one alphabet.
  if (code >= 0x0370 && code <= 0x0e7f && (isLatin(before) || isLatin(after))) return -1;
  if (code >= 0x0e00 && code <= 0x0e7f) {
    // Vowels and tones of Thai stand on a consonant, or before one.
    const above = code === 0x0e31 || (code >= 0x0e34 && code <= 0x0e3a) || (code >= 0x0e47 && code <= 0x0e4e);
    if (above && !/[\u0e01-\u0e4e]/.test(before)) return -1;
    if (code >= 0x0e40 && code <= 0x0e44 && !/[\u0e01-\u0e2e]/.test(after)) return -1;
    return COMMON.has(char) ? 0.8 : 0.1;
  }
  if (COMMON.has(char)) return isUpper(char) ? 0.8 : 1;
  // Chinese, Japanese and Korean.
  const chinese = encoding === "gb18030" || encoding === "big5";
  // They have the Japanese letters too, and Chinese text does not.
  if (code >= 0x3040 && code <= 0x30ff && chinese) return 0.3;
  if (code >= 0x3040 && code <= 0x309f) return 1;
  if (code >= 0x30a0 && code <= 0x30ff) return 0.7;
  if (code >= 0xff61 && code <= 0xff9f) return -0.5;
  if ((code >= 0x2010 && code <= 0x2026) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xff60))
    return 0.5;
  if (code >= 0xac00 && code <= 0xd7a3) return 0.4;
  if (code >= 0x4e00 && code <= 0x9fff) return firstLevel(encoding).has(char) ? 0.5 : 0;
  if (code >= 0xe000 && code <= 0xf8ff) return -1;
  if (code >= 0x05d0 && code <= 0x05ea) return 0.85;
  if (code >= 0x0600 && code <= 0x06ff) return 0.7;
  if (isLetter(char)) {
    if (isUpper(char) && isLower(before) && isLetter(before)) return -1;
    if ((code >= 0x0370 && code <= 0x03ff) || (code >= 0x0400 && code <= 0x04ff)) return 0.3;
    if (code <= 0x024f) {
      if (encoding === "windows-1254" && code > 0xbf && !TURKISH.has(char)) return -0.2;
      const foreign = (neighbour: string) => neighbour >= "\u0080" && isLetter(neighbour);
      if (foreign(before) && foreign(after)) return -0.5;
      if (RARE_WESTERN.has(char)) return 0.5;
      if (encoding === "windows-1250" && !CENTRAL.has(char)) return 0.6;
      return 0.9;
    }
  }
  // What prose has among its words, and what it has not.
  return "\u00a0¡§«°·»¿–—‘’“”„…€№".includes(char) ? 0.3 : -0.3;
}

/** How much `text` looks like writing: 1 when every character of it is a common one. */
function likeness(text: string, encoding: string): number {
  let sum = 0;
  let count = 0;
  let before = "";
  const chars = Array.from(text);
  for (const [index, char] of chars.entries()) {
    if (char >= "\u0080") {
      sum += valueOf(char, before, chars[index + 1] ?? "", encoding);
      count++;
    }
    before = char;
  }
  return count ? sum / count : 1;
}

/**
 * UTF-16 without its mark: a zero stands beside every space and line end. On
 * which side they are does not tell the order, for 一 (4E00) has one on the
 * other; read in the wrong order the text is a heap of rare characters.
 */
function unmarkedUtf16(bytes: Uint8Array): string | null {
  const sample = bytes.subarray(0, SAMPLE_BYTES);
  if (sample.reduce((zeros, byte) => zeros + (byte ? 0 : 1), 0) < 3) return null;
  const score = (encoding: string) => likeness(new TextDecoder(encoding).decode(sample), encoding);
  const [little, big] = [score("utf-16le"), score("utf-16be")];
  if (Math.max(little, big) < 0.4) return null;
  return little >= big ? "utf-16le" : "utf-16be";
}

/** Bytes that are UTF-8 but for a few: no other encoding falls into its pattern again and again. */
function isUtf8(bytes: Uint8Array, cut: boolean): boolean {
  try {
    // A stream may end within a character.
    new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut });
    return true;
  } catch {
    // A few wrong bytes do not make it another encoding.
  }
  let whole = 0;
  let broken = 0;
  for (const char of new TextDecoder().decode(bytes)) {
    if (char === "\ufffd") broken++;
    else if (char >= "\u0080") whole++;
  }
  return whole >= broken * 20;
}

/**
 * The label `TextDecoder` knows the encoding of `bytes` by. They may be `cut`
 * from a text, and then end within a character.
 */
export function detectTextEncoding(bytes: Uint8Array, { cut = false } = {}): string {
  for (const [mark, encoding] of MARKS) if (mark.every((byte, index) => bytes[index] === byte)) return encoding;
  const wide = unmarkedUtf16(bytes);
  if (wide) return wide;
  if (isUtf8(bytes, cut)) return "utf-8";

  const first = Math.max(0, bytes.findIndex((byte) => byte >= 0x80) - 1);
  const sample = bytes.subarray(first, first + SAMPLE_BYTES);
  let best = { encoding: "windows-1252", score: -Infinity };
  for (const encoding of LEGACY) {
    // The sample may end within a character, which says nothing against the encoding.
    const score = likeness(new TextDecoder(encoding).decode(sample, { stream: true }), encoding);
    if (score > best.score) best = { encoding, score };
  }
  return best.encoding;
}
