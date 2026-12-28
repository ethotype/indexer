// Room for everybody: whoever has the most gives way first
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import * as write from '../write.js'
import { decode, encode } from '../document.js'
import { Link, ports, host, model, rule, proof, document, indexer, serve, chain, ethereumPort } from './help.js'

const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`], services = [`http://127.0.0.1:${ethereumPort}`]
await serve(host, hostPort)
const rowsOf = list => decode(write.document(list.map(x => ({ library: '', ...x }))).data).proofs
const of = list => document({ proofs: rowsOf(list) }), exact = rule('exact')
// 400 KB of text, which takes 200 KB when it is packed
let n = 0
const large = () => proof('PASS', exact, Buffer.from([0x61, n++]), 'true\n' + randomBytes(200000).toString('hex'))
const folder = i => path.join(i.folder, 'public/ipfs'), files = i => new Set(fs.readdirSync(folder(i)))
const size = i => [...files(i)].reduce((sum, cid) => sum + fs.statSync(path.join(folder(i), cid)).size, 0)
const edit = (i, change) => { const state = JSON.parse(i.file('state.json')); change(state); fs.writeFileSync(path.join(i.folder, 'state.json'), JSON.stringify(state)) }

test('whoever has the most loses blocks first, and the chosen names lose none', async () => {
  const mine = large(), small = large(), big = Array.from({ length: 12 }, large)
  const platform = document({ rules: [{ name: 'exact', rule: new Link(exact), model: new Link(model) }], proofs: rowsOf([mine]) })
  chain.records['small.eth'] = 'ipfs://' + of([small]); chain.records['big.eth'] = 'ipfs://' + of(big)
  // big.eth also lists the proof of small.eth, which does not make it one that can go
  chain.records['a.big.eth'] = 'ipfs://' + of([small])
  const i = indexer('space', { services, titles: services[0], gateways, check: [platform], list: ['big.eth', 'a.big.eth', 'small.eth'], minutes: 0, space: 4 })
  assert.match(await i.run(), /Made room: 0 of/)
  assert.ok(big.every(x => files(i).has(x.cid)), 'what has just come stays for now')
  for (const cid of files(i)) fs.utimesSync(path.join(folder(i), cid), 1e9, 1e9)
  const said = await i.run(), here = files(i), left = big.filter(x => here.has(x.cid)).length
  assert.match(said, /Made room: 1 of/)
  assert.ok(here.has(mine.cid) && here.has(small.cid) && here.has(exact) && here.has(platform))
  assert.ok(left > 2 && left < 12, `${left} of 12 are left`)
  assert.ok(size(i) < 3e6)
  // What is gone is no longer in the document that others read
  assert.ok(i.listed().every(cid => here.has(cid)))
  assert.ok(i.listed().includes(small.cid))
})

test('the versions of its own document do not fill the space', async () => {
  const all = Array.from({ length: 6 }, large), i = indexer('own', { services: [], gateways, list: [], space: 4 })
  for (let k = 1; k <= 6; k++) { i.set({ list: [of(all.slice(0, k))] }); await i.run() }
  const own = Object.keys(JSON.parse(i.file('state.json')).own)
  assert.ok(own.every(cid => files(i).has(cid)))
  const sum = own.reduce((n, cid) => n + fs.statSync(path.join(folder(i), cid)).size, 0)
  assert.ok(sum > 2e5 && sum <= 4e5, `${sum} bytes, and a tenth of the space is 400000`)
  // Nothing else is here than what it wrote, the documents it read and the proofs
  assert.equal([...files(i)].filter(cid => cid.startsWith('bafy') && fs.statSync(path.join(folder(i), cid)).size > 1e5).length, 1)
})

test('forgets what nobody lists any more, but not at once', async () => {
  const [gone, stays] = [large(), large()]
  chain.records['ann.eth'] = 'ipfs://' + of([gone, stays])
  const i = indexer('forget', { services, titles: services[0], gateways, list: ['ann.eth'] })
  const known = () => Object.keys(JSON.parse(i.file('state.json')).proofs).sort()
  await i.run()
  chain.records['ann.eth'] = 'ipfs://' + of([stays])
  await i.run()
  assert.deepEqual(known(), [gone.cid, stays.cid].sort())
  edit(i, state => { for (const x of Object.values(state.proofs)) x.seen -= 90000 })
  await i.run()
  assert.deepEqual(known(), [stays.cid])
})

test('reads only so many new proofs of one owner in an hour', async () => {
  const many = Array.from({ length: 1100 }, (_, k) => proof('PASS', exact, Buffer.from([0x62, k >> 8, k & 255]), 'true', false))
  const docs = [many.slice(0, 550), many.slice(550)].map(of)
  chain.records['a.flood.eth'] = 'ipfs://' + docs[0]; chain.records['b.flood.eth'] = 'ipfs://' + docs[1]
  const i = indexer('flood', { services, titles: services[0], gateways, watch: false, list: ['a.flood.eth', 'b.flood.eth'] })
  const it = await (await import('../indexer.js')).open(i.folder)
  for (let k = 0; k < 7; k++) await it.round()
  assert.equal(Object.keys(it.state.proofs).length, 1000)
})
