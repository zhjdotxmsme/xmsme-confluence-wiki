/**
 * Confluence storage format (XHTML) to Markdown.
 *
 * Confluence's storage format is HTML with `<ac:...>` macro elements. The
 * macros carry no prose of their own — a code block, a table or an image
 * macro holds its payload in attributes or children — so each is rendered
 * as the Markdown it corresponds to, and an unknown macro contributes its
 * text children rather than being dropped.
 *
 * @module xmsme-confluence-wiki/storage-markdown
 */
import { decodeEntities, elementChildren, findElement, findElements, parseXml, textContent, type XmlNode } from './xml-parser.ts'

/** Render a text node. */
function renderText(node: XmlNode): string {
  return node.type === 'text' ? node.text : ''
}

/** Render the children of a node. */
function renderChildren(node: XmlNode): string {
  if (node.type !== 'element') return ''
  return node.children.map(renderNode).join('')
}

/** Render an image macro as a Markdown image. */
function renderImage(node: XmlNode & { type: 'element' }): string {
  const parameters = findElements(node, 'ac:parameter')
  const value = (name: string): string => {
    const parameter = parameters.find(candidate => candidate.attributes['ac:name'] === name)
    return parameter === undefined ? '' : textContent(parameter).trim()
  }
  const url = value('src')
  if (!url) return ''
  return `![${value('alt').replace(/[[\]]/g, '')}](${url})`
}

/** Render a link macro as a Markdown link. */
function renderLink(node: XmlNode & { type: 'element' }): string {
  const parameters = findElements(node, 'ac:parameter')
  const value = (name: string): string => {
    const parameter = parameters.find(candidate => candidate.attributes['ac:name'] === name)
    return parameter === undefined ? '' : textContent(parameter).trim()
  }
  const url = value('url')
  const body = renderChildren(node).trim()
  return url ? (body ? `[${body}](${url})` : `[${url}](${url})`) : body
}

/**
 * Render a structured macro.
 *
 * The macros worth rendering are the ones that hold content: a code macro
 * (its payload is in `ac:plain-text-body`), an image macro, a link macro
 * and a container-like macro. Every other macro has no prose of its own and
 * contributes its children.
 */
function renderMacro(node: XmlNode & { type: 'element' }): string {
  const name = node.attributes['ac:name'] ?? ''
  if (name === 'code' || name === 'codeblock') {
    const body = findElement(node, 'ac:plain-text-body')
    const languageElement = findElement(node, 'ac:parameter', { name: 'ac:name', value: 'language' })
    const language = languageElement === undefined ? '' : textContent(languageElement).trim()
    const code = body === undefined ? '' : textContent(body).replace(/^\n/, '').replace(/\n$/, '')
    return `\`\`\`${language}\n${code}\n\`\`\``
  }
  if (name === 'image') return renderImage(node)
  if (name === 'link' || name === 'viewpage' || name === 'viewlink') return renderLink(node)
  // A macro with no prose of its own contributes whatever it holds.
  return renderChildren(node)
}

/** Render a list. */
function renderList(node: XmlNode & { type: 'element' }, ordered: boolean): string {
  const items = elementChildren(node).filter(child => child.tag.toLowerCase() === 'li')
  const lines: string[] = []
  let index = 1
  for (const item of items) {
    const body = renderChildren(item).trim()
    if (!body) continue
    const marker = ordered ? `${index}.` : '-'
    index += 1
    const [first = '', ...rest] = body.split('\n')
    lines.push(`${marker} ${first}`)
    for (const line of rest) lines.push(line ? `  ${line}` : '')
  }
  return lines.join('\n')
}

/** Render a table as a Markdown table. */
function renderTable(node: XmlNode & { type: 'element' }): string {
  const rows = findElements(node, 'tr')
  if (!rows.length) return ''
  const rendered = rows.map(row => {
    const cells = findElements(row, 'th').concat(findElements(row, 'td')).map(cell =>
      renderChildren(cell).trim().replace(/\|/g, '\\|')
    )
    return `| ${cells.join(' | ')} |`
  })
  const header = rendered[0] ?? '| |'
  const divider = `|${(header.match(/\|/g)?.length ?? 2) - 1}${'---|'}`
  return [header, divider, ...rendered.slice(1)].join('\n')
}

/** Render one node. */
function renderNode(node: XmlNode): string {
  if (node.type === 'text') return node.text
  const tag = node.tag.toLowerCase()
  switch (tag) {
    case 'br':
      return '\n'
    case 'strong':
    case 'b':
      return `**${renderChildren(node).trim()}**`
    case 'em':
    case 'i':
      return `*${renderChildren(node).trim()}*`
    case 'del':
    case 's':
      return `~~${renderChildren(node).trim()}~~`
    case 'code':
      return `\`${textContent(node).trim()}\``
    case 'pre':
    case 'ac:code':
      return `\`\`\`\n${textContent(node).replace(/^\n/, '').replace(/\n$/, '')}\n\`\`\``
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const level = Number(tag.slice(1)) || 1
      return `${'#'.repeat(level)} ${renderChildren(node).trim()}`
    }
    case 'ul':
      return renderList(node, false)
    case 'ol':
      return renderList(node, true)
    case 'li':
      return renderChildren(node).trim()
    case 'blockquote':
      return renderChildren(node)
        .trim()
        .split('\n')
        .map(line => (line ? `> ${line}` : '>'))
        .join('\n')
    case 'hr':
      return '---'
    case 'a': {
      const href = node.attributes.href ?? ''
      const body = renderChildren(node).trim()
      return href ? (body ? `[${body}](${href})` : `[${href}](${href})`) : body
    }
    case 'img': {
      const src = node.attributes.src ?? ''
      const alt = node.attributes.alt ?? ''
      return src ? `![${alt.replace(/[[\]]/g, '')}](${src})` : ''
    }
    case 'ac:image':
      return renderImage(node)
    case 'ac:link':
      return renderLink(node)
    case 'ac:structured-macro':
      return renderMacro(node)
    case 'ac:plain-text-body':
    case 'ac:parameter':
      return textContent(node)
    case 'table':
      return renderTable(node)
    case 'p':
      return renderChildren(node).trim()
    default:
      return renderChildren(node)
  }
}

/**
 * Convert a storage-format document to Markdown.
 *
 * A document that does not parse falls back to its decoded text: half a
 * page is better than none, and the failure stays visible.
 */
export function storageToMarkdown(storage: string): string {
  const trimmed = storage.trim()
  if (!trimmed) return ''
  const document = parseXml(trimmed)
  const blocks: string[] = []
  for (const child of document.children) {
    const rendered = renderNode(child).trim()
    if (rendered) blocks.push(rendered)
  }
  if (blocks.length) return blocks.join('\n\n')
  return decodeEntities(trimmed).trim()
}
