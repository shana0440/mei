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
