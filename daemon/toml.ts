import { stringify } from "smol-toml";

const basicString = /"((?:[^"\\]|\\.)*)"/g;

/** Like smol-toml's stringify, but writes strings with line breaks as """ blocks instead of \n escapes. */
export function stringifyToml(value: Parameters<typeof stringify>[0]): string {
  return stringify(value).replace(basicString, (quoted, escaped: string) => {
    if (!/(^|[^\\])(\\\\)*\\n/.test(escaped)) return quoted;
    const lines = escaped
      .replace(/\\([n"])|\\./g, (escape, unescaped) => (unescaped === "n" ? "\n" : (unescaped ?? escape)))
      .replace(/"(?=""|$)/g, '\\"');
    return `"""\n${lines}"""`;
  });
}

/** For each line of a TOML text, whether it starts outside any string, array or inline table, so it can hold a header or a key. */
export function startsOutsideValue(lines: string[]): boolean[] {
  const starts: boolean[] = [];
  let quote = "";
  let depth = 0;
  for (const line of lines) {
    starts.push(quote === "" && depth === 0);
    if (quote.length === 1) quote = "";
    for (let index = 0; index < line.length; index++) {
      const character = line[index];
      if (quote === "") {
        if (character === "#") break;
        if (character === "[" || character === "{") depth++;
        if (character === "]" || character === "}") depth--;
        if (character !== '"' && character !== "'") continue;
        quote = line.startsWith(character.repeat(3), index) ? character.repeat(3) : character;
        index += quote.length - 1;
      } else if (character === "\\" && quote[0] === '"') {
        index++;
      } else if (line.startsWith(quote, index)) {
        while (quote.length === 3 && line[index + 3] === quote[0]) index++;
        index += quote.length - 1;
        quote = "";
      }
    }
  }
  return starts;
}
