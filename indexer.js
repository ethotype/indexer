#!/usr/bin/env node
// Finds publishers, lists what they have at once, checks proofs of the domains that its operator chose and proofs of others
// for the rules of these domains, and compares notes with other indexers.
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import * as read from './read.js'
import * as write from './write.js'
import * as discover from './discover.js'
import { Link, SAME, PAGES, open as unfold, openPage, listed, fits } from './document.js'
import { table, page, owner } from './feed.js'
import { checker } from './check.js'
import { isLink, about, preview } from './link.js'

const DEFAULTS = { check: [], list: [], hide: [], peers: [], contracts: [], program: 'ethotype', port: 8080, every: 5, minutes: 10, space: 20000, explorer: 'https://ethotype.eth.limo', address: '' }
const EACH = 1000, RULES = 200          // what one name can list
const AT_ONCE = 100, IN_HOUR = 1000     // new proofs that are read for a name in one round, and for one owner in an hour
const NAMES = 10000, OF_ONE = 20        // names in all, and of one owner such as example.org
const SENT = 1000, OF_SENT = 100        // documents that came without a name, and proofs of one of them
const PARTS = 200                       // blocks of a rule or of a library of one proof
const REFUSED = 5000                    // refused proofs that the notes name
const HOUR = 3600, ADDS = 30            // requests to look at a name, in a minute

const say = (...words) => console.log(...words)
const settle = async work => { try { return await work } catch (e) { return e } }
const now = () => Math.floor(Date.now() / 1000)
const isAddress = a => /^0x[0-9a-fA-F]{40}$/.test(a)
async function each(items, width, work) {
  const queue = [...items]
  await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await work(queue.shift()) }))
}

export async function open(folder) {
  const config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(path.join(folder, 'indexer.json'))) }
  const out = path.join(folder, 'public'), blocks = path.resolve(out, 'ipfs'), at = path.join(folder, 'state.json')
  fs.mkdirSync(blocks, { recursive: true })
  const place = cid => path.join(blocks, cid)
  const save = (file, data) => { fs.writeFileSync(file + '.new', data); fs.renameSync(file + '.new', file) }
  let space = fs.readdirSync(blocks).reduce((n, f) => n + fs.statSync(place(f)).size, 0)
  const here = new Set(fs.readdirSync(blocks))
  const drop = cid => { if (here.delete(cid)) { space -= fs.statSync(place(cid)).size; fs.unlinkSync(place(cid)) } }
  const keep = (cid, data) => { if (!fs.existsSync(place(cid))) { save(place(cid), data); space += data.length } here.add(cid) }
  read.files.get = cid => fs.existsSync(place(cid)) ? fs.readFileSync(place(cid)) : null
  read.files.put = (cid, data) => { if (space < config.space * 1e6) keep(cid, data); return true }
  if (config.services) read.RPCS.splice(0, 9, ...config.services)
  if (config.gateways) read.GATEWAYS.splice(0, 9, ...config.gateways)
  read.GATEWAYS.push(...config.peers)

  const state = { checker: '', lean: '', accepted: [], failed: {}, names: {}, proofs: {}, rules: {}, contracts: {}, own: {}, again: {}, spent: null, ...fs.existsSync(at) ? JSON.parse(fs.readFileSync(at)) : {} }
  const accepted = new Set(state.accepted), later = new Map(), publishers = new Map(), others = new Map()
  const chosen = new Set(config.check), hidden = name => config.hide.some(h => name === h || name.endsWith('.' + h))
  // A program that accepts nothing at all is the wrong one, so its refusals do not count
  const refused = () => new Set(accepted.size ? Object.keys(state.failed).filter(cid => state.failed[cid] > 1) : [])
  const store = () => { state.accepted = [...accepted].sort(); save(at, JSON.stringify(state)) }
  // Nobody vouches for a document that came without a name. Its ID stands in for one.
  const unnamed = name => read.isCid(name) && !chosen.has(name) && !config.list.includes(name)
  // Whatever a program accepted counts for nothing once the protocol calls this program wrong
  const wrong = () => publishers.get(read.HOME)?.replaced.find(r => r.kind === 'wrong' && ['checker:' + state.checker, 'lean:' + state.lean].includes(r.old))
  const sure = () => wrong() ? new Set() : accepted
  let view = null
  const changed = () => { view = null }

  /** Something that did not answer gets asked again after 5 minutes, then 10, and so on up to a day. */
  const wait = key => { const old = later.get(key)?.pause || 150; later.set(key, { pause: Math.min(old * 2, 86400), until: now() + Math.min(old * 2, 86400) }) }
  const waits = key => later.get(key)?.until > now()

  // ---- What the publishers have ----

  /** Reads one name and lists what it has. Returns what came of it. */
  async function look(name) {
    const known = state.names[name], mine = chosen.has(name)
    if (hidden(name)) throw Error(`${name} is not listed here`)
    if (!known && !mine && !config.list.includes(name) && name !== read.HOME && !unnamed(name)) {
      const all = Object.keys(state.names).filter(n => !unnamed(n))
      if (all.length >= NAMES || all.filter(n => owner(n) === owner(name)).length >= OF_ONE) throw Error('There is no room for another name of this owner')
    }
    let root = read.isCid(name) ? name : await settle(read.rootOf(name))
    if (root instanceof Error) {
      if (/publishes no rules/.test(root.message)) { delete state.names[name]; publishers.delete(name); changed() }
      else if (known) root = known.root   // nobody answered, so the last known root counts
      if (root instanceof Error) throw root
    }
    const most = mine ? undefined : EACH
    // Something that cannot be read is like no answer, so the last root counts here too
    const p = await read.publisher(name, root, most).catch(e => { if (known && known.root !== root) return read.publisher(name, known.root, most); throw e })
    if (!mine) { p.rules = p.rules.slice(0, RULES); p.proofs = p.proofs.slice(0, EACH); p.replaced = p.replaced.slice(0, EACH) }
    if (unnamed(name)) Object.assign(p, { unnamed: true, rules: [], replaced: [], proofs: p.proofs.filter(x => state.rules[x.rule]).slice(0, OF_SENT) })
    p.indexer = !!p.top.checks
    publishers.set(name, p)
    state.names[name] = { root: p.root, seen: known?.seen || now(), read: now() }
    // The label stays known when the name goes on to a new version of the rule
    if (!p.indexer) for (const r of p.rules) {
      const old = state.rules[r.cid]
      if (!old || old.by === name) state.rules[r.cid] = { by: name, seen: old?.seen || now(), label: r.label, summary: r.summary.slice(0, 240), model: r.model }
    }
    changed()
    await headlines(name, p)
    return p
  }

  /** Whether this indexer has a proof and what it rests on. */
  const has = known => [known.rule, known.library].every(cid => !cid || here.has(cid))
  /** How many new proofs of this owner can be read now. Those without a name are many people. */
  let reads = { hour: 0, by: {} }
  function room(who) {
    const hour = Math.floor(now() / HOUR)
    if (reads.hour !== hour) reads = { hour, by: {} }
    return waits('space ' + who) ? 0 : Math.max(0, Math.min(AT_ONCE, (who ? 1 : 10) * IN_HOUR - (reads.by[who] || 0)))
  }
  /** The first line of each new proof. It has to say the same as the list that names the proof. */
  async function headlines(name, p) {
    const lacks = x => { const known = state.proofs[x.cid]; return !known || !here.has(x.cid) || !has(known) }
    const fresh = p.proofs.filter(x => lacks(x) && !waits(x.cid)).slice(0, chosen.has(name) ? undefined : room(owner(name)))
    if (!chosen.has(name)) reads.by[owner(name)] = (reads.by[owner(name)] || 0) + fresh.length
    await each(fresh, 6, async x => {
      const proof = await settle(read.proof(x.cid)), old = state.proofs[x.cid]
      if (proof instanceof Error || !read.agrees(proof, x) || !fits(proof)) { wait(x.cid); return }
      const { rule, contract, claim, library, size } = proof
      state.proofs[x.cid] = { rule, contract, claim, library, size, by: old?.by || '', seen: old?.seen || now() }
      changed()
      for (const cid of [rule, library]) if (cid && await settle(read.block(cid)) instanceof Error) wait(x.cid)
    })
    // The credit goes to the first name. An indexer or a document without a name is none.
    if (!p.indexer && !p.unnamed) for (const x of p.proofs) if (state.proofs[x.cid]?.by === '' && honest(x)) { state.proofs[x.cid].by = name; changed() }
  }
  // Somebody else can list a known proof for a contract that it says nothing about. Such a row does not count.
  const honest = x => { const known = state.proofs[x.cid]; return !known || read.agrees(known, x) }
  const honestly = p => ({ ...p, proofs: p.proofs.filter(honest) })

  /** Addresses whose code is what a proof is about. Anybody can check this, so anybody can name them. */
  async function contract(address) {
    const code = await read.code(address)
    if (!code.length) throw Error(`There is no contract at ${address}`)
    const hash = read.hex(await read.sha256(code))
    if (config.contracts.includes(address)) keep(write.cid(code), code)
    if (!state.contracts[hash]?.name) state.contracts[hash] = { address, name: await discover.title(address, config.titles) }
    changed()
    return { hash, code }
  }

  async function peer(where) {
    const old = others.get(where)
    const answer = await fetch(where + '/document', { headers: old ? { 'if-none-match': `"${old.tag}"` } : {}, redirect: 'error', signal: AbortSignal.timeout(12000) })
    if (answer.status === 304) return old.names
    if (!answer.ok) throw Error('has no document')
    const data = await read.body(answer), p = await read.whole(where, write.cid(data, 0x71), data, write.PAGE * PAGES)
    const checks = p.top.checks ? JSON.parse(Buffer.from(await read.block(p.top.checks))) : {}
    const list = v => Array.isArray(v) ? v.filter(read.isCid) : []
    const names = Object.keys(checks.read || {}).filter(read.isName).slice(0, NAMES)
    others.set(where, { proofs: p.proofs, tag: p.root, names, checker: String(checks.checker), accepted: list(checks.accepted), refused: list(checks.refused) })
    return names
  }

  /** Everything that costs no check. */
  async function round() {
    const due = new Set(config.check.concat(config.list, read.HOME)), when = [], started = new Map(publishers)
    const log = config.watch === false ? { names: [] } : await settle(discover.changed(state.block, config.services))
    if (log instanceof Error) say(`The log of Ethereum: ${log.message}`)
    else { log.names.forEach(n => due.add(n)); when.push(() => { state.block = log.next }) }
    for (const where of config.peers) {
      const names = await settle(peer(where))
      if (names instanceof Error) say(`${where}: ${names.message}`)
      else { names.filter(n => !state.names[n]).forEach(n => due.add(n)); await headlines(where, { ...others.get(where), indexer: true }) }
    }
    for (const [name, n] of Object.entries(state.names)) if (!publishers.has(name) || n.read < now() - HOUR) due.add(name)
    for (const address of config.contracts) {
      if (Object.values(state.contracts).some(c => c.address === address && c.name)) continue
      const c = await settle(contract(address))
      if (c instanceof Error) say(`${address}: ${c.message}`)
    }
    await each([...due].filter(n => (read.isName(n) || read.isCid(n)) && !hidden(n) && !waits(n)), 8, async name => {
      const p = await settle(Promise.race([look(name), new Promise((_, no) => setTimeout(no, 120000, Error('took too long')).unref())]))
      if (p instanceof Error) { if (!chosen.has(name)) wait(name); if (chosen.has(name) || state.names[name]) say(`${name}: ${p.message}`) }
      else if (started.get(name)?.root !== p.root) say(`${name}: ${p.rules.length} rules, ${p.proofs.length} proofs`)
    })
    when.forEach(f => f())
    forget()
    if (space > config.space * 75e4) await tidy()
    store()
  }

  // ---- Room for everybody ----

  /** The IDs in a value, in their order. */
  const links = v => typeof v === 'string' ? read.isCid(v) ? [v] : [] : v && typeof v === 'object' ? Object.values(v).flatMap(links) : []
  /** Adds these blocks and all that they link, as far as they are here. */
  function collect(cids, into) {
    const todo = [...cids].reverse()
    while (todo.length) {
      const cid = todo.pop()
      if (!cid || into.has(cid) || !here.has(cid)) continue
      into.add(cid)
      if (cid.startsWith('bafy')) try { todo.push(...links(read.cbor(fs.readFileSync(place(cid)))).reverse()) } catch {}
    }
    return into
  }
  /**
   * Makes room. The chosen names keep everything. The rest is shared: whoever has the most loses blocks first, so nobody can
   * push out the others with many large proofs. Each owner keeps documents first, then what Lean has accepted, then what came first.
   */
  async function tidy() {
    const mine = new Set(Object.keys(state.own).filter(cid => here.has(cid))), owners = new Map(), was = space
    const rows = list => list.flatMap(x => [x.cid, x.library, x.rule, write.codeCid(x.contract)])
    const of = who => owners.get(who) || owners.set(who, new Set()).get(who)
    collect(Object.entries(state.contracts).filter(([, c]) => config.contracts.includes(c.address)).map(([hash]) => write.codeCid(hash)), mine)
    const names = Object.entries(state.names).sort(([, a], [, b]) => a.seen - b.seen)
    for (const [name, { root }] of names) if (chosen.has(name) || name === read.HOME) collect([root, ...rows(publishers.get(name)?.proofs || [])], mine)
    const strangers = names.filter(([name]) => !chosen.has(name) && name !== read.HOME)
    for (const [name, { root }] of strangers) {
      if (here.has(root)) of(owner(name)).add(root)
      collect(rows((publishers.get(name)?.proofs || []).filter(x => accepted.has(x.cid) && honest(x))), of(owner(name)))
      await new Promise(setImmediate)
    }
    for (const [name, { root }] of strangers) {
      const all = of(owner(name))
      all.delete(root)
      collect([root, ...rows(publishers.get(name)?.proofs || [])], all)
      await new Promise(setImmediate)
    }
    for (const [where, o] of others) collect(rows(o.proofs), of(owner(where)))

    const size = cid => here.has(cid) ? fs.statSync(place(cid)).size : 0, sum = set => [...set].reduce((n, cid) => n + (mine.has(cid) ? 0 : size(cid)), 0)
    const stay = new Set(mine), list = [...owners].map(([who, all]) => ({ who, all, sum: sum(all) })).sort((a, b) => a.sum - b.sum)
    // Whoever needs the least comes first. What they leave over is for those who need more
    let left = config.space * 6e5 - [...mine].reduce((n, cid) => n + size(cid), 0)
    list.forEach(({ who, all }, i) => {
      let share = left / (list.length - i), less = false
      for (const cid of all) {
        if (stay.has(cid)) continue
        const n = size(cid)
        if (n > share) { less = true; continue }
        stay.add(cid); share -= n; left -= n
      }
      if (less) wait('space ' + who)
    })
    // Something that has just come may belong to a proof that is still being read
    const old = Date.now() - 600000
    for (const cid of [...here]) if (!stay.has(cid) && fs.statSync(place(cid)).mtimeMs < old) drop(cid)
    changed()
    say(`Made room: ${Math.round((was - space) / 1e6)} of ${Math.round(was / 1e6)} MB`)
  }
  /** What nobody lists any more is forgotten after a day, so the notes do not grow for ever. */
  function forget() {
    const old = now() - 24 * HOUR, proofs = new Set(), rules = new Set(), contracts = new Set()
    for (const p of [...publishers.values(), ...others.values()]) {
      for (const x of p.proofs) { proofs.add(x.cid); rules.add(x.rule); contracts.add(x.contract) }
      for (const r of p.rules || []) rules.add(r.cid)
      for (const r of p.replaced || []) rules.add(r.old)
    }
    // A name that could not be read now may still list it
    const gone = ({ by, seen }) => !by || seen < old && (publishers.has(by) || !state.names[by])
    for (const [cid, known] of Object.entries(state.proofs)) if (!proofs.has(cid) && gone(known)) {
      for (const notes of [state.proofs, state.failed, state.again]) delete notes[cid]
      accepted.delete(cid)
    }
    for (const [cid, known] of Object.entries(state.rules)) if (!rules.has(cid) && gone(known)) delete state.rules[cid]
    for (const [hash, { address }] of Object.entries(state.contracts)) if (!contracts.has(hash) && !config.contracts.includes(address)) delete state.contracts[hash]
    for (const [key, { until }] of later) if (until < old) later.delete(key)
  }

  // ---- Checks with Lean ----

  /** A block and everything that it links. */
  async function gather(cid, seen = new Set()) {
    if (seen.has(cid)) return
    if (seen.size >= PARTS) throw Error('has too many parts')
    seen.add(cid)
    const data = await read.block(cid)
    if (!cid.startsWith('bafy')) return
    for (const next of links(read.cbor(data))) await gather(next, seen)
  }

  /** The rules that the chosen names publish. A proof for one of them gets a check, whoever has it. */
  const asked = () => new Set(config.minutes ? [...chosen].flatMap(name => publishers.get(name)?.rules.map(r => r.cid) || []) : [])
  /** Seconds that went into proofs of others in this hour, in all and for each owner. */
  function spent() {
    const hour = Math.floor(now() / HOUR)
    if (state.spent?.hour !== hour) {
      state.spent = { hour, all: 0, by: {} }
      for (const [cid, { at }] of Object.entries(state.again)) if (at < now() - 24 * HOUR) delete state.again[cid]
    }
    return state.spent
  }
  /**
   * The next proof to check. All of the chosen names come first. Then the others take turns: next is whoever has used the least
   * time in this hour, so nobody can keep the rest waiting with many proofs. Those without a name are one owner.
   */
  function next(tried) {
    const no = refused(), open = x => !tried.has(x.cid) && !accepted.has(x.cid) && !no.has(x.cid) && honest(x)
    for (const name of chosen) {
      const x = publishers.get(name)?.proofs.find(open)
      if (x) return { x }
    }
    const { all, by } = spent(), rules = asked()
    // The last quarter of the space is for the chosen names
    if (all >= config.minutes * 60 || space > config.space * 75e4) return
    let best
    for (const [name, p] of publishers) {
      const who = owner(name), used = by[who] || 0
      for (const x of p.proofs) {
        const seen = state.proofs[x.cid]?.seen
        if (!seen || !rules.has(x.rule) || !open(x) || state.again[x.cid]?.at > now()) continue
        if (!best || (used - best.used || seen - best.seen || (x.cid < best.x.cid ? -1 : 1)) < 0) best = { x, who, used, seen }
      }
    }
    return best
  }

  async function checks() {
    if (!chosen.size) return
    const lean = await settle(checker({ program: config.program, folder: blocks, cache: config.cache }))
    if (lean instanceof Error) { say(lean.message); return }
    try {
      // Another version of the checker looks at everything again
      if (state.checker !== lean.version) { state.checker = lean.version; state.failed = {}; accepted.clear() }
      state.lean = lean.lean
      if (wrong()) { say(`The checker of ${config.program} is wrong: ${wrong().reason} A newer version is needed`); return }
      const tried = new Set()
      for (let turn; turn = next(tried);) {
        const { x, who } = turn, start = Date.now(), other = who !== undefined
        tried.add(x.cid)
        if (other) {
          // This is written before the check. So a proof that takes the whole program down does not come back at once
          const pause = Math.min((state.again[x.cid]?.pause || 150) * 2, 24 * HOUR)
          state.again[x.cid] = { pause, at: now() + pause }
          store()
        }
        const answer = await settle((async () => {
          const proof = await read.proof(x.cid)
          if (proof.rule !== x.rule || proof.contract !== x.contract) throw Error('is about something else than the list says')
          await gather(x.rule)
          if (proof.library) await gather(proof.library)
          const code = await settle(read.block(write.codeCid(x.contract)))
          if (code instanceof Error) throw Error('needs the code of the contract, which is not published')
          return lean.accepts(proof, code, await read.inputs(x.rule))
        })())
        if (other) {
          const all = spent(), used = (Date.now() - start) / 1000
          all.all += used
          all.by[who] = (all.by[who] || 0) + used
          if (typeof answer === 'boolean') delete state.again[x.cid]
        }
        if (answer === true) { accepted.add(x.cid); delete state.failed[x.cid]; changed() }
        else {
          if (answer === false) { state.failed[x.cid] = (state.failed[x.cid] || 0) + 1; changed() }
          say(`  ${x.cid} ${answer instanceof Error ? answer.message : answer === false ? 'was not accepted' : 'could not be checked'}`)
        }
        store()
      }
    } finally { lean.close() }
  }

  // ---- What this indexer publishes ----

  /** What is written, and until when the versions before it stay. */
  function keepOwn(made) {
    const day = now() - 24 * HOUR, present = new Set(made.map(x => x.cid))
    for (const { cid, data } of made) { if (data) keep(cid, data); state.own[cid] = now() }
    // They stay for a day, and never take more than a tenth of the space
    let size = 0
    for (const [cid, last] of Object.entries(state.own).sort(([a, x], [b, y]) => present.has(b) - present.has(a) || y - x)) {
      size += here.has(cid) ? fs.statSync(place(cid)).size : 0
      if (!present.has(cid) && (last < day || size > config.space * 1e5)) { delete state.own[cid]; drop(cid) }
    }
  }

  let shown = new Set()
  function publish() {
    const found = new Map(), no = refused(), good = sure()
    const add = (x, mine, named) => {
      const key = x.rule + x.contract, all = found.get(key) || found.set(key, new Map()).get(key), old = all.get(x.cid)
      all.set(x.cid, { ...x, mine: mine || !!old?.mine, named: named || !!old?.named })
    }
    for (const [name, p] of publishers) honestly(p).proofs.forEach(x => add(x, chosen.has(name), !p.unnamed))
    for (const o of others.values()) honestly(o).proofs.forEach(x => add(x, false, false))
    const questions = [...found.values()].map(all => [...all.values()].filter(x => !no.has(x.cid)))
    // Up to four proofs for each question, and only what this indexer can hand out. A proof that decides the question goes before
    // one that is good for some values only, because Lean also accepts one that is good for none. Whoever came first goes first.
    const worth = x => {
      const some = state.proofs[x.cid].claim === 'IF', sound = good.has(x.cid)
      return [sound && !some ? 0 : sound && x.mine ? 1 : x.mine ? 2 : sound ? 3 : x.named ? 4 : 5, state.proofs[x.cid].seen]
    }
    const before = (a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || (a.cid < b.cid ? -1 : 1)
    const rows = questions.flatMap(all => all.filter(x => here.has(x.cid) && state.proofs[x.cid] && has(state.proofs[x.cid])).map(x => {
      const { rule, contract, library } = state.proofs[x.cid], code = write.codeCid(contract)
      return { cid: x.cid, rule, contract, library, code: here.has(code) ? code : '', at: worth(x) }
    }).sort(before).slice(0, SAME)).sort(before).slice(0, write.PAGE * PAGES)
    const top = shown = new Set(rows.map(x => x.cid)), still = new Set([...found.values()].flatMap(all => [...all.keys()]))
    const notes = write.json({ format: 'ethotype-checks-v1', checker: state.checker, accepted: [...good].filter(c => top.has(c)).sort(), refused: [...no].filter(c => still.has(c)).sort().slice(0, REFUSED), read: Object.fromEntries([...publishers].filter(([, p]) => !p.unnamed).map(([name, p]) => [name, p.root])) })
    const whole = write.document(rows, { old: pages(), more: { checks: new Link(notes.cid) }, blocks: bring(rows) })
    unfold(whole.data)   // it reads its own document as strictly as any other
    keepOwn([notes, whole, ...whole.pages])
    written = whole.pages.map(({ cid, proofs }) => ({ cid, proofs }))

    const file = path.join(out, 'document')
    if (fs.existsSync(file) && fs.readFileSync(file).equals(whole.data)) return
    save(file, whole.data)
    say(`${rows.length} proofs of ${[...publishers.values()].filter(p => !p.unnamed).length} names listed, ${rows.filter(x => good.has(x.cid)).length} accepted, ${no.size} refused`)
    for (const [where, o] of others) {
      if (!state.checker || o.checker !== state.checker) continue
      const theirs = new Set(o.accepted), against = new Set(o.refused)
      const differ = [...o.accepted.filter(c => no.has(c)), ...[...accepted].filter(c => against.has(c))]
      say(`${where}: the same answer for ${[...accepted].filter(c => theirs.has(c)).length + [...no].filter(c => against.has(c)).length}, another one for ${differ.length}`)
      for (const cid of differ) say(`  ${cid} ${no.has(cid) ? 'is accepted there and refused here' : 'is refused there and accepted here'}`)
    }
    say(`Document ipfs://${whole.cid}`)
  }
  /** The pages of the document that is out now. */
  let written = null
  function pages() {
    try {
      return written ??= (unfold(fs.readFileSync(path.join(out, 'document'))).older || []).map(({ cid }) => ({ cid, proofs: listed(openPage(fs.readFileSync(place(cid)))) }))
    } catch { return [] }
  }
  /** Proofs and the heads of their libraries, the small ones first. Accepted ones go before all others. */
  function* bring(rows) {
    const size = x => fs.statSync(place(x.cid)).size, seen = new Set()
    const list = rows.slice(0, 2000).map(x => ({ ...x, size: size(x) })).sort((a, b) => a.at[0] - b.at[0] || a.size - b.size || (a.cid < b.cid ? -1 : 1))
    for (const x of list) for (const cid of [x.cid, x.library]) if (cid && !seen.has(cid)) { seen.add(cid); yield fs.readFileSync(place(cid)) }
  }

  async function run() { await round(); publish(); await checks(); publish(); store() }

  // ---- The server ----

  const board = () => view ??= table({ publishers: new Map([...publishers].map(([name, p]) => [name, honestly(p)])), seen: state, accepted: sure(), refused: refused(), home: publishers.get(read.HOME)?.replaced })
  const feed = ask => page(board(), state.contracts, ask)
  let adds = []
  const many = () => { adds = adds.filter(t => t > now() - 60); return adds.length >= ADDS && [429, { error: 'Too many requests. Try again in a minute' }] }
  /** A document that has no name, from somebody who only wants to hand over proofs. They can say who has published the rules. */
  async function send(data, names = []) {
    if (many()) return many()
    let doc
    try { doc = unfold(data) } catch (e) { return [400, { error: e.message }] }
    if (!doc.proofs) return [400, { error: 'There is no proof in this document' }]
    const unknown = () => doc.proofs.some(x => !state.rules[x.rule.cid])
    for (const name of names.filter(read.isName).slice(0, 8)) if (unknown() && !many()) { adds.push(now()); await settle(look(name)) }
    if (doc.proofs.every(x => !state.rules[x.rule.cid])) return [400, { error: 'Nobody that is listed here has published the rule. Say who has with ?name=example.org' }]
    if (waits('space ')) return [507, { error: 'There is no room for more proofs without a name. Publish under a name of your own' }]
    if (space + data.length > config.space * 1e6) return [507, { error: 'There is no room for more' }]
    adds.push(now())
    const cid = write.cid(data, 0x71), old = Object.keys(state.names).filter(unnamed)
    if (!state.names[cid] && old.length >= SENT) {
      // The oldest one goes, first one that Lean has refused, and last one with a proof that Lean has accepted
      const no = refused(), worth = n => { const all = publishers.get(n)?.proofs || []; return all.some(x => accepted.has(x.cid)) ? 2 : +!all.every(x => no.has(x.cid)) }, [gone] = old.sort((a, b) => worth(a) - worth(b) || state.names[a].seen - state.names[b].seen)
      delete state.names[gone]; publishers.delete(gone)
    }
    keep(cid, data)
    const p = await settle(look(cid))
    if (p instanceof Error) return [400, { error: p.message }]
    publish()
    const got = p.proofs.filter(x => state.proofs[x.cid] && honest(x)), no = refused(), rules = asked()
    const taken = got.filter(x => shown.has(x.cid)).map(x => x.cid), wait = got.some(x => rules.has(x.rule) && !no.has(x.cid))
    if (taken.length || wait) say(`${cid}: sent, ${got.length} proofs, ${taken.length} listed`)
    else { delete state.names[cid]; publishers.delete(cid); changed() }
    store()
    if (taken.length) return [200, { document: cid, proofs: taken }]
    if (got.some(x => !has(state.proofs[x.cid]))) return [wait ? 200 : 400, { document: cid, proofs: [], error: 'The library of this proof could not be found on IPFS' }]
    if (wait) return [200, { document: cid, proofs: [], error: 'Others are listed for the same question already. This proof waits for its check with Lean and is listed when it is accepted' }]
    return [400, { error: !got.length ? 'The proofs are not in this document and could not be found on IPFS' : got.every(x => no.has(x.cid)) ? 'Lean has refused these proofs' : 'Others are listed for the same question already' }]
  }
  async function add(body) {
    if (many()) return many()
    let ask
    try { ask = JSON.parse(body) } catch { ask = null }
    const name = String(ask?.name || '').trim().toLowerCase().replace(/\.$/, ''), contracts = [ask?.contracts || []].flat().filter(a => typeof a === 'string' && isAddress(a)).slice(0, 10)
    if (name ? !read.isName(name) : !contracts.length) return [400, { error: 'Send {"name": "you.eth", "contracts": ["0x…"]}' }]
    adds.push(now())
    const said = {}
    if (name) {
      const p = await settle(look(name))
      if (p instanceof Error) return [404, { error: p.message }]
      Object.assign(said, { name, rules: p.rules.length, proofs: p.proofs.length })
      say(`${name}: added, ${p.rules.length} rules, ${p.proofs.length} proofs`)
    }
    for (const address of contracts) {
      const c = await settle(read.code(address).then(async code => read.hex(await read.sha256(code))))
      // Only contracts that a proof is about, so this does not become a list of everything
      if (!(c instanceof Error) && [...publishers.values()].some(p => p.proofs.some(x => x.contract === c))) { await settle(contract(address)); (said.contracts ??= []).push(address) }
    }
    store()
    publish()
    return [200, said]
  }

  const picture = fs.readFileSync(path.join(import.meta.dirname, 'link.png'))
  const serve = (port = config.port, host = config.host) => new Promise(done => {
    const server = createServer(async (request, response) => {
      const url = new URL(request.url, 'http://x'), [, kind, cid] = url.pathname.split('/')
      const reply = (status, type, data, age, more) => {
        response.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(data), 'cache-control': age, 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff', ...more })
        response.end(request.method === 'HEAD' ? undefined : data)
      }
      const json = (status, value) => reply(status, 'application/json', JSON.stringify(value), 'no-cache')
      try {
        if (request.method === 'POST' && ['add', 'document'].includes(kind)) {
          const parts = []
          let size = 0
          for await (const part of request) { parts.push(part); size += part.length; if (size > (kind === 'add' ? 4096 : read.LIMIT)) return json(413, { error: 'Too long' }) }
          return json(...await (kind === 'add' ? add(Buffer.concat(parts).toString()) : send(Buffer.concat(parts), url.searchParams.getAll('name'))))
        }
        if (!['GET', 'HEAD'].includes(request.method)) return json(405, { error: 'GET /feed, GET /document, GET /ipfs/CID, GET /link/NAME, POST /add or POST /document' })
        if (kind === 'feed') return json(200, feed(Object.fromEntries(url.searchParams)))
        if (kind === 'link.png' && !cid) return reply(200, 'image/png', picture, 'public, max-age=86400')
        // A link to share: the preview for a chat, and the way on to the explorer for a person
        if (kind === 'link') {
          let q = null
          try { q = decodeURIComponent(cid || '').toLowerCase() } catch {}
          if (q === null || !isLink(q) || url.pathname.split('/').length > 3) return json(404, { error: 'Not here' })
          const host = /^[a-z0-9.-]+(:\d+)?$/i.test(request.headers.host || '') ? request.headers.host : 'localhost'
          const self = (config.address || (/^(localhost|127\.)/.test(host) ? 'http://' : 'https://') + host).replace(/\/+$/, '')
          const to = config.explorer.replace(/\/+$/, '') + '/#' + q
          return reply(200, 'text/html; charset=utf-8', preview(about(board(), state.contracts, q), `${self}/link/${q}`, self + '/link.png', to), 'public, max-age=300', { 'content-security-policy': "default-src 'none'" })
        }
        const file = kind === 'document' && !cid ? path.join(out, kind) : kind === 'ipfs' && read.isCid(cid || '') ? place(cid) : ''
        if (!file || !fs.existsSync(file)) return json(404, { error: 'Not here' })
        const data = fs.readFileSync(file)
        if (kind === 'ipfs') return reply(200, 'application/vnd.ipld.raw', data, 'public, max-age=31536000, immutable')
        const tag = write.cid(data, 0x71), type = 'application/vnd.ipld.dag-cbor'
        // A 304 has no body and does not give a length
        if (String(request.headers['if-none-match']).includes(tag)) { response.writeHead(304, { etag: `"${tag}"`, 'cache-control': 'no-cache', 'access-control-allow-origin': '*' }); return response.end() }
        reply(200, type, data, 'no-cache', { etag: `"${tag}"` })
      } catch (e) { say(e.message); response.headersSent || json(500, { error: 'Something went wrong' }) }
    }).listen(port, host, () => done(server))
  })
  return { config, state, run, round, checks, publish, serve, feed, add, send, look, place }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  const [command = 'run', folder = '.'] = process.argv.slice(2)
  if (!['run', 'serve'].includes(command)) { say('usage: node indexer.js [run|serve] [FOLDER]'); process.exit(64) }
  const it = await open(folder)
  if (command === 'run') { await it.run(); process.exit() }
  await it.serve()
  say(`Serving on port ${it.config.port}`)
  let checking = null
  for (;;) {
    const failed = await settle(it.round())
    if (failed instanceof Error) say(failed.message)
    it.publish()
    // Checks take long, and new names must not wait for them
    checking ??= settle(it.checks()).then(e => { if (e instanceof Error) say(e.message); it.publish(); checking = null })
    await new Promise(done => setTimeout(done, it.config.every * 60000))
  }
}
