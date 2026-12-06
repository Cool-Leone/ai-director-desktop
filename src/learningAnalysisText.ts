import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import type { Nodes } from "mdast";

const parser = unified().use(remarkParse).use(remarkGfm);

// Convert only Markdown structure; literal punctuation, times and numbers remain text.
export function learningAnalysisPlainText(markdown: string): string {
  const render = (node: Nodes): string => {
    const children = (separator = "") => "children" in node ? node.children.map(child => render(child)).filter(Boolean).join(separator) : "";
    switch (node.type) {
      case "root": case "blockquote": return children("\n\n");
      case "paragraph": {
        const text = children();
        return /^\s*[-*+]\s*$/.test(text) ? "" : text;
      }
      case "heading": case "emphasis": case "strong": case "delete": case "tableCell": return children();
      case "text": case "inlineCode": case "code": case "html": return node.value;
      case "break": return "\n";
      case "thematicBreak": case "definition": return "";
      case "list": return node.children.map((item, index) => {
        const text = render(item);
        return text ? `${node.ordered ? `${(node.start ?? 1) + index}. ` : ""}${text}` : "";
      }).filter(Boolean).join("\n");
      case "listItem": return children("\n");
      case "table": return children("\n");
      case "tableRow": return node.children.map(child => render(child)).join(" | ");
      case "link": {
        const label = children();
        return label === node.url ? label : `${label}（${node.url}）`;
      }
      case "image": return node.alt || node.url;
      default: return children();
    }
  };
  return render(parser.parse(markdown) as Nodes).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
