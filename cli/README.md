# HappyLog CLI · Linux 无桌面日志阅读器

直接在服务器、SSH 或容器的终端中运行。与桌面程序都叫 `happylog`，但这是独立的 Linux 二进制，不启动窗口、Web 服务或 Tauri。复用 HappyLog 的 Rust 日志解析、查询谓词、脱敏、SQL/HTTP 分析与聚类。

## 安装

在 GitHub Actions 的 **Linux CLI** 工作流选择对应系统的构建产物，解开下载的 ZIP 后执行：

```sh
tar xzf happylog-x86_64-unknown-linux-musl.tar.gz
sha256sum -c SHA256SUMS
./happylog --version
mkdir -p "$HOME/.local/bin"
install -m 755 happylog "$HOME/.local/bin/happylog"
```

将 `$HOME/.local/bin` 加入 PATH，或直接运行 `./happylog`。x86_64 建议选 musl 静态版本；GNU 版本提供 x86_64 和 aarch64，需兼容构建环境的 glibc。无需桌面运行时。可离线复制到目标机器，不要求 root。

## 常用命令

```sh
happylog app.log
happylog /var/log/myapp/ gateway.log
happylog -f -n 200 app.log
happylog -f -n 0 app.log worker.log
docker logs -f myapp 2>&1 | happylog
kubectl logs -f my-pod | happylog
journalctl -u nginx -f | happylog
happylog app.log --level ERROR,WARN --grep timeout --since 30m
happylog app.log --regex 'timeout|exception' --plain
happylog app.log --query 'duration >= 1000ms' --redact --json > slow.jsonl
happylog app.log --stats
happylog database.log --analyze sql
happylog gateway.jsonl --analyze http
happylog app.log --analyze clusters
```

- stdout 是终端、有控制终端且 TERM 不是 dumb 时自动显示全屏 TUI。键盘与标准输入分离。SSH 直接执行时加 `ssh -t host 'happylog -f app.log'`。用 `--tui` 强制要求可交互环境。
- stdout 被重定向或没有控制终端时默认输出纯文本。也可指定 `--plain` 或 `--json`（逐行 JSON，含来源、位置、原文和解析字段）。多来源纯文本不加前缀，需要区分来源时用 JSON。诊断写入 stderr。输入错误返回非零状态，零命中不视为错误。
- `--grep`、`--regex` 默认忽略大小写，二选一。不同筛选条件取交集。时间窗口以启动时间为准，支持 s/m/h/d，不带时区按 UTC 解析，无时间记录不匹配。`--query` 支持条件表达式，不支持聚合管道。
- `--stats` 在输入结束后统计符合条件的物理行数及各级别数。`--analyze` 仅用于静态文件，使用共享引擎的事件边界、临时索引和脱敏策略，输出 JSON 分组摘要（聚类仅返回首批分组）。分析统计不等同于物理行统计。

## 键盘

| 按键 | 操作 |
| --- | --- |
| ↑ ↓ 或 k j，PgUp / PgDn，g / G | 移动、翻页、跳到当前已读范围首尾 |
| ← →，w，z | 横向滚动、换行、隐藏或恢复识别到的续行 |
| /，n / N | 输入文字查找，不隐藏其他行，跳到下一个或上一个命中 |
| f，Tab，Enter | 筛选面板内 Tab 切换级别，输入包含词，可追加空格和 !排除词 |
| e / E，t | 下一个或上一个 ERROR / FATAL，切换当前 Trace ID |
| b，B，Tab | 切换临时书签、只看书签、切换来源 |
| Enter，↑ ↓，Esc | 打开详情、滚动、关闭。支持 JSON 缩进 |
| F，空格，Ctrl+L | 恢复跟随、暂停或恢复显示、临时清屏 |
| r 或 Esc，?，q | 重置交互条件、帮助、退出；Ctrl+C 直接退出 |

按 `:` 后可输入 `query duration > 500ms`、`level WARN,ERROR`、`trace A002`、`time 2026-01-02T02:21:07Z`（从头定位首条不早于该时刻的记录）、`goto 42`（按当前结果序号）、`clear`、`reset`、`wrap`、`follow`、`q`。不执行 Shell。重置不取消启动参数。

## 边界

- 浏览与流式输出按 UTF-8 物理行读取，非法字节替换显示，单行上限 1 MiB，超限报错。目录递归读取 log、txt、jsonl、ndjson，不追踪目录内符号链接。只处理启动时发现的文件。压缩文件可先解压到管道。
- 静态浏览按读取顺序建立内存位置索引，内存随行数增长，要求原文件稳定。首屏无需等索引完成，计数与跳转以已读部分为准。超大文件建议用 `-n` 或流式输出。
- `-f` 默认先取各文件末尾 200 行再跟随，`-n 0` 只接收新行。尾部定位发生在筛选前，行号从读取起点算起，offset 是文件字节位置。保持句柄读取追加内容，遇到截短或换文件时从头读取；两次检查间发生的快速截短重写、轮转后继续往旧文件写入可能遗漏。跟随时未完成行等到换行才发布。管道由上游控制历史长度。
- 跟随与管道阅读在暂停时继续接收，所有实时来源合计最多保留 50,000 行或 16 MiB 正文，先到先淘汰；状态栏显示淘汰量。书签不持久化。普通文件使用 `-f` 启动才能跟随。
- 默认阅读和脚本输出可能含敏感数据。`--redact` 在筛选后、输出前尝试遮盖敏感字段，不保证识别自由文本或文件名中的信息。输出文本会清理控制符并统一换行，不是字节级备份。

## 从源码构建及验证

在仓库的 `cli/` 中使用稳定版 Rust、C 编译工具链和 Python 3.11+（仅测试），无需 npm。

```sh
cargo build --release --locked
cargo test --locked
python3 tests/terminal.py target/release/happylog
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
```

x86_64 Linux 上安装 musl-tools 并执行 `rustup target add x86_64-unknown-linux-musl` 后，可用 `cargo build --locked --release --target x86_64-unknown-linux-musl`。
