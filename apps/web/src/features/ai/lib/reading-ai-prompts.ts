import { READING_AI_ACTIONS, type ReadingAiAction } from "@read-aware/core";

const prompts: Record<string, Record<ReadingAiAction, string>> = {
  en: {
    explainSelection:
      "Explain the selected passage in plain language, using its context and distinguishing ambiguity from fact.",
    defineTerm: "Define the selected word or phrase as used in this passage, including its meaning in context.",
    translate: "Translate the selected passage into English, preserving its meaning and tone.",
    summarizeChapter:
      "Summarize chapter {{chapter}} of this book. Read the chapter itself, not just the visible page. Focus on this chapter’s key points.",
  },
  "zh-Hans": {
    explainSelection: "请结合上下文，用通俗语言解释所选段落，并区分确定含义与可能的理解。",
    defineTerm: "请解释所选词语在这段文字中的含义和用法。",
    translate: "请将所选段落翻译成简体中文，保留原意和语气。",
    summarizeChapter: "请总结本书第 {{chapter}} 章，阅读全文而不只是当前可见页面，重点概括本章要点。",
  },
  "zh-Hant": {
    explainSelection: "請結合上下文，用淺白語言解釋所選段落，並區分確定含義與可能的理解。",
    defineTerm: "請解釋所選詞語在這段文字中的含義和用法。",
    translate: "請將所選段落翻譯成繁體中文，保留原意和語氣。",
    summarizeChapter: "請總結本書第 {{chapter}} 章，閱讀全文而不只是目前可見頁面，重點概括本章要點。",
  },
  ja: {
    explainSelection: "選択した文章を文脈に沿ってわかりやすく説明し、確かな意味と解釈の可能性を区別してください。",
    defineTerm: "選択した語句の、この文章での意味と用法を説明してください。",
    translate: "選択した文章を、意味と語調を保って日本語に翻訳してください。",
    summarizeChapter:
      "この本の第{{chapter}}章を、表示中のページだけでなく章全体を読んで要約してください。この章の要点に集中してください。",
  },
  de: {
    explainSelection:
      "Erkläre die ausgewählte Passage verständlich im Kontext und unterscheide sichere Aussagen von möglichen Deutungen.",
    defineTerm: "Definiere das ausgewählte Wort oder die Wendung in ihrem Kontext.",
    translate: "Übersetze die ausgewählte Passage ins Deutsche und bewahre Bedeutung und Ton.",
    summarizeChapter:
      "Fasse Kapitel {{chapter}} dieses Buches zusammen. Lies das ganze Kapitel, nicht nur die sichtbare Seite. Konzentriere dich auf die Kernaussagen dieses Kapitels.",
  },
  es: {
    explainSelection:
      "Explica el pasaje seleccionado con claridad y en su contexto, distinguiendo los hechos de las posibles interpretaciones.",
    defineTerm: "Define la palabra o expresión seleccionada según su significado en este contexto.",
    translate: "Traduce el pasaje seleccionado al español, conservando su significado y tono.",
    summarizeChapter:
      "Resume el capítulo {{chapter}} de este libro. Lee el capítulo entero, no solo la página visible. Céntrate en los puntos clave de este capítulo.",
  },
  fr: {
    explainSelection:
      "Explique le passage sélectionné simplement et dans son contexte, en distinguant les faits des interprétations possibles.",
    defineTerm: "Définis le mot ou l'expression sélectionné selon son sens dans ce contexte.",
    translate: "Traduis le passage sélectionné en français, en préservant son sens et son ton.",
    summarizeChapter:
      "Résume le chapitre {{chapter}} de ce livre. Lis le chapitre entier, pas seulement la page visible. Concentre-toi sur les points clés de ce chapitre.",
  },
  ru: {
    explainSelection:
      "Объясни выделенный отрывок простыми словами с учётом контекста, отделяя факты от возможных толкований.",
    defineTerm: "Объясни значение выделенного слова или выражения в данном контексте.",
    translate: "Переведи выделенный отрывок на русский язык, сохранив смысл и тон.",
    summarizeChapter:
      "Подведи итог главы {{chapter}} этой книги. Прочитай всю главу, а не только видимую страницу. Сосредоточься на главных идеях этой главы.",
  },
  ko: {
    explainSelection:
      "선택한 구절을 문맥에 맞게 쉬운 말로 설명해 줘. 확실한 사실과 해석이 갈릴 수 있는 부분은 구분해 줘.",
    defineTerm: "선택한 단어나 표현이 이 구절에서 어떤 뜻으로 쓰였는지, 문맥 속 의미를 포함해 풀이해 줘.",
    translate: "선택한 구절을 뜻과 어조를 살려 한국어로 번역해 줘.",
    summarizeChapter:
      "이 책의 {{chapter}}장을 요약해 줘. 지금 보이는 페이지만이 아니라 장 전체를 직접 읽고, 이 장의 핵심 내용에 집중해 줘.",
  },
  "pt-BR": {
    explainSelection:
      "Explique o trecho selecionado em linguagem simples, usando o contexto dele e distinguindo o que é ambíguo do que é fato.",
    defineTerm:
      "Defina a palavra ou expressão selecionada como é usada neste trecho, incluindo o significado no contexto.",
    translate: "Traduza o trecho selecionado para o português brasileiro, preservando o sentido e o tom.",
    summarizeChapter:
      "Resuma o capítulo {{chapter}} deste livro. Leia o capítulo em si, não só a página visível. Concentre-se nos pontos principais deste capítulo.",
  },
  it: {
    explainSelection:
      "Spiega il passaggio selezionato con parole semplici, tenendo conto del contesto e distinguendo ciò che è certo da ciò che è ambiguo.",
    defineTerm:
      "Definisci la parola o l’espressione selezionata così come è usata in questo passaggio, compreso il significato che assume nel contesto.",
    translate: "Traduci in italiano il passaggio selezionato, conservandone il significato e il tono.",
    summarizeChapter:
      "Riassumi il capitolo {{chapter}} di questo libro. Leggi il capitolo intero, non solo la pagina visibile. Concentrati sui punti chiave di questo capitolo.",
  },
  tr: {
    explainSelection:
      "Seçili pasajı bağlamını göz önünde tutarak sade bir dille açıkla; kesin olanı yoruma açık olandan ayır.",
    defineTerm: "Seçili kelimeyi ya da deyimi bu pasajda kullanıldığı gibi, bağlamdaki anlamını da vererek tanımla.",
    translate: "Seçili pasajı anlamını ve tonunu koruyarak Türkçeye çevir.",
    summarizeChapter:
      "Bu kitabın {{chapter}}. bölümünü özetle. Yalnızca görünen sayfayı değil, bölümün kendisini oku. Bu bölümün ana noktalarına odaklan.",
  },
};

function promptsIn(locale: string): Record<ReadingAiAction, string> {
  const language = prompts[locale]
    ? locale
    : locale.startsWith("zh")
      ? locale.includes("Hant") || locale.includes("TW")
        ? "zh-Hant"
        : "zh-Hans"
      : locale.split("-")[0]!;
  return (prompts[language] ?? prompts.en)!;
}

export function readingAiPrompt(locale: string, action: ReadingAiAction, chapterIndex?: number) {
  return promptsIn(locale)[action].replace("{{chapter}}", String((chapterIndex ?? 0) + 1));
}

/** Whether `text` is what one of the app's own actions asked, of any chapter, and not the reader's words. */
export function isReadingAiPrompt(locale: string, text: string): boolean {
  const own = promptsIn(locale);
  return READING_AI_ACTIONS.some((action) => {
    const [before, after] = own[action].split("{{chapter}}");
    return after === undefined
      ? text === before
      : text.startsWith(before!) &&
          /^\d+$/.test(text.slice(before!.length, text.length - after.length)) &&
          text.endsWith(after);
  });
}
