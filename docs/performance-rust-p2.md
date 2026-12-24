# Rust P2：原序翻页、原生窗口与 100 GB 搜索

## 分页对照

沿用 [P1 的 app 用例](performance-rust-p1.md)，重新交替运行 `p1r2` 与 `p2` 各五轮。Windows x64，Release，100 万行非重复 JSONL，500 MB，每页 64 行。未清空系统文件缓存。单次操作取五轮中位数，分页和交替筛选取每轮 100 次的 P95 再取五轮中位数。单位 ms。

| 操作 | P1 | P2 | 耗时变化 |
| --- | ---: | ---: | ---: |
| 首次查询至统计和脱敏首屏 | 4903.81 | 4011.30 | −18.2% |
| 原序翻页 P95 | 5.764 | 2.302 | −60.1% |
| 交替筛选至摘要 P95 | 3.680 | 3.628 | −1.4% |
| 交替筛选后首屏取页 P95 | 1.562 | 1.634 | +4.6% |
| 首次耗时排序至摘要 | 280.91 | 249.21 | −11.3% |
| 同方向再次排序至摘要 | 4.004 | 3.434 | −14.2% |
| 耗时排序后翻页 P95 | 7.150 | 4.306 | −39.8% |

原序翻页 P95 五轮范围为 4.675–9.066 → 1.914–2.650 ms，排序后为 5.113–15.503 → 3.323–4.964 ms。交替筛选后取页多数命中缓存，P95 略有回退。采样峰值 RSS 中位数 131.04 → 131.34 MB，进程 CPU 时间中位数 24.39 → 19.38 秒。未改排序算法，排序差异不能直接归因于本次改动。

一次 P1 定长离散回放 `100000 100 high 256 page` 中，复用句柄时读取、解析及 JSON 构造、脱敏、编码的 P50 分别为 0.487、1.422、2.369、0.155 ms。这只是定位热点的模拟，不是正式分页或原生交互时间。

- 解析时借用字段名和字段值，生成事件时才复制需要留存的字符串。
- 没有额外匹配规则时，纯 ASCII 且无控制符、无键值和 XML 分隔符、无认证头候选的字符串直接保留。非 ASCII、自定义正则、可选隐私规则和可疑文本仍走完整检查。静态查询未命中缓存的行按同一份策略处理，32 行起用 Rayon 并行脱敏。
- 普通表格传输时，相同且至少 32 字节的消息、原文和 `fields.message` 不重复发送，由前端恢复。只比较脱敏后的值。`app` 用例调用 Rust 完整行接口，不计入这项传输优化。

## Windows 原生窗口

`verify` 版在 WebView2 通用表格上，使用 8000 行、1,142,893 字节的 JSONL，连续模拟 100 次 PageDown，逐页校验首行编号和消息。窗口全程可见，P50 **30.5 ms**、P95 **47.6 ms**、最大 **70.9 ms**。从 JS 派发按键到首次观察到目标 DOM 后的下一次动画帧，包含帧等待，不是物理按键到屏幕像素的精确时间。只测 P2 一轮，未做原生 P1 对照。不能与 500 MB 引擎用例直接相减。

复测时先在 `desktop` 运行 `npm.cmd run build`，再从 `desktop/src-tauri` 执行以下命令。使用独立配置和 WebView 数据目录，确保没有已运行的 HappyLog 实例。

```powershell
$env:HAPPYLOG_CONFIG_DIR=(New-Item -ItemType Directory -Force target/storage-lab/p2-tests).FullName
$env:WEBVIEW2_USER_DATA_FOLDER=(New-Item -ItemType Directory -Force target/storage-lab/p2-webview).FullName
$fixture=Join-Path $env:HAPPYLOG_CONFIG_DIR 'happylog-pages-bench.jsonl'
node -e "require('fs').writeFileSync(process.argv[1],Array.from({length:8000},(_,index)=>JSON.stringify({level:'INFO',service:'demo',message:'request '+(index+1)+' '+ 'x'.repeat(70),tag:'test'})).join('\n')+'\n')" $fixture
cargo build --locked --release --bin happylog --features verify --target-dir target/storage-lab/p2-native
& target/storage-lab/p2-native/release/happylog.exe $fixture
```

## 100 GB 搜索

运行 [query_bench](../desktop/src-tauri/tests/query_bench.rs) 一轮，20 个独立文件，每个 5 GB，合计 2 亿条 500 字节的高度重复文本。大小写敏感固定串无命中 **118.37 秒**，末行唯一命中 **109.66 秒**，并核对第 20 个文件、第 1000 万行和耗时字段。测试含生成、取消检查、两次查询及清理共 350.09 秒。已确认临时目录清空。原生版构建与部分测试时间重叠，系统缓存未隔离。仅验证全文搜索，不代表 100 GB 全量解析、建库或密集排序。

```powershell
$env:TEMP=(New-Item -ItemType Directory -Force target/storage-lab/p2-large).FullName
$env:TMP=$env:TEMP
$env:HAPPYLOG_GB=100
cargo test --locked --release --no-default-features --test query_bench -- --ignored --nocapture
```

常规 Rust 测试 85 项通过、6 项默认忽略，100 GB 用例另跑。Clippy（无默认特性，lib 和 tests）、格式检查、桌面二进制检查、`git diff --check` 通过。桌面 `npm.cmd test -- --workers=1` 通过 76 项。

下一步用同一份输入分别记录原生窗口请求、IPC 返回、React 提交和动画帧时间，再决定是否预取相邻页。另行测量高基数 100 GB 数据建库前应先验证临时空间和单库配额。
