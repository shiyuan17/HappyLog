# HappyLog 0.2 桌面试读版

应用在本机只读打开日志。构建后可离线运行，字体和示例随应用打包。当前支持 TXT、LOG、JSONL 和 NDJSON。查看[第二阶段验证记录](../docs/phase2-report.md)。

## 试读

1. 启动后点「查看示例」，或拖放 [gateway.jsonl](examples/gateway.jsonl) 和 [database.log](examples/database.log)。也可按 Ctrl+O 或 ⌘O 多选文件。
2. 确认 7 行合为 6 条。按时间排列时选中第 4 条，详情应显示数据库文件第 1–2 行、请求 A002 和两行 SQL。该条耗时为 4200 ms。
3. 切换表格、原文、键值和深浅色。用「字段」查看提取值，用「上下文」查看同文件前后各至多 3 条。按 Esc 返回列表，用方向键在页内移动，按 Enter 展开。复制原文包含记录内部的换行。
4. 在「解析规则」里选来源。可调整编码、事件起始正则、命名捕获组、字段路径、时间格式、缺省时区和耗时单位。例如把 `svc=(?P<appId>\w+)` 的 `appId` 映射到服务，或把 `request.id` 映射到 Trace ID。正则采用 Rust regex 语法。预览最多 12 条，检查未匹配的原文后再应用。可在本次会话调回上次规则并重新应用。
5. 点侧栏来源可单独查看，窄窗口用左上角「管理来源」。索引时可取消，已读部分仍可浏览。重新载入从头建立索引。移除来源不删除文件。权限恢复后可再次打开。

## 读取边界

- 默认 UTF-8，按 BOM 识别 UTF-16 LE/BE。GB18030 请手动选择。默认合并缩进堆栈与常见 SQL 续行，误合并时可选择「每行一条」或指定起始正则。JSONL 每行一个对象，坏行显示原文。此版本不拆分顶层 JSON 数组。
- 未指定时区用 UTC，仅有时分秒的时间按 1970-01-01 排列。耗时单位缺失且字段无法推断时显示「—」。原文保留原值。
- 每页最多 64 条。前 8 个来源中，每份至多 2,000,000 字节且不超过 5,000 条时可缓存。当前所选来源均已缓存时按时间排列，无时间的置后。否则按来源及文件内顺序显示，未完成时计数随进度变化。全量检索、筛选和全局排序属于第三阶段。
- 单行输入或合并后 UTF-8 记录超过 1 MiB 时停止该来源并提示。索引每 256 条保存一个位置，极短行会增加索引内存。源文件变动时请重新载入。原文复制未经脱敏。

## 本地运行与构建

安装 Node.js、Rust stable 和对应系统的 Tauri 2 开发依赖。Windows 需要 MSVC 构建工具及 WebView2，macOS 需要 Xcode 命令行工具，Linux 需要 WebKitGTK 4.1 等桌面开发库。保留仓库中的同级 `phase1/`。在 `desktop/` 执行以下命令。

```sh
npm ci
npm run tauri -- dev
```

退出开发窗口后，运行 `npm run tauri -- build` 构建本机应用。macOS 只构建应用可运行 `npm run tauri -- build --bundles app`，输出在 `src-tauri/target/release/bundle/macos/HappyLog.app`。

## 复测

在 `desktop/` 运行。首次使用 Playwright 需要安装 Chromium。

```sh
npx playwright install chromium
npm test
cd src-tauri
cargo test --locked --no-default-features
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked --release --features verify
target/release/happylog ../examples/gateway.jsonl ../examples/database.log
```

`verify` 仅用于测试，会自动操作窗口并输出结果后退出。小样本成功时输出 `A07 OK`。大文件测试在 `desktop/src-tauri/` 运行以下命令，需保持窗口可见约 3 分钟。可把 10 换为 100，先确认磁盘空间足够。每轮使用新文件名，测完可删除生成的文件。

```sh
python3 ../tests/generate.py target/scroll.log --gb 10
target/release/happylog target/scroll.log
```
