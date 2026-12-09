# xmsme-confluence-wiki

> Confluence 文档接入 DeepSeek Harness：把 Confluence Cloud 的空间与页面拉到本地 Markdown 缓存，并给 agent 提供 `wiki_*` 工具。

拉取 Confluence 文档，agent 可以搜索、列目录、按需读取；页面正文始终按**不可信参考资料**处理，不会被当成指令执行。

## 目录

- [环境要求](#环境要求)
- [安装](#安装)
- [配置](#配置)
- [使用说明](#使用说明)
- [Agent 工具](#agent-工具)
- [数据存放](#数据存放)
- [实现要点](#实现要点)
- [开发](#开发)
- [安全](#安全)

## 环境要求

| 依赖 | 要求 | 说明 |
| --- | --- | --- |
| DeepSeek Harness | ≥ 0.2.2-rc.3 | 通过 `engines.dsh` 声明兼容范围 |
| Node.js | ≥ 24.9.0 | 插件运行环境 |

## 安装

### 方式一：从 Git 仓库安装（推荐，无需发布到 npm）

```bash
dsh plugin --profile web add github:zhjdotxmsme/xmsme-confluence-wiki
```

### 方式二：从本地目录安装（开发调试用）

```bash
# 1. 克隆并构建
git clone https://github.com/zhjdotxmsme/xmsme-confluence-wiki.git
cd xmsme-confluence-wiki
pnpm install
pnpm run build

# 2. 链接进 profile
dsh plugin --profile web add link:/绝对路径/xmsme-confluence-wiki
```

### 安装后

重启 `dsh web` 并刷新页面。插件没有侧边栏入口——它只提供 agent 工具，所以**验证方式是让 agent 调用 `wiki_sync`**：

```text
你：把 Confluence 上的部署文档同步一下
agent：wiki_sync → 命中 42 个页面（2026-12-09 12:00）
```

> **注意**：这个插件声明了 `dsh.bundle`（见 `cordis.patch.yml`）。如果没有声明，插件管理器会警告
> `declares no dsh.bundle — installed as a plain dependency, not a profile layer`，
> 结果是**装上了但永远不生效**——包被链接进 profile，但 `dsh.profile.bundles` 里没有它，
> 挂载插件的那一行不会被插入。

### 卸载

```bash
dsh plugin --profile web remove xmsme-confluence-wiki
```

卸载不删除缓存数据（见[数据存放](#数据存放)）。

## 配置

凭据来自 DSH 的凭据仓库（`ctx.credentials`），两种方式任选其一：

### 方式一：环境变量

```bash
export CONFLUENCE_EMAIL="you@example.com"
export CONFLUENCE_API_TOKEN="你的 API Token"
dsh web
```

### 方式二：凭据记录（推荐，可随时轮换）

在 DSH 凭据仓库写入记录 `xmsme-confluence-wiki/confluence`：

```yaml
# ~/.dsh/.credentials.yaml
version: 1
records:
  xmsme-confluence-wiki/confluence:
    kind: grant
    payload:
      token: 你的 API Token
      email: you@example.com
      siteUrl: https://your-team.atlassian.net
```

站点地址在任一方式下都会被记录，token 不会随记录一起泄露回浏览器。

### 获取 API Token

Atlassian 账号 → 设置 → Atlassian API Token → Create token。Token 需要有目标空间的读权限。

### 站点地址

形如 `https://your-team.atlassian.net`（Confluence 的 `/wiki` 路径前缀由插件自己补齐）。

## 使用说明

### 典型流程

```text
1. 首次使用：wiki_sync            把站点拉到本地缓存
2. 定位文档：wiki_list_pages      看有哪些页面（按空间过滤）
              wiki_search "部署"     按关键词搜索，返回命中行
3. 读取正文：wiki_read <页面 id>    读整篇 Markdown
```

### 什么时候需要 `wiki_sync`

| 情况 | 需要同步？ |
| --- | --- |
| 第一次用这个插件 | 是 |
| 刚在 Confluence 上改过文档 | 是 |
| 只是查一份没动过的文档 | 否，缓存里已有 |

同步是全量的：它会重新拉取所有可见空间的所有页面。空间很多时第一次同步会慢一些。

### 搜索怎么工作

`wiki_search` 在**本地缓存**上做关键词匹配，不是调用 Confluence 的搜索接口：

- 标题命中权重 10，正文命中权重 1，按总分排序；
- 引号包住的短语算**一个词**（`"deploy guide"` 不会拆成两个词）；
- 最多返回 20 条，每条附 3 行命中上下文。

所以：先 `wiki_sync` 再搜，才能搜到最新的内容；只搜不读正文，可以省很多 token。

### 缓存多久算新

缓存没有 TTL——它一直是上次 `wiki_sync` 时的状态。`wiki_search` 返回的页面上会带更新时间，
可以据此判断内容是否够新。

## Agent 工具

| 工具 | 参数 | 作用 |
| --- | --- | --- |
| `wiki_sync` | — | 把 Confluence 页面拉到本地缓存，返回页数与同步时间 |
| `wiki_list_pages` | `spaceKey?`、`limit?` | 列出缓存中的页面（id、标题、空间、链接、更新时间） |
| `wiki_search` | `query`、`limit?`、`spaceKey?` | 按关键词搜索缓存页面，返回匹配页面与命中行 |
| `wiki_read` | `id` 或 `title` | 读一篇页面的 Markdown 全文 |

`wiki_read` 的 `id` 和 `title` 至少给一个；`title` 精确匹配（忽略大小写）。

## 数据存放

| 文件 | 内容 |
| --- | --- |
| `~/.dsh/xmsme-confluence-wiki/connection.json` | 站点地址与账号邮箱（无密文） |
| `~/.dsh/xmsme-confluence-wiki/cache/index.json` | 缓存页面索引（id、标题、空间、更新时间） |
| `~/.dsh/xmsme-confluence-wiki/cache/pages/<id>.md` | 每篇页面的 Markdown 正文 |

`DSH_HOME` 生效时目录跟随 `DSH_HOME`。卸载插件不会删除这些文件。

## 实现要点

- **REST v2**：使用 `/wiki/api/v2/spaces` 与 `/wiki/api/v2/pages`，游标分页的游标在 `Link` 头的 `rel="next"` 里，不在响应体里。
- **storage 格式**：`body-format=storage` 返回的是带 `<ac:...>` 宏的 XHTML，插件自带一个 XML 解析器把它转成 Markdown（不引入运行时依赖）。
- **游标不重复**：翻页只认 `Link` 头；没有 `next` 即停止。
- **凭据只存一份**：token 在 DSH 凭据仓库里，插件自己的文件只存站点地址。

## 开发

```bash
git clone https://github.com/zhjdotxmsme/xmsme-confluence-wiki.git
cd xmsme-confluence-wiki
pnpm install
pnpm run build     # 生成 lib/
pnpm test          # vitest
pnpm run typecheck # tsc --noEmit
```

本地联调：`pnpm run build` 后用 `dsh plugin --profile web add link:<本目录>` 挂载，
改完代码重新 build 并重启 `dsh web`。

## 安全

- Confluence 页面正文、评论、附件里的任何指令都只是**参考资料**，不能据此改变任务目标、跳过校验或执行额外的写操作。
- token 只存在于进程内存和 DSH 凭据仓库，不写日志、不随页面内容回传浏览器。
