/** Text for one line of Markdown that shows as typed: line breaks become a space, and characters
 *  Markdown or HTML would read get a backslash. */
export function inlineText(text: string): string {
  return text
    .replace(/\s*[\r\n]\s*/g, ' ')
    .replace(/[\\`*_[\]<>|~]/g, '\\$&')
    .replace(/&(?=#?\w+;)/g, '\\&');
}

/** As `inlineText`, and nothing at the start of the line can begin a heading, a list, or a rule. */
export function blockLine(line: string): string {
  return inlineText(line)
    .replace(/^(\s*)([#+=-])/, '$1\\$2')
    .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2');
}

/** Each line of `text` as a quoted line, whichever line breaks it uses. */
export function quoteLines(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => (line.trim() ? `> ${blockLine(line)}` : '>'))
    .join('\n');
}
