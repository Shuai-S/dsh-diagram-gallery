# dsh-diagram-gallery

DeepSeek Harness 插件:在会话顶部视图栏(对话 / 轨迹 / …)增加一个「**图示**」标签页,聚合并在线预览项目里的全部图示;**自带 Archify skill(v0.2.0 起)**,安装即含"生成 → 聚合 → 预览"完整闭环,无需另行安装任何 skill。

## 功能

- **工作区图示聚合**:扫描所有注册工作区的 `.archify/<run>/*.html`(archify 交付物)、`diagrams/**` 下的 `.html`(diagram-design 产物约定)/`.mmd`/`.mermaid`,以及 `docs/diagrams/**`、`docs/**` 下的 `.mmd`/`.mermaid`
- **会话内 Mermaid 聚合**:只读扫描当前会话的代码卡片,列出会话中出现过的 mermaid 图(不改动会话 DOM)
- **在线预览**:`.html` 以沙箱 iframe 直接交互(节点聚焦 / 追踪 / 导出全可用);`mermaid` 源码查看 + 一键复制;一键在浏览器打开
- **输入框悬浮适配(v0.6.4)**:视图根按宿主 `data-conversation-composer-overlay` 契约(与轨迹视图一致)启用悬浮输入框,图示内容延伸至输入框后方滚动;预览 HTML 由服务端注入底部清空引导(默认 176px),客户端经 postMessage 同步实时高度(composer 高度 + 16px,随多行草稿实时变化),滚动到底内容完整可见;沙箱不放开 `allow-same-origin`;移除旧版宽度手柄 JS 抑制(宿主 CSS 原生隐藏),消除每 800ms 全文档扫描造成的滚动卡顿

## 双 skill 使用场景

| 场景 | 用哪个 | 为什么 |
|---|---|---|
| 架构文档、流程梳理、ER 图、排查问题 | **archify** | 图由 JSON 源生成,过 schema/几何/浏览器四道校验——不会画出重叠节点与断线;产物可交互(节点聚焦/路径追踪) |
| 博客、汇报、README、链接卡片插图 | **diagram-design** | 编辑设计系统(单强调色、发丝线、密度 4/10);45 种类型;品牌化(抓网站配色存 profile,一次配置处处复用) |
| 需要 archify 没有的类型(quadrant/pyramid/sankey/radar/journey/heatmap…) | **diagram-design** | 类型互补 |
| 需要交互探索 | **archify** | viewer 内嵌 |
| 需要导出投放(PNG/SVG,面向幻灯片 @2/OG 卡片/印刷 @3) | diagram-design | `export.md` 按投放规格导出 |

口诀:**工程考据找 archify,品牌发表找 diagram-design**。`/diagram template` 七种模板已内置路由指引,分不清时直接点「图示」tab 的生成按钮。

| | archify | diagram-design |
|---|---|---|
| 工作目录 | `.archify/<run>`(过程留痕,逐版本进图库) | 输出位置由请求决定,约定 `diagrams/<slug>.html` |
| 机器可读源 | `candidate.json`(改版/修复的依据,**保留价值高**) | 无——HTML 即唯一源,"改图"= 重画或手改 |
| 品牌资产 | brand-marks 按需查询 | `~/.diagram-design/profiles/`(建一次,处处复用) |
| 定稿动作 | `/diagram finalize <序号>` 流转到 `diagrams/` | 已在 `diagrams/`,无需定稿 |

## 安装

```bash
# web profile(CLI 可管理)
dsh plugin --profile web add link:<本仓库本地路径>

# desktop profile:桌面 App 独占管理,请在 App 插件页从本地路径安装,重启生效
```

## 架构

| 部分 | 职责 |
|---|---|
| `lib/index.js` | host 装载:**优先把 handler 挂到宿主 webServer 服务**(前缀 `/plugin/diagram-gallery`,GUI 同源消费,零额外端口);profile 无 webServer 时等 3 秒回退独立回环端口(127.0.0.1:3988,可用 `DIAGRAM_GALLERY_PORT` 覆盖);dispose 三事件兜底关闭 |
| `lib/server.js` | 双模式共用的请求 handler(`createGalleryHandler`)+ 独立端口生命周期(`createGalleryServer`):`GET /api/health`、`GET /api/diagrams` 列表、`GET /preview?path=` 白名单文件服务、诊断 POST |
| `lib/scanner.js` | 读 `~/.dsh/storages/workspace.json`(全局注册表)→ 逐工作区扫描;每个工作区先扫主检出,再对 `<ws>/.agents/worktrees/*/` 套用同一套规则 |
| `test/verify-worktree.mjs` | 零依赖自检:fixture 工作区 + 真实注册表,断言 worktree 产物可见、`/api/diagrams` 与 `/preview?path=` 端到端可用、主检出列表只有新增 |
| `client/client.js` | `window.__ModuleLoader__` 懒加载 CJS;经 `slots.register("conversation.view")` 注册顶部 tab |
| `skills/archify/` | 内置 **Archify skill 3.3.5**(官方 stable 通道;10 种图 + 一页 explainer + Story/PR 走查与代码分析);经第二条 patch 行插入 `@deepseek-ai/dsh-skill-filesystem` 实例(providerName: `diagram-gallery-plugin`,bundledSkillDir 锚定安装位),安装即提供图示生成。**不依赖 @tt-a1i/archify-dsh**——skill 直接取自上游 [tt-a1i/archify](https://github.com/tt-a1i/archify) 官方分发,来源记录见 `skills/archify/.bundle-source.json` |
| `skills/diagram-design/` | 内置 **Diagram Design skill 2.6.164**(上游 [cathrynlavery/diagram-design](https://github.com/cathrynlavery/diagram-design) @ f6db0de,**MIT**,见目录内 LICENSE/NOTICE/`.bundle-source.json`):45 种编辑级视觉类型 + draw.io/Excalidraw/PlantUML 导入。与 archify 互补——数据/校验/代码考据型 → archify(schema 校验的可交互图),品牌/演示/发表型、或 archify 缺的类型 → diagram-design。bundledSkillDir 指向 `skills/`,两个 skill 目录并列自动拾取,v0.4.0 起随插件分发 |

## 技能交互逻辑(唤起方式)

| 入口 | 机制 | 行为 |
|---|---|---|
| `/diagram` 斜杠命令 | 宿主命令注册表(`ctx.get('commands').register`,codemap 先例契约) | `/diagram list` 列出全部图示;`/diagram template <类型>` 输出生成提示词(archify:architecture/workflow/sequence/dataflow/erd/explainer;diagram-design:editorial),直接发送即触发对应 skill 生成 |
| 「图示」tab 生成按钮 | client 经 `conversation.input.for(scope).setDraft(text)` 程序化写入输入框(官方草稿 API);探测不到时回退剪贴板复制 | 六个类型按钮,一键把模板提示词填进输入框,回车即生成 |
| 自然语言 | skill 描述自动匹配 | 直接说"用 archify 画出…"/"分析这个仓库生成架构图" |

生成产物落在工作区 `.archify/<run>/`,「图示」tab 点刷新即聚合预览。

## 服务形态(v0.3.0 起)

| 模式 | 触发条件 | 消费方式 | 端口 |
|---|---|---|---|
| **webServer 同源挂载**(默认) | profile 提供 `webServer` 服务(desktop / web / superagent GUI profile 均有) | client 探测同源 `/plugin/diagram-gallery/api/health` 命中后全走同源相对路径;无 CORS 头 | 复用 GUI 端口,**零额外端口** |
| **standalone 兜底** | profile 无 webServer(极简 CLI profile)或 3 秒内未就绪 | client 回退探测 `http://127.0.0.1:3988/api/health`;保留 v0.2 的宽松 CORS | 127.0.0.1:3988 |

client 端探测顺序:同源路由 → 3988;「刷新」按钮会强制重新探测,宿主重启导致模式切换后自愈。多 profile 不再争抢 3988(各自的 gallery 挂各自实例的 webServer)。

## 扫描规则(v0.5.0 起可配置)

| 扫描目标 | 内容 | 说明 |
|---|---|---|
| `<工作区>/.archify/<run>/` | 全部 `.html` | archify 生成工作目录:candidate、修复链、最终版都留痕,逐版本进列表 |
| `<工作区>/diagrams/` | `.html` / `.mmd` / `.mermaid` | 纯交付物目录:只放要长期保留的正式图 |
| `<工作区>/docs/diagrams/` | `.mmd` / `.mermaid` | docs 下的 html 是普通文档,不扫 |
| `<工作区>/<插件>/diagrams/` | `.html` / `.mmd` / `.mermaid` | 每个插件(以自带 `package.json` 判定)自己的架构图,随代码走 |
| `<工作区>/<插件>/*.review/` | — | 排除:QA 实拍证据,非交付物 |
| `<工作区>/.archify/<run>/visual-check*/`、`*.visual-check.html` | — | 排除(v0.6.5):archify 自检工装(截图 + 评审报告页 `demo.visual-check.html`),不是图示;真实交付物同目录照常列出 |
| `<工作区>/.archify-archive/` | — | 归档:手动移入的旧 run,不进列表;移回 `.archify/` 即重现 |
| `<工作区>/.agents/worktrees/<name>/` | 同主检出全部规则 | 面板会话的 git worktree(v0.6.5):`.archify/`、`diagrams/`、`docs/diagrams/`、插件 `diagrams/` 按同一套规则扫描;relPath 带 `.agents/worktrees/<name>/` 前缀以区分副本 |

**配置驱动(v0.5.0)**:规则经插件 Config 投影进设置页,`extraDirs`(额外扫描目录)、`excludedPatterns`(排除正则)、`pluginDiagrams`(每插件扫描开关)均为 volatile 热更新——设置页改完即生效,**无需重启**。`extraDirs` 限工作区相对路径,越界(`../`)自动拒绝。

**visual-check 自检页排除(v0.6.5)**:archify 每次视觉评审都会在 run 目录写 `<slug>.visual-check.html`(评审报告)与 `visual-check*` 截图目录。这些是工装而非图示,默认不进列表;同时按**目录名**(`visual-check`、`visual-check-<n>`)与**文件名**(`*.visual-check.html`)双重排除,目录被改名也能兜住。规则锚定匹配(`visual-checks/` 这类同形目录不受影响)。用户 `excludedPatterns` 可**扩展**(如 `^drafts$`)也可**回捞**:以 `!` 开头的条目重新包含被内置默认排除的名字,比如 `!^visual-check` 把评审页全部放回;若同时写了普通排除项,普通排除项优先。无效正则会被忽略,不会让整次扫描失败。

**worktree 支持(v0.6.5)**:DSH 面板会话绑定 git worktree 时,检出目录在 `<工作区>/.agents/worktrees/<name>/` 下,产物(archify 的 `.archify/<run>/*.html`、`diagrams/`、插件 `diagrams/` 等)属于同一个工作区的交付物。扫描器对**每个** worktree 套用与主检出完全相同的规则(含 `excludedPatterns`、`pluginDiagrams`、`extraDirs` 与深度上限),不再因 `.agents` 是点目录而整棵跳过。返回的 relPath 保持工作区相对路径(`.agents/worktrees/<name>/.archify/<run>/<file>`),因此不同 worktree 下同名 run 互不覆盖、id 仍唯一,`wsId` 仍是父工作区(会话作用域照旧命中)。**安全模型不变**:worktree 里的文件 realpath 依旧落在工作区内,`safeResolve` 原样通过;realpath 越界(如指向工作区外的符号链接 worktree)一律不扫描。缺失 `.agents`、已删除/不可读的 worktree、损坏的链接都静默跳过,不影响其余扫描。自检:`node test/verify-worktree.mjs`(零依赖;加 `DSG_BASELINE=<修复前快照.json>` 可断言旧列表只有新增、且原有条目 relPath/label/kind 未变)。

**定稿与归档**:`/diagram finalize` 列出 `.archify/` 下可定稿的 run,`/diagram finalize <序号>` 把其 html 定稿到工作区 `diagrams/`;旧 run 归档 = 移入 `.archify-archive/`(不进列表,移回即重现)。

**`.archify` 与 `diagrams` 的分工**:`.archify/` 是 archify skill 的工作目录(生成过程留痕,candidate/修复链逐版本进列表,按修改时间排序可对比);`diagrams/` 是交付目录(只放定稿)。实践:archify 生成 → 定稿存入 `diagrams/`;`.archify/` 里的历史 run 可整目录归档或删除,不影响 `diagrams/` 正式版。

## 许可

本插件 MIT;内置 `skills/archify/` 为 [Archify](https://github.com/tt-a1i/archify) skill(3.3.5),**Apache-2.0**(见 `skills/archify/LICENSE`、`LICENSE-MIT`、`NOTICE` 与 `THIRD_PARTY_NOTICES.md`),bundle 保留其原始许可与第三方声明;内置 `skills/diagram-design/` 为 [Diagram Design](https://github.com/cathrynlavery/diagram-design) skill(2.6.164 @ f6db0de),**MIT**(见 `skills/diagram-design/LICENSE`、`NOTICE`),为上游原样拷贝,记录见 `skills/diagram-design/.bundle-source.json`。同名个人副本(`~/.dsh/skills/<skill>` 或项目级 `.agents/skills/<skill>`)优先于本 bundle。

## 安全边界

- 请求来源校验:webServer 模式仅接受回环来源或 webServer 绑定地址本身(GUI 即使绑定到局域网地址也不会向其他设备泄露工作区文件);standalone 模式仅绑定 127.0.0.1
- webServer 模式**不输出任何 CORS 头**(同源消费;跨站预检被 405 拒绝,跨站读取不可读);standalone 兜底模式沿用 `*`(页面来源必然异源)
- 每次请求实时重读工作区注册表,**realpath 必须落在某个注册工作区内**,且后缀白名单(.html/.mmd/.mermaid);无写端点、无目录遍历;诊断 POST 强制 `Content-Type: application/json`(跨站简单请求无法伪造);`*.review/` 目录(QA 实拍证据)与 archify `visual-check*` 自检页不进扫描
- iframe `sandbox="allow-scripts allow-popups allow-downloads"` + `allow="clipboard-write"`(仍无 same-origin),HTML 无法读取 gallery API 之外的宿主数据;下载与剪贴板写出为查看器导出所需
- 会话扫描为只读,不修改会话 DOM

## 已知边界

- 仅 standalone 兜底模式占用端口 3988;被占用时兜底失败并在 host 日志提示(可用 `DIAGRAM_GALLERY_PORT` 覆盖);webServer 模式不受端口占用影响
- 会话 mermaid 列表在进入 tab 时扫描一次,新图产生后需点「刷新」
- 首次使用 diagram-design 会触发 style gate 问答(是否定制品牌):选 (e) 默认即可跳过;品牌选择会保存到 `~/.diagram-design/profiles/`,可复用
- diagram-design 的几何自检与 PNG/SVG 导出脚本依赖 `python3`(缺失时 HTML 交付物不受影响,仅跳过校验与导出)
- mermaid 引擎未内置:会话图请配合已装的 dsh-mermaid 在对话内直接查看,tab 内提供源码与复制
