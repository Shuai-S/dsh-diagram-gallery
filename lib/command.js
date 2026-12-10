/**
 * The /diagram command — host-side slash command (contract proven by
 * dsh-plugin-codemap: ctx.get('commands').register({ name, description,
 * input, async handler(invocation) -> { kind, text } }).
 *
 * Subcommands:
 *   list                       list every indexed diagram
 *   template [type]            print a ready-to-send prompt for the archify
 *                              skill (agent and user can act on it directly)
 *   finalize [n]               promote the n-th .archify run's deliverable
 *                              html into <workspace>/diagrams/ (default: list)
 *   help                       subcommand help
 */

import fs from 'node:fs';
import path from 'node:path';

export const TEMPLATE_TYPES = ['architecture', 'workflow', 'sequence', 'dataflow', 'erd', 'explainer', 'editorial'];

export function templateText(type) {
  switch (type) {
    case 'architecture':
      return '用 archify 生成一张架构图:展示系统的核心组件、主要路径与外部依赖,标出信任边界。范围:<在此填写系统或仓库,留空则分析当前工作区>;只保留 8–12 个核心组件,辅助信息放进说明卡片。';
    case 'workflow':
      return '用 archify 生成一张工作流图:参与者、执行顺序、分支与异常路径。<在此描述流程,例如 CI/CD、审批或工具调用链路>。';
    case 'sequence':
      return '用 archify 生成一张时序图:调用方、被调用方、返回与关键时序。<在此描述交互,例如 API 调用、缓存回源或鉴权链路>。';
    case 'dataflow':
      return '用 archify 生成一张数据流图:来源、转换、存储与边界。<在此描述数据管线或血缘>。';
    case 'erd':
      return '用 archify 生成一张 ER 图:每张表的字段及类型、主键/外键/唯一键,以及关系基数。<在此指明数据库 schema 或模型文件>。';
    case 'explainer':
      return '用 archify 把这个问题做成一页讲清:<在此填写问题>,结论先行,分栏配图。';
    case 'editorial':
      return '用 diagram-design 画一张编辑级图:类型可选 archify 没有的 quadrant、pyramid、sankey、kanban、org-chart、journey、service-blueprint、heatmap、bar 等;单强调色、1px 发丝线、4px 网格、目标密度 4/10。<在此描述内容或数据>;产物保存为 diagrams/<slug>.html(自动出现在「图示」tab)。';
    default:
      return null;
  }
}

/**
 * Collect .archify run directories (workspace root, *.review excluded) that
 * hold at least one .html deliverable, newest run first. Runs are the
 * archify working folders; finalize promotes their html into the workspace
 * diagrams/ shelf.
 */
function listRuns(wsList) {
  const runs = [];
  for (const ws of wsList) {
    const arch = path.join(ws.path, '.archify');
    let dirs = [];
    try {
      dirs = fs.readdirSync(arch, { withFileTypes: true })
        .filter(e => e.isDirectory() && !e.name.startsWith('.') && !/\.review/.test(e.name));
    } catch { continue; }
    for (const d of dirs) {
      const runDir = path.join(arch, d.name);
      const htmls = [];
      (function collect(dir, depth) {
        if (depth > 2) return;
        let es; try { es = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of es) {
          const f = path.join(dir, e.name);
          if (e.isDirectory() && !/\.review/.test(e.name)) collect(f, depth + 1);
          else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) htmls.push(f);
        }
      })(runDir, 0);
      if (!htmls.length) continue;
      htmls.sort((a, b) => { try { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; } catch { return 0; } });
      runs.push({ ws, runDir, name: d.name, htmls });
    }
  }
  runs.sort((a, b) => { try { return fs.statSync(b.htmls[0]).mtimeMs - fs.statSync(a.htmls[0]).mtimeMs; } catch { return 0; } });
  return runs;
}

export function registerCommand(ctx) {
  const commands = typeof ctx?.get === 'function' ? ctx.get('commands') : undefined;
  if (!commands || typeof commands.register !== 'function') return [];

  const dispose = commands.register({
    name: 'diagram',
    description: '项目图示:列出全部图示(list)、输出生成提示词(template)或定稿 .archify 产物(finalize)。',
    input: { hint: '<list|template|finalize> [类型或序号]' },
    async handler(invocation) {
      const tokens = String(invocation?.rawInput ?? '').trim().split(/\s+/).filter(Boolean);
      const sub = (tokens[0] ?? 'list').toLowerCase();
      const arg = (tokens[1] ?? '').toLowerCase();

      if (sub === 'help') {
        return { kind: 'success', text: [
          '/diagram list — 列出全部已索引图示',
          '/diagram template [类型] — 输出生成提示词(archify: architecture/workflow/sequence/dataflow/erd/explainer;diagram-design: editorial;缺省 architecture)',
          '/diagram finalize — 列出可定稿的 .archify run;finalize <序号> 把该 run 的 html 定稿到工作区 diagrams/',
          '路由:数据/校验/代码考据型 → archify(schema 校验的可交互图);品牌/演示/发表型、或 archify 缺的类型 → editorial(diagram-design,编辑级风格)',
          '提示词发出后,agent 走对应 skill 生成图;产物自动出现在会话顶部「图示」tab。',
          '目录语义:.archify/ 是生成过程(逐版本留痕),diagrams/ 是正式货架;定稿用 finalize,旧 run 归档移入 .archify-archive/(不进列表)。'
        ].join('\n') };
      }

      if (sub === 'template') {
        const type = TEMPLATE_TYPES.includes(arg) ? arg : 'architecture';
        return { kind: 'success', text: templateText(type) };
      }

      if (sub === 'list') {
        const { scanDiagrams } = await import('./scanner.js');
        const { diagrams } = scanDiagrams();
        if (!diagrams.length) return { kind: 'success', text: '当前没有已索引的图示。用 /diagram template architecture 获取提示词开始生成。' };
        const lines = diagrams.map((d, i) => (i + 1) + '. [' + d.kind + '] ' + d.label + ' — ' + d.relPath + '(' + d.wsTitle + ')');
        return { kind: 'success', text: '已索引图示 ' + diagrams.length + ' 项:\n' + lines.join('\n') };
      }

      if (sub === 'finalize') {
        const { scanDiagrams } = await import('./scanner.js');
        const { workspaces } = scanDiagrams();
        const runs = listRuns(workspaces);
        if (!runs.length) return { kind: 'success', text: '没有可定稿的 .archify run(工作区根 .archify/ 下需有含 .html 的 run 目录)。' };
        const idx = parseInt(arg, 10);
        if (!Number.isInteger(idx) || idx < 1 || idx > runs.length) {
          const lines = runs.map((r, i) => (i + 1) + '. ' + r.name + ' — ' + r.htmls.length + ' 个 html(' + r.ws.title + ')');
          return { kind: 'success', text: '可定稿 run ' + runs.length + ' 个,/diagram finalize <序号> 定稿到对应工作区 diagrams/:\n' + lines.join('\n') };
        }
        const run = runs[idx - 1];
        const destDir = path.join(run.ws.path, 'diagrams');
        fs.mkdirSync(destDir, { recursive: true });
        const out = [];
        for (const html of run.htmls) {
          const dest = path.join(destDir, path.basename(html));
          const existed = fs.existsSync(dest);
          fs.copyFileSync(html, dest);
          out.push(path.basename(html) + (existed ? '(已覆盖)' : '') + ' → diagrams/');
        }
        return { kind: 'success', text: '已定稿 ' + out.length + ' 个文件到 ' + run.ws.title + ' 的 diagrams/(「图示」tab 刷新即见):\n' + out.join('\n') };
      }

      return { kind: 'error', text: '未知子命令 "' + sub + '"。可用:list / template / finalize / help' };
    }
  });
  return [dispose];
}
