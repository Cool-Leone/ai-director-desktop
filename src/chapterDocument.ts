import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { RootContent, PhrasingContent } from "mdast";

export type ChapterDocumentKind = "content" | "script";
type Chapter = { title: string; content?: string; script?: string };
export const chapterDocumentLabel = (kind: ChapterDocumentKind) => kind === "content" ? "正文" : "脚本";
export function chapterDocumentName(name: string, kind: ChapterDocumentKind) {
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/, "").slice(0, 100);
  return `${safe || "未命名作品"}_${chapterDocumentLabel(kind)}.docx`;
}
const xml = (text: string) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function run(text: string, properties = "") {
  return `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}${text.split(/\r?\n/).map(line => `<w:t xml:space="preserve">${xml(line)}</w:t>`).join("<w:br/>")}</w:r>`;
}
function inline(nodes: PhrasingContent[], properties = ""): string {
  return nodes.map(node => {
    switch (node.type) {
      case "strong": return inline(node.children, properties + "<w:b/>");
      case "emphasis": return inline(node.children, properties + "<w:i/>");
      case "delete": return inline(node.children, properties + "<w:strike/>");
      case "break": return "<w:r><w:br/></w:r>";
      case "inlineCode": return run(node.value, properties + '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>');
      case "link": return inline(node.children, properties) + run(` (${node.url})`, properties);
      case "image": return run(`${node.alt || "图片"} (${node.url})`, properties);
      case "linkReference": return inline(node.children, properties);
      case "imageReference": return run(node.alt || node.label || node.identifier, properties);
      default: return run("value" in node ? String(node.value) : "", properties);
    }
  }).join("");
}
const paragraph = (body: string, properties = "") => {
  // WordprocessingML requires paragraph properties in schema order.
  const order = ["pStyle", "keepNext", "pageBreakBefore", "numPr", "spacing", "ind", "jc"];
  const entries = [...properties.matchAll(/<w:(\w+)\b[^>]*\/>|<w:(numPr)>[\s\S]*?<\/w:numPr>/g)];
  const unique = new Map(entries.map(entry => [entry[1] || entry[2], entry[0]]));
  return `<w:p><w:pPr>${[...unique].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0])).map(entry => entry[1]).join("")}</w:pPr>${body}</w:p>`;
};

export function buildChapterDocument(chapters: Chapter[], kind: ChapterDocumentKind) {
  const included = chapters.filter(chapter => chapter[kind]?.trim());
  return {
    ...buildTextDocument(included.map((chapter, index) => ({
      title: chapter.title.trim() || `第${chapters.indexOf(chapter) + 1}章`,
      text: chapter[kind] || "", level: 1, pageBreak: index > 0,
    }))),
    count: included.length, skipped: chapters.length - included.length,
  };
}

export type TextDocumentEntry = { title: string; text: string; level: number; pageBreak?: boolean };
export function buildTextDocument(entries: TextDocumentEntry[]) {
  let nextListId = 1;
  let numberingDefinitions = "";
  let numberingInstances = "";
  const blocks = (nodes: RootContent[], context = "", depth = 0, headingOffset = 1): string => nodes.map(node => {
    switch (node.type) {
      case "paragraph": return paragraph(inline(node.children), context);
      case "heading": return paragraph(inline(node.children), `${context}<w:pStyle w:val="Heading${Math.min(6, node.depth + headingOffset)}"/><w:keepNext/>`);
      case "blockquote": return blocks(node.children, context + '<w:ind w:left="480"/><w:spacing w:after="160"/>', depth, headingOffset);
      case "code": return paragraph(run(node.value, '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>'), context);
      case "html": return paragraph(run(node.value), context);
      case "thematicBreak": return paragraph("", context);
      case "list": {
        const id = nextListId++;
        numberingDefinitions += `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="${node.ordered ? node.start ?? 1 : 1}"/><w:numFmt w:val="${node.ordered ? "decimal" : "bullet"}"/><w:lvlText w:val="${node.ordered ? "%1." : "•"}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="480" w:hanging="240"/></w:pPr></w:lvl></w:abstractNum>`;
        numberingInstances += `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
        return node.children.map(item => {
          const children = [...item.children];
          const first = children.shift();
          const prefix = item.checked == null ? "" : run(item.checked ? "☑ " : "☐ ");
          const itemProps = `${context}<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr><w:ind w:left="${480 * (depth + 1)}" w:hanging="240"/>`;
          return paragraph(prefix + (first?.type === "paragraph" ? inline(first.children) : ""), itemProps)
            + (first && first.type !== "paragraph" ? blocks([first], context, depth + 1, headingOffset) : "")
            + blocks(children, context + `<w:ind w:left="${480 * (depth + 1)}"/>`, depth + 1, headingOffset);
        }).join("");
      }
      case "table": {
        const count = Math.max(1, ...node.children.map(row => row.children.length));
        const width = Math.floor(9026 / count);
        const borders = ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:color="D9D9D9"/>`).join("");
        return `<w:tbl><w:tblPr><w:tblW w:w="9026" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array.from({ length: count }, () => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${node.children.map((row, index) => `<w:tr>${index === 0 ? "<w:trPr><w:tblHeader/></w:trPr>" : ""}${row.children.map((cell, column) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${index === 0 ? '<w:shd w:fill="EEF1F4"/>' : ""}<w:vAlign w:val="center"/></w:tcPr>${paragraph(inline(cell.children, index === 0 ? "<w:b/>" : ""), node.align?.[column] ? `<w:jc w:val="${node.align[column]}"/>` : "")}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${paragraph("")}`;
      }
      default: return "";
    }
  }).join("");
  const parser = unified().use(remarkParse).use(remarkGfm);
  const body = entries.map(entry => {
    const tree = parser.parse(entry.text);
    // Resolve reference links before rendering so their targets are preserved.
    const definitions = new Map(tree.children.filter(node => node.type === "definition").map(node => [node.identifier.toLowerCase(), node]));
    const resolve = (nodes: unknown[]) => { for (const value of nodes) {
      const node = value as { type: string; identifier?: string; url?: string; children?: unknown[] };
      if ((node.type === "linkReference" || node.type === "imageReference") && node.identifier) {
        const definition = definitions.get(node.identifier.toLowerCase());
        if (definition) { node.type = node.type === "linkReference" ? "link" : "image"; node.url = definition.url; }
      }
      if (node.children) resolve(node.children);
    } };
    resolve(tree.children);
    return paragraph(run(entry.title), `<w:pStyle w:val="Heading${entry.level}"/><w:keepNext/>` + (entry.pageBreak ? "<w:pageBreakBefore/>" : "")) + blocks(tree.children, "", 0, entry.level);
  }).join("");
  return {
    documentXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
    numberingXml: `<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${numberingDefinitions}${numberingInstances}</w:numbering>`,
  };
}
