use super::AiConfig;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum StructuredOutput {
    #[default]
    Auto,
    Prompt,
    JsonObject,
    JsonSchema,
}

#[derive(Clone, Copy)]
pub(super) enum Contract {
    Framework,
    Outline,
    OutlineSummary,
    SingleOutline,
}

const OUTLINE_FIELDS: &str = "outline 字符串内依次写本章定位、核心作用、情感强度、伏笔操作、情节张力、本章简述，使用中文冒号分隔标签与内容，情节张力可用星级表示。这六项属于字符串中的正文标签，不能拆成 JSON 字段。";
const JSON_RULES: &str = "只输出一个完整合法的 JSON 对象，不加 Markdown、代码围栏、前后解释或草稿。所有必需字段必须出现且内容非空，不加字段、不重复键、不输出占位项或 title_placeholder。字符串中的英文双引号必须转义，换行写成 \\n；对白优先使用中文引号。输出前检查括号、引号、逗号和字段类型；不得省略内容或截断 JSON。";

fn string_object(fields: &[&str]) -> Value {
    let properties: serde_json::Map<String, Value> = fields
        .iter()
        .map(|field| ((*field).to_owned(), json!({"type":"string"})))
        .collect();
    json!({"type":"object","properties":properties,"required":fields,"additionalProperties":false})
}

impl Contract {
    fn name(self) -> &'static str {
        match self {
            Self::Framework => "story_framework",
            Self::Outline => "chapter_outlines",
            Self::OutlineSummary => "outline_batch_summary",
            Self::SingleOutline => "single_outline",
        }
    }

    pub(super) fn schema(self) -> Value {
        match self {
            Self::Framework => string_object(&[
                "coreSeed",
                "characterSystem",
                "worldview",
                "plotStructure",
                "characterArc",
            ]),
            Self::SingleOutline => string_object(&["title", "outline"]),
            Self::OutlineSummary => string_object(&["summary"]),
            Self::Outline => {
                let item = string_object(&["title", "outline"]);
                json!({"type":"object","properties":{"chapters":{"type":"array","items":item}},"required":["chapters"],"additionalProperties":false})
            }
        }
    }

    pub(super) fn rules(self) -> String {
        let chapter = json!({"title":"第1章 - 雨夜来信","outline":"本章定位：开篇\n核心作用：引出失踪线索\n情感强度：不安\n伏笔操作：留下未署名信件\n情节张力：★★★☆☆\n本章简述：林舟收到来信，决定前往码头。"});
        let (heading, example, details) = match self {
            Self::Framework => ("故事框架返回协议", json!({"coreSeed":"核心种子内容","characterSystem":"角色体系内容","worldview":"世界观内容","plotStructure":"情节架构内容","characterArc":"角色状态内容"}), "五个字段均为字符串，逐项填写完整故事框架。".to_owned()),
            Self::Outline => ("全章节大纲返回协议", json!({"chapters":[chapter]}), format!("chapters 必须严格等于本批要求的章数，每章只出现一次，按本次指定的起止章号连续排列，不缺章、不重章，不重新从第1章编号。示例仅展示一项的结构，实际须返回本批全部章节。{OUTLINE_FIELDS}")),
            Self::OutlineSummary => ("独立大纲摘要返回协议", json!({"summary":"指定 50 章的独立大纲摘要"}), "只返回 summary 字符串，800—1000 字（不计空白），仅覆盖输入范围，不能与其他批次摘要合并。".to_owned()),
            Self::SingleOutline => ("单章节大纲返回协议", chapter, format!("只返回当前章节的 title、outline 两个字符串字段，保留输入标题。{OUTLINE_FIELDS}")),
        };
        format!("【{heading}】\n本次输出格式由程序固定；创作风格和内容要求继续遵守，冲突的排版示例以本协议为准。\n{JSON_RULES}\n唯一返回结构示例：{example}\n{details}")
    }

    // This is set internally by generation commands, never accepted from the UI.
    pub(super) fn config(self, config: &AiConfig) -> AiConfig {
        let mut result = config.clone();
        result.response_format = match config.structured_output {
            StructuredOutput::Prompt => None,
            StructuredOutput::JsonObject => Some(json!({"type":"json_object"})),
            StructuredOutput::Auto | StructuredOutput::JsonSchema => Some(
                json!({"type":"json_schema","json_schema":{"name":self.name(),"strict":true,"schema":self.schema()}}),
            ),
        };
        result
    }

    pub(super) fn system(self, creative_prompt: &str) -> String {
        let creative = match self {
            Self::Outline | Self::SingleOutline => clean_legacy_outline_examples(creative_prompt),
            _ => creative_prompt.to_owned(),
        };
        format!("{creative}\n\n{}", self.rules())
    }
}

// A fallback is allowed only after an explicit request-format rejection, before
// any completion is accepted. Invalid schemas and unrelated API errors stay errors.
pub(super) fn schema_unsupported(status: u16, detail: &str) -> bool {
    if !matches!(status, 400 | 422) { return false; }
    let detail = detail.to_lowercase();
    if detail.contains("invalid schema") || detail.contains("schema validation") { return false; }
    ["response_format", "json_schema", "structured output"].iter().any(|key| detail.contains(key))
        && ["not supported", "does not support", "unsupported", "unknown parameter", "unrecognized request argument",
            "extra inputs are not permitted", "不支持", "无法识别"].iter().any(|reason| detail.contains(reason))
}

// Remove only the old built-in placeholder examples at send time. Saved user
// templates and unrelated creative instructions are never rewritten.
fn clean_legacy_outline_examples(prompt: &str) -> String {
    let mut result = Vec::new();
    let mut in_example = false;
    for line in prompt.lines() {
        let trimmed = line.trim().trim_matches(['"', '“', '”']);
        let is_title = trimmed.starts_with("Title：") || trimmed.starts_with("Title:");
        let is_outline = trimmed.starts_with("Outline：") || trimmed.starts_with("Outline:");
        if is_title || is_outline {
            in_example = true;
            continue;
        }
        if in_example {
            let placeholder = trimmed.is_empty()
                || trimmed.chars().all(|c| c == '.' || c == '…')
                || [
                    "本章定位",
                    "核心作用",
                    "情感强度",
                    "伏笔操作",
                    "情节张力",
                    "本章简述",
                ]
                .iter()
                .any(|label| {
                    trimmed
                        .strip_prefix(label)
                        .and_then(|s| s.strip_prefix(['：', ':']))
                        .is_some_and(|value| {
                            value
                                .chars()
                                .all(|c| c.is_whitespace() || ".…★☆。\"“”".contains(c))
                        })
                });
            if placeholder {
                continue;
            }
            in_example = false;
        }
        result.push(line.to_owned());
    }
    // Only remove the legacy introduction if its examples were actually found.
    let cleaned = result.join("\n");
    if cleaned != prompt && (prompt.contains("Title：") || prompt.contains("Title:")) {
        cleaned
            .replace("回答的格式如下：", "")
            .replace("回答的格式如下:", "")
    } else {
        prompt.to_owned()
    }
}

#[cfg(test)]
mod tests;
