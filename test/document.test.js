import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import * as read from '../read.js'
import * as write from '../write.js'
import { open, openPage, listed, encode, decode, PAGES } from '../document.js'
import { table, page } from '../feed.js'
import { Link, base, sha, ports, host, model, put, rule, proof, document, indexer, serve, chain, until, ethereumPort } from './help.js'

const L = cid => new Link(cid), services = [`http://127.0.0.1:${ethereumPort}`]
const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`]
await serve(host, hostPort)
const bytes = cid => fs.readFileSync(path.join(host, 'public/ipfs', cid))
const row = x => write.document([{ library: '', claim: 'PASS', ...x }]).data
const rowsOf = list => decode(write.document(list.map(x => ({ library: '', claim: 'PASS', ...x }))).data).proofs
const start = async (name, config = {}) => {
  const i = indexer(name, { services, gateways, titles: services[0], ...config })
  const { open } = await import('../indexer.js?' + name)
  // The reader keeps its settings in one place, so each indexer here is a process of its own
  return { ...i, process: await serve(i.folder, Number(i.url.split(':')[2])), open }
}
const feed = async (i, q = '') => (await fetch(i.url + '/feed?' + q)).json()
const post = async (i, what, body) => { const r = await fetch(`${i.url}/${what}`, { method: 'POST', body }); return [r.status, await r.json()] }

const exact = rule('exact'), exact2 = rule('exact 2'), broken = rule('broken'), lonely = rule('lonely')
const dai = proof('PASS', exact, Buffer.from('60aa', 'hex'), 'true'), weth = proof('PASS', exact, Buffer.from('60ab', 'hex'), 'true'), bad = proof('PASS', broken, Buffer.from('60ac', 'hex'), 'true')
const rules = map => Object.entries(map).sort(([a], [b]) => a < b ? -1 : 1).map(([name, cid]) => ({ name, rule: L(cid), model: L(model), summary: `Is it ${name}?` }))

// The same file tests the reader in the tool. It comes from the description of the format.
test('gives the answers that every reader has to give', () => {
  for (const { what, hex, page, ok } of JSON.parse(fs.readFileSync(new URL('vectors.json', import.meta.url)))) {
    let mine = true
    try { (page ? openPage : open)(new Uint8Array(Buffer.from(hex, 'hex'))) } catch { mine = false }
    assert.equal(mine, ok, what)
  }
})

test('reads a document like a root of 0.3, with the blocks that it brings along', async () => {
  const inside = [bytes(dai.cid), bytes(exact)], doc = document({ rules: rules({ exact, lonely }), proofs: rowsOf([dai, weth]), blocks: inside })
  const got = []
  read.files.get = cid => cid === doc || cid === lonely || cid === weth.cid ? bytes(cid) : null
  read.files.put = (cid, data) => { got.push(cid); assert.equal(write.cid(data, cid.startsWith('bafy') ? 0x71 : 0x55), cid); return true }
  const p = await read.publisher('dao.eth', doc)
  assert.deepEqual(got.sort(), [dai.cid, exact].sort())
  assert.deepEqual(p.rules.map(r => [r.label, r.cid, r.summary]), [['exact', exact, 'Is it exact?'], ['lonely', lonely, 'Is it lonely?']])
  assert.deepEqual(p.proofs.map(x => [x.cid, x.rule, x.contract, x.claim]).sort(), [dai, weth].map(x => [x.cid, exact, x.contract, 'PASS']).sort())
  // A false copy of the model ends one row and no other
  const other = put([0xa1, 0x65, ...Buffer.from('parts'), 0x81, 0x01], 0x71)
  read.files.get = cid => bytes(cid)
  const lied = rules({ exact, lonely }); lied[0].model = L(other)
  assert.deepEqual((await read.publisher('dao.eth', document({ rules: lied }))).rules.map(r => r.label), ['lonely'])
})

test('keeps its pages until a proof in them goes, and puts small ones together', () => {
  const some = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ cid: write.cid(Buffer.from('p' + (from + i))), rule: exact, contract: sha(Buffer.from('c' + (from + i))), claim: 'PASS', library: '' }))
  const all = some(9000), first = write.document(all.slice(0, 1000))
  assert.deepEqual([first.pages.length, open(first.data).proofs.length], [0, 1000])
  const second = write.document(all.slice(0, 4500), { old: first.pages })
  assert.deepEqual([second.pages.map(p => p.proofs.length), open(second.data).proofs], [[4000, 500], undefined])
  second.pages.forEach(p => { assert.ok(p.data.length < read.LIMIT); openPage(p.data) })
  const third = write.document(all.slice(0, 4600), { old: second.pages })
  assert.deepEqual([third.pages.map(p => p.cid), open(third.data).proofs.length], [second.pages.map(p => p.cid), 100])
  // Without one proof only its page is new
  const less = write.document(all.slice(1, 4600), { old: third.pages })
  assert.deepEqual(less.pages.map((p, i) => p.cid === third.pages[i].cid), [false, true])
  assert.equal(new Set([...less.pages.flatMap(p => p.proofs), ...listed(open(less.data))].map(x => x.cid)).size, 4599)
  // Seventeen small pages, and then more than ever fits into small ones
  let old = []
  for (let i = 0; i < 17; i++) old.push(...write.document(all.slice(i * 100, i * 100 + 100)).pages, { cid: 'x' + i, proofs: all.slice(i * 100, i * 100 + 100) })
  const joined = write.document(all.slice(0, 1700), { old })
  assert.deepEqual([joined.pages.length, joined.pages.flatMap(p => p.proofs).length], [PAGES, 1700])
  const lots = some(17 * 2100); old = Array.from({ length: 17 }, (_, i) => ({ cid: 'x' + i, proofs: lots.slice(i * 2100, i * 2100 + 2100) }))
  const packed = write.document(lots, { old })
  assert.deepEqual(packed.pages.map(p => p.proofs.length), [...Array(8).fill(4000), 3700])
})

test('brings blocks along, but never gets too large for them', () => {
  const x = { ...dai, claim: 'PASS', library: '' }, big = Buffer.alloc(200000, 1), small = Buffer.alloc(3000, 2)
  const d = write.document([x], { blocks: [big, big, small] })
  assert.ok(d.data.length <= write.FULL)
  assert.deepEqual(open(d.data).blocks.map(b => b.length), [200000, 3000])
})

test('publishes a document that has every block it names, and takes in one without a name', async () => {
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: rules({ exact, lonely }), proofs: rowsOf([dai]) })
  const i = await start('sent')
  assert.equal((await post(i, 'document', row(weth)))[1].error, 'Nobody that is listed here has published the rule. Say who has with ?name=example.org')
  assert.deepEqual(await post(i, 'add', JSON.stringify({ name: 'dao.eth' })), [200, { name: 'dao.eth', rules: 2, proofs: 1 }])
  // Somebody without a name hands over the proof itself. Nobody else has it.
  const mine = proof('PASS', exact, Buffer.from('60ad', 'hex'), 'true', false), block = bytes(mine.cid)
  fs.unlinkSync(path.join(host, 'public/ipfs', mine.cid))
  const [status, said] = await post(i, 'document', encode({ format: 'pcc-root-v2', proofs: rowsOf([mine]), blocks: [block] }))
  assert.deepEqual([status, said.proofs], [200, [mine.cid]])
  const answer = await fetch(i.url + '/document'), data = new Uint8Array(await answer.arrayBuffer()), doc = open(data)
  assert.equal(answer.headers.get('content-type'), 'application/vnd.ipld.dag-cbor')
  assert.equal(answer.headers.get('etag'), `"${write.cid(data, 0x71)}"`)
  assert.equal((await fetch(i.url + '/document', { headers: { 'if-none-match': answer.headers.get('etag') } })).status, 304)
  assert.deepEqual(listed(doc).map(x => x.cid).sort(), [dai.cid, mine.cid].sort())
  for (const x of listed(doc)) for (const cid of [x.rule, x.cid]) {
    const block = Buffer.from(await (await fetch(`${i.url}/ipfs/${cid}`)).arrayBuffer())
    assert.equal(write.cid(block, cid.startsWith('bafy') ? 0x71 : 0x55), cid)
  }
  assert.ok(doc.blocks.some(b => write.cid(b) === mine.cid), 'the proof is inside, so nobody has to ask for it')
  let f = await feed(i, 'contract=' + mine.contract)
  assert.deepEqual([f.proofs[0].by, f.proofs[0].checked], [said.document, false])
  assert.deepEqual((await feed(i)).writers.map(w => w.name), ['dao.eth'])
  // The page of the publisher has every rule, whoever has proved it
  const by = await feed(i, 'by=dao.eth')
  assert.deepEqual([Object.keys(by.rules).sort(), by.writers[0].rules], [[exact, lonely].sort(), 2])
  // Whoever puts it under a name gets the credit
  chain.records['ann.eth'] = 'ipfs://' + document({ proofs: rowsOf([mine]) })
  await post(i, 'add', JSON.stringify({ name: 'ann.eth' }))
  f = await feed(i, 'contract=' + mine.contract)
  assert.deepEqual([f.total, f.proofs[0].by], [1, 'ann.eth'])
  // What is not in order or has no proof does not get in
  for (const body of [Buffer.from('hello'), encode({ format: 'pcc-root-v2' }), encode({ format: 'pcc-root-v2', proofs: rowsOf([dai, weth]).reverse() })]) assert.equal((await post(i, 'document', body))[0], 400)
  assert.equal((await post(i, 'document', encode({ format: 'pcc-root-v2', proofs: rowsOf([{ ...weth, claim: 'FAIL' }]) })))[0], 400, 'a copy that lies')
  i.process.kill()
})

test('reads the name that comes with a proof if it does not know the rule', async () => {
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: rules({ exact }) })
  chain.records['eve.eth'] = 'ipfs://' + document({ rules: rules({ lonely }) })
  const i = await start('named')
  assert.equal((await post(i, 'document?name=nobody.eth&name=eve.eth&name=<b>', row(dai)))[0], 400, 'none of them has the rule')
  assert.deepEqual((await post(i, 'document?name=dao.eth', row(dai)))[1].proofs, [dai.cid])
  // It is not read again once the rule is known
  chain.records['late.eth'] = 'ipfs://' + document({ rules: rules({ exact2 }) })
  assert.deepEqual((await post(i, 'document?name=late.eth', row(dai)))[0], 200)
  assert.deepEqual((await feed(i)).writers.map(w => [w.name, w.rules]).sort(), [['dao.eth', 1], ['eve.eth', 1]])
  i.process.kill()
})

test('a document without a name brings no rules and replaces none', async () => {
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: rules({ exact }), proofs: rowsOf([dai]) })
  const i = await start('silent')
  await post(i, 'add', JSON.stringify({ name: 'dao.eth' }))
  await post(i, 'document', encode({ format: 'pcc-root-v2', rules: rules({ mine: lonely }), replaced: [{ old: exact, kind: 'wrong', reason: 'No.' }], proofs: rowsOf([weth]) }))
  const f = await feed(i)
  assert.deepEqual([f.total, Object.keys(f.rules), f.rules[exact].replaced], [2, [exact], undefined])
  i.process.kill()
})

test('goes on with the last document if the new one is not in order', async () => {
  const good = document({ rules: rules({ exact }), proofs: rowsOf([dai]) })
  chain.records['dao.eth'] = 'ipfs://' + good
  const i = await start('last')
  await post(i, 'add', JSON.stringify({ name: 'dao.eth' }))
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: [...rules({ exact }), ...rules({ exact })] })
  assert.deepEqual(await post(i, 'add', JSON.stringify({ name: 'dao.eth' })), [200, { name: 'dao.eth', rules: 1, proofs: 1 }])
  i.process.kill()
})

test('an old rule says what came after it, but only if its author says so', async () => {
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: rules({ broken, exact }), proofs: rowsOf([dai, bad]) })
  const i = await start('replaced')
  await post(i, 'add', JSON.stringify({ name: 'dao.eth' }))
  chain.records['eve.eth'] = 'ipfs://' + document({ rules: rules({ exact }), replaced: [{ old: exact, kind: 'wrong', reason: 'Not mine.' }] })
  await post(i, 'add', JSON.stringify({ name: 'eve.eth' }))
  assert.equal((await feed(i)).rules[exact].replaced, undefined)
  const replaced = [{ old: exact, by: L(exact2), kind: 'outdated', reason: 'Also covers fees.' }, { old: broken, kind: 'wrong', reason: 'It forgets a case.' }].sort((a, b) => a.old < b.old ? -1 : 1)
  chain.records['dao.eth'] = 'ipfs://' + document({ rules: rules({ exact: exact2 }), replaced, proofs: rowsOf([dai, bad]) })
  await post(i, 'add', JSON.stringify({ name: 'dao.eth' }))
  const f = await feed(i)
  assert.deepEqual([f.rules[exact].label, f.rules[exact].by, f.rules[exact].replaced], ['exact', 'dao.eth', { by: exact2, kind: 'outdated', reason: 'Also covers fees.' }])
  assert.deepEqual(f.proofs.map(x => x.cid), [dai.cid], 'a rule that is wrong is no news')
  assert.deepEqual(f.open, [exact2])
  assert.equal(f.writers.find(w => w.name === 'dao.eth').rules, 1, 'old rules do not count')
  const old = await feed(i, 'rule=' + broken)
  assert.deepEqual([old.proofs.map(x => x.cid), old.rules[broken].replaced], [[bad.cid], { by: '', kind: 'wrong', reason: 'It forgets a case.' }])
  i.process.kill()
})

test('a model that is wrong takes its rules along', () => {
  const p = { rules: [{ cid: 'r', label: 'a', summary: '', model: 'm' }], replaced: [], proofs: [] }, seen = { proofs: {}, rules: { r: { by: 'dao.eth', seen: 1 } } }
  const of = (own, home) => table({ publishers: new Map([['dao.eth', { ...p, replaced: own }], ['eve.eth', { rules: [], proofs: [], replaced: [{ old: 'm', kind: 'wrong', by: '', reason: 'eve' }] }]]), seen, accepted: new Set(), refused: new Set(), home }).rules.get('r').replaced
  const row = { old: 'm', kind: 'wrong', by: '', reason: 'x' }, want = { by: '', kind: 'wrong', reason: 'x' }
  assert.deepEqual([of([], []), of([row], []), of([], [row]), of([], [{ ...row, kind: 'outdated' }])], [undefined, want, want, undefined])
})

test('nothing counts as checked once the protocol calls the checker wrong', async () => {
  const mine = document({ rules: rules({ exact }), proofs: rowsOf([dai]) }), config = { services, gateways, titles: services[0], check: [mine] }
  const i = indexer('wrong', config)
  const accepted = () => i.block(decode(i.document()).checks.cid).accepted
  await i.run()
  assert.deepEqual(accepted(), [dai.cid])
  for (const [old, want] of [['lean:4.37.1', [dai.cid]], ['checker:ffffffffffff', [dai.cid]], ['checker:0123456789ab', []]]) {
    chain.records['ethotype.eth'] = 'ipfs://' + document({ replaced: [{ old, kind: 'wrong', reason: 'It accepts too much.' }] })
    const said = await i.run()
    assert.deepEqual(accepted(), want, old)
    assert.equal(/is wrong: It accepts too much/.test(said), !want.length)
  }
  delete chain.records['ethotype.eth']
})

test('what somebody writes about the same question cannot push out an accepted proof', async () => {
  // Five more proofs for one question, and all of them have a lower ID or came earlier
  const code = Buffer.from('60aa', 'hex'), more = Array.from({ length: 5 }, (_, n) => proof('PASS', exact, code, 'other ' + n))
  const loud = document({ proofs: rowsOf(more.slice(0, 4)) }), loud2 = document({ proofs: rowsOf(more.slice(4)) }), mine = document({ rules: rules({ exact }), proofs: rowsOf([dai]) })
  const i = indexer('loud', { services: [], gateways, list: [loud, loud2] })
  await i.run()
  assert.equal(listed(open(i.document())).length, 4)
  fs.writeFileSync(path.join(i.folder, 'indexer.json'), JSON.stringify({ ...JSON.parse(i.file('indexer.json')), check: [mine] }))
  await i.run()
  const all = listed(open(i.document()))
  assert.equal(all.length, 4)
  assert.ok(all.some(x => x.cid === dai.cid))
  assert.equal(listed(open(i.document())).filter(x => x.contract === dai.contract).length, 4)
})
