# HappyLog 第六阶段验证记录

0.2.0 本地候选包，沿用工程版本。允许内部试用，暂缓正式发布。使用方法见[桌面说明](../desktop/README.md)，验收口径见[验收用例](acceptance.md)。

## 导出与隐私

- A16 已测选中记录、筛选排序后的 130 条跨页结果、TXT 和 JSONL、脱敏预览、显式原值、取消、目标已存在、原文件被替换、实时追加和不完整来源。预览固定来源及结果，写出时核对版本、数量与源文件状态。在目标目录写临时文件，完成后以不覆盖方式提交。
- 列表、详情、上下文、解析预览、分析样本、复制及默认导出共用脱敏逻辑。测试覆盖嵌套 JSON、XML、Cookie 拆分字段、Authorization、参数和控制字符。规则无法保证覆盖自由文本、路径、自定义字段及任意 SQL 字面量。临时副本、查询库和录制可能保留原值。导出前仍应核查。
- A17、A18、A20 部分覆盖。拒绝 XML DTD，超长行停止本来源并保留前面完整记录。测试检查损坏来源与正常来源共存、权限恢复、文件替换及取消。磁盘耗尽、崩溃清理和全部平台权限组合尚未验收。
- 存储面板统计位置索引容量、结构化副本和已完成查询库大小。可释放查询结果及条件，移除来源可释放相应索引和副本。统计不含进程总内存、运行中查询和 SQLite 临时排序峰值。

## 回归与性能

macOS 26.5.2，Apple M5，16 GiB。Rust 格式、Clippy、26 项常规测试及 2 项 Playwright 测试通过。原生测试窗口验证示例的选择、筛选排序、分析、关联、导出预览和清理，并用 1001 条标准输入及事件 XML 复测。系统保存对话框未自动操作，写文件逻辑由 Rust 测试覆盖。

排序结果连续指向同一来源的相邻记录时，分页复用单次读取，遇到不连续位置再定位。以下是发布模式单轮回归，未区分冷热缓存。检索样本每条 500 字节，均分成 20 个文件，固定字符串区分大小写。末尾唯一记录核对来源、行号及 91 秒耗时。

| 数据量 | 无命中 | 仅末尾命中 |
| --- | --- | --- |
| 10 GB | 3.701 秒 | 2.364 秒 |
| 100 GB | 38.012 秒 | 29.142 秒 |

加速输入 1800 万条和 150 万条分别用时 9.342 秒和 0.645 秒，采样保留原文峰值均为 16,776,879 字节。核对尾部序号及接收、保留、淘汰计数。该测试没有测量屏幕延迟。B01–B10 的五轮冷热分组、三平台混合格式、30 分钟实时延迟和 2 小时资源趋势仍需单独验收。

在 `desktop/src-tauri/` 执行以下命令复测。100 GB 测试需预留足够的本机临时空间。

```sh
cargo test --locked --no-default-features --test release
cargo test --locked --release --no-default-features --test query_bench -- --ignored --nocapture
HAPPYLOG_GB=100 cargo test --locked --release --no-default-features --test query_bench -- --ignored --nocapture
cargo test --locked --release --no-default-features --test stream_bench -- --ignored --nocapture
```

## 本地安装包

候选包位于 `desktop/src-tauri/target/release/bundle/phase6/`，构建目录受 Git 忽略。尚未发布到外部。

- macOS ARM64 的 `HappyLog_0.2.0_arm64.pkg` 安装到 Applications。已检查主程序、Info.plist、示例内容和安装清单。应用使用本地 ad hoc 签名，安装包未签名，未做 Apple 公证。
- Windows x64 的 `HappyLog_0.2.0_x64-setup.exe` 由 GNU 工具链和 NSIS 交叉构建，主程序与 WebView2Loader.dll 为 x64。安装脚本包含两个示例，跳过在线引导安装，离线机需预装 WebView2 Runtime。未签名，未在 Windows 实机安装、订阅事件或验证卸载。
- Linux ARM64 的 `HappyLog_0.2.0_arm64.deb` 依赖 WebKitGTK 4.1 和 GTK 3。在 Debian 12 容器断网后，以普通用户在 Xvfb 下通过示例、管道、XML 原生窗口测试。随后安装正式构建配置的 deb，核对示例文件并做 5 秒启动检查。容器缺少无障碍总线，未验证真实桌面的辅助技术和文件选择器。

三个文件都已用同目录的 `SHA256SUMS` 复核。校验值仅用于核对本次构建的文件完整性。
