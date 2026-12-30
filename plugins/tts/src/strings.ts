/**
 * Plugin copy in every app language. Two ways out:
 *
 *  - `tr(locale, key)` resolves one string now, the same way the host
 *    resolves PluginText (exact tag, then base language, then the English
 *    default). Use it only for copy built at call time.
 *  - `localized(render)` builds a `{ default, translations }` bundle the host
 *    resolves at render time, so the text follows a language switch. Use it
 *    for anything the host keeps after the call returns (voice labels, the
 *    provider label, settings options).
 */
import type { PluginLocalizedText } from "@read-aware/plugin-types";
import type { Vendor } from "./vendors";

/** The app's translation tags; English is each entry's `default`. */
export const TRANSLATION_LOCALES = [
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ru",
  "fr",
  "de",
  "es",
  "ko",
  "pt-BR",
  "it",
  "tr",
] as const;
type TranslationLocale = (typeof TRANSLATION_LOCALES)[number];

type Localized = { default: string } & Record<TranslationLocale, string>;

export const STRINGS = {
  /** The plugin's display name; must equal manifest `name` / `translations.*.name`. */
  pluginName: {
    default: "Read-aloud Voices",
    "zh-Hans": "朗读声音",
    "zh-Hant": "朗讀聲音",
    ja: "読み上げ音声",
    ru: "Голоса для чтения вслух",
    fr: "Voix de lecture",
    de: "Vorlesestimmen",
    es: "Voces de lectura",
    ko: "읽어 주기 음성",
    "pt-BR": "Vozes de leitura",
    it: "Voci di lettura",
    tr: "Okuma sesleri",
  },
  /** The voice provider's name, shown alongside its voices. */
  providerLabel: {
    default: "TTS",
    "zh-Hans": "语音合成",
    "zh-Hant": "語音合成",
    ja: "音声合成",
    ru: "Синтез речи",
    fr: "Synthèse vocale",
    de: "Sprachsynthese",
    es: "Síntesis de voz",
    ko: "TTS",
    "pt-BR": "TTS",
    it: "Sintesi vocale",
    tr: "Konuşma sentezi",
  },
  /** The custom provider's name (the brands keep their own names). */
  vendorCustom: {
    default: "Your server",
    "zh-Hans": "你的服务器",
    "zh-Hant": "你的伺服器",
    ja: "自分のサーバー",
    ru: "Ваш сервер",
    fr: "Votre serveur",
    de: "Dein Server",
    es: "Tu servidor",
    ko: "내 서버",
    "pt-BR": "Seu servidor",
    it: "Il tuo server",
    tr: "Sunucunuz",
  },
  /** The empty-value entry offered at the top of a listed voice catalog. */
  defaultVoice: {
    default: "Default voice",
    "zh-Hans": "默认声音",
    "zh-Hant": "預設聲音",
    ja: "既定のボイス",
    ru: "Голос по умолчанию",
    fr: "Voix par défaut",
    de: "Standardstimme",
    es: "Voz predeterminada",
    ko: "기본 음성",
    "pt-BR": "Voz padrão",
    it: "Voce predefinita",
    tr: "Varsayılan ses",
  },
  /** Read-aloud label descriptor when no voice/model is picked. */
  descriptorDefault: {
    default: "default",
    "zh-Hans": "默认",
    "zh-Hant": "預設",
    ja: "既定",
    ru: "по умолчанию",
    fr: "défaut",
    de: "Standard",
    es: "predeterminada",
    ko: "기본값",
    "pt-BR": "padrão",
    it: "predefinita",
    tr: "varsayılan",
  },
  /** Read-aloud label descriptor for an unconfigured local endpoint. */
  descriptorLocal: {
    default: "local",
    "zh-Hans": "本地",
    "zh-Hant": "本地",
    ja: "ローカル",
    ru: "локальный",
    fr: "local",
    de: "lokal",
    es: "local",
    ko: "로컬",
    "pt-BR": "local",
    it: "locale",
    tr: "yerel",
  },
  /** `{vendor}` — the provider's display name; `{plugin}` — pluginName. */
  keyMissing: {
    default: "{vendor} API key not set — add it in Settings → {plugin}",
    "zh-Hans": "未设置 {vendor} API 密钥，请在设置 → {plugin} 中填写",
    "zh-Hant": "未設定 {vendor} API 金鑰，請在設定 → {plugin} 中填寫",
    ja: "{vendor} のAPIキーが未設定です。設定 → {plugin} で追加してください",
    ru: "Ключ API {vendor} не задан — добавьте его в Настройки → {plugin}",
    fr: "Clé API {vendor} manquante — ajoutez-la dans Réglages → {plugin}",
    de: "{vendor}-API-Schlüssel fehlt — in Einstellungen → {plugin} hinterlegen",
    es: "Falta la clave de API de {vendor}: añádela en Ajustes → {plugin}",
    ko: "{vendor} API 키가 없어요. 설정 → {plugin}에서 추가해 주세요",
    "pt-BR": "Falta a chave de API ({vendor}). Adicione-a em Configurações → {plugin}",
    it: "Chiave API di {vendor} non impostata: aggiungila in Impostazioni → {plugin}",
    tr: "{vendor} API anahtarı girilmemiş. Ayarlar → {plugin} bölümünden ekleyin",
  },
  /** `{vendor}` and `{status}` — a failed synthesis HTTP status. */
  vendorStatus: {
    default: "{vendor} returned {status}",
    "zh-Hans": "{vendor} 返回了 {status}",
    "zh-Hant": "{vendor} 回傳了 {status}",
    ja: "{vendor} が {status} を返しました",
    ru: "{vendor} вернул {status}",
    fr: "{vendor} a renvoyé {status}",
    de: "{vendor} hat {status} zurückgegeben",
    es: "{vendor} devolvió {status}",
    ko: "{vendor} 응답 오류: {status}",
    "pt-BR": "{vendor} retornou {status}",
    it: "{vendor} ha risposto con {status}",
    tr: "{vendor} şu yanıtı verdi: {status}",
  },
  /** `{vendor}` — a 200 response that carries no decodable audio. */
  audioMalformed: {
    default: "{vendor} returned no playable audio",
    "zh-Hans": "{vendor} 未返回可播放的音频",
    "zh-Hant": "{vendor} 未回傳可播放的音訊",
    ja: "{vendor} が再生可能な音声を返しませんでした",
    ru: "{vendor} не вернул воспроизводимое аудио",
    fr: "{vendor} n’a renvoyé aucun audio lisible",
    de: "{vendor} hat keine abspielbaren Audiodaten zurückgegeben",
    es: "{vendor} no devolvió audio reproducible",
    ko: "{vendor}에서 재생할 수 있는 오디오를 받지 못했어요",
    "pt-BR": "{vendor} não retornou áudio que possa ser reproduzido",
    it: "{vendor} non ha restituito audio riproducibile",
    tr: "{vendor} çalınabilir bir ses döndürmedi",
  },
  /** The custom provider needs its endpoint before it can speak; `{plugin}` — pluginName. */
  endpointMissing: {
    default: "Set the custom endpoint URL in Settings → {plugin}",
    "zh-Hans": "请在设置 → {plugin} 中填写自定义端点地址",
    "zh-Hant": "請在設定 → {plugin} 中填寫自訂端點位址",
    ja: "設定 → {plugin} でカスタムエンドポイントのURLを設定してください",
    ru: "Укажите URL своего сервера в Настройки → {plugin}",
    fr: "Définissez l’URL du point de terminaison dans Réglages → {plugin}",
    de: "Die Endpunkt-URL in Einstellungen → {plugin} setzen",
    es: "Configura la URL del endpoint en Ajustes → {plugin}",
    ko: "설정 → {plugin}에서 사용자 지정 엔드포인트 URL을 입력해 주세요",
    "pt-BR": "Defina a URL do endpoint personalizado em Configurações → {plugin}",
    it: "Imposta l’URL dell’endpoint personalizzato in Impostazioni → {plugin}",
    tr: "Sunucunuzun adresini Ayarlar → {plugin} bölümünde girin",
  },
} satisfies Record<string, Localized>;

export type TtsStringKey = keyof typeof STRINGS;

export function tr(locale: string, key: TtsStringKey, params?: Record<string, string | number>): string {
  const bundle: Localized = STRINGS[key];
  const entries = Object.entries(bundle).filter(([candidate]) => candidate !== "default");
  const requested = locale.toLowerCase();
  const base = requested.split("-")[0];
  const match =
    entries.find(([candidate]) => candidate.toLowerCase() === requested) ??
    entries.find(([candidate]) => candidate.toLowerCase() === base);
  let text = match?.[1] ?? bundle.default;
  for (const [name, value] of Object.entries(params ?? {})) {
    text = text.split(`{${name}}`).join(String(value));
  }
  return text;
}

/**
 * A bundle covering every app language, rendered once per locale. `render`
 * receives `"en"` for the default, which `tr` resolves to the English text.
 */
export function localized(render: (locale: string) => string): PluginLocalizedText {
  return {
    default: render("en"),
    translations: Object.fromEntries(TRANSLATION_LOCALES.map((locale) => [locale, render(locale)])),
  };
}

const VENDOR_BRANDS: Record<Exclude<Vendor, "custom">, string> = {
  elevenlabs: "ElevenLabs",
  fishaudio: "Fish Audio",
  openai: "OpenAI",
  mimo: "MiMo",
};

/** A vendor's display name: the brand itself, or the localized custom label. */
export function vendorLabel(locale: string, vendor: Vendor): string {
  return vendor === "custom" ? tr(locale, "vendorCustom") : VENDOR_BRANDS[vendor];
}
