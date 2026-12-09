/**
 * The Confluence REST client.
 *
 * Confluence Cloud's REST v2 is the current surface: `/wiki/api/v2/spaces`
 * and `/wiki/api/v2/pages`, both cursor-paginated through the `Link`
 * header's `rel="next"`. A page body comes back as storage-format XHTML
 * unless a body format is asked for.
 *
 * @module xmsme-confluence-wiki/confluence-client
 */

/** One Confluence space. */
export type ConfluenceSpace = {
  id: string
  key: string
  name: string
  type?: string
  homepageId?: string
}

/** One Confluence page, without its body. */
export type ConfluencePage = {
  id: string
  title: string
  spaceId: string
  spaceKey?: string
  status?: string
  version?: number
  createdAt?: string
  updatedAt?: string
  authorId?: string
  /** The page's browse URL. */
  url: string
}

/** The client for one Confluence site. */
export class ConfluenceClient {
  constructor(
    private readonly siteUrl: string,
    private readonly email: string,
    private readonly apiToken: string,
    private readonly request: typeof fetch = fetch
  ) {}

  /** The Authorization header (email + API token, Basic). */
  private authorization(): string {
    return `Basic ${Buffer.from(`${this.email}:${this.apiToken}`).toString('base64')}`
  }

  /** One request against the site's REST v2 surface. */
  private async send(path: string, init?: RequestInit): Promise<Response> {
    return this.request(`${this.siteUrl}${path}`, {
      ...init,
      headers: {
        Authorization: this.authorization(),
        Accept: 'application/json',
        'User-Agent': 'xmsme-confluence-wiki',
        ...init?.headers
      }
    })
  }

  /** One JSON request, with the HTTP status preserved for the error. */
  private async json(path: string, init?: RequestInit): Promise<unknown> {
    const response = await this.send(path, init)
    if (!response.ok) {
      await response.body?.cancel()
      throw new ConfluenceApiError(`Confluence request failed (HTTP ${response.status})`, response.status)
    }
    try {
      return await response.json()
    } catch {
      throw new ConfluenceApiError('Confluence returned an invalid JSON response', response.status)
    }
  }

  /**
   * The `rel="next"` URL of a cursor-paginated response.
   *
   * The cursor lives in the `Link` header, not in the body, so the header is
   * the only place to read it from.
   */
  private nextCursor(response: Response): string | undefined {
    const link = response.headers.get('link')
    if (!link) return undefined
    const match = /<([^>]+)>;\s*rel="next"/.exec(link)
    if (!match) return undefined
    try {
      const url = new URL(match[1]!, this.siteUrl)
      const cursor = url.searchParams.get('cursor')
      return cursor ?? undefined
    } catch {
      return undefined
    }
  }

  /** Verify the credentials and return the account behind them. */
  async myself(): Promise<{ accountId: string; displayName: string; email?: string }> {
    const data = await this.json('/wiki/rest/api/user/current')
    const record = (data ?? {}) as Record<string, unknown>
    const accountId = typeof record.accountId === 'string' ? record.accountId : ''
    if (!accountId) throw new ConfluenceApiError('Confluence did not return an account identity', null)
    return {
      accountId,
      displayName: typeof record.displayName === 'string' ? record.displayName : accountId,
      email: typeof record.email === 'string' ? record.email : undefined
    }
  }

  /** The site's spaces. */
  async listSpaces(): Promise<ConfluenceSpace[]> {
    const spaces: ConfluenceSpace[] = []
    let path = '/wiki/api/v2/spaces?limit=100'
    for (let page = 0; page < 100; page += 1) {
      const response = await this.send(path)
      if (!response.ok) {
        await response.body?.cancel()
        throw new ConfluenceApiError(`Confluence request failed (HTTP ${response.status})`, response.status)
      }
      const body = (await response.json()) as { results?: unknown[] }
      for (const raw of body.results ?? []) {
        const record = (raw ?? {}) as Record<string, unknown>
        const id = typeof record.id === 'string' ? record.id : ''
        if (!id) continue
        spaces.push({
          id,
          key: typeof record.key === 'string' ? record.key : '',
          name: typeof record.name === 'string' ? record.name : id,
          type: typeof record.type === 'string' ? record.type : undefined,
          homepageId: typeof record.homepageId === 'string' ? record.homepageId : undefined
        })
      }
      const cursor = this.nextCursor(response)
      if (!cursor) break
      path = `/wiki/api/v2/spaces?limit=100&cursor=${encodeURIComponent(cursor)}`
    }
    return spaces
  }

  /** The pages of the site, optionally narrowed to spaces or a title. */
  async listPages(options: { spaceIds?: string[]; title?: string; limit?: number } = {}): Promise<ConfluencePage[]> {
    const pages: ConfluencePage[] = []
    const max = options.limit ?? 200
    const query = new URLSearchParams({ limit: '100', 'body-format': 'storage' })
    for (const spaceId of options.spaceIds ?? []) query.append('space-id', spaceId)
    if (options.title) query.set('title', options.title)
    let path = `/wiki/api/v2/pages?${query.toString()}`
    for (let page = 0; page < 100; page += 1) {
      const response = await this.send(path)
      if (!response.ok) {
        await response.body?.cancel()
        throw new ConfluenceApiError(`Confluence request failed (HTTP ${response.status})`, response.status)
      }
      const body = (await response.json()) as { results?: unknown[] }
      for (const raw of body.results ?? []) {
        const mapped = mapPage(raw)
        if (mapped) pages.push(mapped)
      }
      if (pages.length >= max) return pages.slice(0, max)
      const cursor = this.nextCursor(response)
      if (!cursor) break
      path = `/wiki/api/v2/pages?limit=100&body-format=storage&cursor=${encodeURIComponent(cursor)}${
        (options.spaceIds ?? []).map(id => `&space-id=${encodeURIComponent(id)}`).join('')
      }${options.title ? `&title=${encodeURIComponent(options.title)}` : ''}`
    }
    return pages
  }

  /** One page with its body in storage format. */
  async getPage(id: string): Promise<(ConfluencePage & { body: string }) | undefined> {
    const response = await this.send(`/wiki/api/v2/pages/${encodeURIComponent(id)}?body-format=storage`)
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 404) return undefined
      throw new ConfluenceApiError(`Confluence request failed (HTTP ${response.status})`, response.status)
    }
    const raw = (await response.json()) as Record<string, unknown>
    const page = mapPage(raw)
    if (!page) return undefined
    return { ...page, body: storageBody(raw) }
  }
}

/** A Confluence failure, with the HTTP status the service answered. */
export class ConfluenceApiError extends Error {
  constructor(message: string, readonly status: number | null) {
    super(message)
    this.name = 'ConfluenceApiError'
  }
}

/** Read a record field as a string, with a fallback. */
function fieldString(record: Record<string, unknown>, key: string, fallback = ''): string {
  const value = record[key]
  return typeof value === 'string' ? value : fallback
}

/** The body of a page record in storage format. */
function storageBody(record: Record<string, unknown>): string {
  const body = record.body
  if (!body || typeof body !== 'object') return ''
  const storage = (body as Record<string, unknown>).storage
  if (!storage || typeof storage !== 'object') return ''
  const value = (storage as Record<string, unknown>).value
  return typeof value === 'string' ? value : ''
}

/** Map a page record; undefined when it carries no id. */
function mapPage(raw: unknown): ConfluencePage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const id = fieldString(record, 'id')
  if (!id) return undefined
  const version = record.version
  const links = (record._links ?? {}) as Record<string, unknown>
  return {
    id,
    title: fieldString(record, 'title', id),
    spaceId: fieldString(record, 'spaceId'),
    status: fieldString(record, 'status') || undefined,
    version:
      version && typeof version === 'object' && typeof (version as Record<string, unknown>).number === 'number'
        ? ((version as Record<string, unknown>).number as number)
        : undefined,
    createdAt: fieldString(record, 'createdAt') || undefined,
    updatedAt: fieldString(record, 'updatedAt') || undefined,
    authorId: fieldString(record, 'authorId') || undefined,
    url: fieldString(links, 'webui')
  }
}
