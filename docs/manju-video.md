# 漫剧创作视频 API

> 内置预设「漫剧创作」已下线，不再出现在设置列表中；旧配置随应用启动迁移清除，对应 API Key 一并清理。
> 如仍需使用该接口：设置 → AI 服务 → 视频 API → 点「新建服务商」，接口格式选「漫剧创作」，再填写 API Key。
> 底层实现保留，用于历史请求日志中的任务恢复与下载。

- 默认模型：Seedance 2.0 · 720P · 线路01，代码 `mj-video-seedance-2-0-720p-r01`。
- 文档：https://hk-api.yuansucang.cn/open-api/docs/ 。文档指定的标准 API 根地址为 `https://mj.yuansucang.cn/open-api/v1`，设置中允许修改。
- `/models?details=1` 获取视频目录；`/models/{code}` 在提交前确认当前能力和报价版本；`/wallet` 查询余额。以上操作不会创建生成任务。
- `/generations` 使用 JSON、Bearer API Key、报价版本、UUID 请求号及相同的 Idempotency-Key；`/tasks/{id}` 每 12 秒查询，最长等待两小时。
- 支持聊天、分镜和站位视频入口。首版支持文字与图片参考；视频、音频参考暂未接入。分辨率由模型决定。
- 时长、比例、图片数量与字节上限以模型详情为准。分镜自动时长读取镜头标题后向上匹配可用秒数，超出上限报错；手动时长必须精确匹配。
- 本地图片使用纯 Base64 对象并保持顺序；已有公开 HTTPS 图片地址可以直接提交。请求超过模型或平台上限时提示压缩、减少图片，首版未启用分步上传。
- 首次没有缓存报价或价格变化时确认费用。后端提交前再次检查报价版本；过期报价不会自动重试或更换线路。
- 原请求和任务号保存在应用数据目录 `manju-requests`，不包含 API Key。提交结果未知时从日志恢复原请求；已知任务号时只查询和下载。恢复必须使用原凭据，切换模型不会改变原任务模型。
- `review` 继续等待；明确失败显示错误。成功结果立即保存本机，下载不携带平台 API Key；过期链接只重新查询原任务一次，不重新创建付费任务。
- 设置页生成测试同样支持从首页请求日志恢复并预览；项目任务在原项目日志恢复并归档。

验证命令：

```powershell
npm.cmd run build
node --experimental-strip-types --test tests/manjuVideo.test.mjs tests/storyboardDuration.test.mjs tests/videoReferencePrompt.test.mjs tests/requestLogs.test.mjs
$env:CARGO_HOME="$PWD\.cargo-home"
cargo test --manifest-path src-tauri/Cargo.toml manju::tests --lib
node tmp/verify-manju-browser.cjs
```

浏览器验证及 Rust HTTP 流程测试使用本地模拟服务，不消耗真实 API 余额。
