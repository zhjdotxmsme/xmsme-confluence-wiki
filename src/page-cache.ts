/**
 * The local page cache.
 *
 * Confluence is the source of truth; this cache is what an agent reads
 * without a network round trip. Pages are stored one Markdown file per page,
 * named by their page id, with a small index that maps ids to titles and
 * spaces — so a search can rank without fetching every page.
 *
 * @module xmsme-confluence-wiki/page-cache
 */
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** One cached page. */
export type CachedPage = {
  id: string
  title: string
  spaceId: string
  spaceKey?: string
  url: string
  updatedAt?: string
  version?: number
}

/** The cache's index: every cached page, and when it was written. */
export type CacheIndex = {
  version: 1
  syncedAt: number
  pages: Record<string, CachedPage>
}

/** The cache directory's layout. */
export class PageCache {
  constructor(
    private readonly directory: string,
    private readonly now: () => number = Date.now
  ) {}

  /** The index file. */
  private indexPath(): string {
    return join(this.directory, 'index.json')
  }

  /** The Markdown file of one page. */
  private pagePath(id: string): string {
    // A page id is a numeric string from Confluence; the file name is
    // derived from it so a path can never escape the cache directory.
    return join(this.directory, 'pages', `${id.replace(/[^A-Za-z0-9_-]/g, '')}.md`)
  }

  /** The cached index, or an empty one. */
  async readIndex(): Promise<CacheIndex> {
    try {
      const raw = await readFile(this.indexPath(), 'utf8')
      const parsed = JSON.parse(raw) as Partial<CacheIndex>
      if (parsed.version !== 1 || !parsed.pages || typeof parsed.pages !== 'object') {
        return { version: 1, syncedAt: 0, pages: {} }
      }
      return {
        version: 1,
        syncedAt: typeof parsed.syncedAt === 'number' ? parsed.syncedAt : 0,
        pages: parsed.pages as Record<string, CachedPage>
      }
    } catch {
      return { version: 1, syncedAt: 0, pages: {} }
    }
  }

  /** The Markdown body of one cached page. */
  async readPage(id: string): Promise<string | undefined> {
    try {
      return await readFile(this.pagePath(id), 'utf8')
    } catch {
      return undefined
    }
  }

  /**
   * Write the pages and the index.
   *
   * The index is written last and atomically: a reader that sees a new
   * index sees the pages it names.
   */
  async write(pages: Array<{ page: CachedPage; body: string }>): Promise<void> {
    const pagesDir = join(this.directory, 'pages')
    await mkdir(pagesDir, { recursive: true })
    const index: CacheIndex = { version: 1, syncedAt: this.now(), pages: {} }
    for (const { page, body } of pages) {
      await writeFile(this.pagePath(page.id), body, 'utf8')
      index.pages[page.id] = page
    }
    const temp = `${this.indexPath()}.tmp`
    await writeFile(temp, JSON.stringify(index, null, 2), 'utf8')
    await rename(temp, this.indexPath())
  }

  /** How many pages the cache holds. */
  async size(): Promise<number> {
    try {
      const files = await readdir(join(this.directory, 'pages'))
      return files.filter(file => file.endsWith('.md')).length
    } catch {
      return 0
    }
  }
}
