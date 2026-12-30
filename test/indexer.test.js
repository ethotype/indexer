import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import * as read from '../read.js'
import * as write from '../write.js'
import { table, page } from '../feed.js'
import { decode, encode, open, listed, Link } from '../document.js'
import { base, here, sha, ports, running, host, rule, proof, publisher, indexer, serve, listen, chain, until, ethereumPort } from './help.js'

const size = rule('size'), owner = rule('owner', 'ethotype-rule-v1 storage:0 wallet:signer')
const good = proof('PASS', size, Buffer.from('6001', 'hex'), 'true'), bad = proof('PASS', size, Buffer.from('6002', 'hex'), 'false')
const live = proof('IFF', owner, Buffer.from('6003', 'hex'), 'true'), secret = proof('PASS', size, Buffer.from('6004', 'hex'), 'true', false)
const crash = proof('PASS', size, Buffer.from('6005', 'hex'), 'crash')
const junk = Array.from({ length: 30 }, (_, i) => proof('PASS', size, Buffer.from([0x60, 0x10, i]), 'true'))
const chosen = publisher({ size, owner }, [good, bad, live, secret, crash]), stranger = publisher({}, junk)
const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`]
const server = await serve(host, hostPort)

const a = indexer('a', { check: [chosen], list: [stranger], gateways, minutes: 0 })
test('checks only the proofs of the chosen names if others get no time', async () => {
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
test('two indexers that chose the same get the same document', async () => {
  const b = indexer('b', { check: [chosen], list: [stranger], gateways, minutes: 0 })
  await b.run(); await b.run()
  assert.deepEqual(b.document(), a.document())
})
test('copies from another indexer when the publisher is gone, and sees where they differ', async () => {
  const one = await serve(a.folder, Number(a.url.split(':')[2]))
  server.kill()
  const c = indexer('c', { check: [chosen], peers: [a.url] })
  let said = await c.run()
  assert.deepEqual(c.checks().accepted, a.checks().accepted)
  assert.match(said, /the same answer for 2, another one for 0/)
  // Now the other one lies about both
  const lie = write.json({ ...a.checks(), accepted: [bad.cid], refused: [good.cid] })
  fs.writeFileSync(path.join(a.folder, 'public/ipfs', lie.cid), lie.data)
  const { checks, ...rest } = decode(a.document()), honest = a.document()
  fs.writeFileSync(path.join(a.folder, 'public/document'), encode({ ...rest, checks: new Link(lie.cid) }))
  said = await c.run()
  assert.match(said, /another one for 2/)
  assert.match(said, new RegExp(bad.cid + ' is accepted there and refused here'))
  assert.match(said, new RegExp(good.cid + ' is refused there and accepted here'))
  assert.deepEqual(c.checks().accepted, [good, live].map(x => x.cid).sort(), 'and takes over nothing')
  fs.writeFileSync(path.join(a.folder, 'public/document'), honest)
  one.kill()
})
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
  chain.records['old.eth'] = 'ipfs://' + good.cid
  assert.deepEqual(await add({ name: 'old.eth' }), [404, { error: 'The record of old.eth names no document' }])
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
  // The rules are on the front page too, with or without a proof, the newest first
  assert.deepEqual(front.shown, ['lonely', 'r'])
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
test('the front page lists rules, and one owner cannot fill it', () => {
  const rules = Array.from({ length: 5 }, (_, i) => ({ cid: 'k' + i, label: 'k' + i, summary: '' }))
  const seen = { proofs: {}, rules: Object.fromEntries([...rules.map((r, i) => [r.cid, { by: `n${i}.big.org`, seen: 10 + i }]), ['old', { by: 'dao.eth', seen: 99, label: 'was' }], ['new', { by: 'dao.eth', seen: 1 }]]) }
  const publishers = new Map([...rules.map((r, i) => [`n${i}.big.org`, { rules: [r], proofs: [] }]),
    ['dao.eth', { rules: [{ cid: 'new', label: 'now', summary: 'Pays it?' }], replaced: [{ old: 'old', by: 'new', kind: 'better', reason: '' }], proofs: [] }]])
  const all = table({ publishers, seen, accepted: new Set(), refused: new Set() })
  // A rule that was replaced is not news
  assert.deepEqual(page(all, {}, {}).shown, ['k4', 'k3', 'k2', 'new'])
  assert.deepEqual(page(all, {}, { q: 'pays' }).shown, ['new'])
  assert.deepEqual(page(all, {}, { by: 'dao.eth' }).shown, [])
  for (const cid of page(all, {}, {}).shown) assert.ok(page(all, {}, {}).rules[cid])
})

test('environments count current rules once and collect starts independently of publisher order', () => {
  const rule = (cid, model = 'm') => ({ cid, model, label: cid, summary: '' })
  const place = (from, model = 'm', chain = 'eip155:1') => ({ chain, from, model })
  const pub = (rules, places = []) => ({ rules, places, proofs: [] })
  const list = [
    ['chain.eth', pub([], [place(0), place(10), place(15, ''), place(20, 'unused')])],
    ['z.eth', pub([rule('r'), rule('s'), rule('t', 'other')], [place(2), place(10)])],
    ['a.eth', pub([rule('r')], [place(3, 'm', 'test:chain')])],
    ['old.eth', { ...pub([rule('old'), rule('bad', 'withdrawn')]), replaced: [{ old: 'old', by: 'r', kind: 'outdated' }] }],
    ['peer.eth', { ...pub([rule('peer')], [place(99)]), indexer: true }],
    ['bafyrei' + 'a'.repeat(52), pub([rule('no-name')], [place(98)])]
  ]
  const seen = { rules: { old: { by: 'old.eth', model: 'm' }, r: { by: 'z.eth' } }, proofs: {} }
  for (const publishers of [new Map(list), new Map(list.reverse())]) {
    const all = table({ publishers, seen, accepted: new Set(), refused: new Set(), home: [{ old: 'withdrawn', kind: 'wrong' }] })
    const front = page(all, {}, {})
    assert.deepEqual(front.models, {
      m: { rules: 2, by: ['a.eth', 'z.eth'], chains: { 'eip155:1': [0, 2, 10], 'test:chain': [3] }, said: [] },
      other: { rules: 1, by: ['z.eth'], chains: {}, said: [] }
    })
    for (const ask of [{ by: 'a.eth' }, { rule: 'r' }, { q: 'a' }, { contract: 'x' }, { skip: 40 }])
      assert.deepEqual(page(all, {}, ask).models, {})
    for (const [rule, model] of [['old', 'm'], ['bad', 'withdrawn'], ['r', 'm']])
      assert.equal(page(all, {}, { rule }).rules[rule].model, model)
  }
})

test('model descriptions stay with their publishers, independently of who wrote the rules', () => {
  const pub = (name, gaps, rules = []) => ({ rules, proofs: [], models: [
    { cid: 'm', name, gaps, details: 'Only in the document' }, { cid: 'unused', name: 'other' }
  ] })
  const publishers = new Map([
    ['z.eth', pub('machine', 'No gas costs', [{ cid: 'r', model: 'm', label: 'pay', summary: '' }])],
    ['peer.eth', { ...pub('peer'), indexer: true }],
    ['bafyrei' + 'a'.repeat(52), pub('anonymous')],
    ['b.eth', pub('machine', 'No fees')], ['a.eth', pub('interpreter')]
  ])
  const all = table({ publishers, seen: { rules: {}, proofs: {} }, accepted: new Set(), refused: new Set() })
  const front = page(all, {}, {})
  assert.deepEqual(front.models, { m: { rules: 1, by: ['z.eth'], chains: {}, said: [
    { by: 'a.eth', name: 'interpreter', summary: '', gaps: '' },
    { by: 'b.eth', name: 'machine', summary: '', gaps: 'No fees' },
    { by: 'z.eth', name: 'machine', summary: '', gaps: 'No gas costs' }
  ] } })
})

test('the feed ignores the reserved model name even for data read by an older parser', () => {
  const publisher = name => ({ rules: [], proofs: [], models: [{ cid: 'm', name }] })
  const publishers = new Map([
    ['rules.eth', { rules: [{ cid: 'r', model: 'm', label: 'pay', summary: '' }], proofs: [] }],
    ['a.eth', publisher('code-alone')], ['b.eth', publisher('code-alone-2')]
  ])
  const all = table({ publishers, seen: { rules: {}, proofs: {} }, accepted: new Set(), refused: new Set() })
  assert.deepEqual(page(all, {}, {}).models.m.said, [
    { by: 'b.eth', name: 'code-alone-2', summary: '', gaps: '' }
  ])
})

test('a large list of descriptions falls back to documents without dropping individual warnings', () => {
  const said = Array.from({ length: 2000 }, (_, i) => ({ by: i + '.eth', name: 'machine', summary: '例'.repeat(160), gaps: '例'.repeat(160) }))
  const m = { rules: 1, by: ['a.eth'], chains: {}, said }
  const all = { proofs: [], rules: new Map(), writers: [], models: new Map([['m', m]]) }
  const front = page(all, {}, {})
  assert.deepEqual(front.models.m, { rules: 1, by: ['a.eth'], chains: {} })
  assert.equal(m.said.length, 2000)
  assert.ok(Buffer.byteLength(JSON.stringify(front)) <= read.LIMIT)
})

test('the first 40 environments are ranked by rule count and then ID', () => {
  const rules = Array.from({ length: 41 }, (_, i) => ({ cid: 'r' + i, label: 'a', summary: '', model: 'm' + (50 - i) }))
  rules.push({ ...rules[0], cid: 'extra' })
  const publishers = new Map([['large.eth', { rules, proofs: [] }]])
  const all = table({ publishers, seen: { rules: {}, proofs: {} }, accepted: new Set(), refused: new Set() })
  const front = page(all, {}, {})
  assert.equal(front.shown.length, 3)
  assert.deepEqual(Object.keys(front.models), ['m50', ...Array.from({ length: 39 }, (_, i) => 'm' + (10 + i))])
  assert.equal(all.models.get('m49').rules, 1, 'a direct link can still describe it')
})

test('a proof that somebody lists for another contract shows up only where it belongs', async () => {
  const at = ports.pop(), back = await serve(host, at), other = sha(Buffer.from('6099', 'hex'))
  // The same good proof, but the list says that it is about a contract nobody has proven
  const liar = publisher({}, [{ ...good, contract: other }])
  const l = indexer('l', { check: [chosen], list: [liar], gateways: [`http://127.0.0.1:${at}`] })
  await l.run()
  const port = Number(l.url.split(':')[2]), p = await serve(l.folder, port)
  const again = await (await import('../indexer.js')).open(l.folder)
  await again.round(); again.publish()
  assert.deepEqual(again.feed({ contract: other }).proofs, [])
  assert.deepEqual(again.feed({ contract: good.contract }).proofs.map(x => [x.cid, x.checked]), [[good.cid, true]])
  assert.ok(listed(open(l.document())).every(x => x.contract !== other), 'nor in the list that others read')
  p.kill(); back.kill()
})
test('serves nothing but blocks and its document', async ctx => {
  const url = await listen(ctx, a.folder), get = where => fetch(url + where)
  const block = await get(`/ipfs/${good.cid}?format=raw`)
  assert.equal(block.headers.get('access-control-allow-origin'), '*')
  assert.equal(write.cid(Buffer.from(await block.arrayBuffer())), good.cid)
  for (const where of ['/', '/root', '/state.json', '/ipfs/', '/ipfs/..%2f..%2fstate.json', '/ipfs/../../state.json', '/indexer.json']) assert.equal((await get(where)).status, 404, where)
})
test('takes no block that does not fit its ID', async () => {
  const folder = path.join(base, 'c/public/ipfs'), was = fs.readFileSync(path.join(folder, good.cid))
  read.files.get = () => Buffer.concat([was, Buffer.from([0])])
  await assert.rejects(read.block(good.cid), /Another block came/)
})
test('writes its notes in one form only', () => {
  assert.equal(write.canonical({ b: 1, a: ['ü"\n'] }), '{"a":["\\u00fc\\"\\n"],"b":1}')
})
