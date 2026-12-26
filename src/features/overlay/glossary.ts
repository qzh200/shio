export interface GlossaryPair { source: string; target: string }
/** 解析术语表文本：每行一条，接受 `=>`、`=`、`,` 或制表符分隔，忽略空行与 `#` 注释。 */
export function parseGlossary(text: string): GlossaryPair[] {
  const pairs: GlossaryPair[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const sep = [ "=>", "=", ",", "\t" ].find((candidate) => line.includes(candidate));
    if (sep === undefined) continue;
    const index = line.indexOf(sep);
    const source = line.slice(0, index).trim();
    const target = line.slice(index + sep.length).trim();
    if (source.length === 0 || target.length === 0) continue;
    pairs.push({ source, target });
  }
  return pairs;
}
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** 按术语字面量（大小写不敏感、长词优先）切分文本，返回带命中标记的片段。 */
export function splitByTerms(text: string, terms: string[]): Array<{ text: string; match: boolean }> {
  const unique = [...new Set(terms.map((term) => term.trim()).filter((term) => term.length > 0))].sort((a, b) => b.length - a.length);
  if (unique.length === 0 || text.length === 0) return [{ text, match: false }];
  const pattern = new RegExp(`(${unique.map(escapeRegExp).join("|")})`, "gi");
  return text.split(pattern).map((part, index) => ({ text: part, match: index % 2 === 1 })).filter((part) => part.text.length > 0);
}
