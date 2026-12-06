export type CssProblem = {
  kind: "string" | "brace" | "comment" | "encoding";
  line: number;
  column: number;
  detail: string;
};

export function scanCss(css: string): { ok: boolean; problems: CssProblem[] };
