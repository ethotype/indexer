// Writes blocks in the formats of Ethotype: canonical JSON for a root and a list of checks, DAG-CBOR for an index.
import { createHash } from 'node:crypto'
import { base32, unbase32, join } from './read.js'

const RAW = 0x55, DAG = 0x71
export const cid = (data, codec = RAW) => base32(join([1, codec, 0x12, 32], createHash('sha256').update(data).digest()))
/** The code of a contract is the raw block that has the hash from the index. */
export const codeCid = hash => base32(join([1, RAW, 0x12, 32], Buffer.from(hash, 'hex')))

const order = o => Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1)
const text = v => JSON.stringify(v).replace(/[\u007f-\uffff]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
export const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : v && typeof v === 'object' ? '{' + order(v).map(([k, x]) => text(k) + ':' + canonical(x)).join(',') + '}' : text(v)
export const json = v => { const data = Buffer.from(canonical(v)); return { cid: cid(data), data } }

const head = (type, n) => n < 24 ? [type << 5 | n] : n < 256 ? [type << 5 | 24, n] : [type << 5 | 25, n >> 8, n & 255]
const string = s => [head(3, s.length), Buffer.from(s)]
const link = c => [[0xd8, 0x2a, 0x58, 0x25, 0], unbase32(c.slice(1))]
/** proofs: rule -> contract -> proof */
export function index(proofs) {
  const parts = [[0xa2], string('format'), string('pcc-index-v1'), string('proofs'), head(5, Object.keys(proofs).length),
    ...order(proofs).map(([rule, of]) => [string(rule), head(5, Object.keys(of).length), ...order(of).map(([contract, proof]) => [string(contract), link(proof)])])]
  const flat = p => p.length && typeof p[0] !== 'number' && !(p instanceof Uint8Array) ? p.flatMap(flat) : [p]
  const data = Buffer.from(join(...flat(parts)))
  return { cid: cid(data, DAG), data }
}
