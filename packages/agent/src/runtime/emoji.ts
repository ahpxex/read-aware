/**
 * "Never use emoji" 是产品级绝对禁令（设计系统: editorial restraint）——
 * 在宿主侧确定性执行,不赌模型自觉(低 thinking 档位实测会违禁)。
 * 只剥默认以 emoji 呈现的字符、区域指示符(旗帜)、VS16 与键帽组合符：© ® ™
 * ↔ ▶ ✔ 这类默认按文字显示的符号是书目正文与引文里的正常字符，必须保留
 * (带 VS16 时只去掉 VS16，退回文字形态)。刻意不动 ZWJ —— 阿拉伯语/印地语
 * 等书目正文合法依赖它,剥了会损坏引文。
 */
const EMOJI_PATTERN = /[\p{Emoji_Presentation}\p{Regional_Indicator}\uFE0F\u20E3]/gu;
export function stripEmoji(text: string): string {
  return text.replace(EMOJI_PATTERN, "");
}
