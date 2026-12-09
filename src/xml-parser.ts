/**
 * A minimal XML parser for Confluence's storage format.
 *
 * The storage format is XHTML, so the document is well-formed XML and a
 * real parser is the honest way to read it. Node has no DOMParser, and a
 * runtime dependency for a parser is a dependency the plugin's users would
 * have to install — so the parser lives here, small enough to read.
 *
 * It handles exactly what the storage format contains: elements, attributes,
 * text, CDATA sections, comments, processing instructions and the five
 * predefined entities plus numeric ones.
 *
 * @module xmsme-confluence-wiki/xml-parser
 */

/** One parsed node. */
export type XmlNode =
  | { type: 'text'; text: string }
  | { type: 'element'; tag: string; attributes: Record<string, string>; children: XmlNode[] }

/** The XML entities Confluence's storage format uses. */
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

/** Decode the XML entities. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    const decoded = ENTITIES[entity]
    return decoded ?? match
  })
}

/** A parse failure, with the offset where it was found. */
export class XmlParseError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message)
    this.name = 'XmlParseError'
  }
}

/** The document as a parsed element tree. */
export type XmlDocument = { type: 'element'; tag: string; attributes: Record<string, string>; children: XmlNode[] }

/**
 * Parse an XML document.
 *
 * The fragment is wrapped in a synthetic root, so a fragment that is not
 * well-formed on its own (a bare `<p>` without a closing tag, for example)
 * still parses — the storage format's real content is always balanced, but
 * a hand-edited page must not take the whole cache down.
 */
export function parseXml(fragment: string): XmlDocument {
  const source = fragment
  const root: XmlNode[] = []
  const stack: Array<{ tag: string; attributes: Record<string, string>; children: XmlNode[] }> = [
    { tag: '#root', attributes: {}, children: root }
  ]
  let index = 0
  while (index < source.length) {
    const next = source.indexOf('<', index)
    if (next === -1) {
      const text = source.slice(index)
      if (text.trim()) pushText(stack, text)
      break
    }
    if (next > index) pushText(stack, source.slice(index, next))
    if (source.startsWith('<!--', next)) {
      const end = source.indexOf('-->', next)
      index = end === -1 ? source.length : end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', next)) {
      const end = source.indexOf(']]>', next)
      const text = source.slice(next + 9, end === -1 ? source.length : end)
      if (text) pushText(stack, text, true)
      index = end === -1 ? source.length : end + 3
      continue
    }
    if (source.startsWith('<?', next) || source.startsWith('<!', next)) {
      const end = source.indexOf('>', next)
      index = end === -1 ? source.length : end + 1
      continue
    }
    if (source.startsWith('</', next)) {
      const end = source.indexOf('>', next)
      const tag = source.slice(next + 2, end === -1 ? source.length : end).trim()
      // Close the matching open element; a stray close tag is ignored.
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.tag === tag) {
          stack.length = depth
          break
        }
      }
      index = end === -1 ? source.length : end + 1
      continue
    }
    const parsed = parseOpenTag(source, next)
    if (parsed === undefined) {
      // A '<' that starts nothing: treat it as text.
      pushText(stack, '<')
      index = next + 1
      continue
    }
    const element: XmlNode = { type: 'element', tag: parsed.tag, attributes: parsed.attributes, children: [] }
    stack[stack.length - 1]!.children.push(element)
    if (!parsed.selfClosing) stack.push({ tag: parsed.tag, attributes: parsed.attributes, children: element.children })
    index = parsed.end
  }
  return { type: 'element', tag: '#root', attributes: {}, children: root }
}

/** Add a text node to the current element. */
function pushText(stack: Array<{ children: XmlNode[] }>, text: string, raw = false): void {
  const value = raw ? text : decodeEntities(text)
  if (!value) return
  stack[stack.length - 1]!.children.push({ type: 'text', text: value })
}

/** The parsed form of one open tag. */
type OpenTag = { tag: string; attributes: Record<string, string>; selfClosing: boolean; end: number }

/** Parse one open tag at `start`. */
function parseOpenTag(source: string, start: number): OpenTag | undefined {
  const nameMatch = /^<([A-Za-z_][\w.:-]*)/.exec(source.slice(start))
  if (!nameMatch) return undefined
  const tag = nameMatch[1]!
  const attributes: Record<string, string> = {}
  let index = start + nameMatch[0].length
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index]!)) index += 1
    if (source[index] === '>' || source.startsWith('/>', index)) break
    const attributeMatch = /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/.exec(source.slice(index))
    if (!attributeMatch) {
      index += 1
      continue
    }
    attributes[attributeMatch[1]!] = decodeEntities(attributeMatch[3] ?? attributeMatch[4] ?? '')
    index += attributeMatch[0].length
  }
  if (source.startsWith('/>', index)) return { tag, attributes, selfClosing: true, end: index + 2 }
  const end = source.indexOf('>', index)
  if (end === -1) return undefined
  return { tag, attributes, selfClosing: false, end: end + 1 }
}

/** The text content of a node, with entities already decoded. */
export function textContent(node: XmlNode): string {
  if (node.type === 'text') return node.text
  return node.children.map(textContent).join('')
}

/** The element children of a node. */
export function elementChildren(node: XmlNode): Array<{ type: 'element'; tag: string; attributes: Record<string, string>; children: XmlNode[] }> {
  if (node.type !== 'element') return []
  return node.children.filter(
    (child): child is { type: 'element'; tag: string; attributes: Record<string, string>; children: XmlNode[] } =>
      child.type === 'element'
  )
}

/** The first descendant element with the given tag and attribute, or undefined. */
export function findElement(
  node: XmlNode,
  tag: string,
  attribute?: { name: string; value: string }
): (XmlNode & { type: 'element' }) | undefined {
  if (node.type !== 'element') return undefined
  for (const child of node.children) {
    if (child.type !== 'element') continue
    if (child.tag === tag && (attribute === undefined || child.attributes[attribute.name] === attribute.value)) {
      return child
    }
    const nested = findElement(child, tag, attribute)
    if (nested !== undefined) return nested
  }
  return undefined
}

/** Every descendant element with the given tag and attribute value. */
export function findElements(
  node: XmlNode,
  tag: string,
  attribute?: { name: string; value: string }
): Array<XmlNode & { type: 'element' }> {
  const found: Array<XmlNode & { type: 'element' }> = []
  if (node.type !== 'element') return found
  for (const child of node.children) {
    if (child.type !== 'element') continue
    if (child.tag === tag && (attribute === undefined || child.attributes[attribute.name] === attribute.value)) {
      found.push(child)
    }
    found.push(...findElements(child, tag, attribute))
  }
  return found
}
