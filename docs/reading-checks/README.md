# HappyLog 核心工作区验收记录

**结论：核心交互通过现有自动化和 Windows 原生样本测试，未通过完整发布验收。** 10 GB 混合日志的耗时排序超标；字段筛选单次耗时远高于目标。仍需独占机器复测、补齐纯文本和纯 JSONL 测试及人工检查。

## 界面与兼容

- [1440 浅色改造前](before-1440-light.png) / [改造后](after-1440-light.png) · [深色改造前](before-1440-dark.png) / [改造后](after-1440-dark.png)
- [440 浅色改造前](before-440-light.png) / [改造后](after-440-light.png) · [深色改造前](before-440-dark.png) / [改造后](after-440-dark.png)
- [单来源 HTTP 密度测试](http.png)：生产前端 + Playwright 测试数据，不是原型或原生截图。1440 × 900 CSS 像素、100%、默认字号、无筛选和面板，首行 y=140 px，行高 32 px，22 条完整记录。其余对照图来自多来源回归，不用作单文件密度依据。
- 原模式 0/1/2 不变，HTTP 是表格预设；阅读配置保存在 v2 的 view.reading，旧 layout 仍可恢复。用户操作迁移与快捷键见 [桌面使用说明](../../desktop/README.md)。

## 回归结果

| 检查 | 基线 | 本轮 |
| --- | --- | --- |
| npm test（含生产构建） | 63 通过 | 68 通过，53.6 s |
| cargo test --locked --no-default-features | 74 通过 | 70 通过，5 项忽略 |
| cargo fmt --check | — | 通过 |
| cargo clippy --locked --all-targets -- -D warnings | — | 通过 |
| Windows Release + verify，真实 WebView 与 Rust | — | A07、A04/A05/A06、A09/A10/A12、A16 preview 通过 |

原生脚本使用 examples/gateway.jsonl 和 database.log，验证混排、模式切换、主题、定位、分面、排序、全文查询、真实 SQL 与 HTTP 调用、关联证据、导出预览及清除。verify 注入自动化并主动退出，不作交付。生产版构建使用 custom-protocol，不包含该脚本。脚本未实际写出文件，不能替代人工检查导出、工作区文件对话框、拖放、系统窗口按钮、输入法、离线、实时流及 125%/150% DPI。浏览器覆盖 1920、1440、1240、980、760、440 宽度，不代表全部主题、语言、字号与 DPI 的笛卡尔组合均已验收。

## 10 GB 混合日志对照

在 desktop/src-tauri 用相同生成器和 Release 模式运行，两个 LOG 和两个 JSONL，各 2.5 GB，共 2000 万条。基线为本轮修改前，后测为本轮中间构建，后续有字段 kind 补全等调整。两次均通过基准内置的正确性断言。两次运行与其他构建和测试存在重叠，资源竞争和系统缓存未隔离。差值是观测值，不能归因为界面改动。

```powershell
$env:HAPPYLOG_GB='10'
$env:HAPPYLOG_EXTENDED='1'
cargo test --release --locked --no-default-features --test mixed_bench -- --ignored --nocapture
```

| 项目 | 前 | 后 | 判定 |
| --- | ---: | ---: | --- |
| Rust 首页，单次 | 14.28 ms | 37.99 ms | 不代表界面可交互 |
| 未命中全文扫描，5 次中位数 | 7.99 s | 14.11 s | 本次首次 11.58 s，低于 30 s |
| 末尾命中扫描，5 次中位数 | 7.17 s | 14.93 s | 非冷启动 |
| Rust 取消调用，单次 | 3.5 µs | 3 µs | 不代表 UI 反馈 |
| 全量字段处理，单次 | 126.42 s | 224.07 s | +97.65 s |
| DEBUG 零命中，单次 | 115.76 s | 201.45 s | 单次超标，非 P95 |
| ERROR 一条命中，单次 | 251.01 s | 187.72 s | 单次超标，非 P95 |
| 耗时全局降序，单次 | 107.04 s | 138.70 s | 基线即超标，本次再增加 31.66 s；目标 10 s |
| 已索引同请求 P95，100 次 | 16.75 ms | 111.91 ms | Rust 端低于 1 s，不含 WebView 绘制 |

需补测：纯文本、纯 JSONL 和最终版本混合日志，独占环境下各 5 次冷打开和排序，交互各至少 100 样本，采集端到端首屏、取消反馈、滚动帧间隔与峰值常驻内存。查询库文件大小不是进程常驻内存。优先对比缓存命中、全量字段提取和 SQLite 排序各阶段的时间，确认已有瓶颈及新增代价。macOS、Linux、100 GB 仍为发布前检查。
