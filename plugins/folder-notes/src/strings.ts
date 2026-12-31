/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`) each time
 * a view is built: exact tag, then base language, then the English default.
 * Copy registered once at activation goes through {@link localized} instead,
 * so the host keeps resolving it after a language switch.
 */
import type { PluginLocalizedText } from "@read-aware/plugin-types";

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  group: {
    default: "Note files",
    "zh-Hans": "笔记文件",
    "zh-Hant": "筆記檔案",
    ja: "メモのファイル",
    ru: "Файлы заметок",
    fr: "Fichiers de notes",
    de: "Notizdateien",
    es: "Archivos de notas",
    ko: "메모 파일",
    "pt-BR": "Arquivos de notas",
    it: "File delle note",
    tr: "Not dosyaları",
  },
  intro: {
    default:
      "Each book’s highlights, notes and questions become one Markdown file in a folder you choose, and the file follows as you read on.",
    "zh-Hans": "每本书的高亮、笔记和提问存成一个 Markdown 文件，放在你选的文件夹里。以后有新的，文件跟着更新。",
    "zh-Hant": "每本書的高亮、筆記和提問存成一個 Markdown 檔案，放在你選的資料夾裡。以後有新的，檔案跟著更新。",
    ja: "本ごとのハイライト、メモ、質問を、選んだフォルダに 1 冊 1 つの Markdown ファイルとして保存します。読み進めて増えた分も、ファイルに反映されます。",
    ru: "Выделения, заметки и вопросы по каждой книге сохраняются в отдельный файл Markdown в выбранной вами папке. Когда появляется новое, файл обновляется.",
    fr: "Les surlignages, notes et questions de chaque livre forment un fichier Markdown dans le dossier de votre choix. Le fichier suit au fil de votre lecture.",
    de: "Markierungen, Notizen und Fragen zu jedem Buch werden zu einer Markdown-Datei in einem Ordner deiner Wahl. Kommt Neues dazu, zieht die Datei nach.",
    es: "Los resaltados, notas y preguntas de cada libro forman un archivo Markdown en la carpeta que elijas. El archivo se actualiza a medida que lees.",
    ko: "책마다 하이라이트, 메모, 질문을 하나의 Markdown 파일로 만들어 선택한 폴더에 저장해요. 새로 생긴 내용도 파일에 이어서 담겨요.",
    "pt-BR":
      "Os destaques, notas e perguntas de cada livro viram um arquivo Markdown na pasta que você escolher. O arquivo acompanha a sua leitura.",
    it: "Evidenziazioni, note e domande di ogni libro diventano un file Markdown nella cartella che scegli. Il file si aggiorna man mano che leggi.",
    tr: "Her kitabın vurguları, notları ve soruları, seçtiğiniz klasörde bir Markdown dosyası olur. Okudukça dosya da güncellenir.",
  },
  anyFolder: {
    default: "A folder of your notes app or a synced drive works too.",
    "zh-Hans": "笔记软件的文件夹、云盘里的文件夹都可以。",
    "zh-Hant": "筆記軟體的資料夾、雲端硬碟裡的資料夾都可以。",
    ja: "メモアプリやクラウドドライブのフォルダも選べます。",
    ru: "Подойдёт и папка приложения для заметок или облачного диска.",
    fr: "Un dossier de votre application de notes ou d’un espace synchronisé convient aussi.",
    de: "Auch ein Ordner deiner Notiz-App oder eines Cloud-Laufwerks eignet sich.",
    es: "También sirve una carpeta de tu aplicación de notas o de una unidad sincronizada.",
    ko: "메모 앱의 폴더나 클라우드 드라이브의 폴더도 괜찮아요.",
    "pt-BR": "Também serve uma pasta do seu app de notas ou de um drive sincronizado.",
    it: "Va bene anche una cartella della tua app di note o di un’unità sincronizzata.",
    tr: "Not uygulamanızın ya da eşitlenen bir sürücünün klasörü de olur.",
  },
  choose: {
    default: "Choose folder…",
    "zh-Hans": "选择文件夹…",
    "zh-Hant": "選擇資料夾…",
    ja: "フォルダを選択…",
    ru: "Выбрать папку…",
    fr: "Choisir un dossier…",
    de: "Ordner wählen …",
    es: "Elegir carpeta…",
    ko: "폴더 선택…",
    "pt-BR": "Escolher pasta…",
    it: "Scegli cartella…",
    tr: "Klasör seç…",
  },
  change: {
    default: "Change folder…",
    "zh-Hans": "换一个文件夹…",
    "zh-Hant": "換一個資料夾…",
    ja: "フォルダを変更…",
    ru: "Сменить папку…",
    fr: "Changer de dossier…",
    de: "Anderen Ordner wählen …",
    es: "Cambiar de carpeta…",
    ko: "폴더 바꾸기…",
    "pt-BR": "Trocar pasta…",
    it: "Cambia cartella…",
    tr: "Klasörü değiştir…",
  },
  books: {
    default: "Books",
    "zh-Hans": "书",
    "zh-Hant": "書",
    ja: "本",
    ru: "Книги",
    fr: "Livres",
    de: "Bücher",
    es: "Libros",
    ko: "책",
    "pt-BR": "Livros",
    it: "Libri",
    tr: "Kitaplar",
  },
  lastWritten: {
    default: "Last updated",
    "zh-Hans": "上次更新",
    "zh-Hant": "上次更新",
    ja: "最終更新",
    ru: "Последнее обновление",
    fr: "Dernière mise à jour",
    de: "Zuletzt aktualisiert",
    es: "Última actualización",
    ko: "마지막 업데이트",
    "pt-BR": "Última atualização",
    it: "Ultimo aggiornamento",
    tr: "Son güncelleme",
  },
  yours: {
    default:
      "To add something of your own to a file, write it above or below ReadAware’s part. It stays there when the file is updated.",
    "zh-Hans": "想在文件里加自己的内容，写在 ReadAware 那部分的前面或后面，更新时会原样保留。",
    "zh-Hant": "想在檔案裡加自己的內容，寫在 ReadAware 那部分的前面或後面，更新時會原樣保留。",
    ja: "ファイルに自分の文章を足すときは、ReadAware の部分の前か後ろに書いてください。更新してもそのまま残ります。",
    ru: "Если хотите добавить в файл своё, пишите выше или ниже части ReadAware: при обновлении этот текст сохранится.",
    fr: "Pour ajouter votre texte dans un fichier, écrivez-le au-dessus ou en dessous de la partie de ReadAware. Il y reste lors des mises à jour.",
    de: "Eigenes schreibst du in einer Datei über oder unter den Teil von ReadAware. Dort bleibt es bei jeder Aktualisierung stehen.",
    es: "Para añadir algo tuyo a un archivo, escríbelo antes o después de la parte de ReadAware. Se conserva cuando el archivo se actualiza.",
    ko: "파일에 직접 쓰고 싶은 내용은 ReadAware 부분의 위나 아래에 적어 주세요. 파일이 업데이트되어도 그대로 남아요.",
    "pt-BR":
      "Para acrescentar algo seu a um arquivo, escreva antes ou depois da parte do ReadAware. O texto continua lá quando o arquivo é atualizado.",
    it: "Per aggiungere qualcosa di tuo a un file, scrivilo prima o dopo la parte di ReadAware. Resta lì a ogni aggiornamento.",
    tr: "Bir dosyaya kendi yazınızı eklemek için ReadAware bölümünün üstüne ya da altına yazın. Dosya güncellendiğinde yazınız yerinde kalır.",
  },
  writing: {
    default: "Writing the files",
    "zh-Hans": "正在写入文件",
    "zh-Hant": "正在寫入檔案",
    ja: "ファイルを書き込み中",
    ru: "Запись файлов",
    fr: "Écriture des fichiers",
    de: "Dateien werden geschrieben",
    es: "Escribiendo los archivos",
    ko: "파일을 쓰는 중",
    "pt-BR": "Gravando os arquivos",
    it: "Scrittura dei file",
    tr: "Dosyalar yazılıyor",
  },
  waiting: {
    default: "The folder can’t be reached right now. Updates continue once it can.",
    "zh-Hans": "现在打不开这个文件夹。等它能打开了，会接着更新。",
    "zh-Hant": "現在打不開這個資料夾。等它能打開了，會接著更新。",
    ja: "いまはこのフォルダを開けません。開けるようになると、更新が再開されます。",
    ru: "Сейчас папка недоступна. Обновления продолжатся, когда она снова откроется.",
    fr: "Le dossier est inaccessible pour le moment. Les mises à jour reprendront dès qu’il le sera de nouveau.",
    de: "Der Ordner ist gerade nicht erreichbar. Sobald er es wieder ist, geht es weiter.",
    es: "Ahora no se puede acceder a la carpeta. Las actualizaciones seguirán cuando vuelva a estar disponible.",
    ko: "지금은 이 폴더를 열 수 없어요. 다시 열 수 있게 되면 이어서 업데이트해요.",
    "pt-BR": "Não é possível acessar a pasta agora. As atualizações continuam quando ela voltar.",
    it: "Al momento la cartella non è raggiungibile. Gli aggiornamenti riprendono appena torna disponibile.",
    tr: "Klasöre şu anda ulaşılamıyor. Yeniden ulaşılabildiğinde güncellemeler sürer.",
  },
  editedTitle: {
    default: "Files you changed",
    "zh-Hans": "你改过的文件",
    "zh-Hant": "你改過的檔案",
    ja: "変更したファイル",
    ru: "Файлы, которые вы изменили",
    fr: "Fichiers que vous avez modifiés",
    de: "Von dir geänderte Dateien",
    es: "Archivos que has cambiado",
    ko: "직접 고친 파일",
    "pt-BR": "Arquivos que você alterou",
    it: "File che hai modificato",
    tr: "Değiştirdiğiniz dosyalar",
  },
  editedHint: {
    default:
      "You wrote inside ReadAware’s part of these files. So that nothing of yours is lost, newer notes wait outside.",
    "zh-Hans": "你改了这些文件里 ReadAware 的那部分。为了不盖掉你写的内容，新的笔记没有写进去。",
    "zh-Hant": "你改了這些檔案裡 ReadAware 的那部分。為了不蓋掉你寫的內容，新的筆記沒有寫進去。",
    ja: "これらのファイルでは ReadAware の部分が書き換えられています。書いた内容を消さないように、新しいメモはまだ書き込んでいません。",
    ru: "В этих файлах вы изменили часть ReadAware. Чтобы ваш текст не пропал, новые заметки туда не записаны.",
    fr: "Vous avez écrit dans la partie de ReadAware de ces fichiers. Pour ne rien perdre de votre texte, les nouvelles notes n’y ont pas été ajoutées.",
    de: "In diesen Dateien hast du den Teil von ReadAware geändert. Damit nichts von dir verloren geht, stehen neuere Notizen noch nicht darin.",
    es: "Has escrito dentro de la parte de ReadAware en estos archivos. Para no perder lo tuyo, las notas nuevas no se han añadido.",
    ko: "이 파일들은 ReadAware 부분이 고쳐져 있어요. 적어 둔 내용을 덮어쓰지 않도록 새 메모는 아직 넣지 않았어요.",
    "pt-BR":
      "Você escreveu dentro da parte do ReadAware nestes arquivos. Para não perder o que é seu, as notas novas não foram gravadas neles.",
    it: "In questi file hai scritto dentro la parte di ReadAware. Per non perdere ciò che è tuo, le note più recenti non sono state aggiunte.",
    tr: "Bu dosyalarda ReadAware bölümünün içine yazmışsınız. Yazdıklarınız kaybolmasın diye yeni notlar eklenmedi.",
  },
  writeAnew: {
    default: "Write the newest notes to new files",
    "zh-Hans": "把最新的笔记写进新文件",
    "zh-Hant": "把最新的筆記寫進新檔案",
    ja: "最新のメモを新しいファイルに書き出す",
    ru: "Записать новые заметки в новые файлы",
    fr: "Écrire les dernières notes dans de nouveaux fichiers",
    de: "Neueste Notizen in neue Dateien schreiben",
    es: "Escribir las notas más recientes en archivos nuevos",
    ko: "최신 메모를 새 파일에 쓰기",
    "pt-BR": "Gravar as notas mais recentes em novos arquivos",
    it: "Scrivi le note più recenti in nuovi file",
    tr: "En yeni notları yeni dosyalara yaz",
  },
  more: {
    default: "and {count} more",
    "zh-Hans": "还有 {count} 个",
    "zh-Hant": "還有 {count} 個",
    ja: "ほか {count} 件",
    ru: "и ещё {count}",
    fr: "et {count} autres",
    de: "und {count} weitere",
    es: "y {count} más",
    ko: "외 {count}개",
    "pt-BR": "e mais {count}",
    it: "e altri {count}",
    tr: "ve {count} tane daha",
  },
  hint: {
    default: "ReadAware updates everything between these two lines. Write your own text outside them.",
    "zh-Hans": "这两行之间的内容由 ReadAware 更新。你自己的内容请写在外面。",
    "zh-Hant": "這兩行之間的內容由 ReadAware 更新。你自己的內容請寫在外面。",
    ja: "この 2 行の間は ReadAware が更新します。自分の文章はこの外に書いてください。",
    ru: "Всё между этими двумя строками обновляет ReadAware. Свой текст пишите снаружи.",
    fr: "ReadAware met à jour tout ce qui se trouve entre ces deux lignes. Écrivez votre texte en dehors.",
    de: "ReadAware aktualisiert alles zwischen diesen beiden Zeilen. Eigenes bitte außerhalb schreiben.",
    es: "ReadAware actualiza todo lo que hay entre estas dos líneas. Escribe lo tuyo fuera de ellas.",
    ko: "이 두 줄 사이는 ReadAware가 업데이트해요. 직접 쓰는 글은 바깥에 적어 주세요.",
    "pt-BR": "O ReadAware atualiza tudo entre estas duas linhas. Escreva o seu texto fora delas.",
    it: "ReadAware aggiorna tutto ciò che sta fra queste due righe. Scrivi il tuo testo al di fuori.",
    tr: "Bu iki satırın arasını ReadAware günceller. Kendi yazınızı bunların dışına yazın.",
  },
  command: {
    default: "Notes in a Folder",
    "zh-Hans": "笔记存到文件夹",
    "zh-Hant": "筆記存到資料夾",
    ja: "メモをフォルダに保存",
    ru: "Заметки в папке",
    fr: "Notes dans un dossier",
    de: "Notizen im Ordner",
    es: "Notas en una carpeta",
    ko: "폴더에 메모 저장",
    "pt-BR": "Notas em uma pasta",
    it: "Note in una cartella",
    tr: "Klasörde Notlar",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

export function tr(locale: string, key: StringKey, params: Record<string, string | number> = {}): string {
  const bundle: Localized = STRINGS[key];
  const tag = locale.toLowerCase();
  const base = tag.split("-")[0]!;
  const match =
    Object.keys(bundle).find((candidate) => candidate.toLowerCase() === tag) ??
    Object.keys(bundle).find((candidate) => candidate !== "default" && candidate.toLowerCase() === base);
  let text = bundle[match ?? "default"] ?? bundle.default;
  for (const [name, value] of Object.entries(params)) text = text.split(`{${name}}`).join(String(value));
  return text;
}

/** The whole bundle, for contribution titles the host resolves against the live locale. */
export function localized(key: StringKey): PluginLocalizedText {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}
