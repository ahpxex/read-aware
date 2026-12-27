/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`): exact
 * tag, then base language, then the English default.
 */

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  pendingRemoval: {
    default:
      "Unsubscribe is pending. Opening and refresh are disabled until its saved removal finishes. It can be retried without recreating the book.",
    "zh-Hans": "退订尚未完成。已保存的删除完成前暂停打开和刷新，可重试完成退订，不会重新创建书籍。",
    "zh-Hant": "退訂尚未完成。已儲存的刪除完成前暫停開啟及重新整理，可重試完成退訂，不會重新建立書籍。",
    ja: "購読解除が未完了です。保存済みの削除が完了するまで表示・更新できません。本を再作成せずに再試行できます。",
    ru: "Отмена подписки не завершена. Открытие и обновление приостановлены до завершения сохранённого удаления. Повтор не создаст книгу заново.",
    fr: "Désabonnement en attente. L’ouverture et l’actualisation sont suspendues jusqu’à la fin de la suppression enregistrée. Réessayer ne recrée pas le livre.",
    de: "Abbestellung ausstehend. Öffnen und Aktualisieren sind bis zum Abschluss der gespeicherten Löschung gesperrt. Ein neuer Versuch erstellt das Buch nicht erneut.",
    es: "Baja pendiente. La apertura y actualización están pausadas hasta terminar la eliminación guardada. Reintentar no vuelve a crear el libro.",
    ko: "구독 취소가 아직 끝나지 않았어요. 완료될 때까지 열거나 새로 고칠 수 없어요. 책을 다시 만들지 않고도 취소를 다시 시도할 수 있어요.",
    "pt-BR":
      "O cancelamento desta assinatura está pendente. Não é possível abri-la nem atualizá-la até a remoção salva terminar. Você pode tentar de novo sem recriar o livro.",
    it: "L’iscrizione è in fase di annullamento. Non puoi aprire o aggiornare il feed finché la rimozione non è completata. Puoi riprovare senza che il libro venga ricreato.",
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
    default: "Choose OPML file",
    "zh-Hans": "选择 OPML 文件",
    "zh-Hant": "選擇 OPML 檔案",
    ja: "OPMLファイルを選択",
    ru: "Выбрать файл OPML",
    fr: "Choisir un fichier OPML",
    de: "OPML-Datei auswählen",
    es: "Elegir archivo OPML",
    ko: "OPML 파일 선택",
    "pt-BR": "Escolher arquivo OPML",
    it: "Scegli file OPML",
  },
  importNext: {
    default: "Import next batch",
    "zh-Hans": "导入下一批",
    "zh-Hant": "匯入下一批",
    ja: "次のバッチをインポート",
    ru: "Импортировать следующую группу",
    fr: "Importer le lot suivant",
    de: "Nächsten Stapel importieren",
    es: "Importar el siguiente lote",
    ko: "다음 묶음 가져오기",
    "pt-BR": "Importar próximo lote",
    it: "Importa il gruppo successivo",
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
    default: "Source update notification is pending. Refresh this subscription to retry.",
    "zh-Hans": "来源更新通知尚未完成，可刷新此订阅重试。",
    "zh-Hant": "來源更新通知尚未完成，可重新整理此訂閱重試。",
    ja: "ソース更新の通知が保留中です。購読を更新して再試行してください。",
    ru: "Уведомление об обновлении ожидает отправки. Обновите подписку для повтора.",
    fr: "La notification de mise à jour est en attente. Actualisez cet abonnement pour réessayer.",
    de: "Die Quellenbenachrichtigung steht aus. Aktualisieren Sie das Abonnement erneut.",
    es: "La notificación de actualización está pendiente. Actualiza esta suscripción para reintentar.",
    ko: "피드가 업데이트된 내용이 아직 책에 반영되지 않았어요. 이 구독을 새로 고치면 다시 시도해요.",
    "pt-BR": "O aviso de atualização do conteúdo está pendente. Atualize esta assinatura para tentar de novo.",
    it: "La notifica di aggiornamento della fonte è in sospeso. Aggiorna questa iscrizione per riprovare.",
  },
  importSummary: {
    default: "{from}-{to} of {total}: {added} added, {existing} already subscribed, {failed} failed",
    "zh-Hans": "第 {from}-{to} 项，共 {total} 项：新增 {added}，已有 {existing}，失败 {failed}",
    "zh-Hant": "第 {from}-{to} 項，共 {total} 項：新增 {added}，已有 {existing}，失敗 {failed}",
    ja: "全{total}件中{from}-{to}件: 追加{added}、購読済み{existing}、失敗{failed}",
    ru: "{from}-{to} из {total}: добавлено {added}, уже есть {existing}, ошибок {failed}",
    fr: "{from}-{to} sur {total} : {added} ajoutés, {existing} déjà abonnés, {failed} échecs",
    de: "{from}-{to} von {total}: {added} hinzugefügt, {existing} bereits abonniert, {failed} fehlgeschlagen",
    es: "{from}-{to} de {total}: {added} añadidos, {existing} ya suscritos, {failed} errores",
    ko: "{total}개 중 {from}-{to}: {added}개 추가, {existing}개 이미 구독 중, {failed}개 실패",
    "pt-BR": "{from}-{to} de {total}: {added} adicionados, {existing} já assinados, {failed} com falha",
    it: "{from}-{to} di {total}: {added} aggiunti, {existing} già presenti, {failed} non riusciti",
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
    default: "Import OPML",
    "zh-Hans": "导入 OPML",
    "zh-Hant": "匯入 OPML",
    ja: "OPMLをインポート",
    ru: "Импорт OPML",
    fr: "Importer un OPML",
    de: "OPML importieren",
    es: "Importar OPML",
    ko: "OPML 가져오기",
    "pt-BR": "Importar OPML",
    it: "Importa OPML",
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
    default: "RSS and Atom feeds are read as books on your shelf — articles become chapters.",
    "zh-Hans": "RSS 和 Atom 订阅会作为书出现在书架上——文章成为章节。",
    "zh-Hant": "RSS 和 Atom 訂閱會作為書出現在書架上——文章成為章節。",
    ja: "RSS/Atomフィードは本棚の本として読めます。記事が章になります。",
    ru: "Ленты RSS и Atom читаются как книги на полке — статьи становятся главами.",
    fr: "Les flux RSS et Atom se lisent comme des livres — les articles deviennent des chapitres.",
    de: "RSS- und Atom-Feeds werden wie Bücher gelesen — Artikel werden zu Kapiteln.",
    es: "Las fuentes RSS y Atom se leen como libros: los artículos se vuelven capítulos.",
    ko: "RSS와 Atom 피드를 책장의 책처럼 읽어요. 글 하나가 장 하나가 돼요.",
    "pt-BR": "Os feeds RSS e Atom são lidos como livros na sua estante: os artigos viram capítulos.",
    it: "I feed RSS e Atom si leggono come libri del tuo scaffale: gli articoli diventano capitoli.",
  },
  subscribe: {
    default: "Subscribe",
    "zh-Hans": "订阅",
    "zh-Hant": "訂閱",
    ja: "購読する",
    ru: "Подписаться",
    fr: "S'abonner",
    de: "Abonnieren",
    es: "Suscribirse",
    ko: "구독",
    "pt-BR": "Assinar",
    it: "Iscriviti",
  },
  opmlHelper: {
    default: "Paste the OPML export from your previous feed reader.",
    "zh-Hans": "粘贴你上一个阅读器导出的 OPML。",
    "zh-Hant": "貼上你上一個閱讀器匯出的 OPML。",
    ja: "以前のリーダーからエクスポートしたOPMLを貼り付けてください。",
    ru: "Вставьте OPML-экспорт из вашего прежнего ридера.",
    fr: "Collez l'export OPML de votre ancien lecteur.",
    de: "Fügen Sie den OPML-Export Ihres bisherigen Readers ein.",
    es: "Pega el OPML exportado de tu lector anterior.",
    ko: "전에 쓰던 피드 리더에서 내보낸 OPML을 붙여 넣어 주세요.",
    "pt-BR": "Cole o OPML exportado do seu leitor de feeds anterior.",
    it: "Incolla l’esportazione OPML del tuo lettore di feed precedente.",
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
    default: "No subscriptions yet — add your first feed.",
    "zh-Hans": "还没有订阅——添加第一个订阅源吧。",
    "zh-Hant": "還沒有訂閱——新增第一個訂閱來源吧。",
    ja: "まだ購読がありません。最初のフィードを追加しましょう。",
    ru: "Подписок пока нет — добавьте первую ленту.",
    fr: "Aucun abonnement — ajoutez votre premier flux.",
    de: "Noch keine Abos — fügen Sie Ihren ersten Feed hinzu.",
    es: "Aún no hay suscripciones: añade tu primera fuente.",
    ko: "아직 구독이 없어요. 첫 피드를 추가해 보세요.",
    "pt-BR": "Nenhuma assinatura ainda. Adicione seu primeiro feed.",
    it: "Ancora nessuna iscrizione: aggiungi il tuo primo feed.",
  },
  emptyArticles: {
    default: "No articles yet — refresh to load them.",
    "zh-Hans": "还没有文章——刷新以加载。",
    "zh-Hant": "還沒有文章——重新整理以載入。",
    ja: "記事がまだありません。更新して読み込んでください。",
    ru: "Статей пока нет — обновите, чтобы загрузить.",
    fr: "Pas encore d'articles — actualisez pour les charger.",
    de: "Noch keine Artikel — zum Laden aktualisieren.",
    es: "Aún no hay artículos: actualiza para cargarlos.",
    ko: "아직 글이 없어요. 새로 고치면 불러와요.",
    "pt-BR": "Nenhum artigo ainda. Atualize para carregá-los.",
    it: "Ancora nessun articolo: aggiorna per caricarli.",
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
  metaArticles: {
    default: "Articles",
    "zh-Hans": "文章",
    "zh-Hant": "文章",
    ja: "記事",
    ru: "Статьи",
    fr: "Articles",
    de: "Artikel",
    es: "Artículos",
    ko: "글",
    "pt-BR": "Artigos",
    it: "Articoli",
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
  /** `{added}` of `{total}` OPML entries imported. */
  importedFeeds: {
    default: "Imported {added} of {total} feeds",
    "zh-Hans": "导入了 {total} 个订阅中的 {added} 个",
    "zh-Hant": "匯入了 {total} 個訂閱中的 {added} 個",
    ja: "{total}件中{added}件のフィードをインポートしました",
    ru: "Импортировано {added} из {total} лент",
    fr: "{added} flux importés sur {total}",
    de: "{added} von {total} Feeds importiert",
    es: "Importadas {added} de {total} fuentes",
    ko: "피드 {total}개 중 {added}개를 가져왔어요",
    "pt-BR": "{added} de {total} feeds importados",
    it: "Feed importati: {added} di {total}",
  },
  invalidUrl: {
    default: "Enter a valid http(s) feed URL",
    "zh-Hans": "请输入有效的 http(s) 订阅地址",
    "zh-Hant": "請輸入有效的 http(s) 訂閱網址",
    ja: "有効なhttp(s)のフィードURLを入力してください",
    ru: "Введите корректный http(s)-адрес ленты",
    fr: "Saisissez une URL de flux http(s) valide",
    de: "Eine gültige http(s)-Feed-URL eingeben",
    es: "Introduce una URL http(s) válida",
    ko: "올바른 http(s) 피드 URL을 입력해 주세요",
    "pt-BR": "Digite uma URL de feed http(s) válida",
    it: "Inserisci un URL di feed http(s) valido",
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
    default: "Paste OPML XML first",
    "zh-Hans": "请先粘贴 OPML XML",
    "zh-Hant": "請先貼上 OPML XML",
    ja: "先にOPMLのXMLを貼り付けてください",
    ru: "Сначала вставьте OPML XML",
    fr: "Collez d'abord le XML OPML",
    de: "Zuerst OPML-XML einfügen",
    es: "Pega primero el XML OPML",
    ko: "먼저 OPML XML을 붙여 넣어 주세요",
    "pt-BR": "Primeiro cole o XML do OPML",
    it: "Prima incolla l’XML OPML",
  },
  noUrlsInOpml: {
    default: "No feed URLs found in this OPML",
    "zh-Hans": "这份 OPML 里没有找到订阅地址",
    "zh-Hant": "這份 OPML 裡沒有找到訂閱網址",
    ja: "このOPMLにフィードURLが見つかりません",
    ru: "В этом OPML не найдено адресов лент",
    fr: "Aucune URL de flux dans cet OPML",
    de: "Keine Feed-URLs in diesem OPML gefunden",
    es: "No hay URLs de fuentes en este OPML",
    ko: "이 OPML에는 피드 URL이 없어요",
    "pt-BR": "Nenhuma URL de feed encontrada neste OPML",
    it: "Nessun URL di feed trovato in questo OPML",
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
