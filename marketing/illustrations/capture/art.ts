/** The old pictures and covers on the books, all in the public domain, by their names on Wikimedia Commons. `bun art.ts` downloads what is missing. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { $ } from "bun";
import { work } from "./sources";

const ART: Record<string, string> = {
  // Chinese
  panghuang: "Panghuang bookcover.jpg",
  daguanyuan: "Sun Wen Red Chamber Daguanyuan.jpg",
  sunwen: "Sun Wen Red Chamber 12.jpg",
  lubu: "Three Kingdoms Li Zhuowu edition - Three Heroes Fight Lü Bu.jpg",
  shuihu: "WUL-i04 00600 0179 水滸百八人畫像臨本(11) (cropped) 2.jpg",
  libai: "Liang Kai - Li Bai Strolling.jpg",
  chibi: "金武元直赤壁圖 卷.jpg",
  luozu: "聊斋图说-罗祖.jpg",
  xiyou: "Xiyou.PNG",
  qiaojie: "巧姊（紅樓夢圖詠）.jpg",
  qingming: "Along the River During the Qingming Festival (detail of original).jpg",
  // Japanese
  rashomon: "Rashomon (cover).jpg",
  midaregami: "Akiko Yosano MIDAREGAMI.jpg",
  yadorigi: "Genji emaki Yadorigi.JPG",
  hosomichi: "与謝蕪村《奥の細道画巻》1778、海の見える杜美術館.jpg",
  kaguya: "Taketori Monogatari 2.jpg",
  "i-am-a-cat": "I AM A CAT by K. Ando.jpg",
  aiaigasa: "Aiaigasa by Hashiguchi Goyō.jpg",
  // Russian
  dushi: "Dead Souls (novel) Nikolai Gogol 1842 title page.jpg",
  onegin: "Evgeny Onegin cover 1825.png",
  saltan: "Ivan Bilibin 139.jpg",
  kramskoi: "Kramskoy Portrait of a Woman.jpg",
  kustodiev: "Kustodiev Merchants Wife.jpg",
  ruslan: "Ruslan i Ludmila by I.Bilibin - forrest.jpg",
  prestuplenie: "Cover of the first edition of Crime and Punishment.jpg",
  demon: "Vrubel Demon.jpg",
  lebed: "Tsarevna-Lebed by Mikhail Vrubel (brightened).jpg",
  borodino: "Vereshchagin Napoleon near Borodino.jpg",
  // Spanish
  quijote1605: "Miguel de Cervantes (1605) El ingenioso hidalgo Don Quixote de la Mancha.png",
  regenta: "Portada de La Regenta (1884-1885).jpg",
  celestina: "Celestina.jpg",
  quijote:
    'Gustave Doré - Miguel de Cervantes - Don Quixote - Part 1 - Chapter 1 - Plate 1 "A world of disorderly notions, picked out of his books, crowded into his imagination".jpg',
  goya: "Goya - Caprichos (43) - Sleep of Reason.jpg",
  // Italian
  botticelli: "Dante Alighieri's portrait by Sandro Botticelli.jpg",
  decameron: "John William Waterhouse - The Decameron.jpg",
  cuore:
    "E. De Amicis. Cuore, splendide illustrazioni di A. Ferraguti, E. Nardi, G.A. Sartorio. Edizione di gran lusso. Milano, Fratelli Treves editori affiche, non identifié.jpg",
  machiavelli: "Portrait of Niccolò Machiavelli by Santi di Tito.jpg",
  // Portuguese
  lusiadas: "Os Lusíadas.jpg",
  guarani: "Oguarani.jpg",
  moca: "Almeida Júnior - Moça com Livro.jpg",
  dante: "Gustave Doré - Dante Alighieri - Inferno - Plate 1 (I found myself within a forest dark...).jpg",
  // French
  cigale: "La cigale et la fourmi illustration dore.jpg",
  fleurs: "Les fleurs du mal 1917 (37083907).jpg",
  miserables:
    "Victor Hugo, les Misérables - Cosette, nouvelle édition illustrée (...), 500 dessins de MM. J.P. Laurens, G. Brion, De Neuville, E. Bayard (. ..), 10 centimes la livraison - Fantine - affiche - E. Bayard - btv1b90036484.jpg",
  verne: "20000 title 0a.jpg",
  candide: "Candide1759.jpg",
  nana: "Edouard Manet 037.jpg",
  ombrelle: "Claude Monet - Woman with a Parasol - Madame Monet and Her Son - Google Art Project.jpg",
  // Korean
  wolha: "Hyewon-Weolha.jeongin.gif",
  mongyu: "Ahn Gyeon-Mongyu dowondo.jpg",
  honggildong: "허균, 홍길동전.jpg",
  dano: "Hyewon-Dano.pungjeong.jpg",
  ssireum: "Danwon-Ssireum.jpg",
  // German
  struwwelpeter: "Hoffmann illustration from Der Struwwelpeter 1876.jpg",
  wanderer: "Caspar David Friedrich - Wanderer above the sea of fog.jpg",
  kuss: "The Kiss - Gustav Klimt - Google Cultural Institute.jpg",
  faust: "Delacroix - Faust in His Study, from Faust, 1955.1102.3.jpg",
  grimm: "Kinder- und Hausmärchen Titel 2te Ausgabe Frontispiz.jpg",
  marc: "Franz Marc 005.jpg",
};

const HEADERS = { "User-Agent": "book-fetch/1.0" };
interface Found {
  title: string;
  missing?: boolean;
  imageinfo?: {
    width: number;
    height: number;
    thumburl: string;
    extmetadata: { LicenseShortName?: { value: string } };
  }[];
}

/** The widths Commons has smaller copies ready in: it soon refuses to make others, or to send the originals. */
/** What of a plate is the picture, without the edition's margins and English caption (ImageMagick's geometry). */
const CROPS: Record<string, string> = { dante: "890x1130+26+24", quijote: "900x1150+24+22" };

const WIDTHS = [250, 330, 500, 960, 1920] as const;

async function copies(titles: string[], width: (typeof WIDTHS)[number]): Promise<Found[]> {
  const query = new URLSearchParams({
    ...{ action: "query", prop: "imageinfo", iiprop: "url|size|extmetadata", iiextmetadatafilter: "LicenseShortName" },
    ...{
      iiurlwidth: String(width),
      titles: titles.map((title) => `File:${title}`).join("|"),
      format: "json",
      formatversion: "2",
    },
  });
  const answer = await fetch(`https://commons.wikimedia.org/w/api.php?${query}`, { headers: HEADERS });
  if (!answer.ok) throw new Error(`Commons: ${answer.status}`);
  return ((await answer.json()) as { query: { pages: Found[] } }).query.pages;
}

if (import.meta.main) {
  mkdirSync(work("art"), { recursive: true });
  const path = (name: string) => work("art", `${name}.${/\.png$/i.test(ART[name]!) ? "png" : "jpg"}`);
  const missing = Object.keys(ART).filter((name) => !existsSync(path(name)));
  for (let start = 0; start < missing.length; start += 20) {
    const names = missing.slice(start, start + 20);
    const titles = names.map((name) => ART[name]!);
    const sizes = new Map<number, Found[]>();
    for (const width of WIDTHS) sizes.set(width, await copies(titles, width));
    for (const name of names) {
      const is = (page: Found) => page.title.normalize() === `File:${ART[name]}`.normalize();
      const at = (width: number) => sizes.get(width)!.find(is)?.imageinfo?.[0];
      const info = at(960);
      const license = info?.extmetadata.LicenseShortName?.value ?? "";
      if (!info || !/public domain|CC0/i.test(license)) {
        console.error(`${name}: ${info ? license : "not on Commons"}`);
        continue;
      }
      // Covers are upright: a wide picture is cropped to a part of itself.
      const wanted = info.width > info.height ? 1920 : 960;
      const width = WIDTHS.findLast((step) => step <= wanted && step < info.width) ?? 250;
      const answer = await fetch(at(width)!.thumburl, { headers: HEADERS });
      if (answer.ok) writeFileSync(path(name), new Uint8Array(await answer.arrayBuffer()));
      const crop = CROPS[name];
      if (answer.ok && crop) await $`magick ${path(name)} -crop ${crop} +repage -quality 92 ${path(name)}`;
      console.log(name, answer.status, answer.headers.get("retry-after") ?? "");
      await Bun.sleep(1500);
    }
  }
}
