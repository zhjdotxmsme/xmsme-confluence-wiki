/**
 * Host loader entry for xmsme-confluence-wiki.
 *
 * Wiring: the Confluence connection (site + credential), the local page
 * cache, the four `wiki_*` agent tools, and the agent protocol section.
 *
 * Export shape follows the dsh-taskboard lesson: a function/namespace plugin
 * — `name` / `inject` / `apply`, NO default export.
 *
 * @module xmsme-confluence-wiki
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only module imports: they load the cordis Context augmentations
// (ctx.tools / ctx.systemPrompt) and vanish at compile time — the built host
// half keeps ZERO runtime @deepseek-ai imports.
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { ConfluenceClient } from './confluence-client.ts'
import { PageCache, type CachedPage } from './page-cache.ts'
import { storageToMarkdown } from './storage-markdown.ts'
import { registerWikiTools } from './wiki-tools.ts'
import { WIKI_PROTOCOL, WIKI_PROTOCOL_SECTION_NAME, WIKI_PROTOCOL_SECTION_ORDER } from './wiki-protocol-text.ts'
import { readConnection, writeConnection, type ConfluenceConnection } from './confluence-credentials.ts'

/** Cordis plugin name. */
export const name = 'xmsme-confluence-wiki'

/** Required host services (tool registry + prompt assembly). */
export const inject = ['tools', 'systemPrompt']

/** The harness credential seam, narrowed to what the plugin uses. */
interface CredentialStore {
  resolve(ref: string): Promise<{ value: string } | undefined>
  readRecord(key: string): Promise<{ kind: string; payload?: unknown } | undefined>
  modifyRecord(
    key: string,
    mutate: (current: { kind: string; payload?: unknown } | undefined) => Promise<{ kind: string; payload?: unknown } | undefined>
  ): Promise<{ kind: string; payload?: unknown } | undefined>
  deleteRecord(key: string): Promise<void>
}

/** The credential record this plugin owns. */
const CREDENTIAL_KEY = 'xmsme-confluence-wiki/confluence'

/** The token reference a user may set in the environment instead. */
const TOKEN_REF = 'CONFLUENCE_API_TOKEN'

/** The account-email reference a user may set in the environment instead. */
const EMAIL_REF = 'CONFLUENCE_EMAIL'

/**
 * The stored credential payload.
 *
 * The site URL travels with the token: a token belongs to the site that
 * issued it, and a record that outlived a reconnection must not silently
 * authenticate against a different site.
 */
type CredentialPayload = {
  token: string
  email: string
  siteUrl: string
}

/**
 * Mount the host half.
 * @param ctx - the plugin context (tools + systemPrompt injected).
 */
export function apply(ctx: Context): void {
  const home = process.env.DSH_HOME ?? `${process.env.HOME ?? '.'}/.dsh`
  const directory = `${home}/xmsme-confluence-wiki`
  const connectionFile = `${directory}/connection.json`
  const cache = new PageCache(`${directory}/cache`)

  // The credential seam is a service that may not be mounted; every access
  // degrades to "not connected" instead of failing the host at startup.
  const credentialStore = (): CredentialStore | undefined => {
    try {
      return ctx.get('credentials') as CredentialStore | undefined
    } catch {
      return undefined
    }
  }

  const readToken = async (): Promise<{ token: string; email: string; siteUrl: string } | undefined> => {
    const store = credentialStore()
    if (store === undefined) return undefined
    const record = await store.readRecord(CREDENTIAL_KEY)
    if (record?.kind !== 'grant') return undefined
    const payload = record.payload
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined
    const value = payload as CredentialPayload
    if (typeof value.token !== 'string' || !value.token) return undefined
    return {
      token: value.token,
      email: typeof value.email === 'string' ? value.email : '',
      siteUrl: typeof value.siteUrl === 'string' ? value.siteUrl : ''
    }
  }

  /** The connected client, or undefined when no site is connected. */
  const client = async (): Promise<ConfluenceClient | undefined> => {
    const stored = await readToken()
    const connection = stored ?? (await readConnection(connectionFile))
    if (!connection || !connection.siteUrl) return undefined
    const store = credentialStore()
    const environmentToken = store === undefined ? undefined : (await store.resolve(TOKEN_REF))?.value
    const environmentEmail = store === undefined ? undefined : (await store.resolve(EMAIL_REF))?.value
    const token = stored?.token ?? environmentToken
    if (token === undefined) return undefined
    const email = stored?.email ?? connection.email ?? environmentEmail ?? ''
    const siteUrl = stored?.siteUrl ?? connection.siteUrl
    return new ConfluenceClient(siteUrl, email, token)
  }

  /** The cached pages, as the tools see them. */
  const listPages = async (): Promise<CachedPage[]> => {
    const index = await cache.readIndex()
    return Object.values(index.pages).sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''))
  }

  /** Pull the site into the cache. */
  const sync = async (): Promise<{ pages: number; syncedAt: number }> => {
    const confluence = await client()
    if (confluence === undefined) {
      throw new Error('Confluence is not connected. Set CONFLUENCE_EMAIL and CONFLUENCE_API_TOKEN, or store a credential.')
    }
    const spaces = await confluence.listSpaces()
    const spaceKeys = new Map(spaces.map(space => [space.id, space.key]))
    const listed = await confluence.listPages()
    const pages: Array<{ page: CachedPage; body: string }> = []
    for (const page of listed) {
      const full = await confluence.getPage(page.id)
      if (full === undefined) continue
      pages.push({
        page: {
          id: full.id,
          title: full.title,
          spaceId: full.spaceId,
          spaceKey: spaceKeys.get(full.spaceId),
          url: full.url,
          updatedAt: full.updatedAt,
          version: full.version
        },
        body: storageToMarkdown(full.body)
      })
    }
    await cache.write(pages)
    return { pages: pages.length, syncedAt: Date.now() }
  }

  const disposeTools = registerWikiTools(ctx, {
    listPages,
    readPage: id => cache.readPage(id),
    sync
  })
  ctx.effect(() => () => {
    for (const dispose of disposeTools.splice(0)) dispose()
  }, 'xmsme-confluence-wiki: tools')

  // The wiki discipline section: the read-first and untrusted-content rules.
  const disposeSection = ctx.systemPrompt.section({
    name: WIKI_PROTOCOL_SECTION_NAME,
    order: WIKI_PROTOCOL_SECTION_ORDER,
    text: WIKI_PROTOCOL
  })
  ctx.effect(() => disposeSection, 'xmsme-confluence-wiki: protocol section')
}

export { ConfluenceClient, PageCache, registerWikiTools, storageToMarkdown }
export type { ConfluenceConnection }
