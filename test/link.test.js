// Links to share: what a chat shows for a name, a rule, a proof and a contract
import test from 'node:test'
import assert from 'node:assert/strict'
import { open } from '../indexer.js'
import { rows } from '../document.js'
import { isLink, about, preview } from '../link.js'
import { ports, host, rule, proof, document, model, Link, indexer, serve, chain, ethereumPort } from './help.js'

const hostPort = ports.pop(), gateways = [`http://127.0.0.1:${hostPort}`], services = [`http://127.0.0.1:${ethereumPort}`]
await serve(host, hostPort)
const R = 'bafyrei' + 'a'.repeat(52), P = 'bafkrei' + 'b'.repeat(52), LATER = 'bafkrei' + 'c'.repeat(52), DAI = 'd'.repeat(64), OTHER = 'e'.repeat(64), AT = '0x6b175474e89094c44da98b954eedeac495271d0f'
const board = (more = {}) => ({
  rules: new Map([[R, { label: 'exact-transfer', summary: 'Does a transfer move exactly the amount?', by: 'lending.example.org', proofs: 2, ...more }]]),
  proofs: [{ cid: P, rule: R, contract: DAI, claim: 'PASS', by: 'lending.example.org', checked: true }, { cid: LATER, rule: R, contract: OTHER, claim: 'PASS', by: 'bafyrei' + 'f'.repeat(52), checked: false }],
  writers: [{ name: 'lending.example.org', rules: 1, proofs: 1 }]
})
const contracts = { [DAI]: { address: '0x6B175474E89094C44Da98b954EedeAC495271d0F', name: 'Dai' } }
const tags = html => Object.fromEntries([...html.matchAll(/<meta (?:property|name|http-equiv)="([^"]+)" content="([^"]*)">/g)].map(m => [m[1], m[2]]))

test('says what a link is about, in the words of the explorer', () => {
  const of = q => about(board(), contracts, q)
  assert.deepEqual(of('lending.example.org'), { title: 'lending.example.org', text: '1 rule and 1 proof about smart contracts, published with Ethotype.' })
  assert.deepEqual(of(R), { title: 'lending.example.org/exact-transfer', text: 'Does a transfer move exactly the amount? 2 proofs.' })
  assert.deepEqual(of(P), { title: 'exact-transfer for Dai', text: 'PASS. Does a transfer move exactly the amount? Published by lending.example.org.' })
  assert.deepEqual(of(DAI), { title: 'Dai', text: '1 proof: exact-transfer.' })
  assert.deepEqual(of(AT), of(DAI), 'an address leads to the same contract')
  assert.equal(about(board({ replaced: { kind: 'wrong' } }), contracts, R).title, 'lending.example.org/exact-transfer, withdrawn')
  assert.equal(about(board({ proofs: 0 }), contracts, R).text, 'Does a transfer move exactly the amount? No proof yet.')
})
test('environment previews name the publishers and the chains they describe', () => {
  const by = ['dex.example.org', 'lending.example.org', 'wallet.example.org']
  const q = 'bafyrei' + 'f'.repeat(52)
  const of = chains => about({ ...board(), models: new Map([[q, { rules: 4, by, chains }]]) }, contracts, q)
  assert.equal(of({}).title, 'An environment')
  assert.deepEqual(of({ 'eip155:1': [1, 2], 'test:other': [3] }), {
    title: 'An environment for Ethereum, test:other', text: '4 rules by dex.example.org, lending.example.org, wallet.example.org'
  })
})

test('a proof that nobody has checked here only claims, and what is unknown gets the words of the protocol', () => {
  const later = about(board(), contracts, LATER)
  assert.equal(later.title, 'exact-transfer for contract eeeeeeee…eeeeee')
  assert.equal(later.text, 'Claims PASS. Does a transfer move exactly the amount?', 'without a name there is nobody to name')
  for (const q of ['', 'nobody.eth', 'bafkrei' + 'z'.repeat(52), '0x' + '1'.repeat(40), '9'.repeat(64)]) assert.match(about(board(), contracts, q).text, /^Trust code you have never seen/)
  assert.equal(about(board(), contracts, '').title, 'Ethotype, an open protocol')
  assert.deepEqual(['a.eth', R, AT, DAI, 'transfer', '../feed', 'A.eth', '0x12', 'a b.eth'].map(isLink), [true, true, true, true, false, false, false, false, false])
})
test('a publisher cannot write markup or hide text in a preview', () => {
  const evil = '"><script>alert(1)</script>\n<meta property="og:image" content="https://evil.example/x.png">\u202e&amp;' + 'x'.repeat(400)
  const html = preview(about(board({ label: evil, summary: evil }), contracts, R), 'https://index.example.org/link/' + R, 'https://index.example.org/link.png', 'https://ethotype.eth.limo/#' + R)
  assert.equal(html.match(/<script/g), null)
  assert.equal(html.match(/<meta /g).length, 14, 'no tag of the publisher')
  assert.equal(tags(html)['og:image'], 'https://index.example.org/link.png')
  assert.ok(!/[\u202e\n]/.test(tags(html)['og:title'] + tags(html)['og:description']))
  assert.ok(tags(html)['og:title'].replace(/&#\d+;/g, '.').length <= 90 && tags(html)['og:description'].replace(/&#\d+;/g, '.').length <= 220)
  assert.equal(tags(html).refresh, '0;url=https://ethotype.eth.limo/#' + R)
})

test('the indexer serves the page and the picture, and nothing else under /link', async ctx => {
  const exact = rule('exact'), good = proof('PASS', exact, Buffer.from('6001', 'hex'), 'true')
  chain.records['dao.eth'] = 'ipfs://' + document({
    rules: [{ name: 'exact', rule: new Link(exact), model: new Link(model) }], proofs: rows([good]),
    places: [{ chain: 'eip155:1', from: 100, model: new Link(model) }, { chain: 'eip155:1', from: 200 }]
  })
  const i = indexer('links', { services, titles: services[0], gateways, check: ['dao.eth'] })
  await i.run()
  // Let the OS choose a free port separately for the direct and proxied cases.
  async function listen() {
    const server = await (await open(i.folder)).serve(0, '127.0.0.1')
    ctx.after(() => server.close())
    return 'http://127.0.0.1:' + server.address().port
  }
  const base = await listen(), get = (at, more) => fetch(base + at, { redirect: 'manual', ...more })
  assert.equal((await get('/add', { method: 'POST', body: JSON.stringify({ name: 'dao.eth' }) })).status, 200)
  const name = await get('/link/dao.eth'), html = await name.text(), t = tags(html)
  assert.deepEqual([name.status, name.headers.get('content-type'), name.headers.get('content-security-policy')], [200, 'text/html; charset=utf-8', "default-src 'none'"])
  assert.deepEqual([t['og:title'], t['og:description']], ['dao.eth', '1 rule and 1 proof about smart contracts, published with Ethotype.'])
  assert.deepEqual([t['og:url'], t['og:image'], t.refresh], [base + '/link/dao.eth', base + '/link.png', '0;url=https://ethotype.eth.limo/#dao.eth'])
  assert.equal(tags(await (await get('/link/' + exact)).text())['og:title'], 'dao.eth/exact')
  assert.equal(tags(await (await get('/link/' + good.cid)).text())['og:description'], 'PASS. Published by dao.eth.')
  const front = await (await get('/feed')).json()
  assert.equal(front.rules[exact].model, model)
  assert.deepEqual(front.models, { [model]: { rules: 1, by: ['dao.eth'], chains: { 'eip155:1': [100] } } })
  const env = tags(await (await get('/link/' + model)).text())
  assert.deepEqual([env['og:title'], env['og:description'], env.refresh],
    ['An environment for Ethereum', '1 rule by dao.eth', '0;url=https://ethotype.eth.limo/#' + model])
  const upper = tags(await (await get('/link/DAO.eth')).text())
  assert.deepEqual([upper.refresh, upper['og:url']], ['0;url=https://ethotype.eth.limo/#dao.eth', base + '/link/dao.eth'])
  const picture = await get('/link.png'), bytes = Buffer.from(await picture.arrayBuffer())
  assert.deepEqual([picture.status, picture.headers.get('content-type'), bytes.subarray(1, 4).toString(), bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [200, 'image/png', 'PNG', 1200, 630])
  const head = await get('/link/dao.eth', { method: 'HEAD' })
  assert.deepEqual([head.status, await head.text()], [200, ''])
  for (const at of ['/', '/link', '/link/', '/link/transfer', '/link/dao.eth/x', '/link/%E0%A4%A', '/link/..%2Ffeed', '/link.png/x', '/other']) assert.equal((await get(at)).status, 404, at)
  assert.equal((await get('/link/dao.eth', { method: 'POST' })).status, 405)
  // Behind a proxy the indexer does not know its own address, so its operator says it
  i.set({ address: 'https://index.example.org/', explorer: 'https://explorer.example.org/' })
  const proxy = await listen(), told = tags(await (await fetch(proxy + '/link/dao.eth')).text())
  assert.deepEqual([told['og:url'], told['og:image'], told.refresh], ['https://index.example.org/link/dao.eth', 'https://index.example.org/link.png', '0;url=https://explorer.example.org/#dao.eth'])
})
