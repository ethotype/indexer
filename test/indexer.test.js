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
import { table, page } from '../feed.js'
import { createServer } from 'node:http'

const here = import.meta.dirname, base = fs.mkdtempSync(path.join(os.tmpdir(), 'indexer-')), program = path.join(here, 'ethotype.mjs')
const sha = b => createHash('sha256').update(b).digest('hex')
// Ports that are free now
const taken = await Promise.all(Array.from({ length: 24 }, () => new Promise(done => { const s = createServer().listen(0, () => done(s)) })))
const ports = taken.map(s => s.address().port)
await Promise.all(taken.map(s => new Promise(done => s.close(done))))
const running = []
test.after(() => { running.forEach(p => p.kill()); fs.rmSync(base, { recursive: true }) })

const host = path.join(base, 'host'), blocks = path.join(host, 'public/ipfs')
fs.mkdirSync(blocks, { recursive: true })
const put = (data, codec) => { data = Buffer.from(data); const cid = write.cid(data, codec); fs.writeFileSync(path.join(blocks, cid), data); return cid }
const tag = cid => Buffer.concat([Buffer.from([0xd8, 0x2a, 0x58, 0x25, 0]), read.unbase32(cid.slice(1))])
const model = put([0xa1, 0x65, ...Buffer.from('parts'), 0x80], 0x71)
const rule = (name, head = 'pcc-rule-v1') => put(Buffer.concat([Buffer.from([0xa2, 0x65]), Buffer.from('model'), tag(model), Buffer.from([0x69]), Buffer.from('predicate'), tag(put(`${head}\nc ${name}`))]), 0x71)
const proof = (claim, of, code, truth, share = true) => {
  if (share) put(code)
  return { rule: of, contract: sha(code), cid: put(zlib.deflateSync(`pcc-proof-v1 ${claim} ${of} ${code.length} ${sha(code)} - -\n${truth}`)) }
}
function publisher(rules, proofs) {
  const map = {}
  for (const x of proofs) (map[x.rule] ??= {})[x.contract] = x.cid
  const list = write.index(map), put2 = ({ cid, data }) => { fs.writeFileSync(path.join(blocks, cid), data); return cid }
  put2(list)
  const catalog = put2(write.json({ format: 'pcc-catalog-v1', properties: Object.fromEntries(Object.entries(rules).map(([k, cid]) => [k, { cid }])) }))
  return put2(write.json({ format: 'pcc-root-v1', rules: catalog, proofs: [list.cid] }))
}

function indexer(name, config) {
  const folder = path.join(base, name)
  fs.mkdirSync(folder, { recursive: true })
  const mine = { program, port: ports.pop(), watch: false, services: [], gateways: [], ...config }
  fs.writeFileSync(path.join(folder, 'indexer.json'), JSON.stringify(mine))
  const file = p => fs.readFileSync(path.join(folder, p), 'utf8')
  return {
    folder, url: `http://127.0.0.1:${mine.port}`, file,
    run: async () => (await promisify(execFile)('node', [path.join(here, '../indexer.js'), 'run', folder])).stdout,
    root: () => file('public/root').trim().replace('ipfs://', ''),
    calls: () => fs.existsSync(path.join(folder, 'calls')) ? file('calls').trim().split('\n') : [],
    block: cid => JSON.parse(file('public/ipfs/' + cid)),
    checks() { return this.block(this.block(this.root()).checks) },
    listed() { return this.block(this.root()).proofs.flatMap(c => Object.values(read.cbor(fs.readFileSync(path.join(folder, 'public/ipfs', c))).proofs).flatMap(Object.values)) }
  }
}
async function serve(folder, at) {
  const code = `import {open} from ${JSON.stringify(path.join(here, '../indexer.js'))}; const i = await open(${JSON.stringify(folder)}); await i.serve(${at}); console.log('up')`
  const p = spawn('node', ['--input-type=module', '-e', code]); running.push(p)
  await new Promise(done => p.stdout.once('data', done))
  return p
}

const size = rule('size'), owner = rule('owner', 'pcc-rule-v1 storage:0 wallet:signer')
const good = proof('PASS', size, Buffer.from('6001', 'hex'), 'true'), bad = proof('PASS', size, Buffer.from('6002', 'hex'), 'false')
const live = proof('IFF', owner, Buffer.from('6003', 'hex'), 'true'), secret = proof('PASS', size, Buffer.from('6004', 'hex'), 'true', false)
const crash = proof('PASS', size, Buffer.from('6005', 'hex'), 'crash')
const junk = Array.from({ length: 30 }, (_, i) => proof('PASS', size, Buffer.from([0x60, 0x10, i]), 'true'))
const chosen = publisher({ size, owner }, [good, bad, live, secret, crash]), stranger = publisher({}, junk)
fs.writeFileSync(path.join(host, 'indexer.json'), '{}')
const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`]
const server = await serve(host, hostPort)

const a = indexer('a', { check: [chosen], list: [stranger], gateways })
test('checks only the proofs of the chosen names', async () => {
  const said = await a.run()
  assert.deepEqual(a.calls().sort(), [good, bad, live, crash].map(x => x.cid).sort())
  assert.deepEqual(a.checks().accepted, [good, live].map(x => x.cid).sort())
  assert.match(said, /needs the code of the contract, which is not published/)
  assert.ok(junk.every(x => a.listed().includes(x.cid)), 'the others are listed as claims')
})
test('refuses only after a second try, and a crash is no refusal', async () => {
  assert.deepEqual(a.checks().refused, [])
  assert.ok(a.listed().includes(bad.cid))
  await a.run()
  assert.deepEqual(a.checks().refused, [bad.cid])
  assert.ok(!a.listed().includes(bad.cid))
  assert.ok(a.listed().includes(secret.cid) && a.listed().includes(crash.cid))
  await a.run()
  assert.equal(a.calls().filter(c => c === bad.cid).length, 2)
  assert.equal(a.calls().filter(c => c === good.cid).length, 1)
})
test('a program that accepts nothing refuses nothing', async () => {
  const w = indexer('w', { check: [publisher({ size }, [bad])], gateways })
  await w.run(); await w.run()
  assert.deepEqual([w.checks().refused, w.listed()], [[], [bad.cid]])
})
test('two indexers that chose the same get the same root', async () => {
  const b = indexer('b', { check: [chosen], list: [stranger], gateways })
  await b.run(); await b.run()
  assert.equal(b.root(), a.root())
})
test('copies from another indexer when the publisher is gone, and sees where they differ', async () => {
  const one = await serve(a.folder, Number(a.url.split(':')[2]))
  server.kill()
  const c = indexer('c', { check: [chosen], peers: [a.url] })
  let said = await c.run()
  assert.deepEqual(c.checks().accepted, a.checks().accepted)
  assert.match(said, /the same answer for 2, another one for 0/)
  // Now the other one lies about both
  const root = a.block(a.root()), lie = write.json({ ...a.checks(), accepted: [bad.cid], refused: [good.cid] }), top = write.json({ ...root, checks: lie.cid })
  for (const x of [lie, top]) fs.writeFileSync(path.join(a.folder, 'public/ipfs', x.cid), x.data)
  fs.writeFileSync(path.join(a.folder, 'public/root'), 'ipfs://' + top.cid)
  said = await c.run()
  assert.match(said, /another one for 2/)
  assert.match(said, new RegExp(bad.cid + ' is accepted there and refused here'))
  assert.match(said, new RegExp(good.cid + ' is refused there and accepted here'))
  assert.deepEqual(c.checks().accepted, [good, live].map(x => x.cid).sort(), 'and takes over nothing')
  one.kill()
})
// A stand-in for Ethereum: names with a record, contracts and the log
const chain = { records: {}, codes: {}, logs: [] }, W = n => n.toString(16).padStart(64, '0'), pad = h => h.padEnd(Math.ceil(h.length / 64) * 64, '0')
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
const ethereumPort = ports.pop()
await new Promise(done => ethereum.listen(ethereumPort, '127.0.0.1', done))
test.after(() => ethereum.close())
const until = async (get, fits) => { for (let i = 0; i < 80; i++) { try { const v = await get(); if (fits(v)) return v } catch {} await new Promise(d => setTimeout(d, 100)) } throw Error('did not happen') }

test('finds a new name in the log of Ethereum and lists it without a check', async () => {
  const again = ports.pop(), back = await serve(host, again), services = [`http://127.0.0.1:${ethereumPort}`]
  chain.records['writer.eth'] = 'ipfs://' + chosen; chain.logs.push('writer.eth', 'junk.eth')
  const e = indexer('e', { watch: true, services, titles: services[0], gateways: [`http://127.0.0.1:${again}`] })
  const p = spawn('node', [path.join(here, '../indexer.js'), 'serve', e.folder]); running.push(p)
  const feed = async (q = '') => (await fetch(e.url + '/feed?' + q)).json(), add = async body => { const r = await fetch(e.url + '/add', { method: 'POST', body: JSON.stringify(body) }); return [r.status, await r.json()] }
  let f = await until(() => feed('by=writer.eth'), f => f.total === 5)
  assert.ok(f.proofs.every(x => x.by === 'writer.eth' && !x.checked && x.seen > 1e9))
  assert.deepEqual(f.writers.map(w => [w.name, w.rules, w.proofs]), [['writer.eth', 2, 5]])
  assert.equal(f.rules[size].label, 'size')
  assert.deepEqual(e.calls(), [])
  // By hand: a name that is not in the log, and the address of a contract
  chain.records['late.eth'] = 'ipfs://' + stranger; chain.codes['0x' + 'ab'.repeat(20)] = '6001'
  assert.deepEqual(await add({ name: 'late.eth', contracts: ['0x' + 'ab'.repeat(20)] }), [200, { name: 'late.eth', rules: 0, proofs: 30, contracts: ['0x' + 'ab'.repeat(20)] }])
  f = await feed('q=vault')
  assert.deepEqual([f.total, f.proofs[0].cid, f.contracts[good.contract]], [1, good.cid, { address: '0x' + 'ab'.repeat(20), name: 'Vault' }])
  assert.equal((await feed('by=late.eth')).total, 30)
  assert.equal((await feed()).proofs.filter(x => x.by === 'late.eth').length, 3)
  assert.deepEqual(await add({ name: 'nobody.eth' }), [404, { error: 'nobody.eth publishes no rules or proofs yet' }])
  assert.equal((await add({ name: '<b>' }))[0], 400)
  assert.equal((await fetch(e.url + '/add', { method: 'POST', body: 'x'.repeat(9000) }).catch(() => ({ status: 413 }))).status, 413)
  // Whoever takes the record away is no longer listed
  delete chain.records['late.eth']
  assert.equal((await add({ name: 'late.eth' }))[0], 404)
  assert.equal((await feed('by=late.eth')).total, 0)
  p.kill(); back.kill()
})
test('the first one to publish a proof gets the credit, and nobody fills the front page', () => {
  const x = (cid, rule, contract) => ({ cid, rule, contract }), seen = { proofs: {}, rules: { r: { by: 'dao.eth', seen: 1 }, lonely: { by: 'dao.eth', seen: 9 } } }
  const know = (cid, by, at) => { seen.proofs[cid] = { claim: 'PASS', size: 1, by, seen: at } }
  know('p1', 'ann.eth', 10); know('p1b', 'copy.eth', 50); know('p2', 'ben.eth', 20)
  const many = Array.from({ length: 90 }, (_, i) => { know('s' + i, `n${i % 9}.spam.org`, 100 + i); return [`n${i % 9}.spam.org`, x('s' + i, 'r', 'c' + i)] })
  const publishers = new Map([['copy.eth', { rules: [], proofs: [x('p1', 'r', 'dai'), x('p1b', 'r', 'dai'), x('p2', 'r', 'weth')] }], ['ann.eth', { rules: [], proofs: [x('p1', 'r', 'dai')] }],
    ['ben.eth', { rules: [], proofs: [x('p2', 'r', 'weth')] }], ['dao.eth', { rules: [{ cid: 'r', label: 'exact', summary: 'Moves it?' }, { cid: 'lonely', label: 'open', summary: '' }], proofs: [] }],
    ['index.org', { indexer: true, rules: [], proofs: [x('p1', 'r', 'dai')] }]])
  for (const [name, proof] of many) publishers.has(name) ? publishers.get(name).proofs.push(proof) : publishers.set(name, { rules: [], proofs: [proof] })
  const all = table({ publishers, seen, accepted: new Set(), refused: new Set() }), front = page(all, {}, {})
  assert.deepEqual(front.proofs.map(p => p.by), ['n8.spam.org', 'n7.spam.org', 'n6.spam.org', 'ben.eth', 'ann.eth'])
  assert.deepEqual(front.proofs.map(p => !!p.more), [false, false, true, false, false])
  assert.deepEqual(front.open, ['lonely'])
  assert.deepEqual(page(all, {}, { contract: 'dai' }).proofs.map(p => [p.cid, p.by]), [['p1', 'ann.eth']])
  assert.equal(page(all, {}, { q: 'exact ANN' }).total, 1)
  for (const ask of [{ rule: 'r' }, { q: 'exact' }]) assert.equal(page(all, {}, ask).total, 5)
  // All of them are on the page of the writer
  for (const [, p] of many) publishers.get('ann.eth').proofs.push({ ...p, contract: 'x' + p.contract, cid: 'a' + p.cid }), know('a' + p.cid, 'ann.eth', 5)
  const own = skip => { const p = page(table({ publishers, seen, accepted: new Set(), refused: new Set() }), {}, { by: 'ann.eth', skip }); return [p.total, p.proofs.length, p.next] }
  assert.deepEqual([own(0), own(80)], [[91, 40, 40], [91, 11, null]])
  // A checked proof goes before one that only came earlier
  assert.equal(page(table({ publishers, seen, accepted: new Set(['p1b']), refused: new Set() }), {}, { contract: 'dai' }).proofs[0].cid, 'p1b')
})
test('a proof that somebody lists for another contract shows up only where it belongs', async () => {
  const at = ports.pop(), back = await serve(host, at), other = sha(Buffer.from('6099', 'hex'))
  // The same good proof, but the list says that it is about a contract nobody has proven
  const liar = publisher({}, [{ ...good, contract: other }])
  const l = indexer('l', { check: [chosen], list: [liar], gateways: [`http://127.0.0.1:${at}`] })
  await l.run()
  const port = Number(l.url.split(':')[2]), p = await serve(l.folder, port)
  const { open } = await import('../indexer.js'), again = await open(l.folder)
  await again.round(); again.publish()
  assert.deepEqual(again.feed({ contract: other }).proofs, [])
  assert.deepEqual(again.feed({ contract: good.contract }).proofs.map(x => [x.cid, x.checked]), [[good.cid, true]])
  const lists = l.block(l.root()).proofs.map(c => read.cbor(fs.readFileSync(path.join(l.folder, 'public/ipfs', c))).proofs)
  assert.ok(lists.every(of => !of[size]?.[other]), 'nor in the list that others read')
  p.kill(); back.kill()
})
test('serves nothing but blocks and the root', async () => {
  const at = ports.pop(), p = await serve(a.folder, at), get = where => fetch(`http://127.0.0.1:${at}${where}`)
  const block = await get(`/ipfs/${good.cid}?format=raw`)
  assert.equal(block.headers.get('access-control-allow-origin'), '*')
  assert.equal(write.cid(Buffer.from(await block.arrayBuffer())), good.cid)
  for (const where of ['/', '/state.json', '/ipfs/', '/ipfs/..%2f..%2fstate.json', '/ipfs/../../state.json', '/indexer.json']) assert.equal((await get(where)).status, 404, where)
  p.kill()
})
test('takes no block that does not fit its ID', async () => {
  const folder = path.join(base, 'c/public/ipfs'), was = fs.readFileSync(path.join(folder, good.cid))
  read.files.get = () => Buffer.concat([was, Buffer.from([0])])
  await assert.rejects(read.block(good.cid), /Another block came/)
})
test('writes the example of the specification', () => {
  const raw = zlib.deflateSync('x'), one = write.index({ [size]: { [sha(raw)]: write.cid(raw) } })
  assert.deepEqual(read.cbor(one.data).proofs, { [size]: { [sha(raw)]: write.cid(raw) } })
  assert.equal(write.canonical({ b: 1, a: ['ü"\n'] }), '{"a":["\\u00fc\\"\\n"],"b":1}')
})
