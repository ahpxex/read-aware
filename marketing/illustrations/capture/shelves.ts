/**
 * What stands on each language's shelf, first book first. A cover is the book's
 * own old one where Wikimedia Commons has it; the others are designed here
 * (covers.ts) around a picture of the work or its title alone.
 */
export type Cover =
  /** The picture is the cover. `at` is where to crop it, as CSS `object-position`. */
  | { real: string; at?: string }
  /** The cover the edition of Project Gutenberg with this number came with. */
  | { edition: string; at?: string }
  /** A picture over the whole cover, the title on a paper slip or band. */
  | {
      art: string;
      at?: string;
      zoom?: number;
      ink?: string;
      paper?: string /** The slip stands at the right. */;
      right?: boolean;
    }
  /** A thread-bound volume: plain cloth and a title slip. */
  | { bound: string; slip?: string }
  /** The title in large type on a color. */
  | {
      type: string;
      ink?: string;
      font?: string /** On a black block, as Lu Xun had his first book's title cut. */;
      boxed?: boolean;
      pattern?: "rings" | "rays" | "waves" | "stars" | "grid" | "moon" | "leaves";
    }
  /** Cloth with a stamped frame. */
  | { cloth: string; stamp?: string };
export type Shelved = [title: string, author: string, cover: Cover];

const zhHans: Shelved[] = [
  ["红楼梦", "曹雪芹", { art: "sunwen", at: "18% 50%" }],
  ["彷徨", "鲁迅", { real: "panghuang" }],
  ["李白诗选", "李白", { art: "libai", at: "50% 76%", right: true }],
  ["黄金时代", "王小波", { type: "#e2b23a", ink: "#1c1a17", pattern: "rays" }],
  ["苏轼词选", "苏轼", { art: "chibi", at: "22% 0%", zoom: 1.12 }],
  ["水浒传", "施耐庵", { art: "shuihu", at: "50% 60%" }],
  ["聊斋志异", "蒲松龄", { art: "luozu", at: "88% 60%", zoom: 1.35 }],
  ["呐喊", "鲁迅", { type: "#8f2a20", ink: "#f0e4d2", boxed: true }],
  ["庄子", "庄周", { bound: "#2d4257" }],
  ["三国演义", "罗贯中", { art: "lubu", at: "50% 45%", zoom: 1.12 }],
  ["漱玉词", "李清照", { type: "#dfe5de", ink: "#2f4a40", pattern: "leaves" }],
  ["西游记", "吴承恩", { art: "xiyou", at: "50% 60%", zoom: 1.15 }],
  ["唐诗三百首", "蘅塘退士", { bound: "#5b3a2c" }],
  ["朝花夕拾", "鲁迅", { type: "#e9dfca", ink: "#39443a", pattern: "moon" }],
  ["清明上河图", "张择端", { art: "qingming", at: "52% 50%" }],
  ["浮生六记", "沈复", { bound: "#4a5a45" }],
  ["牡丹亭", "汤显祖", { art: "qiaojie", at: "50% 60%", zoom: 1.12 }],
  ["世说新语", "刘义庆", { bound: "#33302c" }],
];
const zhHant: Shelved[] = [
  ["紅樓夢", "曹雪芹", { art: "sunwen", at: "18% 50%" }],
  ["彷徨", "魯迅", { real: "panghuang" }],
  ["李太白詩選", "李白", { art: "libai", at: "50% 76%", right: true }],
  ["鱷魚手記", "邱妙津", { type: "#33594d", ink: "#efe7d2", pattern: "waves" }],
  ["東坡詞", "蘇軾", { art: "chibi", at: "22% 0%", zoom: 1.12 }],
  ["水滸傳", "施耐庵", { art: "shuihu", at: "50% 60%" }],
  ["聊齋誌異", "蒲松齡", { art: "luozu", at: "88% 60%", zoom: 1.35 }],
  ["吶喊", "魯迅", { type: "#8f2a20", ink: "#f0e4d2", boxed: true }],
  ["莊子", "莊周", { bound: "#2d4257" }],
  ["三國演義", "羅貫中", { art: "lubu", at: "50% 45%", zoom: 1.12 }],
  ["漱玉詞", "李清照", { type: "#dfe5de", ink: "#2f4a40", pattern: "leaves" }],
  ["西遊記", "吳承恩", { art: "xiyou", at: "50% 60%", zoom: 1.15 }],
  ["唐詩三百首", "蘅塘退士", { bound: "#5b3a2c" }],
  ["朝花夕拾", "魯迅", { type: "#e9dfca", ink: "#39443a", pattern: "moon" }],
  ["清明上河圖", "張擇端", { art: "qingming", at: "52% 50%" }],
  ["浮生六記", "沈復", { bound: "#4a5a45" }],
  ["牡丹亭", "湯顯祖", { art: "qiaojie", at: "50% 60%", zoom: 1.12 }],
  ["世說新語", "劉義慶", { bound: "#33302c" }],
];
const ja: Shelved[] = [
  ["源氏物語", "紫式部", { art: "yadorigi", at: "82% 50%" }],
  ["羅生門", "芥川龍之介", { real: "rashomon" }],
  ["みだれ髪", "与謝野晶子", { real: "midaregami", at: "50% 38%" }],
  ["仮面の告白", "三島由紀夫", { type: "#b2342a", ink: "#f4ead8", pattern: "rings" }],
  ["吾輩は猫である", "夏目漱石", { real: "i-am-a-cat" }],
  ["竹取物語", "", { art: "kaguya", at: "62% 50%" }],
  ["銀河鉄道の夜", "宮沢賢治", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "stars" }],
  ["おくのほそ道", "松尾芭蕉", { art: "hosomichi", at: "70% 50%" }],
  ["草枕", "夏目漱石", { real: "aiaigasa" }],
  ["人間失格", "太宰治", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["こゝろ", "夏目漱石", { bound: "#b4552d" }],
  ["平家物語", "", { bound: "#54354a" }],
  ["方丈記", "鴨長明", { type: "#d8ddd6", ink: "#33443f", pattern: "waves" }],
  ["坊っちゃん", "夏目漱石", { type: "#c9812f", ink: "#201b15" }],
  ["枕草子", "清少納言", { bound: "#7a2f38" }],
  ["注文の多い料理店", "宮沢賢治", { type: "#3e5d4a", ink: "#f1e8d0", pattern: "leaves" }],
  ["雪国", "川端康成", { type: "#e6e8e8", ink: "#33506b", pattern: "moon" }],
  ["舞姫", "森鷗外", { bound: "#2f4d56" }],
];

/** By the site's language. English keeps the shelf of the App Store pictures (capture.ts). */
const ko: Shelved[] = [
  ["하늘과 바람과 별과 시", "윤동주", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "stars" }],
  ["춘향전", "", { art: "wolha", at: "72% 50%" }],
  ["진달래꽃", "김소월", { type: "#c8758a", ink: "#2a1a1d", pattern: "leaves" }],
  ["구운몽", "김만중", { art: "mongyu", at: "78% 50%" }],
  ["날개", "이상", { type: "#1c1b1a", ink: "#ece4d3", pattern: "grid" }],
  ["홍길동전", "허균", { real: "honggildong", at: "46% 50%" }],
  ["메밀꽃 필 무렵", "이효석", { type: "#dfe3da", ink: "#2f3f49", pattern: "moon" }],
  ["배비장전", "", { art: "dano", at: "22% 50%" }],
  ["난중일기", "이순신", { bound: "#2d4257" }],
  ["님의 침묵", "한용운", { type: "#33594d", ink: "#efe7d2", pattern: "waves" }],
  ["임꺽정", "홍명희", { art: "ssireum", at: "50% 48%", zoom: 1.2, right: true }],
  ["한중록", "혜경궁 홍씨", { bound: "#7a2f38" }],
  ["운수 좋은 날", "현진건", { type: "#c9812f", ink: "#201b15", pattern: "rays" }],
  ["열하일기", "박지원", { bound: "#5b3a2c" }],
  ["봄·봄", "김유정", { type: "#e2b23a", ink: "#1c1a17" }],
  ["심청전", "", { type: "#d3dcdc", ink: "#274450", pattern: "waves" }],
  ["사씨남정기", "김만중", { bound: "#4a5a45" }],
  ["탁류", "채만식", { type: "#8f2a20", ink: "#f0e4d2", pattern: "rings" }],
];
const en: Shelved[] = [
  ["Pride and Prejudice", "Jane Austen", { edition: "1342" }],
  ["Ulysses", "James Joyce", { edition: "4300" }],
  ["The Great Gatsby", "F. Scott Fitzgerald", { edition: "64317" }],
  ["Red Cliff", "Su Shi", { art: "chibi", at: "22% 0%", zoom: 1.12 }],
  ["Alice’s Adventures in Wonderland", "Lewis Carroll", { edition: "11" }],
  ["The Picture of Dorian Gray", "Oscar Wilde", { edition: "174" }],
  ["Moby Dick", "Herman Melville", { edition: "2701" }],
  ["Leaves of Grass", "Walt Whitman", { type: "#3e5d4a", ink: "#f1e8d0", pattern: "leaves" }],
  ["Dracula", "Bram Stoker", { edition: "345" }],
  ["I Am a Cat", "Natsume Sōseki", { real: "i-am-a-cat" }],
  ["To the Lighthouse", "Virginia Woolf", { type: "#d3dcdc", ink: "#274450", pattern: "waves" }],
  ["The Adventures of Sherlock Holmes", "Arthur Conan Doyle", { edition: "1661" }],
  ["Jane Eyre", "Charlotte Brontë", { edition: "1260" }],
  ["Poems", "Emily Dickinson", { cloth: "#54354a" }],
  ["Treasure Island", "Robert Louis Stevenson", { edition: "120" }],
  ["The Time Machine", "H. G. Wells", { edition: "35" }],
  ["The Waste Land", "T. S. Eliot", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["A Room with a View", "E. M. Forster", { edition: "2641" }],
];
const fr: Shelved[] = [
  ["Les Fleurs du mal", "Charles Baudelaire", { real: "fleurs", at: "50% 50%" }],
  ["Les Misérables", "Victor Hugo", { real: "miserables" }],
  ["Du côté de chez Swann", "Marcel Proust", { type: "#dfe3da", ink: "#2f3f49", pattern: "moon" }],
  ["Fables", "Jean de La Fontaine", { art: "cigale", at: "50% 40%" }],
  ["L’Étranger", "Albert Camus", { type: "#e2b23a", ink: "#1c1a17", pattern: "rays" }],
  ["Vingt mille lieues sous les mers", "Jules Verne", { real: "verne" }],
  ["Le Fantôme de l’Opéra", "Gaston Leroux", { edition: "62215" }],
  ["Candide", "Voltaire", { real: "candide", at: "50% 0%" }],
  ["Nana", "Émile Zola", { art: "nana", at: "40% 50%" }],
  ["Poèmes saturniens", "Paul Verlaine", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "rings" }],
  ["Les Trois Mousquetaires", "Alexandre Dumas", { edition: "13951" }],
  ["Madame Bovary", "Gustave Flaubert", { cloth: "#4a5a45" }],
  ["Le Rouge et le Noir", "Stendhal", { type: "#b2342a", ink: "#17130f" }],
  ["Une vie", "Guy de Maupassant", { art: "ombrelle", at: "50% 30%" }],
  ["Alcools", "Guillaume Apollinaire", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["Les Essais", "Michel de Montaigne", { cloth: "#5b3a2c" }],
  ["Illuminations", "Arthur Rimbaud", { type: "#33594d", ink: "#efe7d2", pattern: "stars" }],
  ["Aventures d’Alice au pays des merveilles", "Lewis Carroll", { edition: "55456" }],
];
const de: Shelved[] = [
  ["Der Struwwelpeter", "Heinrich Hoffmann", { art: "struwwelpeter", at: "50% 20%" }],
  ["Die Verwandlung", "Franz Kafka", { edition: "22367", at: "50% 0%" }],
  ["Die Leiden des jungen Werther", "Johann Wolfgang von Goethe", { art: "wanderer", at: "50% 40%" }],
  ["Buddenbrooks", "Thomas Mann", { edition: "34811" }],
  ["Duineser Elegien", "Rainer Maria Rilke", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "stars" }],
  ["Also sprach Zarathustra", "Friedrich Nietzsche", { edition: "7205" }],
  ["Traumnovelle", "Arthur Schnitzler", { art: "kuss", at: "62% 0%" }],
  ["Der Steppenwolf", "Hermann Hesse", { type: "#c9812f", ink: "#201b15", pattern: "moon" }],
  ["Faust", "Johann Wolfgang von Goethe", { art: "faust", at: "50% 30%", zoom: 1.45 }],
  ["Der Prozess", "Franz Kafka", { type: "#1c1b1a", ink: "#ece4d3", pattern: "grid" }],
  ["Kinder- und Hausmärchen", "Brüder Grimm", { art: "grimm", at: "50% 55%", zoom: 1.12 }],
  ["Buch der Lieder", "Heinrich Heine", { cloth: "#7a2f38" }],
  ["Der blaue Reiter", "Wassily Kandinsky, Franz Marc", { art: "marc", at: "42% 50%" }],
  ["Effi Briest", "Theodor Fontane", { type: "#dfe5de", ink: "#2f4a40", pattern: "leaves" }],
  ["Die Traumdeutung", "Sigmund Freud", { cloth: "#33302c" }],
  ["Der Zauberberg", "Thomas Mann", { type: "#d3dcdc", ink: "#274450", pattern: "rays" }],
  ["Die Räuber", "Friedrich Schiller", { cloth: "#2d4257" }],
  ["Berlin Alexanderplatz", "Alfred Döblin", { type: "#b2342a", ink: "#f4ead8", pattern: "rings" }],
];
const es: Shelved[] = [
  ["Don Quijote de la Mancha", "Miguel de Cervantes", { real: "quijote1605" }],
  ["Cien años de soledad", "Gabriel García Márquez", { type: "#e2b23a", ink: "#1f3d33", pattern: "leaves" }],
  ["La Regenta", "Leopoldo Alas «Clarín»", { real: "regenta" }],
  ["La vida es sueño", "Pedro Calderón de la Barca", { art: "goya", at: "50% 70%", zoom: 1.12 }],
  ["Romancero gitano", "Federico García Lorca", { type: "#33594d", ink: "#efe7d2", pattern: "moon" }],
  ["La Celestina", "Fernando de Rojas", { real: "celestina" }],
  ["Marianela", "Benito Pérez Galdós", { edition: "17340" }],
  ["Rimas", "Gustavo Adolfo Bécquer", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "stars" }],
  ["Ficciones", "Jorge Luis Borges", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["Azul…", "Rubén Darío", { type: "#2f6a8c", ink: "#f0ead8", pattern: "waves" }],
  ["Martín Fierro", "José Hernández", { cloth: "#5b3a2c" }],
  ["Pedro Páramo", "Juan Rulfo", { type: "#b2342a", ink: "#17130f", pattern: "rays" }],
  ["Lazarillo de Tormes", "", { cloth: "#4a5a45" }],
  ["Campos de Castilla", "Antonio Machado", { type: "#c9812f", ink: "#201b15" }],
  ["Fortunata y Jacinta", "Benito Pérez Galdós", { cloth: "#54354a" }],
  ["Niebla", "Miguel de Unamuno", { type: "#d8ddd6", ink: "#33443f" }],
  ["Rayuela", "Julio Cortázar", { type: "#1c1b1a", ink: "#ece4d3", pattern: "rings" }],
  ["Cuentos de amor de locura y de muerte", "Horacio Quiroga", { cloth: "#33302c" }],
];
const it: Shelved[] = [
  ["La Divina Commedia", "Dante Alighieri", { art: "botticelli", at: "50% 20%" }],
  ["Le avventure di Pinocchio", "Carlo Collodi", { edition: "52484" }],
  ["Canti", "Giacomo Leopardi", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "moon" }],
  ["Decameron", "Giovanni Boccaccio", { art: "decameron", at: "30% 50%" }],
  ["Cuore", "Edmondo De Amicis", { real: "cuore" }],
  ["Le città invisibili", "Italo Calvino", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["Il principe", "Niccolò Machiavelli", { art: "machiavelli", at: "50% 10%" }],
  ["I promessi sposi", "Alessandro Manzoni", { cloth: "#5b3a2c" }],
  ["Il fu Mattia Pascal", "Luigi Pirandello", { type: "#b2342a", ink: "#f4ead8", pattern: "rings" }],
  ["Zibaldone", "Giacomo Leopardi", { cloth: "#33302c" }],
  ["Il Gattopardo", "Giuseppe Tomasi di Lampedusa", { type: "#e2b23a", ink: "#1c1a17", pattern: "rays" }],
  ["Canzoniere", "Francesco Petrarca", { type: "#dfe5de", ink: "#2f4a40", pattern: "leaves" }],
  ["I Malavoglia", "Giovanni Verga", { type: "#2f6a8c", ink: "#f0ead8", pattern: "waves" }],
  ["Orlando furioso", "Ludovico Ariosto", { cloth: "#7a2f38" }],
  ["La coscienza di Zeno", "Italo Svevo", { type: "#c9812f", ink: "#201b15" }],
  ["Vita nuova", "Dante Alighieri", { cloth: "#2d4257" }],
  ["Myricae", "Giovanni Pascoli", { type: "#d3dcdc", ink: "#274450", pattern: "leaves" }],
  ["Cosmicomiche", "Italo Calvino", { type: "#1c1b1a", ink: "#ece4d3", pattern: "stars" }],
];
const ptBR: Shelved[] = [
  ["Dom Casmurro", "Machado de Assis", { edition: "55752" }],
  ["Iracema", "José de Alencar", { type: "#dfe5de", ink: "#2f4a40", pattern: "waves" }],
  ["Grande sertão: veredas", "João Guimarães Rosa", { type: "#c9812f", ink: "#201b15", pattern: "leaves" }],
  ["Os Lusíadas", "Luís de Camões", { real: "lusiadas" }],
  ["A hora da estrela", "Clarice Lispector", { type: "#1f2f4d", ink: "#f2e7c4", pattern: "stars" }],
  ["O Guarani", "José de Alencar", { real: "guarani" }],
  ["Memórias póstumas de Brás Cubas", "Machado de Assis", { edition: "54829" }],
  ["Senhora", "José de Alencar", { art: "moca", at: "45% 50%" }],
  ["Vidas secas", "Graciliano Ramos", { type: "#b2342a", ink: "#17130f", pattern: "rays" }],
  ["Primeiros cantos", "Gonçalves Dias", { type: "#3e5d4a", ink: "#f1e8d0", pattern: "leaves" }],
  ["O cortiço", "Aluísio Azevedo", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["Os sertões", "Euclides da Cunha", { cloth: "#5b3a2c" }],
  ["O navio negreiro", "Castro Alves", { type: "#2f6a8c", ink: "#f0ead8", pattern: "stars" }],
  ["Macunaíma", "Mário de Andrade", { type: "#e2b23a", ink: "#1c1a17" }],
  ["Quincas Borba", "Machado de Assis", { cloth: "#33302c" }],
  ["Mensagem", "Fernando Pessoa", { type: "#d8ddd6", ink: "#33443f", pattern: "moon" }],
  ["Triste fim de Policarpo Quaresma", "Lima Barreto", { cloth: "#4a5a45" }],
  ["Viva vaia", "Augusto de Campos", { type: "#8f2a20", ink: "#f0e4d2", pattern: "rings" }],
];
const ru: Shelved[] = [
  ["Евгений Онегин", "Александр Пушкин", { real: "onegin" }],
  ["Анна Каренина", "Лев Толстой", { art: "kramskoi", at: "50% 40%" }],
  ["Мёртвые души", "Николай Гоголь", { real: "dushi" }],
  ["Мастер и Маргарита", "Михаил Булгаков", { type: "#1c1b1a", ink: "#ece4d3", pattern: "moon" }],
  ["Руслан и Людмила", "Александр Пушкин", { art: "ruslan", at: "50% 50%" }],
  ["Преступление и наказание", "Фёдор Достоевский", { real: "prestuplenie" }],
  ["Демон", "Михаил Лермонтов", { art: "demon", at: "42% 50%" }],
  ["Двенадцать", "Александр Блок", { type: "#b2342a", ink: "#f4ead8", pattern: "rays" }],
  ["Русские народные сказки", "Александр Афанасьев", { art: "lebed", at: "50% 40%" }],
  ["Вишнёвый сад", "Антон Чехов", { type: "#dfe5de", ink: "#2f4a40", pattern: "leaves" }],
  ["Война и мир", "Лев Толстой", { art: "borodino", at: "40% 50%" }],
  ["Герой нашего времени", "Михаил Лермонтов", { cloth: "#2d4257" }],
  ["Записки из подполья", "Фёдор Достоевский", { type: "#ddd6c6", ink: "#24211d", pattern: "grid" }],
  ["Гроза", "Александр Островский", { art: "kustodiev", at: "50% 30%" }],
  ["Отцы и дети", "Иван Тургенев", { cloth: "#5b3a2c" }],
  ["Реквием", "Анна Ахматова", { type: "#54354a", ink: "#f0e4d2", pattern: "rings" }],
  ["Нос", "Николай Гоголь", { type: "#e2b23a", ink: "#1c1a17" }],
  ["Конармия", "Исаак Бабель", { type: "#33594d", ink: "#efe7d2", pattern: "stars" }],
];
export const SHELVES: Record<string, Shelved[]> = {
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
  ja,
  ko,
  en,
  fr,
  de,
  es,
  it,
  "pt-BR": ptBR,
  ru,
};
