import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import * as read from '../read.js'
import * as write from '../write.js'
import { createServer } from 'node:http'
import { open as openIndexer } from '../indexer.js'

import { encode, decode, open, listed, rows, Link } from '../document.js'

// What the tests share: blocks on a host, publishers, indexers and a stand-in for Ethereum
export const here = import.meta.dirname, base = fs.mkdtempSync(path.join(os.tmpdir(), 'indexer-')), program = path.join(here, 'ethotype.mjs')
export const sha = b => createHash('sha256').update(b).digest('hex')
// Ports that are free now
const taken = await Promise.all(Array.from({ length: 24 }, () => new Promise(done => { const s = createServer().listen(0, () => done(s)) })))
export const ports = taken.map(s => s.address().port)
await Promise.all(taken.map(s => new Promise(done => s.close(done))))
export const running = []
test.after(() => { running.forEach(p => p.kill()); fs.rmSync(base, { recursive: true }) })

export const host = path.join(base, 'host'), blocks = path.join(host, 'public/ipfs')
fs.mkdirSync(blocks, { recursive: true })
fs.writeFileSync(path.join(host, 'indexer.json'), '{}')
export const put = (data, codec) => { data = Buffer.from(data); const cid = write.cid(data, codec); fs.writeFileSync(path.join(blocks, cid), data); return cid }
const tag = cid => Buffer.concat([Buffer.from([0xd8, 0x2a, 0x58, 0x25, 0]), read.unbase32(cid.slice(1))])
export const model = put([0xa1, 0x65, ...Buffer.from('parts'), 0x80], 0x71)
export const rule = (name, head = 'ethotype-rule-v1') => put(Buffer.concat([Buffer.from([0xa2, 0x65]), Buffer.from('model'), tag(model), Buffer.from([0x69]), Buffer.from('predicate'), tag(put(`${head}\nc ${name}`))]), 0x71)
export const proof = (claim, of, code, truth, share = true) => {
  if (share) put(code)
  return { rule: of, contract: sha(code), cid: put(zlib.deflateSync(`ethotype-proof-v1 ${claim} ${of} ${code.length} ${sha(code)} - -\n${truth}`)) }
}
export const publisher = (rules, proofs) => document({
  rules: Object.keys(rules).length ? Object.keys(rules).sort().map(name => ({ name, rule: new Link(rules[name]), model: new Link(model) })) : undefined,
  proofs: rows(proofs)
})

export function indexer(name, config) {
  const folder = path.join(base, name)
  fs.mkdirSync(folder, { recursive: true })
  const mine = { program, port: ports.pop(), watch: false, services: [], gateways: [], ...config }
  fs.writeFileSync(path.join(folder, 'indexer.json'), JSON.stringify(mine))
  const file = p => fs.readFileSync(path.join(folder, p), 'utf8')
  return {
    folder, url: `http://127.0.0.1:${mine.port}`, file,
    set: more => fs.writeFileSync(path.join(folder, 'indexer.json'), JSON.stringify({ ...JSON.parse(file('indexer.json')), ...more })),
    run: async () => (await promisify(execFile)('node', [path.join(here, '../indexer.js'), 'run', folder])).stdout,
    calls: () => fs.existsSync(path.join(folder, 'calls')) ? file('calls').trim().split('\n') : [],
    block: cid => JSON.parse(file('public/ipfs/' + cid)),
    document: () => fs.readFileSync(path.join(folder, 'public/document')),
    checks() { return this.block(decode(this.document()).checks.cid) },
    listed() { return listed(open(this.document())).map(x => x.cid) }
  }
}
// Let the OS choose the port when no other service needs it in advance.
export async function listen(ctx, folder) {
  const server = await (await openIndexer(folder)).serve(0, '127.0.0.1')
  ctx.after(() => server.close())
  return 'http://127.0.0.1:' + server.address().port
}
export async function serve(folder, at) {
  const code = `import {open} from ${JSON.stringify(path.join(here, '../indexer.js'))}; const i = await open(${JSON.stringify(folder)}); await i.serve(${at}); console.log('up')`
  const p = spawn('node', ['--input-type=module', '-e', code]); running.push(p)
  await new Promise((done, no) => { p.stdout.once('data', done); p.stderr.once('data', e => no(Error(String(e)))) })
  return p
}

/** A document. Links are written as Link, rows have to be in order already. */
export { Link }
export const document = value => put(encode({ format: 'ethotype-document-v1', ...value }), 0x71)

// A stand-in for Ethereum: names with a record, contracts and the log
export const chain = { records: {}, codes: {}, logs: [] }, W = n => n.toString(16).padStart(64, '0'), pad = h => h.padEnd(Math.ceil(h.length / 64) * 64, '0')
const abi = h => W(32) + W(h.length / 2) + pad(h)
const wire = name => name.split('.').map(l => l.length.toString(16).padStart(2, '0') + Buffer.from(l).toString('hex')).join('') + '00'
const answers = {
  eth_blockNumber: () => '0x' + (26721000 + 50).toString(16), eth_getCode: ([a]) => '0x' + (chain.codes[a.toLowerCase()] || ''),
  eth_getLogs: ([{ topics }]) => { assert.equal(topics[2], '0x87ef8a99d159d868c9cba060bec7dde91443534383c6b69a5dbc5344f257f57d'); return chain.logs.map(name => ({ transactionHash: name, topics: [topics[0][0], '0x1', topics[2]] })) },
  eth_getTransactionByHash: ([name]) => ({ input: '0xac9650d8' + W(32) + wire(name) + W(7) }),
  eth_call: ([{ data }]) => { const name = Object.keys(chain.records).find(n => data.includes(wire(n))); return '0x' + W(64) + W(0) + pad(W(abi(name ? Buffer.from(chain.records[name]).toString('hex') : '').length / 2) + abi(name ? Buffer.from(chain.records[name]).toString('hex') : '')) }
}
const ethereum = createServer(async (request, response) => {
  if (request.method === 'GET') return response.end(JSON.stringify({ compilation: { name: 'Vault' } }))
  let body = ''
  for await (const part of request) body += part
  const { id, method, params } = JSON.parse(body)
  response.end(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method](params) }))
})
export const ethereumPort = ports.pop()
await new Promise(done => ethereum.listen(ethereumPort, '127.0.0.1', done))
test.after(() => ethereum.close())
export const until = async (get, fits) => { for (let i = 0; i < 80; i++) { try { const v = await get(); if (fits(v)) return v } catch {} await new Promise(d => setTimeout(d, 100)) } throw Error('did not happen') }

