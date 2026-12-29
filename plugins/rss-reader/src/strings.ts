/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`): exact
 * tag, then base language, then the English default.
 */

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  importRange: {
    default: "{from}–{to} of {total}",
    "zh-Hans": "第 {from}–{to} 个，共 {total} 个",
    "zh-Hant": "第 {from}–{to} 個，共 {total} 個",
    ja: "{total} 件中 {from}–{to} 件目",
    ru: "{from}–{to} из {total}",
    fr: "{from}–{to} sur {total}",
    de: "{from}–{to} von {total}",
    es: "{from}–{to} de {total}",
    ko: "{total}개 중 {from}–{to}번째",
    "pt-BR": "{from}–{to} de {total}",
    it: "{from}–{to} di {total}",
  },
  opmlText: {
    default: "Contents of the OPML file",
    "zh-Hans": "OPML 文件的内容",
    "zh-Hant": "OPML 檔案的內容",
    ja: "OPML ファイルの内容",
    ru: "Содержимое файла OPML",
    fr: "Contenu du fichier OPML",
    de: "Inhalt der OPML-Datei",
    es: "Contenido del archivo OPML",
    ko: "OPML 파일 내용",
    "pt-BR": "Conteúdo do arquivo OPML",
    it: "Contenuto del file OPML",
  },
  pendingRemoval: {
    default: "Unsubscribing didn’t finish. Until it does, this feed can’t be opened or refreshed.",
    "zh-Hans": "退订还没有完成。完成之前，这个订阅不能打开，也不能刷新。",
    "zh-Hant": "退訂還沒有完成。完成之前，這個訂閱無法開啟，也無法重新整理。",
    ja: "購読の解除がまだ終わっていません。終わるまで、このフィードは開くことも更新することもできません。",
    ru: "Отмена подписки не завершилась. До этого ленту нельзя открыть или обновить.",
    fr: "Le désabonnement n’est pas terminé. D’ici là, ce flux ne peut être ni ouvert ni actualisé.",
    de: "Das Abbestellen wurde nicht abgeschlossen. Bis dahin lässt sich dieser Feed weder öffnen noch aktualisieren.",
    es: "La baja no se completó. Hasta entonces, esta fuente no se puede abrir ni actualizar.",
    ko: "구독 취소가 아직 끝나지 않았어요. 끝날 때까지 이 피드를 열거나 새로 고칠 수 없어요.",
    "pt-BR": "O cancelamento não terminou. Até lá, não é possível abrir nem atualizar este feed.",
    it: "L’annullamento non è terminato. Fino ad allora il feed non si può aprire né aggiornare.",
  },
  finishRemoval: {
    default: "Finish unsubscribe",
    "zh-Hans": "完成退订",
    "zh-Hant": "完成退訂",
    ja: "購読解除を完了",
    ru: "Завершить отмену",
    fr: "Terminer le désabonnement",
    de: "Abbestellung abschließen",
    es: "Completar baja",
    ko: "구독 취소 마치기",
    "pt-BR": "Concluir cancelamento",
    it: "Completa l’annullamento",
  },
  chooseOpmlFile: {
    default: "Choose file…",
    "zh-Hans": "选择文件…",
    "zh-Hant": "選擇檔案…",
    ja: "ファイルを選択…",
    ru: "Выбрать файл…",
    fr: "Choisir un fichier…",
    de: "Datei auswählen …",
    es: "Elegir archivo…",
    ko: "파일 선택…",
    "pt-BR": "Escolher arquivo…",
    it: "Scegli file…",
  },
  importNext: {
    default: "Import the rest",
    "zh-Hans": "继续导入",
    "zh-Hant": "繼續匯入",
    ja: "続きをインポート",
    ru: "Импортировать дальше",
    fr: "Continuer l’importation",
    de: "Weiter importieren",
    es: "Seguir importando",
    ko: "이어서 가져오기",
    "pt-BR": "Continuar importando",
    it: "Continua a importare",
  },
  subscriptions: {
    default: "Subscriptions",
    "zh-Hans": "订阅列表",
    "zh-Hant": "訂閱清單",
    ja: "購読一覧",
    ru: "Подписки",
    fr: "Abonnements",
    de: "Abonnements",
    es: "Suscripciones",
    ko: "구독",
    "pt-BR": "Assinaturas",
    it: "Iscrizioni",
  },
  importAdded: {
    default: "Added",
    "zh-Hans": "已添加",
    "zh-Hant": "已新增",
    ja: "追加済み",
    ru: "Добавлено",
    fr: "Ajouté",
    de: "Hinzugefügt",
    es: "Añadido",
    ko: "추가됨",
    "pt-BR": "Adicionado",
    it: "Aggiunto",
  },
  importFailed: {
    default: "Failed",
    "zh-Hans": "失败",
    "zh-Hant": "失敗",
    ja: "失敗",
    ru: "Ошибка",
    fr: "Échec",
    de: "Fehlgeschlagen",
    es: "Error",
    ko: "실패",
    "pt-BR": "Falhou",
    it: "Non riuscito",
  },
  pendingPublication: {
    default: "The newest articles are not in the book yet. Refresh this feed to try again.",
    "zh-Hans": "最新的文章还没有放进书里。刷新这个订阅可以再试一次。",
    "zh-Hant": "最新的文章還沒有放進書裡。重新整理這個訂閱可以再試一次。",
    ja: "最新の記事がまだ本に入っていません。このフィードを更新すると、もう一度試します。",
    ru: "Новые статьи ещё не попали в книгу. Обновите ленту, чтобы повторить.",
    fr: "Les derniers articles ne sont pas encore dans le livre. Actualisez ce flux pour réessayer.",
    de: "Die neuesten Artikel sind noch nicht im Buch. Aktualisiere den Feed, um es erneut zu versuchen.",
    es: "Los artículos más recientes aún no están en el libro. Actualiza esta fuente para volver a intentarlo.",
    ko: "최신 글이 아직 책에 들어가지 않았어요. 이 피드를 새로 고치면 다시 시도해요.",
    "pt-BR": "Os artigos mais recentes ainda não estão no livro. Atualize este feed para tentar de novo.",
    it: "Gli articoli più recenti non sono ancora nel libro. Aggiorna il feed per riprovare.",
  },
  importSummary: {
    default: "Added {added}, already subscribed {existing}, failed {failed}",
    "zh-Hans": "新增 {added} 个，已订阅过 {existing} 个，失败 {failed} 个",
    "zh-Hant": "新增 {added} 個，已訂閱過 {existing} 個，失敗 {failed} 個",
    ja: "追加 {added}、購読済み {existing}、失敗 {failed}",
    ru: "Добавлено: {added}, уже в подписках: {existing}, ошибок: {failed}",
    fr: "Ajoutés : {added}, déjà suivis : {existing}, échecs : {failed}",
    de: "Hinzugefügt: {added}, bereits abonniert: {existing}, fehlgeschlagen: {failed}",
    es: "Añadidas: {added}, ya suscritas: {existing}, con error: {failed}",
    ko: "추가 {added}개, 이미 구독 중 {existing}개, 실패 {failed}개",
    "pt-BR": "Adicionadas: {added}, já assinadas: {existing}, com falha: {failed}",
    it: "Aggiunte: {added}, già presenti: {existing}, non riuscite: {failed}",
  },
  addFeed: {
    default: "Add feed",
    "zh-Hans": "添加订阅",
    "zh-Hant": "新增訂閱",
    ja: "フィードを追加",
    ru: "Добавить ленту",
    fr: "Ajouter un flux",
    de: "Feed hinzufügen",
    es: "Añadir fuente",
    ko: "피드 추가",
    "pt-BR": "Adicionar feed",
    it: "Aggiungi feed",
  },
  importOpml: {
    default: "Import subscriptions",
    "zh-Hans": "导入订阅",
    "zh-Hant": "匯入訂閱",
    ja: "購読をインポート",
    ru: "Импорт подписок",
    fr: "Importer des abonnements",
    de: "Abonnements importieren",
    es: "Importar suscripciones",
    ko: "구독 가져오기",
    "pt-BR": "Importar assinaturas",
    it: "Importa iscrizioni",
  },
  refreshAll: {
    default: "Refresh all",
    "zh-Hans": "全部刷新",
    "zh-Hant": "全部重新整理",
    ja: "すべて更新",
    ru: "Обновить все",
    fr: "Tout actualiser",
    de: "Alle aktualisieren",
    es: "Actualizar todo",
    ko: "모두 새로 고침",
    "pt-BR": "Atualizar tudo",
    it: "Aggiorna tutto",
  },
  feedUrlLabel: {
    default: "Feed URL",
    "zh-Hans": "订阅源地址",
    "zh-Hant": "訂閱來源網址",
    ja: "フィードURL",
    ru: "Адрес ленты",
    fr: "URL du flux",
    de: "Feed-URL",
    es: "URL de la fuente",
    ko: "피드 URL",
    "pt-BR": "URL do feed",
    it: "URL del feed",
  },
  addFeedHelper: {
    default: "The feed becomes a book on your shelf, and each article a chapter.",
    "zh-Hans": "这个订阅会成为书架上的一本书，每篇文章是一章。",
    "zh-Hant": "這個訂閱會成為書架上的一本書，每篇文章是一章。",
    ja: "フィードは本棚の本になり、記事はそれぞれ 1 つの章になります。",
    ru: "Лента станет книгой на полке, а каждая статья — главой.",
    fr: "Le flux devient un livre de votre étagère, et chaque article un chapitre.",
    de: "Der Feed wird zu einem Buch in deinem Regal, jeder Artikel zu einem Kapitel.",
    es: "La fuente se convierte en un libro de tu estantería y cada artículo, en un capítulo.",
    ko: "피드는 책장의 책 한 권이 되고, 글 하나하나가 장이 돼요.",
    "pt-BR": "O feed vira um livro na sua estante, e cada artigo, um capítulo.",
    it: "Il feed diventa un libro del tuo scaffale e ogni articolo un capitolo.",
  },
  subscribe: {
    default: "Subscribe",
    "zh-Hans": "订阅",
    "zh-Hant": "訂閱",
    ja: "購読する",
    ru: "Подписаться",
    fr: "S’abonner",
    de: "Abonnieren",
    es: "Suscribirse",
    ko: "구독",
    "pt-BR": "Assinar",
    it: "Iscriviti",
  },
  opmlHelper: {
    default: "Other RSS readers can export your subscriptions as an OPML file. Choose it here, or paste what is in it.",
    "zh-Hans": "别的 RSS 阅读器可以把订阅导出成一个 OPML 文件。在这里选择它，或粘贴里面的内容。",
    "zh-Hant": "別的 RSS 閱讀器可以把訂閱匯出成一個 OPML 檔案。在這裡選擇它，或貼上裡面的內容。",
    ja: "ほかの RSS リーダーは、購読を OPML ファイルとして書き出せます。ここで選ぶか、中身を貼り付けてください。",
    ru: "Другие RSS-ридеры умеют сохранять подписки в файл OPML. Выберите его здесь или вставьте его содержимое.",
    fr: "Les autres lecteurs RSS peuvent exporter vos abonnements dans un fichier OPML. Choisissez-le ici ou collez son contenu.",
    de: "Andere RSS-Reader können deine Abonnements als OPML-Datei exportieren. Wähle sie hier aus oder füge ihren Inhalt ein.",
    es: "Otros lectores RSS pueden exportar tus suscripciones en un archivo OPML. Elígelo aquí o pega su contenido.",
    ko: "다른 RSS 리더에서 구독 목록을 OPML 파일로 내보낼 수 있어요. 여기서 파일을 고르거나 내용을 붙여 넣으세요.",
    "pt-BR":
      "Outros leitores de RSS exportam suas assinaturas em um arquivo OPML. Escolha-o aqui ou cole o conteúdo dele.",
    it: "Gli altri lettori RSS possono esportare le tue iscrizioni in un file OPML. Sceglilo qui o incolla il suo contenuto.",
  },
  importAction: {
    default: "Import",
    "zh-Hans": "导入",
    "zh-Hant": "匯入",
    ja: "インポート",
    ru: "Импортировать",
    fr: "Importer",
    de: "Importieren",
    es: "Importar",
    ko: "가져오기",
    "pt-BR": "Importar",
    it: "Importa",
  },
  searchSubscriptions: {
    default: "Search subscriptions",
    "zh-Hans": "搜索订阅",
    "zh-Hant": "搜尋訂閱",
    ja: "購読を検索",
    ru: "Поиск по подпискам",
    fr: "Rechercher un abonnement",
    de: "Abos durchsuchen",
    es: "Buscar suscripciones",
    ko: "구독 검색",
    "pt-BR": "Buscar assinaturas",
    it: "Cerca tra le iscrizioni",
  },
  searchArticles: {
    default: "Search articles",
    "zh-Hans": "搜索文章",
    "zh-Hant": "搜尋文章",
    ja: "記事を検索",
    ru: "Поиск по статьям",
    fr: "Rechercher un article",
    de: "Artikel durchsuchen",
    es: "Buscar artículos",
    ko: "글 검색",
    "pt-BR": "Buscar artigos",
    it: "Cerca tra gli articoli",
  },
  emptySubscriptions: {
    default: "No subscriptions yet. A feed you add becomes a book on your shelf.",
    "zh-Hans": "还没有订阅。添加的每个订阅源会成为书架上的一本书。",
    "zh-Hant": "還沒有訂閱。新增的每個訂閱來源會成為書架上的一本書。",
    ja: "まだ購読はありません。追加したフィードは本棚の本になります。",
    ru: "Подписок пока нет. Добавленная лента станет книгой на полке.",
    fr: "Aucun abonnement pour l’instant. Un flux ajouté devient un livre de votre étagère.",
    de: "Noch keine Abonnements. Ein hinzugefügter Feed wird zu einem Buch in deinem Regal.",
    es: "Aún no hay suscripciones. Cada fuente que añadas será un libro de tu estantería.",
    ko: "아직 구독이 없어요. 피드를 추가하면 책장의 책이 돼요.",
    "pt-BR": "Nenhuma assinatura ainda. Cada feed adicionado vira um livro na sua estante.",
    it: "Ancora nessuna iscrizione. Ogni feed che aggiungi diventa un libro del tuo scaffale.",
  },
  emptyArticles: {
    default: "No articles yet. Refresh to look for them.",
    "zh-Hans": "还没有文章，刷新一下看看。",
    "zh-Hant": "還沒有文章，重新整理看看。",
    ja: "まだ記事がありません。更新して確かめてください。",
    ru: "Статей пока нет. Обновите ленту.",
    fr: "Aucun article pour l’instant. Actualisez pour en chercher.",
    de: "Noch keine Artikel. Aktualisiere, um nachzusehen.",
    es: "Aún no hay artículos. Actualiza para buscarlos.",
    ko: "아직 글이 없어요. 새로 고쳐 확인해 보세요.",
    "pt-BR": "Nenhum artigo ainda. Atualize para procurar.",
    it: "Ancora nessun articolo. Aggiorna per cercarli.",
  },
  openAsBook: {
    default: "Open as book",
    "zh-Hans": "作为书打开",
    "zh-Hant": "作為書開啟",
    ja: "本として開く",
    ru: "Открыть как книгу",
    fr: "Ouvrir comme livre",
    de: "Als Buch öffnen",
    es: "Abrir como libro",
    ko: "책으로 열기",
    "pt-BR": "Abrir como livro",
    it: "Apri come libro",
  },
  refresh: {
    default: "Refresh",
    "zh-Hans": "刷新",
    "zh-Hant": "重新整理",
    ja: "更新",
    ru: "Обновить",
    fr: "Actualiser",
    de: "Aktualisieren",
    es: "Actualizar",
    ko: "새로 고침",
    "pt-BR": "Atualizar",
    it: "Aggiorna",
  },
  unsubscribe: {
    default: "Unsubscribe",
    "zh-Hans": "退订",
    "zh-Hant": "退訂",
    ja: "購読解除",
    ru: "Отписаться",
    fr: "Se désabonner",
    de: "Abbestellen",
    es: "Cancelar suscripción",
    ko: "구독 취소",
    "pt-BR": "Cancelar assinatura",
    it: "Annulla iscrizione",
  },
  metaFeed: {
    default: "Feed",
    "zh-Hans": "订阅源",
    "zh-Hant": "訂閱來源",
    ja: "フィード",
    ru: "Лента",
    fr: "Flux",
    de: "Feed",
    es: "Fuente",
    ko: "피드",
    "pt-BR": "Feed",
    it: "Feed",
  },
  metaUpdated: {
    default: "Updated",
    "zh-Hans": "更新于",
    "zh-Hant": "更新於",
    ja: "更新",
    ru: "Обновлено",
    fr: "Mis à jour",
    de: "Aktualisiert",
    es: "Actualizado",
    ko: "업데이트",
    "pt-BR": "Atualizado",
    it: "Aggiornato",
  },
  subscribedTo: {
    default: "Subscribed to “{title}”",
    "zh-Hans": "已订阅「{title}」",
    "zh-Hant": "已訂閱「{title}」",
    ja: "「{title}」を購読しました",
    ru: "Вы подписались на «{title}»",
    fr: "Abonné à « {title} »",
    de: "„{title}“ abonniert",
    es: "Suscrito a «{title}»",
    ko: "“{title}” 구독을 시작했어요",
    "pt-BR": "Você assinou “{title}”",
    it: "Iscrizione a “{title}” attivata",
  },
  unsubscribedFrom: {
    default: "Unsubscribed “{title}”",
    "zh-Hans": "已退订「{title}」",
    "zh-Hant": "已退訂「{title}」",
    ja: "「{title}」の購読を解除しました",
    ru: "Подписка на «{title}» отменена",
    fr: "Désabonné de « {title} »",
    de: "„{title}“ abbestellt",
    es: "Suscripción a «{title}» cancelada",
    ko: "“{title}” 구독을 취소했어요",
    "pt-BR": "A assinatura de “{title}” foi cancelada",
    it: "Iscrizione a “{title}” annullata",
  },
  feedRefreshed: {
    default: "Feed refreshed",
    "zh-Hans": "已刷新",
    "zh-Hant": "已重新整理",
    ja: "更新しました",
    ru: "Лента обновлена",
    fr: "Flux actualisé",
    de: "Feed aktualisiert",
    es: "Fuente actualizada",
    ko: "피드를 새로 고쳤어요",
    "pt-BR": "Feed atualizado",
    it: "Feed aggiornato",
  },
  invalidUrl: {
    default: "Enter a full web address, starting with http:// or https://",
    "zh-Hans": "请输入完整的网址，以 http:// 或 https:// 开头",
    "zh-Hant": "請輸入完整的網址，以 http:// 或 https:// 開頭",
    ja: "http:// または https:// で始まるアドレスを入力してください",
    ru: "Введите полный адрес, начиная с http:// или https://",
    fr: "Saisissez une adresse complète commençant par http:// ou https://",
    de: "Gib eine vollständige Adresse ein, die mit http:// oder https:// beginnt",
    es: "Introduce una dirección completa que empiece por http:// o https://",
    ko: "http:// 또는 https://로 시작하는 전체 주소를 입력해 주세요",
    "pt-BR": "Digite um endereço completo, começando com http:// ou https://",
    it: "Inserisci un indirizzo completo che inizi con http:// o https://",
  },
  alreadySubscribed: {
    default: "Already subscribed",
    "zh-Hans": "已经订阅过了",
    "zh-Hant": "已經訂閱過了",
    ja: "すでに購読しています",
    ru: "Вы уже подписаны",
    fr: "Déjà abonné",
    de: "Bereits abonniert",
    es: "Ya estás suscrito",
    ko: "이미 구독 중이에요",
    "pt-BR": "Você já assina este feed",
    it: "Iscrizione già presente",
  },
  pasteOpml: {
    default: "Choose a file or paste its contents first",
    "zh-Hans": "请先选择文件，或粘贴它的内容",
    "zh-Hant": "請先選擇檔案，或貼上它的內容",
    ja: "先にファイルを選ぶか、内容を貼り付けてください",
    ru: "Сначала выберите файл или вставьте его содержимое",
    fr: "Choisissez d’abord un fichier ou collez son contenu",
    de: "Wähle zuerst eine Datei aus oder füge ihren Inhalt ein",
    es: "Primero elige un archivo o pega su contenido",
    ko: "먼저 파일을 고르거나 내용을 붙여 넣어 주세요",
    "pt-BR": "Primeiro escolha um arquivo ou cole o conteúdo dele",
    it: "Prima scegli un file o incolla il suo contenuto",
  },
  noUrlsInOpml: {
    default: "There are no subscriptions in this file",
    "zh-Hans": "这份内容里没有找到订阅",
    "zh-Hant": "這份內容裡沒有找到訂閱",
    ja: "この中に購読は見つかりませんでした",
    ru: "Здесь нет подписок",
    fr: "Aucun abonnement trouvé dans ce contenu",
    de: "Darin wurden keine Abonnements gefunden",
    es: "No se han encontrado suscripciones en este contenido",
    ko: "이 내용에서 구독을 찾지 못했어요",
    "pt-BR": "Nenhuma assinatura encontrada neste conteúdo",
    it: "Qui non ci sono iscrizioni",
  },
  // Registration-time titles and agent tool labels: passed to the host as
  // whole bundles (`localized`) so they follow a later language switch.
  feedsTitle: {
    default: "RSS Feeds",
    "zh-Hans": "RSS 订阅",
    "zh-Hant": "RSS 訂閱",
    ja: "RSSフィード",
    ru: "Ленты RSS",
    fr: "Flux RSS",
    de: "RSS-Feeds",
    es: "Fuentes RSS",
    ko: "RSS 피드",
    "pt-BR": "Feeds RSS",
    it: "Feed RSS",
  },
  commandTitle: {
    default: "RSS: subscriptions",
    "zh-Hans": "RSS：订阅列表",
    "zh-Hant": "RSS：訂閱清單",
    ja: "RSS：購読一覧",
    ru: "RSS: подписки",
    fr: "RSS : abonnements",
    de: "RSS: Abonnements",
    es: "RSS: suscripciones",
    ko: "RSS: 구독",
    "pt-BR": "RSS: assinaturas",
    it: "RSS: iscrizioni",
  },
  toolStoredData: {
    default: "RSS stored data",
    "zh-Hans": "RSS 存储数据",
    "zh-Hant": "RSS 儲存資料",
    ja: "RSSの保存データ",
    ru: "Сохранённые данные RSS",
    fr: "Données RSS stockées",
    de: "Gespeicherte RSS-Daten",
    es: "Datos de RSS almacenados",
    ko: "RSS 저장된 데이터",
    "pt-BR": "Dados armazenados do RSS",
    it: "Dati RSS salvati",
  },
  toolUnsubscribe: {
    default: "Unsubscribe from RSS",
    "zh-Hans": "退订 RSS",
    "zh-Hant": "退訂 RSS",
    ja: "RSSの購読を解除",
    ru: "Отписаться от RSS",
    fr: "Se désabonner d’un flux RSS",
    de: "RSS abbestellen",
    es: "Cancelar suscripción RSS",
    ko: "RSS 구독 취소",
    "pt-BR": "Cancelar assinatura de RSS",
    it: "Annulla un’iscrizione RSS",
  },
  toolListFeeds: {
    default: "RSS subscriptions",
    "zh-Hans": "RSS 订阅列表",
    "zh-Hant": "RSS 訂閱清單",
    ja: "RSSの購読一覧",
    ru: "Подписки RSS",
    fr: "Abonnements RSS",
    de: "RSS-Abonnements",
    es: "Suscripciones RSS",
    ko: "RSS 구독 목록",
    "pt-BR": "Assinaturas de RSS",
    it: "Iscrizioni RSS",
  },
  toolSubscribe: {
    default: "Subscribe to RSS",
    "zh-Hans": "订阅 RSS",
    "zh-Hant": "訂閱 RSS",
    ja: "RSSを購読",
    ru: "Подписаться на RSS",
    fr: "S’abonner à un flux RSS",
    de: "RSS abonnieren",
    es: "Suscribirse a RSS",
    ko: "RSS 구독",
    "pt-BR": "Assinar RSS",
    it: "Iscriviti a un feed RSS",
  },
  toolRefresh: {
    default: "Refresh RSS feed",
    "zh-Hans": "刷新 RSS 订阅",
    "zh-Hant": "重新整理 RSS 訂閱",
    ja: "RSSフィードを更新",
    ru: "Обновить ленту RSS",
    fr: "Actualiser un flux RSS",
    de: "RSS-Feed aktualisieren",
    es: "Actualizar fuente RSS",
    ko: "RSS 피드 새로 고침",
    "pt-BR": "Atualizar feed RSS",
    it: "Aggiorna un feed RSS",
  },
  // Chrome inside the generated book (article content itself is the feed's).
  readOnWeb: {
    default: "Read on the web",
    "zh-Hans": "在网页上阅读",
    "zh-Hant": "在網頁上閱讀",
    ja: "ウェブで読む",
    ru: "Читать на сайте",
    fr: "Lire sur le web",
    de: "Im Web lesen",
    es: "Leer en la web",
    ko: "웹에서 읽기",
    "pt-BR": "Ler na web",
    it: "Leggi sul web",
  },
  /** `{n}` — 1-based position of an article the feed left untitled. */
  untitledArticle: {
    default: "Article {n}",
    "zh-Hans": "文章 {n}",
    "zh-Hant": "文章 {n}",
    ja: "記事 {n}",
    ru: "Статья {n}",
    fr: "Article {n}",
    de: "Artikel {n}",
    es: "Artículo {n}",
    ko: "글 {n}",
    "pt-BR": "Artigo {n}",
    it: "Articolo {n}",
  },
  noContent: {
    default: "(no content in feed)",
    "zh-Hans": "（订阅源中没有正文）",
    "zh-Hant": "（訂閱來源中沒有內文）",
    ja: "（フィードに本文がありません）",
    ru: "(в ленте нет текста)",
    fr: "(aucun contenu dans le flux)",
    de: "(kein Inhalt im Feed)",
    es: "(sin contenido en la fuente)",
    ko: "(피드에 내용 없음)",
    "pt-BR": "(sem conteúdo no feed)",
    it: "(nessun contenuto nel feed)",
  },
} satisfies Record<string, Localized>;

/**
 * Count-bearing copy, one entry per CLDR plural category the language uses
 * (`Intl.PluralRules`). `other` is always present and is the fallback for any
 * category a language leaves out (French and Spanish `many`, fractions).
 */
type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
type LocalizedPlural = { default: PluralForms; [locale: string]: PluralForms };

export const COUNTS = {
  /** `{n}` — the cached article count shown as a list tag. */
  articlesTag: {
    default: { one: "{n} article", other: "{n} articles" },
    "zh-Hans": { other: "{n} 篇文章" },
    "zh-Hant": { other: "{n} 篇文章" },
    ja: { other: "{n}件の記事" },
    ru: { one: "{n} статья", few: "{n} статьи", many: "{n} статей", other: "{n} статьи" },
    fr: { one: "{n} article", other: "{n} articles" },
    de: { other: "{n} Artikel" },
    es: { one: "{n} artículo", other: "{n} artículos" },
    ko: { other: "글 {n}개" },
    "pt-BR": { one: "{n} artigo", other: "{n} artigos" },
    it: { one: "{n} articolo", many: "{n} di articoli", other: "{n} articoli" },
  },
  /** `{n}` — every feed refreshed; counted by `{n}`. */
  refreshedAll: {
    default: { one: "Refreshed {n} feed", other: "Refreshed {n} feeds" },
    "zh-Hans": { other: "已刷新 {n} 个订阅" },
    "zh-Hant": { other: "已重新整理 {n} 個訂閱" },
    ja: { other: "{n}件のフィードを更新しました" },
    ru: {
      one: "Обновлена {n} лента",
      few: "Обновлены {n} ленты",
      many: "Обновлено {n} лент",
      other: "Обновлено {n} ленты",
    },
    fr: { one: "{n} flux actualisé", other: "{n} flux actualisés" },
    de: { one: "{n} Feed aktualisiert", other: "{n} Feeds aktualisiert" },
    es: { one: "{n} fuente actualizada", other: "{n} fuentes actualizadas" },
    ko: { other: "피드 {n}개를 새로 고쳤어요" },
    "pt-BR": { one: "{n} feed atualizado", other: "{n} feeds atualizados" },
    it: { one: "{n} feed aggiornato", many: "{n} di feed aggiornati", other: "{n} feed aggiornati" },
  },
  /** `{ok}` of `{total}` refreshed, the rest failed; counted by `{total}`. */
  refreshedSome: {
    default: { one: "Refreshed {ok} of {total} feed", other: "Refreshed {ok} of {total} feeds" },
    "zh-Hans": { other: "刷新了 {total} 个订阅中的 {ok} 个" },
    "zh-Hant": { other: "重新整理了 {total} 個訂閱中的 {ok} 個" },
    ja: { other: "{total}件中{ok}件のフィードを更新しました" },
    ru: {
      one: "Обновлено {ok} из {total} ленты",
      few: "Обновлено {ok} из {total} лент",
      many: "Обновлено {ok} из {total} лент",
      other: "Обновлено {ok} из {total} ленты",
    },
    fr: { other: "Flux actualisés : {ok} sur {total}" },
    de: { one: "{ok} von {total} Feed aktualisiert", other: "{ok} von {total} Feeds aktualisiert" },
    es: { other: "Fuentes actualizadas: {ok} de {total}" },
    ko: { other: "피드 {total}개 중 {ok}개를 새로 고쳤어요" },
    "pt-BR": { one: "{ok} de {total} feed atualizado", other: "{ok} de {total} feeds atualizados" },
    it: { other: "Feed aggiornati: {ok} di {total}" },
  },
} satisfies Record<string, LocalizedPlural>;

export type RssStringKey = keyof typeof STRINGS;
export type RssCountKey = keyof typeof COUNTS;

/** The bundle key for `locale`: exact tag, then base language, else `default`. */
function resolveLocale(available: readonly string[], locale: string): string {
  const requested = locale.toLowerCase();
  const exact = available.find((candidate) => candidate.toLowerCase() === requested);
  if (exact) return exact;
  const base = requested.split("-")[0];
  // Chinese tags without a script subtag: zh-TW/zh-HK/zh-MO read Traditional, the rest Simplified.
  if (base === "zh") return /-(tw|hk|mo|hant)\b/.test(requested) ? "zh-Hant" : "zh-Hans";
  return available.find((candidate) => candidate.toLowerCase() === base) ?? "default";
}

/** Substitute `{name}` params; numbers are written the way `match`'s language groups them. */
function fill(text: string, match: string, params?: Record<string, string | number>): string {
  let numbers: Intl.NumberFormat | undefined;
  for (const [name, value] of Object.entries(params ?? {})) {
    if (typeof value === "number") numbers ??= numberFormat(match);
    text = text.split(`{${name}}`).join(typeof value === "number" ? numbers!.format(value) : value);
  }
  return text;
}

function numberFormat(match: string): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(match === "default" ? "en" : match);
  } catch (error) {
    // No number data for this tag in the runtime: the default format still shows the figure.
    console.warn("RSS number format unavailable", error);
    return new Intl.NumberFormat();
  }
}

export function tr(locale: string, key: RssStringKey, params?: Record<string, string | number>): string {
  const bundle: Localized = STRINGS[key];
  const match = resolveLocale(
    Object.keys(bundle).filter((candidate) => candidate !== "default"),
    locale,
  );
  return fill(bundle[match] ?? bundle.default, match, params);
}

/** Count-bearing copy, picking the plural form `count` takes in `locale`. */
export function trCount(
  locale: string,
  key: RssCountKey,
  count: number,
  params?: Record<string, string | number>,
): string {
  const bundle: LocalizedPlural = COUNTS[key];
  const match = resolveLocale(
    Object.keys(bundle).filter((candidate) => candidate !== "default"),
    locale,
  );
  const forms = bundle[match] ?? bundle.default;
  let category: Intl.LDMLPluralRule = "other";
  try {
    category = new Intl.PluralRules(match === "default" ? "en" : match).select(count);
  } catch (error) {
    // No plural data for this tag in the runtime: `other` is always defined.
    console.warn("RSS plural rules unavailable", error);
  }
  return fill(forms[category] ?? forms.other, match, params);
}

/** The whole bundle, for registration-time copy the host resolves against the live locale. */
export function localized(key: RssStringKey): { default: string; translations: Record<string, string> } {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

/** Article-count tag for a feed's list row. */
export function articlesTag(locale: string, count: number): string {
  return trCount(locale, "articlesTag", count, { n: count });
}
