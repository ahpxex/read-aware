/**
 * The relay's user-facing strings — the magic-link email and the OAuth finish
 * page — in every app locale. The client sends its active locale
 * (`lang` in the auth request body / OAuth start query); everything else on
 * the relay is JSON for machines and stays English.
 *
 * Deliberately a plain object, not a framework: eight short strings per
 * locale. Keep terminology in lockstep with apps/web/src/i18n/locales
 * (zh-Hant says 權杖 for token, zh-Hans says 令牌, ja says トークン).
 */

export const RELAY_LANGS = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "de",
  "es",
  "fr",
  "ru",
  "ko",
  "pt-BR",
  "it",
  "tr",
] as const;

export type RelayLang = (typeof RELAY_LANGS)[number];

/** Normalize a client-supplied lang to a supported one; unknown → en. */
export function resolveLang(input: string | null | undefined): RelayLang {
  if (!input) return "en";
  const exact = RELAY_LANGS.find((l) => l.toLowerCase() === input.toLowerCase());
  if (exact) return exact;
  const base = input.split("-")[0].toLowerCase();
  if (base === "zh") return "zh-Hans";
  const prefix = RELAY_LANGS.find((l) => l.split("-")[0] === base);
  return prefix ?? "en";
}

type EmailStrings = {
  subject: string;
  click: string;
  fallback: string;
  expires: string;
};

type PageStrings = {
  signedIn: string;
  opening: string;
  open: string;
  fallbackSummary: string;
  expires: string;
};

/** The billing return page — shown after an app-initiated checkout pays. */
type BillingPageStrings = {
  title: string;
  returning: string;
  open: string;
  close: string;
};

export const EMAIL: Record<RelayLang, EmailStrings> = {
  en: {
    subject: "Sign in to ReadAware Sync",
    click: "Click this link to finish signing in to ReadAware:",
    fallback: "If it does not open the app, paste the link into ReadAware's Data & Sync settings instead.",
    expires: "The link expires in 15 minutes. If you did not request it, ignore this email.",
  },
  "zh-Hans": {
    subject: "登录 ReadAware 同步",
    click: "点击此链接完成 ReadAware 登录：",
    fallback: "如果没有打开应用，把链接粘贴到 ReadAware 的「数据与同步」设置中。",
    expires: "链接 15 分钟内有效。如果这不是你的操作，请忽略这封邮件。",
  },
  "zh-Hant": {
    subject: "登入 ReadAware 同步",
    click: "點擊此連結完成 ReadAware 登入：",
    fallback: "如果沒有開啟應用程式，請把連結貼到 ReadAware 的「資料與同步」設定中。",
    expires: "連結 15 分鐘內有效。如果這不是你的操作，請忽略這封郵件。",
  },
  ja: {
    subject: "ReadAware Sync にサインイン",
    click: "次のリンクをクリックして ReadAware へのサインインを完了してください：",
    fallback: "アプリが開かない場合は、リンクを ReadAware の「データと同期」設定に貼り付けてください。",
    expires: "リンクの有効期限は 15 分です。心当たりがない場合は、このメールを無視してください。",
  },
  de: {
    subject: "Bei ReadAware Sync anmelden",
    click: "Klicke auf diesen Link, um die Anmeldung bei ReadAware abzuschließen:",
    fallback:
      "Falls sich die App nicht öffnet, füge den Link stattdessen in ReadAwares Einstellungen unter „Daten & Sync“ ein.",
    expires: "Der Link ist 15 Minuten gültig. Falls du ihn nicht angefordert hast, ignoriere diese E-Mail.",
  },
  es: {
    subject: "Inicia sesión en ReadAware Sync",
    click: "Haz clic en este enlace para terminar de iniciar sesión en ReadAware:",
    fallback: "Si la aplicación no se abre, pega el enlace en los ajustes de «Datos y sincronización» de ReadAware.",
    expires: "El enlace caduca en 15 minutos. Si no lo solicitaste, ignora este correo.",
  },
  fr: {
    subject: "Connexion à ReadAware Sync",
    click: "Cliquez sur ce lien pour terminer votre connexion à ReadAware :",
    fallback:
      "Si l'application ne s'ouvre pas, collez le lien dans les réglages « Données et synchronisation » de ReadAware.",
    expires: "Le lien expire dans 15 minutes. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.",
  },
  ru: {
    subject: "Вход в ReadAware Sync",
    click: "Нажмите на эту ссылку, чтобы завершить вход в ReadAware:",
    fallback: "Если приложение не открылось, вставьте ссылку в настройки ReadAware «Данные и синхронизация».",
    expires: "Ссылка действительна 15 минут. Если вы её не запрашивали, просто проигнорируйте это письмо.",
  },
  ko: {
    subject: "ReadAware Sync 로그인",
    click: "아래 링크를 클릭하면 ReadAware 로그인이 완료돼요:",
    fallback: "앱이 열리지 않으면 ReadAware의 ‘데이터 및 동기화’ 설정에 링크를 붙여 넣어 주세요.",
    expires: "링크는 15분 동안만 쓸 수 있어요. 직접 요청하지 않았다면 이 메일을 무시해 주세요.",
  },
  "pt-BR": {
    subject: "Entrar no ReadAware Sync",
    click: "Clique neste link para terminar de entrar no ReadAware:",
    fallback: "Se o app não abrir, cole o link nas configurações de “Dados e sincronização” do ReadAware.",
    expires: "O link expira em 15 minutos. Se você não o pediu, ignore este e-mail.",
  },
  it: {
    subject: "Accedi a ReadAware Sync",
    click: "Fai clic su questo link per completare l’accesso a ReadAware:",
    fallback: "Se l’app non si apre, incolla il link nelle impostazioni “Dati e sincronizzazione” di ReadAware.",
    expires: "Il link scade tra 15 minuti. Se non l’hai richiesto tu, ignora questa email.",
  },
  tr: {
    subject: "ReadAware Sync’e giriş yapın",
    click: "ReadAware’e girişinizi tamamlamak için bu bağlantıya tıklayın:",
    fallback: "Uygulama açılmazsa bağlantıyı ReadAware’in “Veri ve eşitleme” ayarlarına yapıştırın.",
    expires: "Bağlantı 15 dakika geçerlidir. Bu isteği siz yapmadıysanız bu e-postayı dikkate almayın.",
  },
};

export const PAGE: Record<RelayLang, PageStrings> = {
  en: {
    signedIn: "Signed in",
    opening: "Opening ReadAware to finish connecting…",
    open: "Open ReadAware",
    fallbackSummary: "The app didn't open? Paste this token instead.",
    expires: "The token expires in 15 minutes. You can close this tab.",
  },
  "zh-Hans": {
    signedIn: "登录成功",
    opening: "正在打开 ReadAware 完成连接…",
    open: "打开 ReadAware",
    fallbackSummary: "没有打开？改为粘贴此令牌。",
    expires: "令牌 15 分钟内有效，本页可以关闭。",
  },
  "zh-Hant": {
    signedIn: "登入成功",
    opening: "正在開啟 ReadAware 完成連接…",
    open: "開啟 ReadAware",
    fallbackSummary: "沒有開啟？改為貼上此權杖。",
    expires: "權杖 15 分鐘內有效，本頁可以關閉。",
  },
  ja: {
    signedIn: "サインイン完了",
    opening: "ReadAware を開いて接続を完了しています…",
    open: "ReadAware を開く",
    fallbackSummary: "開かない場合は、このトークンを貼り付けてください。",
    expires: "トークンの有効期限は 15 分です。このタブは閉じて構いません。",
  },
  de: {
    signedIn: "Angemeldet",
    opening: "ReadAware wird geöffnet, um die Verbindung abzuschließen …",
    open: "ReadAware öffnen",
    fallbackSummary: "App nicht geöffnet? Füge stattdessen dieses Token ein.",
    expires: "Das Token ist 15 Minuten gültig. Du kannst diesen Tab schließen.",
  },
  es: {
    signedIn: "Sesión iniciada",
    opening: "Abriendo ReadAware para terminar de conectar…",
    open: "Abrir ReadAware",
    fallbackSummary: "¿No se abrió? Pega este token en su lugar.",
    expires: "El token caduca en 15 minutos. Puedes cerrar esta pestaña.",
  },
  fr: {
    signedIn: "Connecté",
    opening: "Ouverture de ReadAware pour terminer la connexion…",
    open: "Ouvrir ReadAware",
    fallbackSummary: "L'application ne s'est pas ouverte ? Collez ce jeton à la place.",
    expires: "Le jeton expire dans 15 minutes. Vous pouvez fermer cet onglet.",
  },
  ru: {
    signedIn: "Вход выполнен",
    opening: "Открываем ReadAware, чтобы завершить подключение…",
    open: "Открыть ReadAware",
    fallbackSummary: "Приложение не открылось? Вставьте этот токен вручную.",
    expires: "Токен действителен 15 минут. Эту вкладку можно закрыть.",
  },
  ko: {
    signedIn: "로그인 완료",
    opening: "연결을 마치기 위해 ReadAware를 여는 중…",
    open: "ReadAware 열기",
    fallbackSummary: "앱이 열리지 않았나요? 대신 이 토큰을 붙여 넣어 주세요.",
    expires: "토큰은 15분 동안만 쓸 수 있어요. 이 탭은 닫아도 돼요.",
  },
  "pt-BR": {
    signedIn: "Login concluído",
    opening: "Abrindo o ReadAware para terminar de conectar…",
    open: "Abrir o ReadAware",
    fallbackSummary: "O app não abriu? Cole este token nele.",
    expires: "O token expira em 15 minutos. Você pode fechar esta aba.",
  },
  it: {
    signedIn: "Accesso effettuato",
    opening: "Apertura di ReadAware per completare il collegamento…",
    open: "Apri ReadAware",
    fallbackSummary: "L’app non si è aperta? Incolla invece questo token.",
    expires: "Il token scade tra 15 minuti. Puoi chiudere questa scheda.",
  },
  tr: {
    signedIn: "Giriş yapıldı",
    opening: "Bağlantıyı tamamlamak için ReadAware açılıyor…",
    open: "ReadAware’i aç",
    fallbackSummary: "Uygulama açılmadı mı? Bunun yerine bu kodu yapıştırın.",
    expires: "Kod 15 dakika geçerlidir. Bu sekmeyi kapatabilirsiniz.",
  },
};

export const BILLING_PAGE: Record<RelayLang, BillingPageStrings> = {
  en: {
    title: "Payment received",
    returning: "Your plan is active — returning to ReadAware…",
    open: "Open ReadAware",
    close: "You can close this tab.",
  },
  "zh-Hans": {
    title: "支付成功",
    returning: "方案已生效——正在返回 ReadAware…",
    open: "打开 ReadAware",
    close: "本页可以关闭。",
  },
  "zh-Hant": {
    title: "付款成功",
    returning: "方案已生效——正在返回 ReadAware…",
    open: "開啟 ReadAware",
    close: "本頁可以關閉。",
  },
  ja: {
    title: "お支払い完了",
    returning: "プランが有効になりました——ReadAware に戻ります…",
    open: "ReadAware を開く",
    close: "このタブは閉じて構いません。",
  },
  de: {
    title: "Zahlung erhalten",
    returning: "Dein Tarif ist aktiv — zurück zu ReadAware …",
    open: "ReadAware öffnen",
    close: "Du kannst diesen Tab schließen.",
  },
  es: {
    title: "Pago recibido",
    returning: "Tu plan está activo: volviendo a ReadAware…",
    open: "Abrir ReadAware",
    close: "Puedes cerrar esta pestaña.",
  },
  fr: {
    title: "Paiement reçu",
    returning: "Votre formule est active — retour vers ReadAware…",
    open: "Ouvrir ReadAware",
    close: "Vous pouvez fermer cet onglet.",
  },
  ru: {
    title: "Платёж получен",
    returning: "Тариф активен — возвращаемся в ReadAware…",
    open: "Открыть ReadAware",
    close: "Эту вкладку можно закрыть.",
  },
  ko: {
    title: "결제 완료",
    returning: "요금제가 적용됐어요. ReadAware로 돌아가는 중…",
    open: "ReadAware 열기",
    close: "이 탭은 닫아도 돼요.",
  },
  "pt-BR": {
    title: "Pagamento recebido",
    returning: "Seu plano está ativo. Voltando ao ReadAware…",
    open: "Abrir o ReadAware",
    close: "Você pode fechar esta aba.",
  },
  it: {
    title: "Pagamento ricevuto",
    returning: "Il tuo piano è attivo: ritorno a ReadAware…",
    open: "Apri ReadAware",
    close: "Puoi chiudere questa scheda.",
  },
  tr: {
    title: "Ödeme alındı",
    returning: "Planınız etkin. ReadAware’e dönülüyor…",
    open: "ReadAware’i aç",
    close: "Bu sekmeyi kapatabilirsiniz.",
  },
};
