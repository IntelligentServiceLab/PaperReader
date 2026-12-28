export const MAX_CHAT_QUOTE_LEN = 500;
export const DEFAULT_QUOTE_QUESTION = '请进一步详细解释上述内容';

/** 将 AI 回复内划选的文本规整空白并截断至上限长度，用于引用追问。 */
export function normalizeSelectedQuote(
  raw: string,
  maxLen: number = MAX_CHAT_QUOTE_LEN
): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).trimEnd()}…`;
}

/** 将引用的 AI 回复片段格式化为 Markdown 引用块，并拼装用户追问文本。 */
export function formatQuoteFollowupQuestion(quote: string, userInput: string): string {
  const cleanedQuote = quote.trim();
  const question = userInput.trim() || DEFAULT_QUOTE_QUESTION;
  if (!cleanedQuote) return question;
  const blockquote = cleanedQuote
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
  return `${blockquote}\n\n${question}`;
}
