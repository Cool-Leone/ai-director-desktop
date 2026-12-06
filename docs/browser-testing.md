# 浏览器选择

项目的 DeepSeek 独立浏览器，以及 `tests/`、`tmp/` 中的浏览器自动化脚本统一使用 Microsoft Edge。没有安装 Edge 时显示明确错误，不回退到其他浏览器。

Node 脚本通过 `scripts/edge-browser.cjs` 查找 Edge；应用后端使用相同的安装位置顺序：Program Files (x86)、Program Files、LocalAppData。

如果 Edge 安装在自定义目录，可在启动开发程序或运行测试前设置：

```powershell
$env:AIDY_EDGE_EXECUTABLE = 'D:\Apps\Microsoft\Edge\Application\msedge.exe'
```

Playwright 仍通过 `chromium` 驱动启动 Edge，因为 Edge 使用 Chromium 内核；代码中的 `chromium` 不表示使用 Google Chrome。

该调整用于统一浏览器选择，不修改 Windows 账户锁定策略和 Codex 权限确认设置。
