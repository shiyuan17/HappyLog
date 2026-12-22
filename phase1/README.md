# HappyLog 第一阶段验证程序

[技术选型与实测报告](../docs/phase1-report.md) · [原始测量](results/) · [标准样本和预期](fixtures/expected.json)

这里包含两个独立的程序。命令行程序测读盘、精确字节搜索、物理行定位、取消与管道缓存。Tauri 验证窗口在同一个 Rust 读取核心上测原文滚动、前后台通信和标准输入。所有大文件都由脚本就地生成，验证程序无需运行原型、启动网络服务或上传日志。

## 复测环境

以下命令均从项目的 `phase1` 目录执行。使用 Rust 1.95、Cargo、Python 3.11 或更新版本。脚本只用 Python 标准库。桌面端还需要对应平台的 [Tauri 构建依赖](https://v2.tauri.app/start/prerequisites/)。两份 Cargo.lock 分别锁定命令行与窗口依赖。本机依赖已缓存，构建命令可以追加 `--offline`。

```sh
cargo test --locked --release
cargo build --locked --release
python3 -m unittest discover -s tests -v
python3 generate.py quick
python3 bench.py quick quick.jsonl --matrix --rounds 1
```

默认生成 20 MB 混合样本，用于快速检查。脚本拒绝覆盖已有的目录和结果文件。再次运行时请指定新的名称。Windows 下可用 `py -3` 代替 `python3`。如设置了自定义 Cargo 输出目录，需要让脚本中的 BIN 和 APP 指向对应产物。

## 扫描和定位

```sh
python3 generate.py set10 --size 10
python3 bench.py set10 measurements10.jsonl --matrix
python3 generate.py set100 --size 100
python3 bench.py set100 measurements100.jsonl
```

- 10 GB 为 4 份独立文件，100 GB 为 20 份。生成 100 GB 时要求至少 125 GB 可用，每次创建文件前再次检查。两个规模可以分开生成。测试结束后可删除自己指定的数据目录，保留测量结果。生成器不自动清理用户目录。
- 默认 `--layout mixed` 交替写入纯文本和 JSONL。可选 `--layout text` 或 `--layout jsonl`。每对记录分别占 400 和 600 字节，末行有换行符。每个文件和行号组成唯一 trace。额外的 macOS `--size clone100` 使用共享磁盘块，部分 trace 重复，须单独报告。
- 默认每次扫描开两个工作线程，按 1 MiB 读取，每 256 行存一个 64 位位置。每轮用全新进程扫描不存在的词和唯一的尾部标记，非快速模式另测中途取消。五轮后单测一次 ERROR 的精确次数。
- `--matrix` 轮换比较读取块大小、线程数、索引间隔，在 macOS 增加描述符级 F_NOCACHE。逐行索引对 100 GB 样本需要约 1.6 GB 的有效位置数据，建议先在 10 GB 上比较。操作系统缓存会影响结果。
- 每份结果首行为数据集和环境，后续每行为一次进程测量。`config` 依次为块大小 KiB、索引间隔、线程数和缓存模式。间隔 0 只计数。扫描指标为全文件非重叠字节串出现次数，`first` 是第一个命中的文件序号及文件内字节偏移，两者从 0 开始。中途取消的统计标记 `complete=false`。
- `head_ms` 和 `tail_ms` 仅计受限窗口的读取与解码，不含显示。扫描结束另测逐文件中点与末行的字节定位。使用时保持文件不变，当前按打开时长度扫描，不处理轮转、并发替换或跨记录配对。

## 桌面窗口与管道

```sh
cargo build --locked --release --manifest-path desktop/Cargo.toml
python3 window_bench.py pipe pipe.jsonl
python3 window_bench.py set10 window10.jsonl
python3 window_bench.py set100 window100.jsonl
```

窗口自动滚动并退出。分别执行 1 轮 60 秒与 4 轮至少 3 秒的测量，每轮至少 100 帧。保持窗口可见，手动取消会提前结束该轮。仅在首个文件顺序翻页，后台持续扫描全部文件。页面每批取 48 行，接近底部时预取，换页后最多保留两批。请用生成的换行分隔样本复测，窗口不适用于超长行、无换行的完整 JSON 或 XML 文档。

管道脚本先发 10 行，收到首批显示确认后再写入剩余数据，最后一条没有换行。8 MiB 是保留内容的字节上限，另有 100,000 条上限，内存还包括队列、未完行和显示快照。超过整个窗口的一行会清空旧窗口并计入 oversized。验证程序不会把管道原文写入结果文件。

## Windows 本机事件

在 Windows 构建命令行程序后，可在 PowerShell 运行下列只读探针。

```powershell
.\target\release\happylog-probe.exe events Application 5
```

选择至少有 6 条可读历史记录的本机通道。程序订阅已有事件，在第 5 条创建书签，并取得下一条记录作为对照。关闭订阅，用内存中的书签恢复后核对 EventRecordID，只打印验证状态、数量和编号。空通道、记录不足、权限问题或恢复不一致时返回失败。验证时另选一个已知无权访问的通道，确认会报告错误。不要为制造缺口而清除系统日志。跨进程持久化、实时事件延迟与历史覆盖恢复仍需后续验证。

## 样本约定

`fixtures/` 的七个文件覆盖六类来源，其中系统日志分为 Windows 事件 XML 和 Linux Syslog。文件均为合成示例。预期结果独立手工标注，包含错误 JSON、缺单位、并发反序结束、同编号事件和缺失结束标记。测试检查文件结构和部分预期值。后续接入真实日志时保持时间差、标识关联、换行和字段类型，按版本及输出布局记录单独的验证结论。
