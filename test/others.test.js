// Proofs that somebody else has for the rules of the chosen names
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawn } from 'node:child_process'
import * as write from '../write.js'
import { open, listed, decode } from '../document.js'
import { Link, ports, here, host, model, rule, proof, document, indexer, serve, chain, until, running, ethereumPort } from './help.js'

const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`], services = [`http://127.0.0.1:${ethereumPort}`]
await serve(host, hostPort)
const row = x => write.document([{ library: '', ...x }]).data
const rowsOf = list => decode(write.document(list.map(x => ({ library: '', ...x }))).data).proofs
const names = map => Object.entries(map).sort(([a], [b]) => a < b ? -1 : 1).map(([name, cid]) => ({ name, rule: new Link(cid), model: new Link(model) }))
const code = n => Buffer.from([0x60, 0x20, n]), of = list => document({ proofs: rowsOf(list) })

const exact = rule('exact'), foreign = rule('foreign'), platform = document({ rules: names({ exact }) })
const good = proof('PASS', exact, code(1), 'true'), junk = [1, 2, 3, 4].map(n => proof('PASS', exact, code(1), 'junk ' + n))
const inOrder = i => listed(open(i.document())).filter(x => x.contract === good.contract).map(x => x.cid)

test('junk that came first loses its place to a good proof', async () => {
  const other = proof('PASS', foreign, code(9), 'true')
  chain.records['early.eth'] = 'ipfs://' + of(junk); chain.records['dao.eth'] = 'ipfs://' + platform
  const i = indexer('junk', { services, titles: services[0], gateways, check: ['dao.eth'], list: ['early.eth'] })
  await i.run()
  assert.deepEqual(inOrder(i).sort(), junk.map(x => x.cid).sort())
  // The good one comes later and without a name
  const at = Number(i.url.split(':')[2]), p = await serve(i.folder, at)
  const send = async data => { const r = await fetch(i.url + '/document', { method: 'POST', body: data }); return [r.status, await r.json()] }
  chain.records['early.eth'] = 'ipfs://' + document({ rules: names({ foreign }), proofs: rowsOf([...junk, other]) })
  for (const name of ['dao.eth', 'early.eth']) assert.equal((await fetch(i.url + '/add', { method: 'POST', body: JSON.stringify({ name }) })).status, 200)
  const [status, said] = await send(row(good))
  assert.deepEqual([status, said.proofs], [200, []])
  assert.match(said.error, /waits for its check with Lean/)
  p.kill()
  await i.run(); await i.run()
  assert.deepEqual(inOrder(i), [good.cid])
  assert.deepEqual([i.checks().accepted, i.checks().refused], [[good.cid], junk.map(x => x.cid).sort()])
  assert.ok(!i.calls().includes(other.cid), 'a rule of nobody that was chosen costs no check')
  assert.equal(i.calls().filter(c => c === good.cid).length, 1)
  // Whoever sends one again gets told what became of it
  const q = await serve(i.folder, at)
  await fetch(i.url + '/add', { method: 'POST', body: '{"name":"dao.eth"}' })
  assert.deepEqual(await send(row(junk[0])), [400, { error: 'Lean has refused these proofs' }])
  assert.deepEqual((await send(row(good)))[1].proofs, [good.cid])
  q.kill()
})

test('a proof that decides the question goes before those that are good for some values only', async () => {
  const some = [1, 2, 3, 4].map(n => { const x = proof('IF', exact, code(2), 'true'); return n === 1 ? x : { ...proof('IF', exact, code(2), 'true\n' + n), contract: x.contract } })
  const iff = proof('IFF', exact, code(2), 'true')
  const i = indexer('some', { services: [], gateways, check: [platform], list: [of(some)] })
  await i.run()
  assert.equal(i.checks().accepted.length, 4)
  i.set({ list: [of(some), of([iff])] })
  await i.run()
  const mine = listed(open(i.document()))
  assert.equal(mine.length, 4)
  assert.ok(mine.some(x => x.cid === iff.cid))
})

test('everybody takes turns, and the time of an hour is limited', async () => {
  const many = Array.from({ length: 12 }, (_, n) => proof('PASS', exact, code(20 + n), 'false')), one = proof('PASS', exact, code(40), 'true')
  chain.records['many.eth'] = 'ipfs://' + of(many)
  chain.records['one.eth'] = 'ipfs://' + of([one])
  const i = indexer('turns', { services, titles: services[0], gateways, check: [platform], list: ['many.eth', 'one.eth'], minutes: 0.0001 })
  await i.run(); await i.run()
  assert.equal(i.calls().length, 1, 'the time of this hour is used up')
  i.set({ minutes: 10 })
  await i.run()
  assert.ok(i.calls().indexOf(one.cid) <= 1, 'one proof does not wait for twelve of somebody else')
  assert.ok(new Set(i.calls()).size === 13)
})

test('a proof that takes the program down does not come back at once', async () => {
  const hang = proof('PASS', exact, code(50), 'hang'), later = proof('PASS', exact, code(51), 'true')
  const i = indexer('down', { services: [], gateways, check: [platform], list: [of([hang])] })
  const p = spawn('node', [path.join(here, '../indexer.js'), 'run', i.folder]); running.push(p)
  await until(async () => i.calls().length, n => n === 1)
  p.kill('SIGKILL')
  i.set({ list: [of([hang]), of([later])] })
  await i.run()
  assert.deepEqual(i.calls(), [hang.cid, later.cid])
  assert.deepEqual([i.checks().accepted, i.checks().refused], [[later.cid], []])
})
