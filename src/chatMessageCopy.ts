import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Root, RootContent, PhrasingContent, ListItem, TableRow, TableCell } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);
type MarkdownNode = Root | RootContent | PhrasingContent | ListItem | TableRow | TableCell;

function plainText(node: MarkdownNode): string {
  switch (node.type) {
    case "text":
    case "inlineCode": return node.value;
    case "code": return `${node.value}\n\n`;
    case "break": return "\n";
    case "image":
    case "imageReference":
    case "html":
    case "definition":
    case "thematicBreak": return "";
    case "paragraph":
    case "heading":
    case "blockquote": {
      const body = node.children.map(plainText).join("").replace(/\n+$/, "");
      return body ? `${body}\n\n` : "";
    }
    case "list": return node.children.map((item, index) => {
      const marker = node.ordered ? `${(node.start ?? 1) + index}. ` : "• ";
      const checkbox = item.checked == null ? "" : item.checked ? "☑ " : "☐ ";
      const body = checkbox + item.children.map((child) => plainText(child).replace(/\n+$/, "")).join("\n");
      return marker + body.replace(/\n/g, `\n${" ".repeat(marker.length)}`);
    }).join("\n") + "\n\n";
    case "table": return node.children.map((row) => row.children.map((cell) => cell.children.map(plainText).join("")).join("\t")).join("\n") + "\n\n";
    default: return "children" in node ? node.children.map(plainText).join("") : "";
  }
}

export function chatMessageCopyText(text: string, user: boolean, markdown = false): string {
  if (user || markdown) return text;
  return plainText(parser.parse(text)).replace(/^\n+|\n+$/g, "");
}
