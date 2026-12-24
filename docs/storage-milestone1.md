# HappyLog 存储实验：第一里程碑

**决策：保留 SQLite 主路径，不启动全面迁移。** DuckDB 值得继续用作按需的批量分析、超预算排序候选；下一步先优化 Rust 分页和重复筛选。两者都不需要把每条日志再写入第二个数据库。

## P0：关键路径

Windows x64，12 逻辑处理器，约 32 GiB 内存，Rust 1.97.1 Release。单文件 100 万条不同的 JSONL，500 B/条，合计 500 MB（十进制）。耗时全部有效且乱序，时间有重复、约 1/91 缺失；服务 2 种，ERROR 约 1%，Trace 每 8 行换一次。生成样本不计时，未清系统文件缓存。五轮交替数据库顺序。下表单位为毫秒，括号内是五轮最慢值。

| 独立实验 | 墙钟中位数（最慢） | 说明 |
| --- | ---: | --- |
| 顺序读 | 89.72（103.81） | 热缓存读取，不等于磁盘标称速度 |
| 识别边界 | 299.44（341.33） | 分块预扫、解码、事件边界及有界通道 |
| 解析后释放 | 2211.32（3105.04） | 同一分块器、解析器；不写库 |
| 解析并写 SQLite | 3650.60（4331.80） | 产品的 32 行批量绑定，含提交，不含索引 |
| 解析并写 DuckDB | 4870.46（5171.35） | Appender 逐行追加，含 flush、checkpoint，不含索引 |
| 现有 HappyLog 查询到脱敏首屏 | 5855.22（6021.33） | 真实 Library，含分组、索引和摘要，不含 WebView |

**不是四段串联时间。** 扫描与消费并行，且真实应用会并发建文件索引。解析实验的进程 CPU 中位数 16.59 秒、墙钟 2.21 秒；消费者仅释放跨线程 Event 等就占 1.49 秒。SQLite 消费者中位 3.31 秒、批间空隙 11.0 毫秒；DuckDB 为 4.33 秒、49.2 毫秒。说明消费者繁忙，不能把它的时间全部算作数据库 I/O。预生成字段绕过 JSON 后，SQLite 写入 1.63 秒，DuckDB 2.44 秒，仍未反转。

单独补测一次含并发负载的队列探针：解析、SQLite、DuckDB 的同线程相邻块间隔累计分别 3.09、19.67、27.31 **工作线程秒**。它含块结束信号的排队和调度，不能等同于锁等待；`send_worker_ms` 仅统计批次发送，单线程时还会包含同步消费。`inter_batch_gap_ms` 是消费端批次间隔，不含首批前和末批后时间。

建议先试工作线程直接生成紧凑字段批次：只投影所需字段、按批复用字符串缓冲、在解析线程释放完整 Event。保留自定义规则、多行、异常编码与动态字段的原路径。先测释放和写端耗时，再决定是否更换通道调度；不要继续堆线程。

## P1：双库对照

SQLite 3.50.2（临时库，journal OFF，文件临时表）与 DuckDB 1.4.4（4 线程），分别设 256 MiB 的 SQLite 页缓存目标和 DuckDB 内存限制；两种设置不等价，也都不是进程 RSS 上限。每个用例独立子进程、配置与临时目录，不读取日常日志或修改用户配额。当行号就是事件号时，两边都使用显式 `line` 作为稳定次序。

| 操作，100 万行 | SQLite 中位数（最慢） | DuckDB 中位数（最慢） | 判断 |
| --- | ---: | ---: | --- |
| 组合条件计数 | 78.52（103.42）ms | 6.40（6.74）ms | 列扫描约快 12.3 倍 |
| 服务、级别分组求和后汇总 | 584.18（680.53）ms | 12.60（15.39）ms | 约快 46.4 倍 |
| 精确 P95 计算 | 79.50（113.30）ms | 33.20（35.78）ms | 约快 2.4 倍 |
| 耗时降序，完整行号文件 | 885.34（1085.36）ms | 140.98（187.10）ms | SQL 对照约快 6.3 倍 |
| 耗时升序，完整行号文件 | 1145.46（1276.79）ms | 125.97（131.47）ms | 空值末尾，时间、行号消除同值歧义 |
| 建索引 | 484.47（580.83）ms | 683.56（730.11）ms | SQLite 有错误和 Trace 部分索引；DuckDB 仅建 Trace ART |
| 建索引后单个 Trace 计数 | 0.112（0.132）ms | 1.685（2.312）ms | SQLite 更快；未强制指定执行计划 |
| 主库文件，索引前 / 后 | 82.03 / 102.25 MB | 11.81 / 32.52 MB | 文件大小中位数，不是总磁盘峰值 |

计数每轮 3 次取中位数，其他项每轮 1 次。组合条件是服务 + 半开时间窗 + 耗时阈值。Trace 连续成组且编号单调，有利于分区跳过，不能代表完全随机的生产 Trace。SQLite 分位数复用产品的精确聚合函数。检验包括计数、分组总和、分位数直方图参考值、每个排序文件的长度、编号范围和严格全序；后者同时排除重复和遗漏。SQL 计数不含摘要、分页、脱敏，SQL 排序不含 UI 和原文读取，不能拿来代替 B03/B05。

补测（单轮、有并发负载）：低基数 Trace（32 种），100 万行，耗时覆盖率 0/1/10/50/100%，双库升降序均核验通过。另以高基数投影字段测试单调行号键、1024 行块内时间乱序和全局时间乱序，SQLite 374/916/1200 ms，DuckDB 72/167/145 ms。单调键是以行号模拟时间递增。另核验最大值和均值，均值按百万分之一毫秒容差比较。

**受限内存**：400 万投影行，96 MiB DuckDB 限制，降序 896 ms、升序 924 ms；内部 profiler 报告临时目录峰值 5.44/6.62 MB，进程采样峰值 158.62 MB。Windows 目录轮询该次读到 0，不可以据此判定未溢写。Profiler 的峰值可能包含当前连接此前的操作。每 20 ms 采样的目录大小和 RSS 都可能漏掉短峰值。取消测试使用有限交叉聚合，每 10 ms 发送中断并验证同连接能继续查询，不等同于 UI 取消或任意建索引阶段可中断。

### 大规模投影字段：容量验证，不是 100 GB 端到端

两档均为全部有耗时、高基数 Trace、512 MiB 数据库参数；已跳过原文读取和 JSON 解析，仍包含生成字段、参数绑定及提交。下表各一次。两亿行任务并发运行，期间有编译与小样本测试，2000 万行两库负载也不同，不以这些单次比值作为迁移门槛。

| 项目 | SQLite | DuckDB |
| --- | ---: | ---: |
| 2000 万行写入 / 索引 | 63.22 / 16.48 s | 58.50 / 13.11 s |
| 2000 万行耗时降序 / 升序 | 48.40 / 39.05 s | 3.41 / 3.34 s |
| 2000 万行组合计数，3 次中位数 | 6176.29 ms | 105.49 ms |
| 2000 万行分组求和后汇总 | 31.49 s | 0.193 s |
| 2000 万行含索引文件 | 2.138 GB | 0.635 GB |
| 2000 万行测试进程 RSS 采样峰值 | 1.144 GB | 0.603 GB |
| 2 亿行写入，不建二级索引 | 488.93 s | 819.96 s |
| 2 亿行主库文件 | 17.452 GB | 2.323 GB |
| 2 亿行写入进程 RSS 采样峰值 | 606 MB | 707 MB |

2000 万行两边完整顺序及中断后查询都通过；2 亿行只验证写入后的条数和行号总和，不验证完整排序。DuckDB 主库小约 7.5 倍，**没有二级索引仍超过默认 2 GiB**。这不是此前 100 GB 重复混合日志那组输入，不可直接对比。尚未执行两亿行双库密集排序、真实 100 GB 非重复原文端到端、冷启动、安装包或原生界面验收。

**下一道决策门槛**：不做常驻双写。用相同投影字段将逐行 Appender 与 Arrow 批写对照，再测从 Rust 交付数据、DuckDB 排序/聚合、返回行号、原文首屏的完整链路。仅当目标操作重复实测至少快 2 倍、结果完全一致、内存和磁盘峰值达标且常用页面退化不超过 5% 时，才考虑局部启用。热 Trace 点查与默认建库继续保留当前路径。

## 高频交互的优化优先级

真实 Library 的 64 行分页，每轮各 100 个位置或交替操作，五轮 P95 的中位数：原序页 5.99 ms、排序页 13.09 ms、交替 ERROR/服务筛选摘要 5.28 ms、其后取首屏 10.60 ms。摘要和取页分别采样，不能相加当作总 P95。Rust 密集排序首次摘要 234.47 ms，重复 3.84 ms；与 SQL 写排列文件的工作量不同。优先减少后续取页成本，而不是让热查询都走 SQL。

### 1. 先做按页复用句柄、合并原文读取

当前 [page_limit](../desktop/src-tauri/src/query.rs) 只合并结果中相邻的原始行，[walk_text](../desktop/src-tauri/src/lib.rs) 每次打开文件、定位并分配 128 KiB 缓冲。排序后 64 行可能对应 64 次打开；缓存排序本身不能消除这些操作。

用相同 100 页散点交替回放，校验脱敏后的 JSON 字节完全相同。单次并发负载实验，单位 ms：

| 固定 500 B 记录 | 读原文 P50 | 解析和构造 JSON P50 | 脱敏 P50 | 全页 P50 / P95 |
| --- | ---: | ---: | ---: | ---: |
| 逐条 walk | 10.35 | 2.34 | 3.65 | 17.43 / 25.56 |
| 每页一次打开，按已知长度定位 | 0.71 | 2.29 | 3.78 | 7.74 / 12.50 |

这是**定长实验上限**，没有 SQL 排名解析，不能把收益全归给文件句柄。生产实现应在查询层保存或按需获取字节结束位置（`end_line` 不是字节结束位置），按 `(source, offset)` 排列页内读取请求，合并附近小区间后恢复显示顺序。先做页内句柄复用，再试跨页有界 LRU；不可依赖下一条命中行的偏移推断长度。保留快照身份、文件变更前后检查、多行、UTF-16、截断和结构化来源回退。验收：真实排序页 P95 至少下降 30%，原序页不退化超过 5%，随机跳页和导出逐行一致。

### 2. 热筛选缓存位图，按需建而非全部常驻

[Groups](../desktop/src-tauri/src/query/groups.rs) 已能跳过整组；混合段仍逐行用组号查表，再建立每 64 行一个的前缀计数。对 2 亿行模拟混合段，ERROR 与服务求交得到 100 万条，交替 5 次，比较每个结果字与前缀：

| 内核 | 中位数 / 最慢 | 一次性代价 |
| --- | ---: | --- |
| 逐行查表并物化 | 193.93 / 195.67 ms | 已有组号 |
| 两份热位图按字 AND 并物化 | 25.50 / 27.02 ms | 431.41 ms、50 MB |

约 7.6 倍仅指该内核，不含分面、SQLite 和首屏。该样本复用约 3 次可摊平预计算。建议按段记录热度，先利用空段/全段哨兵；频繁复用的低基数字段才建 bitmap，稀疏字段用有序局部 ID；允许按字节淘汰。按快照、解析版本、分段和谓词键控，防止追加、轮转或规则变更后错用。先比较 32/64/128 MiB 限额，再决定是否需要 SIMD。

### 3. 一页只做一次排名定位，按需返回详情

[rank_cached](../desktop/src-tauri/src/query.rs) 仍通过 SQLite 标量函数逐行取 `selected_row` 或 `duration_row`。先在 Rust 用一次 `partition_point` 定位页首，随后通过 `trailing_zeros` 和清最低置位迭代 64 个 ID；已排序的排列直接切片。对极稀疏结果加非空块目录，避免长距离扫零。第一版仍使用现有表回查偏移，不立即常驻 2 亿条完整位置表。

回放显示复用句柄后，脱敏和 JSON 构造占主要时间。只返回列表所需字段，详情按需加载；缓存只放已脱敏片段，键包含来源快照、规则和隐私策略版本。高亮、书签及命中标识按当前查询覆盖，导出仍走完整脱敏路径。

### 4. 避免 UI 轮询吞掉内核收益

[Search.jsx](../desktop/src/Search.jsx) 从 4 ms 退避到 80 ms。先测提交、结果就绪、IPC 返回、首个绘制四个时间戳。若完成通知主导，则用带 token 的就绪事件和低频轮询兜底，丢弃过期响应；[VirtualList.jsx](../desktop/src/VirtualList.jsx) 的滚动窗口只预取相邻一页，重复请求合并。验收沿用 [B03/B04/B05/B07](acceptance.md)，不要用引擎时间代替界面时间。

## 如何复测

主工程仅增加非默认的 `storage-lab` 探针特性；[实验项目](../desktop/src-tauri/storage-lab/Cargo.toml) 使用独立锁文件，DuckDB 是该项目自己的可选依赖。Windows 已测试将独立 Release 可执行文件（10,008,064 B）和 `duckdb.dll`（34,179,552 B）放同一目录运行双库用例，无需数据库服务或下载扩展。未断网测试、未做静态链接和 Tauri 安装包验证，不能把 DLL 大小当成实际安装包增量。

从 `desktop/src-tauri` 用新的 PowerShell 会话运行，需 Rust MSVC、Visual Studio C++ 构建工具和可用磁盘空间。先测试小用例。

```powershell
$env:PATH="$HOME/.rustup/toolchains/stable-x86_64-pc-windows-msvc/bin;$env:PATH"
$manifest = 'storage-lab/Cargo.toml'
$env:CARGO_TARGET_DIR = (New-Item -ItemType Directory -Force target/storage-lab).FullName
cargo test --manifest-path $manifest --locked --release --test smoke

$zip = Join-Path $env:CARGO_TARGET_DIR 'duckdb.zip'
$env:DUCKDB_LIB_DIR = Join-Path $env:CARGO_TARGET_DIR 'sdk'
if (!(Test-Path "$env:DUCKDB_LIB_DIR/duckdb.dll")) {
  curl.exe -fLsS https://github.com/duckdb/duckdb/releases/download/v1.4.4/libduckdb-windows-amd64.zip -o $zip
  if ($LASTEXITCODE -or (Get-FileHash $zip).Hash -ne '18184F2D73BF962CB78EEEFB17196D112FCD18B9411B16A3B47CD718693E004C') { throw 'SDK mismatch' }
  Expand-Archive -LiteralPath $zip -DestinationPath $env:DUCKDB_LIB_DIR
}
$env:PATH="$env:DUCKDB_LIB_DIR;$env:PATH"
cargo test --manifest-path $manifest --locked --release --features duckdb-engine --test smoke
cargo build --manifest-path $manifest --locked --release --features duckdb-engine
$exe = Join-Path $env:CARGO_TARGET_DIR 'release/storage-lab.exe'
foreach ($round in 1..5) {
  $cases = if ($round % 2) { 'read,boundary,parse,sqlite,duckdb,app,sqlite-keys,duckdb-keys' } else { 'read,boundary,parse,duckdb,sqlite,app,duckdb-keys,sqlite-keys' }
  & $exe 1000000 100 high 256 $cases
  if ($LASTEXITCODE) { throw "round $round failed" }
}
& $exe 1000000 100 high 256 page
& $exe 200000000 100 high 256 bitmap-keys
foreach ($coverage in 0,1,10,50,100) {
  & $exe 1000000 $coverage low 256 'sqlite-keys,duckdb-keys'
}
& $exe 4000000 100 low 96 duckdb-keys
```

参数依次是行数、耗时覆盖率、Trace 分布、SQL 内存参数（MiB）和用例。每个子进程一行 JSON，字段以 `_ms` 表示毫秒，`p95_ms` 是计算 P95 的耗时，不是延迟的 95 分位数。`wall_ms` 包括该用例的所有操作、校验和释放；单项计时不包含事后顺序校验。`app` 内使用隔离配置的 32 GiB 单库配额；`-keys` 不生成 JSONL，`-load-keys` 只写入和检查行数、行号总和。测试进程只使用合成输入；正常返回后删除临时目录。请勿把生产数据指向该工具。

大样本按需单独执行，建议临时目录所在卷至少空余 40 GB；SQL 内存参数不是磁盘配额。为降低相互干扰，复测优先串行：

```powershell
& $exe 20000000 100 high 512 'sqlite-keys,duckdb-keys'
& $exe 200000000 100 high 512 'sqlite-load-keys,duckdb-load-keys'
```

五轮主实验使用初版计时器；块间隔、内部溢写统计、时间键排序、均值和最大值是之后的单独补测。复测新版会增加额外操作，不要直接比较整个子进程的墙钟。所有数据都是实验测量，不是产品承诺。
