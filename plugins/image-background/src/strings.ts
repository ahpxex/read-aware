/**
 * Runtime copy, resolved against the live app locale (`ctx.locale`) each time
 * a view is built: exact tag, then base language, then the English default.
 * Copy registered once at activation goes through {@link localized} instead,
 * so the host keeps resolving it after a language switch.
 */
import type { PluginLocalizedText, PluginText } from "@read-aware/plugin-types";

type Localized = { default: string; [locale: string]: string };

export const STRINGS = {
  title: {
    default: "Image Background",
    "zh-Hans": "图片背景",
    "zh-Hant": "圖片背景",
    ja: "画像背景",
    ru: "Фоновое изображение",
    fr: "Image de fond",
    de: "Hintergrundbild",
    es: "Imagen de fondo",
  },
  themeName: {
    default: "Theme name",
    "zh-Hans": "主题名称",
    "zh-Hant": "主題名稱",
    ja: "テーマ名",
    ru: "Название темы",
    fr: "Nom du thème",
    de: "Name des Designs",
    es: "Nombre del tema",
  },
  baseTheme: {
    default: "Base theme",
    "zh-Hans": "基础主题",
    "zh-Hant": "基礎主題",
    ja: "ベーステーマ",
    ru: "Базовая тема",
    fr: "Thème de base",
    de: "Basisdesign",
    es: "Tema base",
  },
  baseThemeHelp: {
    default: "Saves a copy of the base colors and typography; later changes to the base will not overwrite it.",
    "zh-Hans": "保存基础主题的配色和排版副本，原主题之后的变化不会覆盖它。",
    "zh-Hant": "儲存基礎主題的配色與字體排印副本，原主題之後的變更不會覆蓋它。",
    ja: "ベーステーマの配色とタイポグラフィをコピーして保存します。元のテーマを後で変更しても上書きされません。",
    ru: "Сохраняет копию цветов и типографики базовой темы; её последующие изменения эту копию не перезапишут.",
    fr: "Enregistre une copie des couleurs et de la typographie du thème de base ; ses modifications ultérieures ne l’écraseront pas.",
    de: "Speichert eine Kopie der Farben und der Typografie des Basisdesigns; spätere Änderungen daran überschreiben sie nicht.",
    es: "Guarda una copia de los colores y la tipografía del tema base; los cambios posteriores en él no la sobrescribirán.",
  },
  opacityField: {
    default: "Image opacity (%)",
    "zh-Hans": "图片不透明度（%）",
    "zh-Hant": "圖片不透明度（%）",
    ja: "画像の不透明度（%）",
    ru: "Непрозрачность изображения (%)",
    fr: "Opacité de l’image (%)",
    de: "Deckkraft des Bildes (%)",
    es: "Opacidad de la imagen (%)",
  },
  opacityHelp: {
    default: "0 hides the image; 100 shows it fully.",
    "zh-Hans": "0 为隐藏图片，100 为完全显示。",
    "zh-Hant": "0 為隱藏圖片，100 為完全顯示。",
    ja: "0 で画像を隠し、100 で完全に表示します。",
    ru: "0 скрывает изображение, 100 показывает его полностью.",
    fr: "0 masque l’image ; 100 l’affiche entièrement.",
    de: "0 blendet das Bild aus, 100 zeigt es vollständig.",
    es: "0 oculta la imagen; 100 la muestra por completo.",
  },
  dimField: {
    default: "Dimming (%)",
    "zh-Hans": "暗度（%）",
    "zh-Hant": "暗度（%）",
    ja: "暗さ（%）",
    ru: "Затемнение (%)",
    fr: "Assombrissement (%)",
    de: "Abdunkelung (%)",
    es: "Oscurecimiento (%)",
  },
  dimHelp: {
    default: "0 leaves the image as is; higher values darken it.",
    "zh-Hans": "0 为不变暗；数值越大，背景越暗。",
    "zh-Hant": "0 為不變暗；數值越大，背景越暗。",
    ja: "0 で画像はそのまま、値を大きくするほど暗くなります。",
    ru: "0 оставляет изображение без изменений; чем больше значение, тем оно темнее.",
    fr: "0 laisse l’image telle quelle ; plus la valeur est élevée, plus elle s’assombrit.",
    de: "0 lässt das Bild unverändert; höhere Werte dunkeln es ab.",
    es: "0 deja la imagen tal cual; los valores más altos la oscurecen.",
  },
  nameInvalid: {
    default: "Enter a name of 1–80 characters",
    "zh-Hans": "请输入 1–80 个字符的名称",
    "zh-Hant": "請輸入 1–80 個字元的名稱",
    ja: "1〜80 文字の名前を入力してください",
    ru: "Введите название длиной от 1 до 80 символов",
    fr: "Saisissez un nom de 1 à 80 caractères",
    de: "Gib einen Namen mit 1–80 Zeichen ein",
    es: "Escribe un nombre de 1 a 80 caracteres",
  },
  nameTaken: {
    default: "A theme with this name already exists",
    "zh-Hans": "已存在同名主题",
    "zh-Hant": "已有同名主題",
    ja: "同じ名前のテーマがすでにあります",
    ru: "Тема с таким названием уже есть",
    fr: "Un thème porte déjà ce nom",
    de: "Ein Design mit diesem Namen gibt es bereits",
    es: "Ya existe un tema con este nombre",
  },
  baseMissing: {
    default: "Select a base theme",
    "zh-Hans": "请选择基础主题",
    "zh-Hant": "請選擇基礎主題",
    ja: "ベーステーマを選んでください",
    ru: "Выберите базовую тему",
    fr: "Choisissez un thème de base",
    de: "Wähle ein Basisdesign",
    es: "Elige un tema base",
  },
  valueRange: {
    default: "Enter a value from 0 to 100",
    "zh-Hans": "请输入 0–100 的数值",
    "zh-Hant": "請輸入 0–100 的數值",
    ja: "0〜100 の値を入力してください",
    ru: "Введите значение от 0 до 100",
    fr: "Saisissez une valeur entre 0 et 100",
    de: "Gib einen Wert von 0 bis 100 ein",
    es: "Escribe un valor de 0 a 100",
  },
  editTheme: {
    default: "Edit theme",
    "zh-Hans": "编辑主题",
    "zh-Hant": "編輯主題",
    ja: "テーマを編集",
    ru: "Изменить тему",
    fr: "Modifier le thème",
    de: "Design bearbeiten",
    es: "Editar tema",
  },
  save: {
    default: "Save",
    "zh-Hans": "保存",
    "zh-Hant": "儲存",
    ja: "保存",
    ru: "Сохранить",
    fr: "Enregistrer",
    de: "Speichern",
    es: "Guardar",
  },
  themeSaved: {
    default: "Theme saved",
    "zh-Hans": "已保存主题",
    "zh-Hant": "已儲存主題",
    ja: "テーマを保存しました",
    ru: "Тема сохранена",
    fr: "Thème enregistré",
    de: "Design gespeichert",
    es: "Tema guardado",
  },
  savedSelectAbove: {
    default: "Saved. Select this theme under Page color above.",
    "zh-Hans": "已保存，可在上方“页面颜色”中选择此主题",
    "zh-Hant": "已儲存，可在上方「頁面顏色」中選擇此主題",
    ja: "保存しました。上の「ページの色」でこのテーマを選べます。",
    ru: "Сохранено. Выберите эту тему выше в поле «Цвет страницы».",
    fr: "Enregistré. Choisissez ce thème ci-dessus dans Couleur de la page.",
    de: "Gespeichert. Wähle dieses Design oben unter „Seitenfarbe“.",
    es: "Guardado. Elige este tema arriba en «Color de página».",
  },
  newImageTheme: {
    default: "New image theme",
    "zh-Hans": "新建图片主题",
    "zh-Hant": "新增圖片主題",
    ja: "新しい画像テーマ",
    ru: "Новая тема с изображением",
    fr: "Nouveau thème avec image",
    de: "Neues Bilddesign",
    es: "Nuevo tema con imagen",
  },
  imageOpacity: {
    default: "Image opacity",
    "zh-Hans": "图片不透明度",
    "zh-Hant": "圖片不透明度",
    ja: "画像の不透明度",
    ru: "Непрозрачность изображения",
    fr: "Opacité de l’image",
    de: "Deckkraft des Bildes",
    es: "Opacidad de la imagen",
  },
  dimming: {
    default: "Dimming",
    "zh-Hans": "暗度",
    "zh-Hant": "暗度",
    ja: "暗さ",
    ru: "Затемнение",
    fr: "Assombrissement",
    de: "Abdunkelung",
    es: "Oscurecimiento",
  },
  imageFile: {
    default: "Image file",
    "zh-Hans": "图片文件",
    "zh-Hant": "圖片檔案",
    ja: "画像ファイル",
    ru: "Файл изображения",
    fr: "Fichier image",
    de: "Bilddatei",
    es: "Archivo de imagen",
  },
  deleteTheme: {
    default: "Delete theme",
    "zh-Hans": "删除主题",
    "zh-Hant": "刪除主題",
    ja: "テーマを削除",
    ru: "Удалить тему",
    fr: "Supprimer le thème",
    de: "Design löschen",
    es: "Eliminar tema",
  },
  themeDeleted: {
    default: "Theme deleted",
    "zh-Hans": "已删除主题",
    "zh-Hant": "已刪除主題",
    ja: "テーマを削除しました",
    ru: "Тема удалена",
    fr: "Thème supprimé",
    de: "Design gelöscht",
    es: "Tema eliminado",
  },
  replaceImage: {
    default: "Replace image",
    "zh-Hans": "更换图片",
    "zh-Hant": "更換圖片",
    ja: "画像を差し替え",
    ru: "Заменить изображение",
    fr: "Remplacer l’image",
    de: "Bild ersetzen",
    es: "Cambiar imagen",
  },
  auto: {
    default: "Auto",
    "zh-Hans": "自动",
    "zh-Hant": "自動",
    ja: "自動",
    ru: "Авто",
    fr: "Auto",
    de: "Auto",
    es: "Automático",
  },
  currentUnavailable: {
    default: "Current theme (unavailable)",
    "zh-Hans": "当前主题（不可用）",
    "zh-Hant": "目前主題（無法使用）",
    ja: "現在のテーマ（利用不可）",
    ru: "Текущая тема (недоступна)",
    fr: "Thème actuel (indisponible)",
    de: "Aktuelles Design (nicht verfügbar)",
    es: "Tema actual (no disponible)",
  },
  pageColor: {
    default: "Page color",
    "zh-Hans": "页面颜色",
    "zh-Hant": "頁面顏色",
    ja: "ページの色",
    ru: "Цвет страницы",
    fr: "Couleur de la page",
    de: "Seitenfarbe",
    es: "Color de página",
  },
  pageColorHelp: {
    default: "Same as Page Color in Reading settings. Auto follows the app theme.",
    "zh-Hans": "与“阅读”设置中的页面颜色是同一项；“自动”跟随应用主题。",
    "zh-Hant": "與「閱讀」設定中的頁面顏色是同一項；「自動」會跟隨應用程式主題。",
    ja: "「読書」設定の「ページの色」と同じ項目です。「自動」はアプリのテーマに従います。",
    ru: "То же, что «Цвет страницы» в настройках «Чтение». «Авто» следует за темой приложения.",
    fr: "Identique à Couleur de la page dans les réglages Lecture. Auto suit le thème de l’application.",
    de: "Dasselbe wie „Seitenfarbe“ in den Einstellungen unter „Lesen“. „Auto“ folgt dem App-Design.",
    es: "Es el mismo ajuste que «Color de página» en Lectura. «Automático» sigue el tema de la app.",
  },
  imageThemes: {
    default: "Image themes",
    "zh-Hans": "图片主题",
    "zh-Hant": "圖片主題",
    ja: "画像テーマ",
    ru: "Темы с изображением",
    fr: "Thèmes avec image",
    de: "Bilddesigns",
    es: "Temas con imagen",
  },
  newTheme: {
    default: "New theme",
    "zh-Hans": "新建主题",
    "zh-Hant": "新增主題",
    ja: "新しいテーマ",
    ru: "Новая тема",
    fr: "Nouveau thème",
    de: "Neues Design",
    es: "Nuevo tema",
  },
  opacityValue: {
    default: "Opacity {value}",
    "zh-Hans": "不透明度 {value}",
    "zh-Hant": "不透明度 {value}",
    ja: "不透明度 {value}",
    ru: "Непрозрачность {value}",
    fr: "Opacité {value}",
    de: "Deckkraft {value}",
    es: "Opacidad {value}",
  },
  dimValue: {
    default: "Dimming {value}",
    "zh-Hans": "暗度 {value}",
    "zh-Hant": "暗度 {value}",
    ja: "暗さ {value}",
    ru: "Затемнение {value}",
    fr: "Assombrissement {value}",
    de: "Abdunkelung {value}",
    es: "Oscurecimiento {value}",
  },
  inUse: {
    default: "In use",
    "zh-Hans": "使用中",
    "zh-Hant": "使用中",
    ja: "使用中",
    ru: "Используется",
    fr: "Utilisé",
    de: "Aktiv",
    es: "En uso",
  },
  empty: {
    default: "No image themes yet. Create one, then select it under Page color above.",
    "zh-Hans": "还没有图片主题。新建后，可在上方“页面颜色”中选择。",
    "zh-Hant": "還沒有圖片主題。新增後，可在上方「頁面顏色」中選擇。",
    ja: "画像テーマはまだありません。作成したら、上の「ページの色」で選べます。",
    ru: "Тем с изображением пока нет. Создайте тему и выберите её выше в поле «Цвет страницы».",
    fr: "Aucun thème avec image pour l’instant. Créez-en un, puis choisissez-le ci-dessus dans Couleur de la page.",
    de: "Noch keine Bilddesigns. Erstelle eins und wähle es dann oben unter „Seitenfarbe“.",
    es: "Aún no hay temas con imagen. Crea uno y elígelo arriba en «Color de página».",
  },
} satisfies Record<string, Localized>;

export type StringKey = keyof typeof STRINGS;

/** Pick a bundle's entry for `locale`: exact tag, then script-aware Chinese, then base language. */
function match(keys: string[], locale: string): string | undefined {
  const requested = locale.toLowerCase();
  const base = requested.split("-")[0];
  const exact = keys.find((candidate) => candidate.toLowerCase() === requested);
  if (exact) return exact;
  // Chinese without a script subtag: zh-CN/zh-SG read Simplified, zh-TW/zh-HK/zh-MO Traditional.
  if (base === "zh") {
    const script = /-(tw|hk|mo|hant)\b/.test(requested) ? "zh-Hant" : "zh-Hans";
    if (keys.includes(script)) return script;
  }
  return keys.find((candidate) => candidate.toLowerCase() === base);
}

export function tr(locale: string, key: StringKey, params?: Record<string, string | number>): string {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  const found = match(Object.keys(translations), locale);
  let text = (found && translations[found]) || fallback;
  for (const [name, value] of Object.entries(params ?? {})) text = text.split(`{${name}}`).join(String(value));
  return text;
}

/** The whole bundle, for copy registered once that the host resolves against the live locale. */
export function localized(key: StringKey): PluginLocalizedText {
  const { default: fallback, ...translations } = STRINGS[key] as Localized;
  return { default: fallback, translations };
}

/** Resolve host- or plugin-supplied `PluginText` (a base theme's name) for `locale`. */
export function resolveText(locale: string, value: PluginText): string {
  if (typeof value === "string") return value;
  const translations = value.translations ?? {};
  const found = match(Object.keys(translations), locale);
  return (found && translations[found]) || value.default;
}

/** A 0–1 fraction as a locale-formatted whole percentage ("40%", "40 %"). */
export function percent(locale: string, fraction: number): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(fraction);
}
