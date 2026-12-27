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

const here = import.meta.dirname, base = fs.mkdtempSync(path.join(os.tmpdir(), 'indexer-')), program = path.join(here, 'ethotype.mjs')
const sha = b => createHash('sha256').update(b).digest('hex')
let port = 20000 + process.pid % 20000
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
  const mine = { program, port: ++port, services: [], gateways: [], ...config }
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
const hostPort = ++port, gateways = [`http://127.0.0.1:${hostPort}`]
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
test('serves nothing but blocks and the root', async () => {
  const at = ++port, p = await serve(a.folder, at), get = where => fetch(`http://127.0.0.1:${at}${where}`)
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
