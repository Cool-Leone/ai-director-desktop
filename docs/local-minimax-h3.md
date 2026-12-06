# 本地 MiniMax-H3 视频参数

聊天视频设置和分镜视频设置共用项目内的 H3 参数。设置会随项目保存，适用于聊天、逐镜视频、人物站位视频和批量生成；批量生成使用启动时的参数快照。

| 参数 | 默认值 | 规则 |
| --- | --- | --- |
| 视频生成引擎 | SelfLift · 渐进生成 | 可切换 Continuum · 分段生成 |
| 总采样次数 | 5 | SelfLift 为 2～10000；Continuum 为 1～10000 |
| 低分辨率比例 | 0.5 | 0.25～1，界面步进 0.05，仅 SelfLift 使用 |
| 低分辨率采样步数 | 4 | 至少 1 步，且小于总采样次数，仅 SelfLift 使用 |

SelfLift 默认先低分辨率采样 4 步，再高分辨率采样 1 步，总计 5 步。调小总次数时会自动收紧低分辨率步数，至少保留 1 步高分辨率采样。比例同时缩放低分辨率阶段的宽、高，0.5 约为四分之一像素；最终输出仍为所选完整分辨率。此设置不额外开启细节精修。

切换到 Continuum 时禁用并保留低分辨率参数，统一服务任务请求中不发送这些参数；切回 SelfLift 时恢复，并按当前总次数校验。

统一服务按引擎选择 `selflift_t2v` / `continuum_t2v`（无参考图）或 `selflift_r2v-1` / `continuum_r2v-1`（1～9 张参考图）。两张参考图仍使用全能参考工作流。SelfLift 将低分辨率比例和步数分别映射为 `lowres_scale`、`transition_step`，总次数映射为 `steps`；输出宽高不乘以低分辨率比例。旧 Gradio 接口映射到 `unified_engine`、`step`、`lowres_scale`、`transition_step`；若不支持 SelfLift 参数，会在上传和提交前提示更新服务或切换 Continuum。

旧项目缺少新增字段时使用上述默认值，请求参数写入现有请求日志。

验证：`npm.cmd run build`、`node --experimental-strip-types --test tests/gradioVideoSizes.test.mjs`、`cargo test --manifest-path src-tauri/Cargo.toml gradio:: --lib`、`node tmp/verify-h3-browser.cjs`。浏览器和后端 HTTP 测试使用模拟服务，不启动真实视频生成。
