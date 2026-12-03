<h1 align="center">dsh-synapse</h1>

<p align="center">
  <strong>把 AI 对话，展开成一张思考地图。</strong><br>
  DeepSeek Harness 的可视化对话工作台 · 会话、追问与分支，一眼看清
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-synapse"><img src="https://img.shields.io/npm/v/dsh-synapse?style=flat-square&logo=npm&logoColor=white&label=npm&color=cb3837" alt="npm 最新发布版本"></a>
  <a href="https://www.npmjs.com/package/dsh-synapse"><img src="https://img.shields.io/npm/dm/dsh-synapse?style=flat-square&logo=npm&logoColor=white&label=downloads%2Fmonth&color=ea580c" alt="npm 最近一个月下载量"></a>
  <a href="https://www.npmjs.com/package/dsh-synapse"><img src="https://img.shields.io/npm/dt/dsh-synapse?style=flat-square&label=downloads%20total&color=2563eb" alt="npm 累计下载量"></a>
</p>

<p align="center">
  <a href="https://github.com/liangmianya/dsh-synapse/stargazers"><img src="https://img.shields.io/github/stars/liangmianya/dsh-synapse?style=flat-square&logo=github&logoColor=white&label=stars&color=f59e0b" alt="GitHub Stars"></a>
  <a href="https://github.com/liangmianya/dsh-synapse/forks"><img src="https://img.shields.io/github/forks/liangmianya/dsh-synapse?style=flat-square&logo=github&logoColor=white&label=forks&color=8b5cf6" alt="GitHub Forks"></a>
  <a href="https://github.com/liangmianya/dsh-synapse/graphs/contributors"><img src="https://img.shields.io/github/contributors/liangmianya/dsh-synapse?style=flat-square&label=contributors&color=0f766e" alt="GitHub 贡献者数量"></a>
  <a href="https://github.com/liangmianya/dsh-synapse/commits/main"><img src="https://img.shields.io/github/last-commit/liangmianya/dsh-synapse/main?style=flat-square&label=last%20commit&color=0891b2" alt="main 分支最近更新时间"></a>
</p>

<p align="center">
  <a href="https://github.com/liangmianya/dsh-synapse/actions/workflows/main-tests.yml"><img src="https://github.com/liangmianya/dsh-synapse/actions/workflows/main-tests.yml/badge.svg?branch=main&style=flat-square" alt="main 分支测试状态"></a>
  <a href="package.json"><img src="https://img.shields.io/node/v/dsh-synapse?style=flat-square&logo=node.js&logoColor=white&label=Node.js" alt="Node.js 最低版本要求"></a>
  <a href="#快速安装"><img src="https://img.shields.io/badge/DSH-%3E%3D%200.1.7--rc.2-0f766e?style=flat-square" alt="DeepSeek Harness >= 0.1.7-rc.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/liangmianya/dsh-synapse?style=flat-square&label=license&color=10b981" alt="MIT 开源许可证"></a>
</p>

<p align="center">
  <a href="https://www.dshplugin.store/category/web-ui"><img src="https://img.shields.io/badge/DSH%20Plugins-listed-2563eb?style=flat-square" alt="已收录于 DSH Plugins 的 Web UI 分类"></a>
  <a href="https://deepseekserver.com/zh/resources/dsh-synapse/"><img src="https://img.shields.io/badge/Awesome%20DeepSeek%20Harness-listed-8b5cf6?style=flat-square&logo=awesomelists&logoColor=white" alt="已收录于 Awesome DeepSeek Harness"></a>
</p>

<p align="center">
  <a href="#快速安装">快速安装</a> ·
  <a href="#功能亮点">功能亮点</a> ·
  <a href="docs/zh-CN/README.md">中文指南</a> ·
  <a href="docs/en/README.md">English guide</a> ·
  <a href="https://github.com/liangmianya/dsh-synapse/issues">反馈与建议</a>
</p>

一次研究、几条方案、反复追问——对话越深入，越需要看清每一步从哪里来、又走向哪里。

Synapse 把同一工作区中的会话、追问和分支组织成一张可浏览、可拖拽、可缩放的地图。你可以沿着卡片回顾思路，在任意历史回答上开出分支，再回到 DSH 原生对话继续。

![Synapse 会话地图：链条、分支和右侧详情](docs/images/synapse-map.jpg)

<p align="center"><sub>会话链条、派生分支与整轮详情，在同一张画布上查看。</sub></p>

## 功能亮点

| 能力 | 你可以怎样用 |
|---|---|
| 🗺️ 对话地图 | 把连续追问、分支和不同会话放到同一张画布上，顺着连线回顾思路。 |
| 🎯 聚焦与折叠 | 专注选中会话及其派生分支，收起暂时不看的内容；切换范围时保持镜头、缩放和卡片位置。 |
| 🌿 原生分支 | 从历史回答尝试另一条路线，卡片按 DSH 原生 fork 关系连接。 |
| 💬 快捷追问 | 选中回答中的文字直接带入新追问，常用补充词也可以自己编辑。 |
| 🔄 双向同步 | 在地图或 DSH 原生对话中切换会话，当前上下文保持一致。 |
| 🧰 折叠工具过程 | 工具调用与结果收进对应回答；卡片保留「工具 N」入口，需要时再查看。 |
| 📖 整轮详情 | 点卡片在右侧阅读完整回答、工具过程，并继续追问、开分支或打开 DSH。 |
| ✋ 自由布局 | 拖拽卡片、平移和缩放画布；顶部视图开关也能拖动、记忆位置、双击复位。 |
| 🗂️ 一致归档 | 地图与 DSH 侧栏共用同一份归档集合。 |

**适合这些时刻**

- **对比方案**：从同一个问题开出不同分支，保留各自的探索路径。
- **回顾研究**：沿着会话链条找到关键回答，聚焦当前主题、折叠无关内容。
- **继续追问**：点开一轮回答、带上选中的文字，在原有会话里继续推进。

DSH 原生会话始终是唯一事实来源。Synapse 保存地图布局和短预览，完整正文按需读取；拖动卡片不会改变会话上下文。更多说明见[架构与边界](docs/architecture.md)。

## 快速安装

需要 DeepSeek Harness `>= 0.1.7-rc.2`（本插件依赖该版本的 Host 会话与 Client 服务接口）和 Node.js `>= 22.19.0`。

支持桌面 App 与浏览器两种使用方式；更早版本的 DeepSeek Harness 请先升级。

**先确认插件要装进哪一套 profile**。DSH 按 profile 分套安装插件，桌面 App 和命令行各用一套，互不影响：

| 你平时怎么用 DSH | 要装的 profile | 安装命令 |
|---|---|---|
| 桌面 App（DeepSeek Harness 客户端） | `desktop` | `dsh plugin --profile desktop add dsh-synapse` |
| 命令行 `dsh web` / 浏览器访问（如果你也维护了这套） | `web` | `dsh plugin --profile web add dsh-synapse` |

- 从 App 内的插件页面安装时，App 会自动装进它自己用的那套，不用管 profile。
- **自检口诀：装完顶部看不到「会话地图」开关，就是装到另一套去了**，把 `--profile` 换成另一套的名字再装一次即可。
- 桌面 App 装完需要**重启 App**（Host 侧插件在启动时加载）；命令行装的，重启 `dsh web` 并刷新页面。

`dsh` 是 DSH 运行时自带的 launcher，位于 App 安装目录的 `resources\runtime\cli\bin\dsh.cmd`。macOS 下是 `DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh`，命令相同，不需要 `.cmd`。先确认它能调用：

```powershell
dsh --version
```

```powershell
# 装进桌面 App 那套 profile
dsh plugin --profile desktop add dsh-synapse

# 需要命令行形态时（装完重启 dsh web 并刷新页面）
dsh plugin --profile web add dsh-synapse
dsh web
```

启动后，在 DSH 顶部切换到 **会话地图**。Synapse 复用现有的 DSH Web Server，不会启动第二个应用或代理系统。

## 反向代理与子路径部署

支持部署在根目录或 `/dsh/` 等子路径下。入口、静态资源和 API 会保留 DSH 页面所在的对外目录；代理需剥掉子路径前缀，并将请求转发到 DSH 的根路由。例如：

```nginx
location /dsh/ {
    proxy_pass http://127.0.0.1:3080/;
}
```

`proxy_pass` 的尾斜杠用于剥掉 `/dsh/` 前缀。启动时使用 `dsh web --public-url https://example.com/dsh/`，浏览器也从这个带尾斜杠的地址进入。Synapse 配置中的 `trustedHosts` 需包含对外主机名（例如 `example.com`）。无需额外添加站点根目录的 `/synapse` 跳转规则；更新插件后重启 DSH。

## 聚焦会话与折叠

地图默认显示**全工作区**。在左侧选中会话后，点击右上角**聚焦会话**，只显示该会话的全部轮次及其派生分支。侧栏仍保留所有会话；在聚焦模式中点击侧栏另一会话，会切换聚焦对象。点击地图中的分支卡片会同步 DSH 当前会话并打开详情，保留当前聚焦范围。

**全工作区 / 聚焦会话**只切换卡片和连线的显隐，保持当前镜头、缩放和卡片坐标。聚焦期间拖动画布或缩放后，返回全工作区也沿用当前视角；需要居中时可以单独点击**定位**。

点击卡片右侧的 **−**，隐藏它的全部子卡片及后代，当前卡片保留；已折叠的子卡片也会一起隐藏。点击 **+** 再展开，子卡片原有的折叠状态和手动位置保留。

## 操作与快捷键

顶部保留**全工作区 / 聚焦会话**；新增会话、追问或分支卡片，以及加入或移出分区保存成功后，会自动排版整个工作区一次；等待消息获得正式标识、草稿关闭或拖拽结束后执行，回复内容更新不重复触发。自动触发时保留当前缩放和平移，手动点击排版时才适配视图。分类工具栏提供 **自动排版**：按整棵会话树对齐行列：追问同一行向右，Fork 在下一列向下展开，先为后代预留行；分区框仅包住成员，不影响树的层级；框选后变为 **排版选中**，只移动选中卡片。旁边的 **···** 菜单也保留自动整理卡片和快捷键帮助。左下角通过箭头 / 手掌切换选择阅读与平移；右下角提供定位、缩小、百分比菜单和放大。点击百分比可恢复 100%、适配当前范围或适配选中卡片；未选中卡片时对应项不可用。菜单支持方向键、Enter / Space、Tab 和 Esc。

默认滚轮纵向平移，Shift + 滚轮横向平移；Ctrl（Mac 用 ⌘）+ 滚轮以鼠标位置缩放，触控板双指平移、捏合缩放。卡片正文保持原生滚动并限制滚动传递。在设置中可改回直接滚轮缩放。

单击卡片打开右侧阅读面板，拖动标题或原有手柄移动卡片，双击标题进入完整会话；正文拖选文字、双击选词。移动超过 5 个屏幕像素才开始拖拽，点击空白取消选择并关闭面板。按住 Space + 左键，或拖动中键，可平移画布；选择工具下，在空白处左键拖动可框选卡片，Shift + 框选追加选择，Shift + 点击卡片增减选择；拖动已选卡片的标题或手柄可整体移动。Esc 取消当前拖动，再按 Esc 清空选择。手掌工具下左键拖动仍为平移。

| 快捷键 | 操作 |
|---|---|
| V / H | 选择阅读 / 持续平移模式 |
| + / − / 0 | 中心缩放 / 恢复 100% |
| Shift + 1 / Shift + 2 | 适配当前显示范围 / 适配选中卡片 |
| F | 居中选中卡片或当前会话末轮，保持缩放 |
| ? | 操作与快捷键帮助 |
| Esc | 依次取消手势或未完成的镜头动画、关闭菜单或弹窗、输入框失焦、关闭阅读面板 |
| Ctrl / ⌘ + Enter | 发送消息，默认 Enter 换行 |

地图快捷键仅在画布或画布工具栏获得焦点、没有输入框或弹窗占用时生效。发送方式可在设置中切换为 Enter 发送、Shift + Enter 换行；组合输入期间不会触发发送。Esc 保留未发送文字，离开地图请点击顶部「对话」开关。失焦、隐藏和取消手势会清理监听与捕获。Esc 或窗口隐藏会恢复卡片原位；快速拖拽结束时的 pointercancel / 窗口失焦按当前位置落定，避免回弹。

**分区与标签**：框选卡片后，使用左上角工具栏新建分区、加入或移出分区，或批量添加、移除标签。同分区共用一个自动包围卡片的大框，拖动分区标题会整体移动（含筛选、折叠隐藏的成员）；卡片也可拖入、拖出分区。移出分区先保存归属，再由自动排版一次性确定最终位置，不再先临时右移。自动排版时，未分区卡片若被其他成员撑出的外框罩住，会移到框外最近的网格列，保持所在行。删除分区保留卡片与原始会话。右上角可按标签筛选。

新建会话可填写标签（逗号分隔）并选择分区，后续卡片沿用该会话的标签；新建分支和追问都可选择其他分区或未分区，默认继承来源卡片的分区；追问的选择仅作用于新增轮次。卡片宽 310px，默认左右净间距 100px（列步长 410px）；自动排版可将已有卡片应用到新间距。追问草稿固定在父卡片右侧，分支草稿排在父卡片右侧列已有直接子卡片的下方，不受无关会话和更深后代的位置影响，保持固定垂直间距；新分支和追问草稿均可通过标题或顶部手柄拖动，发送后保留落点。分区、标签和新增布局操作保存在服务端，刷新或换浏览器仍可恢复；这些操作不会修改模型上下文。

## 最近更新

**0.5.13 · 2026-11-30**

- 首次打开地图时显示支持提示，可前往 GitHub 点 Star，也可直接体验；关闭后的选择保存在本机。
- 弹窗采用简洁布局，加入轻量入场、连线绘制与星星浮动效果，适配各主题、窄屏和减少动态效果设置。

版本与构建标识为 `0.5.13 · release-0.5.13`。安装或升级后请重启 DSH。

<details>
<summary><strong>查看 0.5.12 及历史版本更新</strong></summary>

**0.5.12 · 2026-11-30**

- 修复会话较多时同步请求超限的问题（[#65](https://github.com/liangmianya/dsh-synapse/issues/65)）：只上传变化的会话信息，按实际 UTF-8 字节数分批、串行发送。
- 同步失败保留待处理的改名和删除记录，并退避重试；等待响应正文读取完成后再确认同步进度，避免重复发送和遗漏删除。
- 同步与批量查询使用独立的请求体上限；普通超限请求读取完再返回错误，超大或停滞上传明确关闭连接。
- 关闭地图时释放插件持有的会话引用与实时订阅；地图打开时保持运行会话的引用稳定，避免反复获取和释放。
- 更新 README 展示、动态徽章与社区收录入口。补充大量中文会话、失败恢复、连接复用和子路径部署的回归检查。

**0.5.11 · 2026-11-24**

**macOS 窗口与顶栏**

- 「全工作区 / 聚焦会话 / …」移到画布右上角；打开右侧详情面板时自动左移让位，不再挤在宿主标题栏的拖拽/点击带里。
- 侧边栏收起/展开改用宿主自己的开关；宿主开关被全屏覆盖时，插件在侧栏品牌行提供代理按钮，并调用宿主 layout 服务，状态只有宿主一份。
- 窗口模式不再修改宿主 header 的拖拽区域，0–76px 拖拽保持原样；只有全屏 overlay 覆盖宿主 header 时才保留 0–76px 的 no-drag 洞。
- 快速拖拽结束、pointercancel、lostpointercapture 或窗口失焦时按当前位置落定，不再弹回起点；Esc 或窗口隐藏仍恢复原位置。

**历史跳转**

- 修复「在 DSH 中打开 / 定位」在非运行会话或目标轮次未加载时访问 `record.chat` / `record.session` 抛异常的问题。
- 现在会先刷新 chat target，再通过 `binding.session.loadThrough` 翻页并重试；新增目标轮次未加载、chat 未就绪的测试。

**文件锁**

- 跨进程锁改为 PID + token；拿不到锁的实例不再写入，也不再删除别人的锁。
- 保存失败保留 dirty 并在 2 秒后重试；新增双写入者和 stale lock 测试。

Node.js `>= 22.19.0`、DeepSeek Harness `>= 0.1.7-rc.2` 的要求不变。安装或升级后需重启 DSH。

**0.5.10 · 2026-11-23**

- 去掉画布获得焦点时的整圈描边。
- 右侧阅读面板延伸到画布底部；打开时定位与缩放工具组向左让位，关闭后回到右下角。
- 按画布实际宽度适配窄屏阅读面板，避免工具组互相重叠，同时保持画布尺寸、镜头和卡片位置。
- 「关于」中的版本与构建标识为 `0.5.10 · release-0.5.10`。安装或升级后需重启 DSH。

**0.5.9 · 2026-11-23**

**工具栏布局**

- 显示范围、画布工具和镜头操作分别放在顶部、左下角和右下角，减少顶部按钮数量。
- 整理与帮助收进更多菜单；缩放百分比收纳复位和适配操作，保留现有快捷键。
- 工具组共用边框、尺寸与主题强调色；菜单避开屏幕边缘，切换范围、失焦或隐藏地图时关闭并清理监听。

**操作与快捷键**

- 新增平移 / 选择工具、滚轮操作和发送快捷键设置、适配视图与快捷键帮助。
- 统一画布和卡片手势，过滤鼠标按钮和重复按键；保留正文文字选择，取消拖拽不保存位置。
- 适配按当前范围全部卡片计算，不受屏幕内挂载数量限制。宿主和地图中的 Esc 共用关闭顺序。

**设置**

- 侧边栏右下角新增设置入口，收起侧边栏后仍可通过齿轮打开；设置即时生效并保存在本机。
- 支持画布滚轮缩放速度（慢 / 标准 / 快）、阅读字号（标准 / 大，包含详情和右侧阅读面板的代码与表格）、主题（跟随 DSH / 浅色 / 深色 / 浅绿 / 浅粉 / 浅蓝）；三款浅色皮肤统一画布、侧栏、阅读面板、卡片、菜单和强调色。
- 可直接管理现有快捷追问词；恢复默认设置只重置上述偏好与快捷词，保留会话、卡片位置、折叠状态和编辑中的内容。
- 工作区与设置共用统一下拉菜单，支持浅色 / 深色、柔和选中反馈、键盘方向键与 Escape 关闭；选择后不再显示醒目的蓝色外框。
- 「关于」显示后端实际加载的包版本和构建标识，本版为 `0.5.9 · release-0.5.9`。安装或升级后需重启 DSH。

**历史卡片来源核对**

- 修复已标记完成的会话仍残留时间、模型切换或审批策略提示卡片的问题：启动时检测来源缺失且未核实的历史消息，再按原始 DSH 日志核对。
- 保留真实对话、消息 ID、卡片位置、分支关系和本地笔记；合法的无来源导入消息在核实后记录验证状态，避免重复扫描。日志缺失或不完整时保留待核实记录。
- 历史核对采用分块解压，支持分支日志中较大的继承历史帧，并继续限制总解压量和单行大小；首次安装、历史重放和后续同步均按消息来源区分真实提问与系统注入。

**画布缩放与原生光标**

- 滚轮按实际滚动量和输入单位计算缩放，逐帧平滑更新，并保持鼠标指向的位置稳定；缩放范围保持 20%–400%，支持系统减少动态效果设置。
- 拖拽、切换工作区、定位和隐藏地图会停止待完成的缩放；卡片正文继续使用浏览器原生滚动。
- 移除画布自定义手形光标，恢复原生光标；保留按钮、文字区域和拖拽手柄的原生交互提示。

**0.5.8 · 2026-11-22**

- 新增「全工作区 / 聚焦会话」显示范围切换，支持选中会话及其递归派生分支，改善会话过多时的阅读体验（[#36](https://github.com/liangmianya/dsh-synapse/issues/36)）。
- 切换显示范围只改变卡片和连线的显隐，保持当前视角与缩放；退出聚焦时不跳回此前的镜头。
- 修复嵌套折叠：父卡片收起时，已经折叠的子卡片及其后代也会隐藏，展开后保留子卡片自己的折叠状态。
- 补充聚焦范围、分支选择、嵌套折叠、镜头保持和工作区切换的行为测试，替换依赖代码写法的定位断言。

- 大地图按当前视野分区域加载卡片，移出视野后释放内容；缩小到概览时使用短预览，减少长会话的渲染和内存开销。
- 正文与 Markdown 缓存按容量限制回收，正文请求限制并发、分批加载；切换视图或隐藏地图时取消不再需要的加载，避免持续积累历史内容。
- 完整对话详情按每页 40 条消息浏览，默认打开最新一页；从历史卡片进入时定位到对应页面。工具过程默认折叠，展开后按需查看。
- 修正真实对话的轮次识别：一张卡片对应用户的一次真实提问及其回复，系统注入和工具步骤不会增加轮次。缺少来源字段的历史及导入消息继续兼容。
- 支持 `/dsh/` 等反向代理子路径，入口、静态资源和 API 保留对外路径前缀，配置方式见上方部署说明。
- 对话详情页统一消息、标题和操作区样式；卡片更新保留节点、输入和选中文字，流式回复合并更新，拖拽期间暂停刷新卡片。
- 清理固定样式、图标路径和旧渲染调用位置的测试断言，保留实际交互、分支、正文加载和内存限制检查；修复测试环境缺失的缓存模块与浏览器依赖。
- 移除临时侧栏调试面板、日志采集请求和相关埋点。

升级后重启 DSH，会按原始会话日志的事件编号修复旧地图索引，并在首次修复前保留 `workspaces.json.projection-v2-backup`。真实消息标识、线程关系、颜色和手动位置保留；日志缺失、损坏或超出读取上限时保留旧记录，之后可在日志恢复后重启重试。

**0.5.7**

- 更新安装指南，使用 DSH 运行时自带的 `dsh plugin` 命令，并说明桌面 App 与命令行 profile 的区别。

**0.5.6**

- 顶部开关可拖动、记忆位置（按浏览器）、双击复位、方向键微调，并保证不会被拖到屏幕外。
- 交互与渲染一致性修正：切会话会把该会话带入视野；折叠卡片不再移动画布；正文里有选区时侧栏与详情仍能更新；卡片右侧折叠 / 分支按钮不再被相邻卡片遮住。
- 工作区加载竞态修正：切换工作区不再被后台轮询顶掉；画布只在数据真变化时重建（此前每秒重建数次）。
- `workspaces.json` 读不出来时改为**明确报错并保持只读**，不再用旧备份覆盖原文件。

历史版本见[提交记录](https://github.com/liangmianya/dsh-synapse/commits/main)。

</details>

## 从原生对话进入

在 DSH 原生对话中，通过顶部的 **会话地图** 进入 Synapse；返回 **对话** 后，仍是同一个 DSH 会话。

这个开关挡着内容时可以挪走：**按住左侧六点手柄拖动**，位置按浏览器记住；**双击手柄**复位；手柄聚焦后可用方向键微调。

![DSH 原生对话与会话地图入口](docs/images/native-webui.jpg)

## 文档

| 文档 | 内容 |
|---|---|
| [中文指南](docs/zh-CN/README.md) | 安装、启动、配置、使用、卸载和限制。 |
| [English guide](docs/en/README.md) | Installation, configuration, usage, cleanup, and limitations. |
| [开发与发布](docs/development.md) | 本地验证、GitHub Actions、版本标签和 npm 发布。 |
| [架构与边界](docs/architecture.md) | 会话归属、投影、数据存储和模型影响。 |

## 与 DSH 的边界

- DSH session log 保存真实会话内容；Synapse 只投影已提交的事件。
- Synapse 只保存画布布局和每轮对话的短预览，消息正文始终从 DSH 会话记录按需读取；`$DSH_HOME/synapse/` 删除后不会丢会话，只会丢布局。
- 插件不修改 prompt、模型请求、工具 schema、provider 路由或可复用 KV-cache 前缀。
- 内置 patch 由 profile 的 bundle 列表引入，桌面 App（`desktop`）与命令行（`web`）都适用。

## 开发

```powershell
corepack pnpm install --frozen-lockfile
corepack pnpm run build
corepack pnpm test
```

测试保存在源码的 `test/` 目录中，供开发和 GitHub CI 验证；该目录不包含在 npm 插件发布包中，日常运行插件不会执行测试。测试关注实际行为和资源边界，避免固定内部实现方式而限制后续优化。

完整的贡献、CI/CD 和发布流程见[开发与发布指南](docs/development.md)。

## 支持与贡献

如果 Synapse 帮你理清了思路，欢迎给项目一个 [Star](https://github.com/liangmianya/dsh-synapse/stargazers)，也欢迎把它分享给需要回顾对话、探索分支的朋友。

- **反馈问题或提出建议**：[提交 Issue](https://github.com/liangmianya/dsh-synapse/issues)，附上插件与 DSH 版本、使用方式、复现步骤和相关截图。
- **参与改进**：欢迎提交文档、交互或功能改进，流程见[开发与发布指南](docs/development.md)。
- **社区收录**：[DSH Plugins · Web UI](https://www.dshplugin.store/category/web-ui) · [Awesome DeepSeek Harness](https://deepseekserver.com/zh/resources/dsh-synapse/)。

## 许可证

[MIT](LICENSE)
