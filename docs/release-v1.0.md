# HappyLog v1.0.0 发布与验收

## 版本与兼容性

| 阶段 | 交付 |
| --- | --- |
| v0.3 | 本地文件、归档、解析预设、脱敏、实时录制、书签和工作区 |
| v0.4 | 虚拟列表、布局、分屏、结构化预览、时钟校正与高亮 |
| v0.5 | 条件表达式和管道、动态分面、瀑布图、指标趋势、对比和排障报告 |
| v1.0 | 多标签会话、单实例与关联、最近记录、双语设置、命令面板、按需扩展源、可选 AI 和三平台发布门禁 |

保留工作区 v2 与既有命令。每个标签有独立来源、实时缓冲和查询，切换不停止接收；关闭会丢弃临时内容并回收进程。需要保存的静态会话请分别保存为 .happylog。安装后用系统「打开方式」分别测试 .log、.evtx、.happylog；再启动应聚焦原窗口且原标签不被替换。Windows 事件通道读取权限与打开导出文件不同。

## 使用与数据边界

1. Ctrl/⌘+Shift+P 搜索「全局设置」或 Global Settings，语言、字体、显示时区立即应用。缓存路径留空使用系统临时目录，指定时必须存在。默认 2048 MiB 配额按单个查询库、单次粘贴或单个归档计算，归档仍有 2 GiB 总量、512 MiB 单项硬限制。并发任务、SQLite 内部临时空间和系统缓存需另留余量。实时上限按流计算，默认 50000 行、16 MiB，先达到者触发淘汰。
2. 默认配置位于系统配置目录的 happylog 子目录。可用 HAPPYLOG_CONFIG_DIR 指向隔离目录。settings.json 与 recent.json 通过同目录临时文件原子替换。最近记录最多 20 条；移除不会删除文件。恢复默认会清除已保存密钥，不清除历史；脱敏自定义项在本次运行生效。
3. 「扩展日志源」只检查本机可执行文件。Docker 需运行中引擎；Kubernetes 使用当前上下文，可限定命名空间及容器；Linux 输入 systemd unit，macOS 输入 log predicate（仅新事件），Windows 用事件订阅。SSH 从 ~/.ssh/config 或 HAPPYLOG_SSH_CONFIG 读取普通 Host 别名，先在本机建立主机信任并配置密钥，再选择别名、浏览目录并填写文件路径。刷新与接入可能连接远端；没有自动发现网络或密码框。暂停只冻结显示，停止外部来源则需重新接入。
4. AI 关闭时无模型请求。安装并自行准备 Ollama 模型 qwen2.5-coder:7b 或配置可信 OpenAI 兼容服务（建议 HTTPS、根地址或 /v1、自备 Key）。密钥保存在本机明文配置中，限制目录访问权限；更换服务时清除旧密钥。不要把凭据写入 URL 或模型名称。助手可处理规则、查询、异常；先去 ANSI 并强制遮盖内置和自定义敏感项，再截取前 24000 字符。手工检查系统指令、预览、端点与模型，未识别的业务信息需自行删除。确认仅限本次预览，有效期 10 分钟，提交前再次脱敏，目标或文本变化需重新预览。禁止重定向；错误不回显服务响应。模型结果经解析器或表达式校验，不自动执行。

## 安装包与签名

Windows 用户优先使用 `nsis/*-setup.exe`。双击后仅显示一个中文窗口，点击「立即安装」后自动安装到当前用户目录（升级沿用原目录），成功后启动 HappyLog。若应用正在运行，先保存并退出，再点「重试」。企业部署可使用中文 MSI 或直接调用 EXE 的 `/S` 静默模式。

Windows 构建机需要 .NET Framework 4.x 的 `csc.exe` 和 WPF。`src-tauri/installer/setup.nsh` 在打包时编译并嵌入界面，交互入口调用同一 EXE 的 `/S /HLUI /R`，由 Tauri 执行安装；单独使用 `/S` 不显示自定义页面或启动应用，`/P` 保持原有被动模式。安装界面使用系统自带的 .NET Framework（Windows 10/11），不依赖 WebView2。NSIS 使用 LZMA 压缩。EXE 和 MSI 均设为 `webviewInstallMode: {"type":"skip"}`，不捆绑、下载、安装或更新运行时；发布流程检查两种安装脚本和各包 10 MiB 体积上限。

Windows 应用在创建窗口前本地检测 WebView2（界面使用 `100dvh`、容器查询和 `color-mix()`，运行时最低主版本为 111）。仅用户选择「前往安装」才打开[微软官方下载页](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)。离线部署须另备 Evergreen 独立安装程序。安装后「重新检测」继续本次启动，选择退出不回滚 HappyLog 安装。

发布前在干净的 Windows 虚拟机执行以下检查，不要在日常工作机上运行静默安装测试：

1. 无 WebView2 且断网时，分别验证 EXE、`/S` 和 MSI 安装成功；交互安装自动启动时只有应用提示缺少环境。验证退出、重新检测、离线安装运行时后继续打开原文件。
2. 有运行时时验证覆盖升级、运行中重试、快捷方式、文件关联、卸载。确认安装前关闭窗口不写入程序目录。
3. 用新用户数据目录及保存过深色主题的目录分别录屏冷启动，检查首个可见帧没有空白窗口。验证启动中再次打开文件不提前显示窗口，正常显示后可聚焦。模拟脚本无法加载，确认约 15 秒后显示原生错误提示，关闭后退出。

从仓库根进入 desktop，保留同级 phase1。安装 Node 22、Rust stable、Tauri 2 系统依赖和 Chromium。Windows PowerShell 先执行 `$env:PATH += ";$env:USERPROFILE\.cargo\bin"`。不要给验证构建签名或发布 verify 版本。

```sh
npm ci
npx playwright install chromium
npm run build
npm test
cd src-tauri
cargo fmt --check
cargo test --locked --no-default-features
cargo clippy --locked --all-targets -- -D warnings
cd ..
```

[release.yml](../.github/workflows/release.yml) 支持手动试构建和 v* 标签发布。测试门禁通过后分别在三个原生 runner 上打包。产物位于 src-tauri/target/release/bundle，上传为 Actions artifacts；仅版本匹配的标签在三平台全部成功后生成含 SHA256SUMS 的 GitHub Release 草稿。仅向受信任的发布工作流提供签名 Secrets；不配置证书时仅生成未签名或临时签名的测试包。

- **Windows**：安装 MSVC、Windows SDK、WebView2。运行 `npm run tauri -- build --bundles nsis,msi -- --locked`。将带私钥的 PFX 的 Base64 和密码分别设为 WINDOWS_PFX_BASE64、WINDOWS_PFX_PASSWORD。流水线导入 CurrentUser/My，按指纹使用 SHA-256 和时间戳签名，验证 EXE、MSI 的 Get-AuthenticodeSignature 为 Valid，最后删除导入证书和临时材料。
- **macOS**：安装 Xcode CLI，运行 `npm run tauri -- build --bundles app,dmg -- --locked`。将 Developer ID Application 的 p12 Base64、密码、完整签名身份分别配置为 APPLE_CERTIFICATE、APPLE_CERTIFICATE_PASSWORD、APPLE_SIGNING_IDENTITY。公证另外配置 APPLE_ID、APPLE_PASSWORD（专用密码）、APPLE_TEAM_ID。Tauri 执行签名和公证；核对 codesign --verify --deep --strict、xcrun stapler validate 和干净机器 Gatekeeper 启动结果。
- **Ubuntu 22.04**：按工作流安装 WebKitGTK 4.1、AppIndicator、librsvg、patchelf、FUSE 等；运行 `npm run tauri -- build --bundles appimage,deb -- --locked`。检查 deb 包内容、安装/卸载和桌面关联；AppImage 赋予执行权限后在干净环境启动。
- **人工放行**：下载草稿全部资产，核对 SHA-256、签名、公证与架构，再做离线冷启动、单实例、文件关联、异常退出与升级回退测试。缺签名、性能证据或平台验证时保持草稿，记录阻塞项。

## A01–A20 正确性清单

使用 [验收规范](acceptance.md) 的固定样本、参考计数和 P0/P1 判据。每项记录平台、版本、输入、预期、实测和证据；未跑不是通过。

- [ ] A01 编码、多行与异常；A02 数组、JSONL 坏行、XML；A03 EVTX 对照与 Windows 通道。
- [ ] A04 查找、筛选及非法正则；A05 组合条件、分面和时间段；A06 全局与次级排序、缺失值。
- [ ] A07 三种视图、键盘与深浅主题；A08 UUID 聚类和样本回查；A09 SQL 单位与未确认语句。
- [ ] A10 路由、单位映射；A11 区间冲突与并发配对；A12 同请求、时间重叠与证据返回。
- [ ] A13 暂停、1000 条新增及 100 条命中；A14 分片写入、轮转和截断；A15 积压、恢复与淘汰。
- [ ] A16 脱敏、固定导出范围和取消；A17 损坏、外部实体、超长输入和权限；A18 同名、重复路径和时区。
- [ ] A19 扫描中切换查询无串扰；A20 重开时追加、替换与空间不足。

## B01–B10 性能清单

在独立测试机、专用空临时盘上从 desktop/src-tauri 执行，先确认至少能容纳输入、索引及排序临时副本。在隔离配置中为大库调高缓存配额（如 32768 MiB），另测默认配额耗尽时的错误行为。下列为 POSIX Shell 示例，Windows 用 PowerShell 设置同名环境变量。长测不在日常测试门禁内。

```sh
for gb in 10 100; do
  export HAPPYLOG_GB="$gb"
  cargo test --release --locked --no-default-features --test query_bench -- --ignored --nocapture
  cargo test --release --locked --no-default-features --test analysis_bench -- --ignored --nocapture
  HAPPYLOG_EXTENDED=1 cargo test --release --locked --no-default-features --test mixed_bench -- --ignored --nocapture
done
cargo test --release --locked --no-default-features --test stream_bench -- --ignored --nocapture
```

引擎基准不能代替真实 GUI、冷启动和持续负载。按 [验收规范](acceptance.md) 在各平台分开记录 CPU、内存、磁盘、OS、数据分布、缓存冷热、重复次数、P95、峰值和原始结果。每轮校验计数、尾部哨兵和排序参考清单；关闭应用后清理本轮临时数据，禁止提交日志。下表为目标，非本次实测。

| 编号 | 10 GB / 100 GB 核验目标 |
| --- | --- |
| B01 | 首屏可操作 ≤2 / 3 s，另记全部来源就绪时间 |
| B02 | 无命中全文 ≤30 / 300 s，再测仅末尾命中 |
| B03 | 0%、1%、50% 字段筛选 P95 ≤200 / 500 ms，另报准备与计数 |
| B04 | 三视图各滚动 60 s，帧间隔 P95 ≤20 ms，取消反馈 ≤250 ms |
| B05 | 首次耗时排序 ≤10 / 60 s，核对 Top 20、跨页、缺失值 |
| B06 | 1 万条/s × 30 min，500 B/条，显示 P95 ≤500 ms；5 万条/s 突发 30 s，核对序号和恢复 |
| B07 | 基础浏览 RSS ≤1.5 / 3 GiB；100 GB 临时空间建议 ≤30 GB；另报 2 h 趋势 |
| B08 | 异常总数与 SQL、请求各 Top 20 ≤60 / 600 s |
| B09 | 跨文件关联首屏 P95 ≤1 s，回查、返回及未建索引时间另记 |
| B10 | 100 GB 分 20×5 GB、1000×100 MB、单文件三组；分别核对正确性、取消与资源 |
