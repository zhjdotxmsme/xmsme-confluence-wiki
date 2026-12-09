/**
 * Wiki tests: the storage-format converter, the Confluence client's cursor
 * pagination, the page cache, and the tools' contract.
 *
 * The transport is always a mock — a test that reached Atlassian would be a
 * test that needs credentials and a network.
 */
import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfluenceClient, ConfluenceApiError } from '../src/confluence-client.ts'
import { PageCache } from '../src/page-cache.ts'
import { storageToMarkdown } from '../src/storage-markdown.ts'
import { parseQuery, registerWikiTools, type WikiPage } from '../src/wiki-tools.ts'

/** A JSON response for the mock transport. */
function json(body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', ...headers }
  })
}

describe('storage format conversion', () => {
  it('renders paragraphs, headings, lists and links', () => {
    const storage = `
      <p>Intro paragraph.</p>
      <h2>Setup</h2>
      <ul><li>first</li><li>second</li></ul>
      <p>See <a href="https://example.com/doc">the doc</a>.</p>`
    const markdown = storageToMarkdown(storage)
    expect(markdown).toContain('Intro paragraph.')
    expect(markdown).toContain('## Setup')
    expect(markdown).toContain('- first')
    expect(markdown).toContain('- second')
    expect(markdown).toContain('[the doc](https://example.com/doc)')
  })

  it('renders a code macro as a fenced block with its language', () => {
    const storage = `
      <ac:structured-macro ac:name="code">
        <ac:parameter ac:name="language">ts</ac:parameter>
        <ac:plain-text-body><![CDATA[const x = 1]]></ac:plain-text-body>
      </ac:structured-macro>`
    expect(storageToMarkdown(storage)).toContain('```ts\nconst x = 1\n```')
  })

  it('renders an image macro as a Markdown image', () => {
    const storage = `
      <ac:structured-macro ac:name="image">
        <ac:parameter ac:name="src">https://example.com/a.png</ac:parameter>
        <ac:parameter ac:name="alt">diagram</ac:parameter>
      </ac:structured-macro>`
    expect(storageToMarkdown(storage)).toContain('![diagram](https://example.com/a.png)')
  })

  it('decodes the XML entities Confluence uses', () => {
    expect(storageToMarkdown('<p>a &amp; b &lt; c &quot;d&quot;</p>')).toBe('a & b < c "d"')
  })

  it('renders a table as a Markdown table', () => {
    const storage = `
      <table><tbody>
        <tr><th>Key</th><th>Value</th></tr>
        <tr><td>a</td><td>1</td></tr>
      </tbody></table>`
    const markdown = storageToMarkdown(storage)
    expect(markdown).toContain('| Key | Value |')
    expect(markdown).toContain('| a | 1 |')
  })

  it('keeps an unknown macro\'s text instead of dropping it', () => {
    const storage = '<ac:structured-macro ac:name="future"><p>kept</p></ac:structured-macro>'
    expect(storageToMarkdown(storage)).toContain('kept')
  })

  it('returns an empty string for an empty document', () => {
    expect(storageToMarkdown('   ')).toBe('')
  })
})

describe('Confluence client', () => {
  it('authenticates with email and API token', async () => {
    const headers: string[] = []
    const mock = (async (_input: string | URL | Request, init?: RequestInit) => {
      headers.push(new Headers(init?.headers).get('authorization') ?? '')
      return json({ results: [] })
    }) as typeof fetch
    await new ConfluenceClient('https://team.atlassian.net', 'a@example.com', 'token', mock).listSpaces()
    expect(headers[0]).toBe(`Basic ${Buffer.from('a@example.com:token').toString('base64')}`)
  })

  it('walks the cursor pages through the Link header', async () => {
    let call = 0
    const mock = (async () => {
      call += 1
      return json(
        { results: [{ id: `p${call}`, key: 'ENG', name: `Space ${call}` }] },
        call === 1 ? { link: '<https://team.atlassian.net/wiki/api/v2/spaces?cursor=c2>; rel="next"' } : {}
      )
    }) as typeof fetch
    const spaces = await new ConfluenceClient('https://team.atlassian.net', 'a@example.com', 't', mock).listSpaces()
    expect(spaces.map(space => space.id)).toEqual(['p1', 'p2'])
    expect(call).toBe(2)
  })

  it('reports the HTTP status without the server body', async () => {
    const mock = (async () => new Response('private-token leaked', { status: 403 })) as typeof fetch
    await expect(
      new ConfluenceClient('https://team.atlassian.net', 'a@example.com', 't', mock).listSpaces()
    ).rejects.toThrow('HTTP 403')
    await expect(
      new ConfluenceClient('https://team.atlassian.net', 'a@example.com', 't', mock).listSpaces()
    ).rejects.not.toThrow('private-token')
  })

  it('reads a page with its storage body and reports a missing page as absent', async () => {
    const mock = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      if (path.endsWith('/404')) return new Response('not found', { status: 404 })
      return json({
        id: 'p1',
        title: 'Deploy guide',
        spaceId: 's1',
        version: { number: 7 },
        body: { storage: { value: '<p>Steps</p>' } },
        _links: { webui: '/wiki/spaces/ENG/pages/1' }
      })
    }) as typeof fetch
    const client = new ConfluenceClient('https://team.atlassian.net', 'a@example.com', 't', mock)
    const page = await client.getPage('1')
    expect(page).toMatchObject({ id: 'p1', title: 'Deploy guide', version: 7, body: '<p>Steps</p>' })
    expect(await client.getPage('404')).toBeUndefined()
  })
})

describe('page cache', () => {
  it('stores the pages and reads them back with the index', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wiki-cache-'))
    try {
      const cache = new PageCache(directory, () => 1000)
      await cache.write([
        { page: { id: 'p1', title: 'One', spaceId: 's1', url: '/1' }, body: '# One' },
        { page: { id: 'p2', title: 'Two', spaceId: 's1', url: '/2' }, body: '# Two' }
      ])
      const index = await cache.readIndex()
      expect(Object.keys(index.pages)).toEqual(['p1', 'p2'])
      expect(index.syncedAt).toBe(1000)
      expect(await cache.readPage('p1')).toBe('# One')
      expect(await cache.readPage('missing')).toBeUndefined()
      expect(await cache.size()).toBe(2)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('keeps a page id from escaping the cache directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'wiki-cache-'))
    try {
      const cache = new PageCache(directory, () => 1)
      await cache.write([{ page: { id: '../escape', title: 'X', spaceId: 's', url: '/x' }, body: 'b' }])
      // The id is sanitized, so the page lands inside the cache directory.
      expect(await cache.readPage('../escape')).toBe('b')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('wiki tools', () => {
  /** A tool registry stub that keeps the registered tools. */
  function registry() {
    const tools = new Map<string, {
      name: string
      execute: (args: unknown, exec: unknown) => Promise<unknown>
      output: { render: (args: unknown, value: unknown) => Array<{ type: string; text: string }> }
    }>()
    const face = {
      tools: {
        register: (tool: { name: string }) => {
          tools.set(tool.name, tool as never)
          return () => tools.delete(tool.name)
        }
      }
    }
    return { face, get: (name: string) => tools.get(name) }
  }

  const pages: WikiPage[] = [
    { id: 'p1', title: 'Deploy guide', spaceId: 's1', spaceKey: 'ENG', url: '/1', updatedAt: '2026-02-01T00:00:00.000Z' },
    { id: 'p2', title: 'Onboarding', spaceId: 's1', spaceKey: 'ENG', url: '/2', updatedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'p3', title: 'Other space', spaceId: 's2', spaceKey: 'OPS', url: '/3', updatedAt: '2026-03-01T00:00:00.000Z' }
  ]

  const bodies: Record<string, string> = {
    p1: '# Deploy guide\n\nRun the deploy script.\n',
    p2: '# Onboarding\n\nAsk your team lead.\n',
    p3: '# Other space\n\nDeploy nothing here.\n'
  }

  const deps = {
    listPages: async () => pages,
    readPage: async (id: string) => bodies[id],
    sync: async () => ({ pages: 3, syncedAt: 1000 })
  }

  it('lists the cached pages', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const list = reg.get('wiki_list_pages')!
    const value = await list.execute({}, {})
    expect((value as { pages: WikiPage[] }).pages).toHaveLength(3)
    expect(list.output.render({}, value).map(part => part.text).join('\n')).toContain('Deploy guide')
  })

  it('filters the listing by space', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const list = reg.get('wiki_list_pages')!
    const value = await list.execute({ spaceKey: 'OPS' }, {})
    expect((value as { pages: WikiPage[] }).pages.map(page => page.id)).toEqual(['p3'])
  })

  it('searches the cached pages and reports the matching lines', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const search = reg.get('wiki_search')!
    const value = await search.execute({ query: 'deploy' }, {})
    const results = (value as { results: Array<{ page: WikiPage; matches: string[] }> }).results
    expect(results[0]!.page.id).toBe('p1')
    expect(results[0]!.matches.join(' ')).toContain('deploy script')
    expect(search.output.render({}, value).map(part => part.text).join('\n')).toContain('Deploy guide')
  })

  it('keeps a quoted phrase as one term', () => {
    expect(parseQuery('"deploy guide" script')).toEqual(['deploy guide', 'script'])
  })

  it('reads one page by id and by title', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const read = reg.get('wiki_read')!
    const byId = await read.execute({ id: 'p1' }, {})
    expect((byId as { body: string }).body).toContain('Deploy guide')
    const byTitle = await read.execute({ title: 'Onboarding' }, {})
    expect((byTitle as { page: WikiPage }).page.id).toBe('p2')
  })

  it('reports a page that is not cached', async () => {
    const reg = registry()
    registerWikiTools(reg.face, { ...deps, readPage: async () => undefined })
    const read = reg.get('wiki_read')!
    await expect(read.execute({ id: 'p9' }, {})).rejects.toThrow('wiki_page_not_found')
  })

  it('refuses a read without an id or a title', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const read = reg.get('wiki_read')!
    await expect(read.execute({}, {})).rejects.toThrow('wiki_invalid_input')
  })

  it('reports a sync result', async () => {
    const reg = registry()
    registerWikiTools(reg.face, deps)
    const sync = reg.get('wiki_sync')!
    const value = await sync.execute({}, {})
    expect(value).toMatchObject({ pages: 3 })
  })
})
