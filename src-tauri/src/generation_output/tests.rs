use super::*;
use crate::*;
use std::net::TcpListener;

#[test]
fn cleans_old_examples_but_preserves_custom_creative_requirements() {
    let legacy = "保持悬疑，禁止提前揭示真凶。回答的格式如下：\nTitle：\"第1章 - ...  \"\nOutline：\n\"本章定位：...\n核心作用：...\n情感强度：..\n伏笔操作：...\n情节张力：★★★☆☆\n本章简述：...。\"\nTitle：\"第2章 - ...\"\nOutline：\"...\"\n额外创作要求：保留码头的伏笔。";
    for contract in [Contract::Outline, Contract::SingleOutline] {
        let prompt = contract.system(legacy);
        assert!(!prompt.contains("Title："));
        assert!(!prompt.contains("Outline："));
        assert!(!prompt.contains("回答的格式如下"));
        assert!(prompt.contains("保持悬疑，禁止提前揭示真凶。"));
        assert!(prompt.contains("额外创作要求：保留码头的伏笔。"));
        assert_eq!(prompt.matches("唯一返回结构示例：").count(), 1);
        let example = prompt
            .split("唯一返回结构示例：")
            .nth(1)
            .unwrap()
            .lines()
            .next()
            .unwrap();
        let value: Value = serde_json::from_str(example).unwrap();
        if matches!(contract, Contract::Outline) {
            assert!(value["chapters"].is_array());
        } else {
            assert!(value.get("chapters").is_none());
            assert!(value["outline"].is_string());
        }
        for label in [
            "本章定位",
            "核心作用",
            "情感强度",
            "伏笔操作",
            "情节张力",
            "本章简述",
        ] {
            assert!(prompt.contains(label));
        }
    }
    assert_eq!(
        clean_legacy_outline_examples("自定义要求\n本章定位：危机\n本章简述：保留具体事件"),
        "自定义要求\n本章定位：危机\n本章简述：保留具体事件"
    );
}

fn fixture(reply: Value, stream: bool) -> (String, std::thread::JoinHandle<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut bytes = Vec::new();
        let mut buffer = [0; 4096];
        let header_end = loop {
            let count = socket.read(&mut buffer).unwrap();
            assert!(count > 0);
            bytes.extend_from_slice(&buffer[..count]);
            if let Some(index) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                break index + 4;
            }
        };
        let length = String::from_utf8_lossy(&bytes[..header_end])
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .map(|n| n.trim().parse::<usize>().unwrap())
            })
            .unwrap();
        while bytes.len() < header_end + length {
            let count = socket.read(&mut buffer).unwrap();
            assert!(count > 0);
            bytes.extend_from_slice(&buffer[..count]);
        }
        let body = serde_json::from_slice(&bytes[header_end..header_end + length]).unwrap();
        let text = if reply.is_string() {
            reply.as_str().unwrap().to_owned()
        } else {
            reply.to_string()
        };
        let (mime, response) = if stream {
            (
                "text/event-stream",
                format!(
                    "data: {}\n\ndata: [DONE]\n\n",
                    json!({"choices":[{"delta":{"content":text}}]})
                ),
            )
        } else {
            (
                "application/json",
                json!({"choices":[{"message":{"role":"assistant","content":text}}]}).to_string(),
            )
        };
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
        body
    });
    (base, server)
}

fn story_input(base: &str, mode: &str) -> Value {
    json!({"config":{"baseUrl":base,"apiKey":"fixture-key","model":"fixture","structuredOutput":mode},"projectName":"测试作品","coreIdea":"寻找失落的城","genre":"悬疑","chapterCount":1,"guide":"保持伏笔","previousContext":"无","nextContext":"无","minChapterContentWordCount":1,"maxChapterContentWordCount":1000,"frameworkSections":{"coreSeed":"框架"},"chapterTitle":"第1章 - 来信","chapterIndex":1,"chapterOutline":"查找线索","chapters":[{"id":"original-id","title":"第一章","index":1,"content":"实际正文"}]})
}

fn assert_schema_closed(schema: &Value) {
    if schema["type"] == "object" {
        assert_eq!(schema["additionalProperties"], false);
        let properties = schema["properties"].as_object().unwrap();
        let required = schema["required"].as_array().unwrap();
        assert_eq!(properties.len(), required.len());
        for (key, child) in properties {
            assert!(required.contains(&json!(key)));
            assert_schema_closed(child);
        }
    } else if schema["type"] == "array" {
        assert_schema_closed(&schema["items"]);
    } else {
        assert_eq!(schema["type"], "string");
    }
}

#[test]
fn all_generation_commands_send_the_selected_format_over_http() {
    for mode in ["auto", "prompt", "json_object", "json_schema"] {
        for contract in [
            Contract::Framework,
            Contract::Outline,
            Contract::OutlineSummary,
            Contract::SingleOutline,
        ] {
            let reply = match contract {
                Contract::Framework => {
                    json!({"coreSeed":"种子","characterSystem":"角色","worldview":"世界","plotStructure":"情节","characterArc":"变化"})
                }
                Contract::Outline => {
                    json!({"chapters":[{"title":"1章 - 来信","outline":"大纲内容"}]})
                }
                Contract::OutlineSummary => json!({"summary":"字".repeat(900)}),
                Contract::SingleOutline => json!({"title":"第1章 - 来信","outline":"大纲内容"}),
            };
            let stream = matches!(
                contract,
                Contract::Outline | Contract::OutlineSummary
            );
            let (base, server) = fixture(reply, stream);
            let mut input = story_input(&base, mode);
            if matches!(contract, Contract::OutlineSummary) {
                input["startChapter"] = json!(1);
                input["endChapter"] = json!(50);
                input["chapters"] = json!((1..=50).map(|n| json!({"title":format!("第{n}章"),"outline":"原始大纲"})).collect::<Vec<_>>());
            }
            tauri::async_runtime::block_on(async {
                match contract {
                    Contract::Framework => {
                        generate_framework(serde_json::from_value(input).unwrap())
                            .await
                            .unwrap();
                    }
                    Contract::Outline => {
                        generate_outline(serde_json::from_value(input).unwrap())
                            .await
                            .unwrap();
                    }
                    Contract::OutlineSummary => {
                        generate_outline_summary(serde_json::from_value(input).unwrap()).await.unwrap();
                    }
                    Contract::SingleOutline => {
                        regenerate_outline_chapter(serde_json::from_value(input).unwrap())
                            .await
                            .unwrap();
                    }
                }
            });
            let body = server.join().unwrap();
            assert_eq!(body["stream"], stream);
            let system = body["messages"][0]["content"].as_str().unwrap();
            assert!(system.contains(&contract.rules()));
            assert_eq!(system.matches("唯一返回结构示例：").count(), 1);
            match mode {
                "prompt" => assert!(body.get("response_format").is_none()),
                "json_object" => assert_eq!(body["response_format"], json!({"type":"json_object"})),
                _ => {
                    assert_eq!(body["response_format"]["type"], "json_schema");
                    assert_eq!(body["response_format"]["json_schema"]["strict"], true);
                    assert_eq!(
                        body["response_format"]["json_schema"]["name"],
                        contract.name()
                    );
                    assert_eq!(
                        body["response_format"]["json_schema"]["schema"],
                        contract.schema()
                    );
                    assert_schema_closed(&body["response_format"]["json_schema"]["schema"]);
                }
            }
        }
    }
}

#[test]
fn local_generation_retains_token_settings_and_plain_text_output() {
    let (base, server) = fixture(json!("本地完整正文"), true);
    let mut input = story_input(&base, "json_schema");
    input["config"]["localUnified"] = json!(true);
    input["config"]["apiKey"] = json!("");
    input["config"]["maxTokens"] = json!(8192);
    let result = tauri::async_runtime::block_on(generate_chapter_content(
        serde_json::from_value(input).unwrap(),
    ))
    .unwrap();
    assert_eq!(result, json!("本地完整正文"));
    let body = server.join().unwrap();
    assert_eq!(body["max_tokens"], 8192);
    assert_eq!(body["reasoning_effort"], "none");
    assert!(body.get("response_format").is_none());
}

#[test]
fn structured_setting_never_forces_chat_or_legacy_body_into_json() {
    for legacy_body in [false, true] {
        let (base, server) = fixture(json!("普通文本回复"), legacy_body);
        let mut input = story_input(&base, "json_schema");
        // External callers cannot inject arbitrary response formats.
        input["config"]["responseFormat"] = json!({"type":"json_object"});
        if legacy_body {
            tauri::async_runtime::block_on(generate_chapter_content(
                serde_json::from_value(input).unwrap(),
            ))
            .unwrap();
        } else {
            input["messages"] = json!([{"role":"user","content":"自由对话"}]);
            tauri::async_runtime::block_on(chat_with_model(serde_json::from_value(input).unwrap()))
                .unwrap();
        }
        assert!(server.join().unwrap().get("response_format").is_none());
    }
    let config: AiConfig = serde_json::from_value(
        json!({"baseUrl":"http://localhost/v1","apiKey":"key","model":"test"}),
    )
    .unwrap();
    assert_eq!(Contract::Outline.config(&config).response_format.unwrap()["type"], "json_schema");
}
