/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`): exact
 * tag, then base language, then the English default.
 */

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  command: {
    default: "Import a Calibre library",
    "zh-Hans": "导入 Calibre 书库",
    "zh-Hant": "匯入 Calibre 書庫",
    ja: "Calibre ライブラリを取り込む",
    ru: "Импортировать библиотеку Calibre",
    fr: "Importer une bibliothèque Calibre",
    de: "Calibre-Bibliothek importieren",
    es: "Importar una biblioteca de Calibre",
    ko: "Calibre 라이브러리 가져오기",
    "pt-BR": "Importar uma biblioteca do Calibre",
    it: "Importa una biblioteca di Calibre",
  },
  intro: {
    default:
      "Choose your Calibre library folder — the one with metadata.db in it, shown in Calibre under “Library location”. Each book comes in once, in the format ReadAware reads best, with the title, authors, series, tags, rating, publisher, identifiers, description and cover you set in Calibre.",
    "zh-Hans":
      "选择你的 Calibre 书库文件夹，也就是里面有 metadata.db 的那个（Calibre 里「书库位置」显示的文件夹）。每本书导入一次，选 ReadAware 读得最好的格式，并带上你在 Calibre 里设置的书名、作者、丛书、标签、评分、出版社、标识符、简介和封面。",
    "zh-Hant":
      "選擇你的 Calibre 書庫資料夾，也就是裡面有 metadata.db 的那個（Calibre 中「書庫位置」顯示的資料夾）。每本書匯入一次，選 ReadAware 讀得最好的格式，並帶上你在 Calibre 中設定的書名、作者、叢書、標籤、評分、出版社、識別碼、簡介和封面。",
    ja: "Calibre のライブラリフォルダ（metadata.db が入っているフォルダ。Calibre の「ライブラリの場所」に表示されます）を選んでください。各本は ReadAware が最もよく読める形式で一度だけ取り込まれ、Calibre で設定した書名、著者、シリーズ、タグ、評価、出版社、識別子、紹介文、表紙も一緒に移ります。",
    ru: "Выберите папку библиотеки Calibre — ту, где лежит metadata.db (Calibre показывает её как «Расположение библиотеки»). Каждая книга импортируется один раз, в формате, который ReadAware читает лучше всего, вместе с названием, авторами, серией, метками, оценкой, издателем, идентификаторами, описанием и обложкой из Calibre.",
    fr: "Choisissez le dossier de votre bibliothèque Calibre — celui qui contient metadata.db, indiqué dans Calibre comme « Emplacement de la bibliothèque ». Chaque livre est importé une fois, dans le format que ReadAware lit le mieux, avec le titre, les auteurs, la série, les étiquettes, la note, l’éditeur, les identifiants, la description et la couverture définis dans Calibre.",
    de: "Wähle den Ordner deiner Calibre-Bibliothek – den mit metadata.db darin, den Calibre unter „Speicherort der Bibliothek“ anzeigt. Jedes Buch kommt einmal herein, im Format, das ReadAware am besten liest, mit Titel, Autoren, Reihe, Schlagwörtern, Bewertung, Verlag, Kennungen, Beschreibung und Umschlag aus Calibre.",
    es: "Elige la carpeta de tu biblioteca de Calibre: la que contiene metadata.db, que Calibre muestra como «Ubicación de la biblioteca». Cada libro se importa una vez, en el formato que ReadAware lee mejor, con el título, autores, serie, etiquetas, valoración, editorial, identificadores, descripción y portada que pusiste en Calibre.",
    ko: "Calibre 라이브러리 폴더를 선택해 주세요. metadata.db가 들어 있는 폴더로, Calibre의 “라이브러리 위치”에 표시돼요. 책마다 ReadAware가 가장 잘 읽는 형식으로 한 번씩 가져오고, Calibre에서 정한 제목, 저자, 시리즈, 태그, 평점, 출판사, 식별자, 책 소개, 표지도 함께 옮겨요.",
    "pt-BR":
      "Escolha a pasta da sua biblioteca do Calibre: é a que contém o arquivo metadata.db e aparece no Calibre em “Localização da biblioteca”. Cada livro é importado uma vez, no formato que o ReadAware lê melhor, com o título, os autores, a série, as etiquetas, a avaliação, a editora, os identificadores, a descrição e a capa que você definiu no Calibre.",
    it: "Scegli la cartella della tua biblioteca di Calibre: è quella che contiene metadata.db, indicata in Calibre come “Posizione della biblioteca”. Ogni libro viene importato una sola volta, nel formato che ReadAware legge meglio, con il titolo, gli autori, la serie, i tag, la valutazione, l’editore, gli identificatori, la descrizione e la copertina impostati in Calibre.",
  },
  promise: {
    default:
      "The folder is only read, never changed, and Calibre doesn’t need to be open. Run it again later to bring in books you’ve added since; ones already imported are skipped.",
    "zh-Hans":
      "这个文件夹只会被读取、不会被修改，也不需要打开 Calibre。以后再运行一次，就会导入新加的书，已导入的会跳过。",
    "zh-Hant":
      "這個資料夾只會被讀取、不會被修改，也不需要開啟 Calibre。之後再執行一次，就會匯入新加的書，已匯入的會略過。",
    ja: "フォルダは読み取るだけで変更せず、Calibre を開いておく必要もありません。あとで再実行すると、その後に追加した本だけを取り込み、取り込み済みの本は飛ばします。",
    ru: "Папка только читается и не изменяется, Calibre не нужно открывать. Запустите импорт позже, чтобы добавить новые книги; уже импортированные пропускаются.",
    fr: "Le dossier est seulement lu, jamais modifié, et Calibre n’a pas besoin d’être ouvert. Relancez plus tard pour ajouter les livres arrivés depuis ; ceux déjà importés sont ignorés.",
    de: "Der Ordner wird nur gelesen, nie verändert, und Calibre muss nicht geöffnet sein. Später erneut ausführen holt neu hinzugekommene Bücher; bereits importierte werden übersprungen.",
    es: "La carpeta solo se lee, nunca se modifica, y Calibre no necesita estar abierto. Vuelve a ejecutarlo más tarde para traer los libros añadidos desde entonces; los ya importados se omiten.",
    ko: "폴더는 읽기만 하고 바꾸지 않으며, Calibre를 열어 둘 필요도 없어요. 나중에 다시 실행하면 그 뒤에 추가한 책을 가져오고, 이미 가져온 책은 건너뛰어요.",
    "pt-BR":
      "A pasta só é lida, nunca alterada, e o Calibre não precisa estar aberto. Importe de novo mais tarde para trazer os livros adicionados desde então; os que já foram importados são ignorados.",
    it: "La cartella viene solo letta, mai modificata, e non serve che Calibre sia aperto. Ripeti l’importazione più avanti per aggiungere i libri nuovi; quelli già importati vengono saltati.",
  },
  desktopOnly: {
    default: "Calibre libraries live on a computer, so the import runs in the ReadAware desktop app.",
    "zh-Hans": "Calibre 书库在电脑上，导入需要在 ReadAware 桌面版里进行。",
    "zh-Hant": "Calibre 書庫在電腦上，匯入需要在 ReadAware 桌面版中進行。",
    ja: "Calibre ライブラリはパソコン上にあるため、取り込みは ReadAware のデスクトップアプリで行います。",
    ru: "Библиотека Calibre хранится на компьютере, поэтому импорт выполняется в настольном приложении ReadAware.",
    fr: "Une bibliothèque Calibre se trouve sur un ordinateur : l’import se fait dans l’application de bureau ReadAware.",
    de: "Eine Calibre-Bibliothek liegt auf einem Computer, daher läuft der Import in der Desktop-App von ReadAware.",
    es: "Una biblioteca de Calibre está en un ordenador, así que la importación se hace en la aplicación de escritorio de ReadAware.",
    ko: "Calibre 라이브러리는 컴퓨터에 있어서 ReadAware 데스크톱 앱에서만 가져올 수 있어요.",
    "pt-BR":
      "As bibliotecas do Calibre ficam em um computador, então a importação é feita no app ReadAware para computador.",
    it: "Le biblioteche di Calibre stanno su un computer, quindi l’importazione si fa nell’app desktop di ReadAware.",
  },
  choose: {
    default: "Choose Calibre library…",
    "zh-Hans": "选择 Calibre 书库…",
    "zh-Hant": "選擇 Calibre 書庫…",
    ja: "Calibre ライブラリを選ぶ…",
    ru: "Выбрать библиотеку Calibre…",
    fr: "Choisir la bibliothèque Calibre…",
    de: "Calibre-Bibliothek wählen…",
    es: "Elegir biblioteca de Calibre…",
    ko: "Calibre 라이브러리 선택…",
    "pt-BR": "Escolher biblioteca do Calibre…",
    it: "Scegli la biblioteca di Calibre…",
  },
  reading: {
    default: "Reading the Calibre library…",
    "zh-Hans": "正在读取 Calibre 书库…",
    "zh-Hant": "正在讀取 Calibre 書庫…",
    ja: "Calibre ライブラリを読み込んでいます…",
    ru: "Чтение библиотеки Calibre…",
    fr: "Lecture de la bibliothèque Calibre…",
    de: "Calibre-Bibliothek wird gelesen…",
    es: "Leyendo la biblioteca de Calibre…",
    ko: "Calibre 라이브러리 읽는 중…",
    "pt-BR": "Lendo a biblioteca do Calibre…",
    it: "Lettura della biblioteca di Calibre…",
  },
  progress: {
    default: "{handled} of {total} books",
    "zh-Hans": "{handled} / {total} 本",
    "zh-Hant": "{handled} / {total} 本",
    ja: "{total} 冊中 {handled} 冊",
    // Count-neutral, so no noun has to agree with {total}.
    ru: "Книги: {handled} из {total}",
    fr: "Livres : {handled} sur {total}",
    de: "Bücher: {handled} von {total}",
    es: "Libros: {handled} de {total}",
    ko: "{total}권 중 {handled}권",
    "pt-BR": "{handled} de {total} livros",
    it: "{handled} di {total} libri",
  },
  current: {
    default: "Importing “{title}”",
    "zh-Hans": "正在导入《{title}》",
    "zh-Hant": "正在匯入《{title}》",
    ja: "「{title}」を取り込み中",
    ru: "Импорт «{title}»",
    fr: "Import de « {title} »",
    de: "„{title}“ wird importiert",
    es: "Importando «{title}»",
    ko: "“{title}” 가져오는 중",
    "pt-BR": "Importando “{title}”",
    it: "Importazione di “{title}”",
  },
  stop: {
    default: "Stop",
    "zh-Hans": "停止",
    "zh-Hant": "停止",
    ja: "中止",
    ru: "Остановить",
    fr: "Arrêter",
    de: "Stoppen",
    es: "Detener",
    ko: "중지",
    "pt-BR": "Parar",
    it: "Interrompi",
  },
  imported: {
    default: "Imported",
    "zh-Hans": "已导入",
    "zh-Hant": "已匯入",
    ja: "取り込み済み",
    ru: "Импортировано",
    fr: "Importés",
    de: "Importiert",
    es: "Importados",
    ko: "가져온 책",
    "pt-BR": "Importados",
    it: "Importati",
  },
  existing: {
    default: "Already on your shelf",
    "zh-Hans": "书架上已有",
    "zh-Hant": "書架上已有",
    ja: "本棚にあった本",
    ru: "Уже на полке",
    fr: "Déjà dans la bibliothèque",
    de: "Schon im Regal",
    es: "Ya en tu estantería",
    ko: "이미 책장에 있던 책",
    "pt-BR": "Já na sua estante",
    it: "Già sul tuo scaffale",
  },
  existingHint: {
    default: "Missing details were filled in from Calibre; what you set in ReadAware was kept.",
    "zh-Hans": "从 Calibre 补上了缺少的信息，你在 ReadAware 里设置的都保留了。",
    "zh-Hant": "從 Calibre 補上了缺少的資訊，你在 ReadAware 中設定的都保留了。",
    ja: "足りない情報を Calibre から補い、ReadAware で設定した内容はそのまま残しました。",
    ru: "Недостающие сведения взяты из Calibre; то, что вы задали в ReadAware, сохранено.",
    fr: "Les informations manquantes viennent de Calibre ; ce que vous aviez défini dans ReadAware est conservé.",
    de: "Fehlende Angaben kamen aus Calibre; was du in ReadAware festgelegt hast, blieb erhalten.",
    es: "Se completaron los datos que faltaban desde Calibre; lo que pusiste en ReadAware se mantuvo.",
    ko: "빠진 정보는 Calibre에서 채우고, ReadAware에서 정한 내용은 그대로 두었어요.",
    "pt-BR":
      "Os detalhes que faltavam foram preenchidos com os do Calibre; o que você definiu no ReadAware foi mantido.",
    it: "I dettagli mancanti sono stati completati da Calibre; ciò che avevi impostato in ReadAware è rimasto.",
  },
  previously: {
    default: "Imported earlier",
    "zh-Hans": "此前已导入",
    "zh-Hant": "先前已匯入",
    ja: "以前に取り込み済み",
    ru: "Импортированы ранее",
    fr: "Importés précédemment",
    de: "Früher importiert",
    es: "Importados antes",
    ko: "전에 가져온 책",
    "pt-BR": "Importados antes",
    it: "Importati in precedenza",
  },
  done: {
    default: "Import finished",
    "zh-Hans": "导入完成",
    "zh-Hant": "匯入完成",
    ja: "取り込みが完了しました",
    ru: "Импорт завершён",
    fr: "Import terminé",
    de: "Import abgeschlossen",
    es: "Importación terminada",
    ko: "가져오기 완료",
    "pt-BR": "Importação concluída",
    it: "Importazione completata",
  },
  cancelled: {
    default: "Import stopped. Run it again to continue; books already imported are skipped.",
    "zh-Hans": "导入已停止。再运行一次即可继续，已导入的书会跳过。",
    "zh-Hant": "匯入已停止。再執行一次即可繼續，已匯入的書會略過。",
    ja: "取り込みを中止しました。再実行すると続きから取り込み、取り込み済みの本は飛ばします。",
    ru: "Импорт остановлен. Запустите снова, чтобы продолжить; уже импортированные книги пропускаются.",
    fr: "Import arrêté. Relancez-le pour continuer ; les livres déjà importés sont ignorés.",
    de: "Import gestoppt. Erneut ausführen, um fortzufahren; bereits importierte Bücher werden übersprungen.",
    es: "Importación detenida. Vuelve a ejecutarla para continuar; los libros ya importados se omiten.",
    ko: "가져오기를 멈췄어요. 다시 실행하면 이어서 가져오고, 이미 가져온 책은 건너뛰어요.",
    "pt-BR": "Importação interrompida. Importe de novo para continuar; os livros já importados são ignorados.",
    it: "Importazione interrotta. Avviala di nuovo per continuare; i libri già importati vengono saltati.",
  },
  expired: {
    default:
      "Access to the folder lasts an hour and has run out. Choose the folder again to continue; books already imported are skipped.",
    "zh-Hans": "对文件夹的访问授权一小时后失效，现在已到期。重新选择文件夹即可继续，已导入的书会跳过。",
    "zh-Hant": "對資料夾的存取授權一小時後失效，現在已到期。重新選擇資料夾即可繼續，已匯入的書會略過。",
    ja: "フォルダへのアクセスは 1 時間で期限切れになりました。フォルダを選び直すと続きから取り込み、取り込み済みの本は飛ばします。",
    ru: "Доступ к папке действует час и истёк. Выберите папку снова, чтобы продолжить; уже импортированные книги пропускаются.",
    fr: "L’accès au dossier dure une heure et a expiré. Choisissez à nouveau le dossier pour continuer ; les livres déjà importés sont ignorés.",
    de: "Der Zugriff auf den Ordner gilt eine Stunde und ist abgelaufen. Wähle den Ordner erneut, um fortzufahren; bereits importierte Bücher werden übersprungen.",
    es: "El acceso a la carpeta dura una hora y ha caducado. Elige la carpeta de nuevo para continuar; los libros ya importados se omiten.",
    ko: "폴더 접근 권한은 1시간 동안만 유지되는데, 그 시간이 지났어요. 폴더를 다시 선택하면 이어서 가져오고, 이미 가져온 책은 건너뛰어요.",
    "pt-BR":
      "O acesso à pasta dura uma hora e expirou. Escolha a pasta de novo para continuar; os livros já importados são ignorados.",
    it: "L’accesso alla cartella dura un’ora ed è scaduto. Scegli di nuovo la cartella per continuare; i libri già importati vengono saltati.",
  },
  importAgain: {
    default: "Import again…",
    "zh-Hans": "再次导入…",
    "zh-Hant": "再次匯入…",
    ja: "もう一度取り込む…",
    ru: "Импортировать снова…",
    fr: "Importer à nouveau…",
    de: "Erneut importieren…",
    es: "Importar de nuevo…",
    ko: "다시 가져오기…",
    "pt-BR": "Importar de novo…",
    it: "Importa di nuovo…",
  },
  notLibrary: {
    default:
      "This folder isn’t a Calibre library: there is no metadata.db in it. Choose the folder Calibre shows under “Library location”.",
    "zh-Hans": "这个文件夹不是 Calibre 书库：里面没有 metadata.db。请选择 Calibre 里「书库位置」显示的文件夹。",
    "zh-Hant": "這個資料夾不是 Calibre 書庫：裡面沒有 metadata.db。請選擇 Calibre 中「書庫位置」顯示的資料夾。",
    ja: "このフォルダは Calibre ライブラリではありません（metadata.db がありません）。Calibre の「ライブラリの場所」に表示されるフォルダを選んでください。",
    ru: "Эта папка не библиотека Calibre: в ней нет metadata.db. Выберите папку, которую Calibre показывает как «Расположение библиотеки».",
    fr: "Ce dossier n’est pas une bibliothèque Calibre : il ne contient pas metadata.db. Choisissez le dossier indiqué dans Calibre comme « Emplacement de la bibliothèque ».",
    de: "Dieser Ordner ist keine Calibre-Bibliothek: Er enthält keine metadata.db. Wähle den Ordner, den Calibre unter „Speicherort der Bibliothek“ anzeigt.",
    es: "Esta carpeta no es una biblioteca de Calibre: no contiene metadata.db. Elige la carpeta que Calibre muestra como «Ubicación de la biblioteca».",
    ko: "metadata.db가 없는 것을 보니 Calibre 라이브러리 폴더가 아니에요. Calibre의 “라이브러리 위치”에 표시된 폴더를 선택해 주세요.",
    "pt-BR":
      "Esta pasta não é uma biblioteca do Calibre: não há um metadata.db nela. Escolha a pasta que o Calibre mostra em “Localização da biblioteca”.",
    it: "Questa cartella non è una biblioteca di Calibre: non contiene metadata.db. Scegli la cartella che Calibre indica come “Posizione della biblioteca”.",
  },
  busy: {
    default: "Calibre is saving changes to this library right now. Wait a moment or close Calibre, then try again.",
    "zh-Hans": "Calibre 正在保存对这个书库的修改。请稍等或关闭 Calibre 后重试。",
    "zh-Hant": "Calibre 正在儲存對這個書庫的修改。請稍候或關閉 Calibre 後重試。",
    ja: "Calibre がこのライブラリへの変更を保存中です。少し待つか Calibre を閉じてから、もう一度お試しください。",
    ru: "Calibre сейчас сохраняет изменения в этой библиотеке. Подождите или закройте Calibre и попробуйте снова.",
    fr: "Calibre enregistre en ce moment des modifications dans cette bibliothèque. Patientez ou fermez Calibre, puis réessayez.",
    de: "Calibre speichert gerade Änderungen an dieser Bibliothek. Warte kurz oder schließe Calibre und versuche es erneut.",
    es: "Calibre está guardando cambios en esta biblioteca ahora mismo. Espera un momento o cierra Calibre y vuelve a intentarlo.",
    ko: "지금 Calibre가 이 라이브러리의 변경 사항을 저장하고 있어요. 잠시 기다리거나 Calibre를 닫은 뒤 다시 시도해 주세요.",
    "pt-BR":
      "O Calibre está salvando alterações nesta biblioteca agora. Espere um pouco ou feche o Calibre e tente de novo.",
    it: "Calibre sta salvando delle modifiche a questa biblioteca. Attendi un momento o chiudi Calibre, poi riprova.",
  },
  unreadableDatabase: {
    default:
      "The library’s database (metadata.db) couldn’t be read. Open the library in Calibre once, close Calibre, and try again.",
    "zh-Hans": "无法读取书库的数据库（metadata.db）。请在 Calibre 中打开一次这个书库，关闭 Calibre 后重试。",
    "zh-Hant": "無法讀取書庫的資料庫（metadata.db）。請在 Calibre 中開啟一次這個書庫，關閉 Calibre 後重試。",
    ja: "ライブラリのデータベース（metadata.db）を読み込めませんでした。Calibre でライブラリを一度開いて閉じてから、もう一度お試しください。",
    ru: "Не удалось прочитать базу данных библиотеки (metadata.db). Откройте библиотеку в Calibre, закройте Calibre и попробуйте снова.",
    fr: "Impossible de lire la base de la bibliothèque (metadata.db). Ouvrez la bibliothèque une fois dans Calibre, fermez Calibre et réessayez.",
    de: "Die Datenbank der Bibliothek (metadata.db) konnte nicht gelesen werden. Öffne die Bibliothek einmal in Calibre, schließe Calibre und versuche es erneut.",
    es: "No se pudo leer la base de datos de la biblioteca (metadata.db). Abre la biblioteca una vez en Calibre, ciérralo y vuelve a intentarlo.",
    ko: "라이브러리의 데이터베이스(metadata.db)를 읽지 못했어요. Calibre에서 라이브러리를 한 번 열었다가 Calibre를 닫고 다시 시도해 주세요.",
    "pt-BR":
      "Não foi possível ler o banco de dados da biblioteca (metadata.db). Abra a biblioteca uma vez no Calibre, feche o Calibre e tente de novo.",
    it: "Impossibile leggere il database della biblioteca (metadata.db). Apri una volta la biblioteca in Calibre, chiudi Calibre e riprova.",
  },
  failedHeading: {
    default: "Not imported",
    "zh-Hans": "未能导入",
    "zh-Hant": "未能匯入",
    ja: "取り込めなかった本",
    ru: "Не импортированы",
    fr: "Non importés",
    de: "Nicht importiert",
    es: "No importados",
    ko: "가져오지 못한 책",
    "pt-BR": "Não importados",
    it: "Non importati",
  },
  incompleteHeading: {
    default: "Imported, but not everything came over",
    "zh-Hans": "已导入，但有内容没带过来",
    "zh-Hant": "已匯入，但有內容沒帶過來",
    ja: "取り込んだが、一部が移らなかった本",
    ru: "Импортированы не полностью",
    fr: "Importés, mais tout n’a pas suivi",
    de: "Importiert, aber nicht alles kam mit",
    es: "Importados, pero no todo se trasladó",
    ko: "가져왔지만 일부 정보가 빠진 책",
    "pt-BR": "Importados, mas nem tudo veio junto",
    it: "Importati, ma non per intero",
  },
  unreadableHeading: {
    default: "No format ReadAware reads",
    "zh-Hans": "没有 ReadAware 能读的格式",
    "zh-Hant": "沒有 ReadAware 能讀的格式",
    ja: "ReadAware が読める形式がない本",
    ru: "Нет формата, который читает ReadAware",
    fr: "Aucun format lisible par ReadAware",
    de: "Kein Format, das ReadAware liest",
    es: "Ningún formato que ReadAware lea",
    ko: "ReadAware가 읽을 수 있는 형식이 없는 책",
    "pt-BR": "Sem formato que o ReadAware leia",
    it: "Nessun formato leggibile da ReadAware",
  },
  otherFormatsHeading: {
    default: "Other formats left in Calibre",
    "zh-Hans": "留在 Calibre 里的其他格式",
    "zh-Hant": "留在 Calibre 裡的其他格式",
    ja: "Calibre に残したほかの形式",
    ru: "Другие форматы остались в Calibre",
    fr: "Autres formats laissés dans Calibre",
    de: "In Calibre gelassene weitere Formate",
    es: "Otros formatos que quedaron en Calibre",
    ko: "Calibre에 남겨 둔 다른 형식",
    "pt-BR": "Outros formatos que ficaram no Calibre",
    it: "Altri formati rimasti in Calibre",
  },
  otherFormatsHint: {
    default: "ReadAware keeps one file per book and imported the format it reads best.",
    "zh-Hans": "ReadAware 每本书只保留一个文件，导入的是它读得最好的格式。",
    "zh-Hant": "ReadAware 每本書只保留一個檔案，匯入的是它讀得最好的格式。",
    ja: "ReadAware は 1 冊につき 1 ファイルを持ち、最もよく読める形式を取り込みました。",
    ru: "ReadAware хранит один файл на книгу и импортировал формат, который читает лучше всего.",
    fr: "ReadAware garde un fichier par livre et a importé le format qu’il lit le mieux.",
    de: "ReadAware behält eine Datei pro Buch und hat das Format importiert, das es am besten liest.",
    es: "ReadAware guarda un archivo por libro e importó el formato que mejor lee.",
    ko: "ReadAware는 책 한 권에 파일 하나만 보관해서, 가장 잘 읽는 형식으로 가져왔어요.",
    "pt-BR": "O ReadAware guarda um arquivo por livro e importou o formato que lê melhor.",
    it: "ReadAware conserva un solo file per libro e ha importato il formato che legge meglio.",
  },
  customColumns: {
    default: "Calibre’s custom columns aren’t imported: {names}.",
    "zh-Hans": "Calibre 的自定义列不会导入：{names}。",
    "zh-Hant": "Calibre 的自訂欄不會匯入：{names}。",
    ja: "Calibre のカスタム列は取り込まれません：{names}。",
    ru: "Пользовательские столбцы Calibre не импортируются: {names}.",
    fr: "Les colonnes personnalisées de Calibre ne sont pas importées : {names}.",
    de: "Benutzerdefinierte Spalten aus Calibre werden nicht importiert: {names}.",
    es: "Las columnas personalizadas de Calibre no se importan: {names}.",
    ko: "Calibre의 사용자 지정 열은 가져오지 않아요: {names}.",
    "pt-BR": "As colunas personalizadas do Calibre não são importadas: {names}.",
    it: "Le colonne personalizzate di Calibre non vengono importate: {names}.",
  },
  more: {
    default: "…and {count} more",
    "zh-Hans": "……另有 {count} 本",
    "zh-Hant": "……另有 {count} 本",
    ja: "…ほか {count} 冊",
    ru: "…и ещё {count}",
    fr: "…et {count} de plus",
    de: "…und {count} weitere",
    es: "…y {count} más",
    ko: "…외 {count}권",
    "pt-BR": "…e mais {count}",
    it: "…e altri {count}",
  },
  reasonCover: {
    default: "the cover isn’t a usable image",
    "zh-Hans": "封面不是可用的图片",
    "zh-Hant": "封面不是可用的圖片",
    ja: "表紙が使える画像ではありません",
    ru: "обложка не является пригодным изображением",
    fr: "la couverture n’est pas une image utilisable",
    de: "der Umschlag ist kein brauchbares Bild",
    es: "la portada no es una imagen utilizable",
    ko: "표지가 쓸 수 있는 이미지가 아니에요",
    "pt-BR": "a capa não é uma imagem que possa ser usada",
    it: "la copertina non è un’immagine utilizzabile",
  },
  reasonTags: {
    default: "tags over 64 characters, or past 64 per book, were left out",
    "zh-Hans": "超过 64 个字符或每本超过 64 个的标签没有导入",
    "zh-Hant": "超過 64 個字元或每本超過 64 個的標籤沒有匯入",
    ja: "64 文字を超えるタグ、または 1 冊 64 個を超えたタグは取り込みませんでした",
    ru: "метки длиннее 64 символов или сверх 64 на книгу пропущены",
    fr: "les étiquettes de plus de 64 caractères, ou au-delà de 64 par livre, ont été omises",
    de: "Schlagwörter über 64 Zeichen oder über 64 pro Buch wurden ausgelassen",
    es: "se omitieron las etiquetas de más de 64 caracteres o por encima de 64 por libro",
    ko: "64자가 넘는 태그나 한 권당 64개를 넘는 태그는 뺐어요",
    "pt-BR": "etiquetas com mais de 64 caracteres, ou além de 64 por livro, ficaram de fora",
    it: "i tag oltre i 64 caratteri, o oltre i 64 per libro, sono stati esclusi",
  },
  reasonMetadata: {
    default: "some details were refused",
    "zh-Hans": "部分信息被拒绝",
    "zh-Hant": "部分資訊被拒絕",
    ja: "一部の情報が受け付けられませんでした",
    ru: "часть сведений не принята",
    fr: "certaines informations ont été refusées",
    de: "einige Angaben wurden abgelehnt",
    es: "se rechazaron algunos datos",
    ko: "일부 정보는 저장할 수 없었어요",
    "pt-BR": "alguns detalhes foram recusados",
    it: "alcuni dettagli sono stati rifiutati",
  },
  reasonMissing: {
    default: "the file is missing from the library folder",
    "zh-Hans": "书库文件夹里找不到这个文件",
    "zh-Hant": "書庫資料夾裡找不到這個檔案",
    ja: "ライブラリフォルダにファイルがありません",
    ru: "файла нет в папке библиотеки",
    fr: "le fichier est absent du dossier de la bibliothèque",
    de: "die Datei fehlt im Bibliotheksordner",
    es: "falta el archivo en la carpeta de la biblioteca",
    ko: "라이브러리 폴더에 파일이 없어요",
    "pt-BR": "o arquivo não está na pasta da biblioteca",
    it: "il file non è nella cartella della biblioteca",
  },
  reasonDrm: {
    default: "the file is DRM-protected",
    "zh-Hans": "文件受 DRM 保护",
    "zh-Hant": "檔案受 DRM 保護",
    ja: "ファイルが DRM で保護されています",
    ru: "файл защищён DRM",
    fr: "le fichier est protégé par DRM",
    de: "die Datei ist DRM-geschützt",
    es: "el archivo tiene DRM",
    ko: "DRM으로 보호된 파일이에요",
    "pt-BR": "o arquivo é protegido por DRM",
    it: "il file è protetto da DRM",
  },
  reasonOther: {
    default: "it couldn’t be read",
    "zh-Hans": "无法读取",
    "zh-Hant": "無法讀取",
    ja: "読み込めませんでした",
    ru: "не удалось прочитать",
    fr: "il n’a pas pu être lu",
    de: "es konnte nicht gelesen werden",
    es: "no se pudo leer",
    ko: "읽지 못했어요",
    "pt-BR": "não foi possível ler",
    it: "non è stato possibile leggerlo",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

export function tr(locale: string, key: StringKey, params?: Record<string, string | number>): string {
  const bundle: Localized = STRINGS[key];
  const requested = locale.toLowerCase();
  const base = requested.split("-")[0];
  const exact = Object.keys(bundle).find(
    (candidate) => candidate !== "default" && candidate.toLowerCase() === requested,
  );
  // Chinese locales without a script subtag: zh-CN/zh-SG read Simplified, zh-TW/zh-HK/zh-MO Traditional.
  const chinese = base === "zh" ? (/-(tw|hk|mo|hant)\b/.test(requested) ? "zh-Hant" : "zh-Hans") : undefined;
  const match =
    exact ??
    chinese ??
    Object.keys(bundle).find((candidate) => candidate !== "default" && candidate.toLowerCase() === base);
  let text = bundle[match ?? "default"] ?? bundle.default;
  for (const [name, value] of Object.entries(params ?? {})) text = text.split(`{${name}}`).join(String(value));
  return text;
}

/** The whole bundle, for contribution titles the host resolves against the live locale. */
export function localized(key: StringKey): { default: string; translations: Record<string, string> } {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

/** A user-facing reason for a failure code; raw codes are never shown. */
export function reason(locale: string, code: string): string {
  switch (code) {
    case "library/invalid-cover":
      return tr(locale, "reasonCover");
    case "library/invalid-tag":
    case "library/too-many-tags":
      return tr(locale, "reasonTags");
    case "library/invalid-metadata":
      return tr(locale, "reasonMetadata");
    case "fs/not-found":
      return tr(locale, "reasonMissing");
    case "book/unsupported-encryption":
      return tr(locale, "reasonDrm");
    default:
      return tr(locale, "reasonOther");
  }
}
