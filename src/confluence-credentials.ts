/**
 * The Confluence connection, stored in the DSH credential seam.
 *
 * The site and the account name are not secrets and live in the plugin's
 * own file; the token lives in the harness credential seam, so there is one
 * copy of the secret, in the place the user can already see and revoke it.
 *
 * @module dsh-confluence-wiki/confluence-credentials
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** The non-secret part of a Confluence connection. */
export type ConfluenceConnection = {
  /** The site URL without a trailing slash. */
  siteUrl: string
  /** The account email. */
  email: string
}

/** The persisted connection, without the secret. */
type StoredConnection = {
  version: 1
  siteUrl: string
  email: string
}

/** Read the stored connection, or undefined when none was saved. */
export async function readConnection(file: string): Promise<ConfluenceConnection | undefined> {
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredConnection>
    if (typeof parsed.siteUrl !== 'string' || !parsed.siteUrl) return undefined
    return {
      siteUrl: parsed.siteUrl,
      email: typeof parsed.email === 'string' ? parsed.email : ''
    }
  } catch {
    return undefined
  }
}

/** Write the connection atomically, so a crash cannot leave a half-written file. */
export async function writeConnection(file: string, connection: ConfluenceConnection): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const payload: StoredConnection = {
    version: 1,
    siteUrl: connection.siteUrl,
    email: connection.email
  }
  const temp = `${file}.tmp`
  await writeFile(temp, JSON.stringify(payload, null, 2), { mode: 0o600 })
  await rename(temp, file)
}

/** Normalize a user-entered site URL; rejects embedded credentials and non-HTTP schemes. */
export function normalizeSiteUrl(siteUrl: string): string {
  const trimmed = siteUrl.trim()
  if (!trimmed) throw new Error('Enter a Confluence site URL.')
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const url = new URL(withProtocol)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Enter an HTTP or HTTPS Confluence site URL without credentials.')
  }
  url.pathname = url.pathname.replace(/\/+$/, '')
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}
