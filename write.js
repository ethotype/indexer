// Writes a document with its pages, and the notes of an indexer.
import { createHash } from 'node:crypto'
import { base32, join } from './read.js'
import { Link, PAGES, encode, rows } from './document.js'

const RAW = 0x55, DAG = 0x71
export const cid = (data, codec = RAW) => base32(join([1, codec, 0x12, 32], createHash('sha256').update(data).digest()))
/** The code of a contract is the raw block that has the hash from the list. */
export const codeCid = hash => base32(join([1, RAW, 0x12, 32], Buffer.from(hash, 'hex')))

const order = o => Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1)
const text = v => JSON.stringify(v).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
export const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : v && typeof v === 'object' ? '{' + order(v).map(([k, x]) => text(k) + ':' + canonical(x)).join(',') + '}' : text(v)
export const json = v => { const data = Buffer.from(canonical(v)); return { cid: cid(data), data } }

const dag = value => { const data = Buffer.from(encode(value)); return { cid: cid(data, DAG), data } }
/** So many proofs always fit into one page, and so many bytes a document has before its proofs move into a page. */
export const PAGE = 4000, FULL = 1 << 18
const page = list => ({ ...dag({ format: 'ethotype-page-v1', proofs: rows(list) }), proofs: list })
const parts = list => Array.from({ length: Math.ceil(list.length / PAGE) }, (_, i) => page(list.slice(i * PAGE, (i + 1) * PAGE)))
/**
 * proofs: what to list, at most PAGE * PAGES. old: the pages so far, [{ cid, proofs }]. more: further keys.
 * blocks: gives the blocks to bring along, the most useful first, until there is no room.
 * A page stays as it is until one of its proofs goes, so a reader loads it once.
 */
export function document(proofs, { old = [], more = {}, blocks = [] } = {}) {
  const want = new Set(proofs.map(x => x.cid))
  let pages = old.map(p => { const left = p.proofs.filter(x => want.delete(x.cid)); return left.length === p.proofs.length ? p : left.length ? page(left) : null }).filter(Boolean)
  let rest = proofs.filter(x => want.has(x.cid))
  const make = blocks => dag({ format: 'ethotype-document-v1', ...more, proofs: rest.length ? rows(rest) : undefined, older: pages.length ? pages.map(p => new Link(p.cid)) : undefined, blocks: blocks.length ? blocks : undefined })
  let bare = make([])
  if (bare.data.length > FULL) { pages = [...parts(rest), ...pages]; rest = [] }
  while (pages.length > PAGES) {
    const small = pages.toSorted((a, b) => a.proofs.length - b.proofs.length).slice(0, 2), both = small.flatMap(p => p.proofs)
    if (both.length <= PAGE) pages = [page(both), ...pages.filter(p => !small.includes(p))]
    else { pages = parts(pages.flatMap(p => p.proofs)); break }
  }
  bare = make([])
  const inside = []
  let room = FULL - bare.data.length - 16
  for (const b of blocks) { if (room < 256) break; if (b.length + 5 <= room) { inside.push(b); room -= b.length + 5 } }
  return { ...inside.length ? make(inside) : bare, pages }
}
