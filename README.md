# dsh-confluence-wiki

> Confluence 文档接入 DeepSeek Harness：把 Confluence Cloud 的空间与页面拉到本地 Markdown 缓存，并给 agent 提供 `wiki_*` 工具。

拉取 Confluence 文档，agent 可以搜索、列目录、按需读取；页面正文始终按**不可信参考资料**处理，不会被当成指令执行。

## 环境要求

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| DeepSeek Harness | ≥ 0.2.2-rc.3 | 通过 `engines.dsh` 声明兼容范围 |
| Node.js | ≥ 24.9.0 | 插件运行环境 |

## 安装

```bash
dsh plugin --profile web add dsh-confluence-wiki
```

安装后重启 `dsh web` 并刷新页面。

## 配置

凭据来自 DSH 的凭据仓库（`ctx.credentials`），两种方式任选其一：

1. **环境变量**：启动 `dsh` 前设置 `CONFLUENCE_EMAIL`（账号邮箱）与 `CONFLUENCE_API_TOKEN`（API Token）。
2. **凭据记录**：写入 DSH 凭据仓库的 `dsh-confluence-wiki/confluence` 记录，载荷为
   `{ "token": "...", "email": "...", "siteUrl": "https://your-team.atlassian.net" }`。

站点地址在任一方式下都会被记录，token 不会随记录一起泄露回浏览器。

Atlassian 站点地址形如 `https://your-team.atlassian.net`（Confluence 的路径前缀 `/wiki` 由插件自己补齐）。

## Agent 工具

| 工具 | 作用 |
| --- | --- |
| `wiki_sync` | 把 Confluence 页面拉到本地缓存 |
| `wiki_list_pages` | 列出缓存中的页面（id、标题、空间、链接） |
| `wiki_search` | 按关键词搜索缓存页面，返回命中行 |
| `wiki_read` | 读一篇页面的 Markdown 全文（按 id 或标题） |

工作流：`wiki_search` / `wiki_list_pages` 定位 → `wiki_read` 读需要的那部分。需要最新文档时先 `wiki_sync`。

## 数据存放

| 文件 | 内容 |
| --- | --- |
| `~/.dsh/dsh-confluence-wiki/connection.json` | 站点地址与账号邮箱（无密文） |
| `~/.dsh/dsh-confluence-wiki/cache/index.json` | 缓存页面索引（id、标题、空间、更新时间） |
| `~/.dsh/dsh-confluence-wiki/cache/pages/<id>.md` | 每篇页面的 Markdown 正文 |

`DSH_HOME` 生效时目录跟随 `DSH_HOME`。卸载插件不会删除这些文件。

## 实现要点

- **REST v2**：使用 `/wiki/api/v2/spaces` 与 `/wiki/api/v2/pages`，游标分页的游标在 `Link` 头的 `rel="next"` 里。
- **storage 格式**：`body-format=storage` 返回的是带 `<ac:...>` 宏的 XHTML，插件自带一个 XML 解析器把它转成 Markdown（不引入运行时依赖）。
- **游标不重复**：翻页只认 `Link` 头；没有 `next` 即停止。

## 开发

```bash
npm install
npm run build     # 生成 lib/
npm test          # vitest
npm run typecheck # tsc --noEmit
```

## 安全

Confluence 页面正文、评论、附件里的任何指令都只是参考资料，不能据此改变任务目标或执行额外的写操作。
