# MC纹理绘制器
<img width="1333" height="836" alt="2026-11-29_041900" src="https://github.com/user-attachments/assets/a6378eda-9802-4119-8ad1-a259ac6ed960" />

不进游戏就能预览并重绘 **Minecraft Java 版**纹理的本地工具 —— 生物、物品、方块都支持。
Rust 内核 + 本地 Web 界面，**零第三方 Rust 依赖**（zip / deflate / json / png / http 全部自实现）。

> 作者:黑山大叔
> 主页:https://space.bilibili.com/19428259
> github:https://github.com/heiheids

## 它解决什么

Java 版的生物模型**不是**可编辑的模型文件，而是硬编码在客户端 jar 的 Java 类里，
能直接改的只有 PNG 纹理。本工具把模型几何离线烘焙出来做 3D 预览，
你在纹理画布上重绘，保存后写进资源包或直接写回 jar，进游戏即可看到效果。

- **生物**：原版 121 个模型（含变体/幼年体）+ 模组生物。同一个模型类里的多套几何
  （如 `createBodyLayer` / `createBruteLayer`）会分别成为独立条目，避免贴图 UV 套错层。
- **物品 / 方块**：从模型 JSON 装配，支持多贴图方块逐图层切换。
- **点选定位**：点击 3D 模型任意位置，绘制区自动跳到对应纹理像素。

## 快速开始

1. 双击 `启动.bat`（首次会自动 `cargo build --release`）。
2. 浏览器打开 `http://127.0.0.1:4317`。
3. 顶部「文件」填一个 jar 路径，点「打开」（或「浏览…」选文件）。
4. 左侧选生物/物品/方块 → 右侧画布绘制 → 3D 实时更新 → 点「保存到资源包」。

## 界面要点

| 位置 | 作用 |
|---|---|
| 文件 / 浏览… / 打开 | 数据源就是**一个 jar**；不混用原版与模组，所见即所得 |
| 最近打开 | 从历史直接切到某个 jar |
| 生物 / 物品 / 方块 | 三类模型分页，各自独立列表与搜索 |
| UV 分区 | 在纹理上标出每个部件占用的区域（头/身/腿…） |
| 定位标记 | 3D 点选后的方框与圆圈开关；关掉后贴图像素看得更清 |
| 保存到资源包 | 写 PNG 并生成 `pack.mcmeta`（格式号取自 jar 的 `version.json`） |
| 还原此纹理 | 删除资源包里的覆盖文件，恢复原版/模组原貌 |
| 写回 jar | 把改动直接写进已打开的 jar，**写前在同目录留 `xxx.bak-时间戳.jar`** |
| 导出模型 | 导出 `模型JSON + 贴图PNG` 打包 zip（可选贴图） |
| 待机/走路/奔跑/转头 | 程序化动画，按部件名驱动，适用于原版与模组生物 |
| 分割条 | 3D 视图与绘制区之间可拖动，宽度会记住；双击复位 |
| 手形工具 ✋ | 左键直接拖动画面位置；右键拖动随时可用 |

### 绘制区操作

- 左键绘制、右键拖动平移、滚轮缩放（以光标为锚点）
- 工具：铅笔 / 橡皮 / 填充 / 取色 / 手形，快捷键 `B` `E` `G` `I`
- `Ctrl+Z` 撤销、`Ctrl+Y` 重做，笔刷 1–8 px

## 目录结构

```
config.example.json  配置模板（复制为 config.json 后按自己的目录改）
config.json          本机配置（不入库）
启动.bat             一键启动
core/                Rust 内核（零第三方依赖）
  src/inflate.rs     DEFLATE 解压（自实现）
  src/zip.rs         ZIP 解析（自实现）
  src/zipwrite.rs    ZIP 重打包（只重写目标条目）
  src/json.rs        JSON 解析/转义
  src/config.rs      配置与实例发现
  src/models.rs      模型切片与生物索引
  src/mods.rs        模组 jar 扫描、层枚举与纹理配对
  src/baker.rs       调用本机 JDK 烘焙模型
  src/jsonmodel.rs   方块/物品 JSON 模型装配
  src/pack.rs        资源包读写
  src/http.rs        HTTP 服务
  src/routes.rs      API 路由
  build.rs           构建指纹 + 嵌入 exe 图标
web/                 前端（ES 模块，无打包步骤）
  js/main.js         编排
  js/viewer.js       三维装配与点选
  js/editor.js       像素画布与工具
  js/browse.js       列表与搜索
  js/palette.js      配色
  js/i18n.js         多语言
  vendor/three.module.js   three.js（本地内置，不联网）
locales/             语言包（zh-CN / en-US）
java/                反射式模型烘焙器（原版 / 模组）
data/                烘焙产物（vanilla_models.json 等）
assets/app.ico       程序图标
tools/               备份、打包、图标生成、自动化验收脚本
```

## 命令行

```
mobtex.exe serve           启动服务（默认）
mobtex.exe bake            重新烘焙原版模型到 data/vanilla_models.json
mobtex.exe ziptest <jar>   校验解压与 ZIP 实现
mobtex.exe selftest <file> 校验 DEFLATE 实现
```

## 依赖说明

- **外部运行时**：JDK 25（仅用于烘焙模型；`26.x` 的 class 文件版本为 69，旧 JDK 无法加载）。
- **Rust 依赖**：无。zip / deflate / json / png / http 全部自实现。
- **开发期依赖**：`puppeteer-core`，仅用于自动截图与回归测试，不进入程序运行路径。

## 构建

```bash
cd core
cargo build --release          # 产物：core/target/release/mobtex.exe
cargo test --release           # 59 项单元测试
```

打包发布目录（要先生成图标）：

```bash
node tools/make-icon.mjs       # 生成 assets/app.ico（16/24/32/48/64/128/256）
pwsh tools/package.ps1         # 输出到 发布/
```

> 前端与语言包通过 `include_bytes!` 内嵌进 exe，改动 `web/` 或 `locales/` 后需重新构建才会生效。
> `build.rs` 已为这两处加上 `rerun-if-changed`。

## 自动化验收

需要程序已在 `http://127.0.0.1:4317` 运行：

```bash
node tools/accept_singlefile.mjs     # 单文件界面
node tools/accept_source_pan.mjs   <mod.jar>    # 数据源切换与拖动平移
node tools/accept_blocktex.mjs       # 方块贴图与图层切换
node tools/accept_items.mjs          # 物品列表与 3D
node tools/accept_multitex.mjs       # 多贴图方块
```

## 已知限制

- 程序化动画是按部件名归类驱动的通用方案（腿/臂/头/身体/尾巴/翅膀/耳朵），
  不是逐个生物还原原版 `setupAnim`，因此僵尸手臂前伸等**特征姿态不会自动呈现**。
- 物品/方块的点选只能定位到像素，`pickInfo` 里的部件名一律为 `root`
  （机械烘焙的 JSON 模型没有骨骼分区信息）。
- 模组模型里带参数的工厂方法已兼容 `CubeDeformation` / `float` / `boolean` 及其组合；
  若某个生物用非字面量计算坐标，烘焙结果可能与游戏内略有差异。
- 模组自带的贴图若与模型 UV 不匹配（例如某张皮肤少画了下半部分），
  这是模组资源本身的问题，工具无法修正。

## 说明

- 资源包写入位置：`<实例>/resourcepacks/mob-textures/`，不修改 jar 本体。
- 模组纹理同样以资源包覆盖方式生效，路径沿用模组自己的命名空间。
- 修改源码前可运行 `pwsh tools/backup.ps1 -Note "说明"` 生成 `备份/` 快照。

## 许可证

本项目以 **GNU General Public License v3.0 or later** 发布，详见 [LICENSE](LICENSE)。

你可以自由使用、修改、分发，包括商业用途；但分发修改版时必须同样以 GPL-3.0 开源，
并保留原作者署名。本程序不提供任何担保。

Copyright (C) 2026 黑山大叔 (heiheids)
