//! Web transports share the API's prompt builders and result validators.
use super::*;
use serde_json::{json, Value};

fn decode<T: serde::de::DeserializeOwned>(input: &Value) -> Result<T, String> {
    serde_json::from_value(input.clone()).map_err(|e| format!("生成参数无效：{e}"))
}

#[tauri::command]
pub(crate) fn prepare_web_generation(command: String, input: Value) -> Result<Value, String> {
    let messages = match command.as_str() {
        "generate_framework" => framework_messages(&decode(&input)?)?,
        "generate_outline" => outline_messages(&decode(&input)?)?,
        "generate_outline_summary" => outline_summary_messages(&decode(&input)?)?,
        "regenerate_outline_chapter" => single_outline_messages(&decode(&input)?)?,
        "generate_chapter_content" => chapter_content_messages(&decode(&input)?)?,
        "generate_chapter_script" => chapter_script_messages(&decode(&input)?)?,
        "chat_with_model" | "chat_local_language" => decode::<AiChatInput>(&input)?.messages,
        _ => return Err("此生成功能暂不支持网页通道。".into()),
    };
    let mut parts = Vec::new();
    let mut images = Vec::new();
    for message in messages {
        let label = match message.role.as_str() {
            "system" => "任务要求",
            "user" => "输入内容",
            "assistant" => "参考回复",
            _ => return Err("消息角色无效。".into()),
        };
        let text = match message.content {
            Value::String(text) => text,
            Value::Array(items) => {
                let mut texts = Vec::new();
                for item in items {
                    match item["type"].as_str() {
                        Some("text") => {
                            texts.push(item["text"].as_str().ok_or("文本内容无效。")?.to_owned())
                        }
                        Some("image_url") => {
                            let url = item["image_url"]["url"]
                                .as_str()
                                .filter(|url| url.starts_with("data:image/"))
                                .ok_or("网页版参考图需为可读取的本机图片。")?;
                            images.push(url.to_owned());
                        }
                        _ => return Err("网页版生成暂不支持此附件类型。".into()),
                    }
                }
                texts.join("\n")
            }
            _ => return Err("生成消息内容无效。".into()),
        };
        if !text.trim().is_empty() {
            parts.push(format!("【{label}】\n{text}"));
        }
    }
    if parts.is_empty() {
        return Err("生成提示词不能为空。".into());
    }
    Ok(json!({"prompt":parts.join("\n\n"),"referenceImages":images}))
}

#[tauri::command]
pub(crate) fn parse_web_generation(
    command: String,
    input: Value,
    text: String,
) -> Result<Value, String> {
    match command.as_str() {
        "generate_framework" => serde_json::to_value(parse_framework_result(&text)?),
        "generate_outline" => {
            let args: OutlineGenerationInput = decode(&input)?;
            let (start, count) = outline_batch_range(&args)?;
            serde_json::to_value(if args.batch_start_chapter.is_none() { parse_outline_result(&text, count)? } else { parse_outline_batch_result(&text, count, start)? })
        }
        "generate_outline_summary" => serde_json::to_value(parse_outline_summary(&text)?),
        "regenerate_outline_chapter" => {
            let args: SingleOutlineGenerationInput = decode(&input)?;
            let mut result = parse_single_outline_result(&text)?;
            result.title = args.chapter_title.trim().to_owned();
            serde_json::to_value(result)
        }
        "generate_chapter_content" => {
            return parse_chapter_content_result(&text);
        }
        "generate_chapter_script"
        | "chat_with_model"
        | "chat_local_language" => {
            let content = if command.starts_with("generate_chapter_") {
                clean_generated_content(&text)
            } else {
                text.trim().to_owned()
            };
            if content.is_empty() {
                return Err("网页未返回有效生成内容。".into());
            }
            Ok(Value::String(content))
        }
        _ => return Err("无法识别原生成功能。".into()),
    }
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn story_input() -> Value {
        json!({"config":{"baseUrl":"https://chat.deepseek.com/","apiKey":"","model":"web"},"systemPrompt":"自定义创作要求", "projectName":"测试作品","coreIdea":"寻找失落的城","genre":"悬疑","chapterCount":2,"minChapterContentWordCount":500,"maxChapterContentWordCount":1000,"guide":"保持伏笔", "frameworkSections":{"coreSeed":"框架上下文"},"chapterTitle":"原章节名","chapterIndex":2,"chapterOutline":"本章大纲","allChapterOutlines":"全部大纲上下文","previousChapterContents":"前文正文上下文","chapterContent":"本章正文上下文","previousContext":"前章大纲上下文","nextContext":"后章大纲上下文","previousChapterContent":"相邻正文上下文","nextChapterContent":"后续正文上下文","previousChapterScript":"相邻脚本上下文","nextChapterScript":"后续脚本上下文"})
    }
    #[test]
    fn web_prompts_share_story_context_and_custom_instructions() {
        let input = story_input();
        for command in [
            "generate_framework",
            "generate_outline",
            "regenerate_outline_chapter",
            "generate_chapter_content",
            "generate_chapter_script",
        ] {
            let output = prepare_web_generation(command.into(), input.clone()).unwrap();
            let prompt = output["prompt"].as_str().unwrap();
            assert!(prompt.contains("自定义创作要求"), "{command}");
            assert!(prompt.contains("测试作品"), "{command}");
            if command == "generate_chapter_content" {
                assert!(prompt.contains("全部大纲上下文"));
                assert!(prompt.contains("前文正文上下文"));
            }
            if command == "generate_chapter_script" {
                assert!(prompt.contains("本章正文上下文"));
                assert!(prompt.contains("相邻脚本上下文"));
            }
        }
    }
    #[test]
    fn chapter_content_prompt_and_parser_share_api_contract() {
        let mut input = story_input();
        input["systemPrompt"] = json!("用户创作风格要求。");
        let prepared = prepare_web_generation("generate_chapter_content".into(), input.clone()).unwrap();
        let prompt = prepared["prompt"].as_str().unwrap();
        assert!(prompt.contains("最近两章完整正文"));
        assert!(prompt.contains("用户创作风格要求"));
        assert!(!prompt.contains("摘要"));
        assert_eq!(parse_web_generation("generate_chapter_content".into(), input.clone(), "实际正文".into()).unwrap(), json!("实际正文"));
        assert!(parse_web_generation("generate_chapter_content".into(), input, " ".into()).is_err());
    }

    #[test]
    fn chapter_request_uses_theme_word_range_and_cleans_only_history() {
        for (min, max) in [(800, 1200), (2000, 2500)] {
            let mut input = story_input();
            input["minChapterContentWordCount"] = json!(min);
            input["maxChapterContentWordCount"] = json!(max);
            input["previousChapterContents"] = json!("“要不要继续写？”\n\n苏青灵收好封签。\n\n本章作为第三卷收束，为下一章铺垫主线。");
            let original = input.clone();
            let prompt = prepare_web_generation("generate_chapter_content".into(), input.clone()).unwrap()["prompt"].as_str().unwrap().to_owned();
            assert!(prompt.contains(&format!("{}～{} 字", min, max)));
            assert!(prompt.contains("“要不要继续写？”"));
            assert!(prompt.contains("苏青灵收好封签。"));
            assert!(!prompt.contains("本章作为第三卷收束"));
            assert_eq!(input, original);
        }
    }
    #[test]
    fn saved_outline_replies_share_repairs_and_explicit_output_rules() {
        let input = story_input();
        let text = r#"{"chapters":[{"title":"第 1 章","outline":"他说"走吧"。"},{"title":"第 2 章","outline":"本章定位：智斗\n 情节张力":"★★★★☆\n 本章简述：成功。"}]}"#;
        let parsed = parse_web_generation("generate_outline".into(), input.clone(), text.into()).unwrap();
        assert_eq!(parsed, serde_json::to_value(parse_outline_result(text, 2).unwrap()).unwrap());
        let single = r#"{"title":"模型标题","outline":"他说"回来"。"}"#;
        let parsed = parse_web_generation("regenerate_outline_chapter".into(), input.clone(), single.into()).unwrap();
        assert_eq!(parsed["title"], "原章节名");
        assert_eq!(parsed["outline"], "他说\"回来\"。");
        for command in ["generate_outline", "regenerate_outline_chapter"] {
            let prepared = prepare_web_generation(command.into(), input.clone()).unwrap();
            assert!(prepared["prompt"].as_str().unwrap().contains(if command == "generate_outline" { "全章节大纲返回协议" } else { "单章节大纲返回协议" }));
        }
    }
    #[test]
    fn structured_outputs_reject_missing_fields_and_wrong_chapter_counts() {
        let input = story_input();
        let one = json!({"chapters":[{"title":"一","outline":"大纲"}]}).to_string();
        assert!(parse_web_generation("generate_outline".into(), input.clone(), one).is_err());
        let empty =
            json!({"chapters":[{"title":"一","outline":""},{"title":"二","outline":"内容"}]})
                .to_string();
        assert!(parse_web_generation("generate_outline".into(), input.clone(), empty).is_err());
        let valid = json!({"chapters":[{"title":"一","outline":"内容一"},{"title":"二","outline":"内容二"}]}).to_string();
        assert_eq!(
            parse_web_generation("generate_outline".into(), input.clone(), valid).unwrap()
                ["chapters"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        let single = json!({"title":"模型改名","outline":"新大纲"}).to_string();
        assert_eq!(
            parse_web_generation("regenerate_outline_chapter".into(), input, single).unwrap()
                ["title"],
            "原章节名"
        );
        assert!(parse_web_generation("generate_framework".into(), json!({}), "{}".into()).is_err());
        assert_eq!(
            parse_web_generation(
                "generate_chapter_content".into(),
                story_input(),
                "```text\n正文\n```".into()
            )
            .unwrap(),
            "正文"
        );
    }
    #[test]
    fn multimodal_prompts_preserve_image_order_and_reject_unreadable_files() {
        let mut input = json!({"config":{"baseUrl":"web","apiKey":"","model":"web"},"messages":[{"role":"user","content":[{"type":"text","text":"参考图生成分镜"},{"type":"image_url","image_url":{"url":"data:image/png;base64,YQ=="}},{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,Yg=="}}]}]});
        let output = prepare_web_generation("chat_with_model".into(), input.clone()).unwrap();
        assert_eq!(
            output["referenceImages"],
            json!(["data:image/png;base64,YQ==", "data:image/jpeg;base64,Yg=="])
        );
        input["messages"][0]["content"][1]["image_url"]["url"] =
            json!("https://example.com/unreadable.png");
        assert!(prepare_web_generation("chat_with_model".into(), input).is_err());
        assert!(prepare_web_generation("generate_test_image".into(), json!({})).is_err());
    }
    #[test]
    fn web_generation_preserves_instructions_and_checks_output() {
        let input = json!({"config":{"baseUrl":"https://chat.deepseek.com/","apiKey":"","model":"web"},"messages":[{"role":"system","content":"仅返回指定格式"},{"role":"user","content":"章节与角色上下文"}]});
        let prepared = prepare_web_generation("chat_with_model".into(), input.clone()).unwrap();
        assert!(prepared["prompt"]
            .as_str()
            .unwrap()
            .contains("仅返回指定格式"));
        assert!(prepared["prompt"]
            .as_str()
            .unwrap()
            .contains("章节与角色上下文"));
        assert!(parse_web_generation(
            "generate_framework".into(),
            input.clone(),
            "不完整回复".into()
        )
        .is_err());
        assert!(parse_web_generation("chat_with_model".into(), input, " ".into()).is_err());
        let valid = json!({"coreSeed":"种子","characterSystem":"角色","worldview":"世界","plotStructure":"情节","characterArc":"变化"}).to_string();
        assert!(parse_web_generation("generate_framework".into(), json!({}), valid).is_ok());
        assert!(parse_web_generation("generate_outline".into(), json!({}), "{}".into()).is_err());
    }
}
