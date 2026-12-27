#!/usr/bin/env node
// Reads what publishers have, checks the proofs of the domains that its operator chose, compares notes with other
// indexers and publishes the result in the formats of Ethotype.
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import * as read from './read.js'
import * as write from './write.js'
import { checker } from './check.js'

const FROM_OTHERS = 1000      // proofs that are listed for a name that is not checked
const PER_INDEX = 5000, INDEXES = 4
const DEFAULTS = { check: [], list: [], peers: [], contracts: [], program: 'ethotype', port: 8080, every: 60 }

const say = (...words) => console.log(...words)
const settle = async work => { try { return await work } catch (e) { return e } }

export async function open(folder) {
  const config = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(path.join(folder, 'indexer.json'))) }
  const out = path.join(folder, 'public'), blocks = path.resolve(out, 'ipfs'), at = path.join(folder, 'state.json')
  fs.mkdirSync(blocks, { recursive: true })
  const place = cid => path.join(blocks, cid)
  const save = (file, data) => { fs.writeFileSync(file + '.new', data); fs.renameSync(file + '.new', file) }
  read.files.get = cid => fs.existsSync(place(cid)) ? fs.readFileSync(place(cid)) : null
  read.files.put = (cid, data) => { save(place(cid), data); return true }
  if (config.services) read.RPCS.splice(0, 9, ...config.services)
  if (config.gateways) read.GATEWAYS.splice(0, 9, ...config.gateways)
  read.GATEWAYS.push(...config.peers.filter(p => p.startsWith('http')))
  const state = fs.existsSync(at) ? JSON.parse(fs.readFileSync(at)) : { roots: {}, accepted: [], failed: {} }

  /** A block and everything that it links. */
  async function gather(cid, seen = new Set()) {
    if (seen.has(cid)) return
    seen.add(cid)
    const data = await read.block(cid)
    if (!cid.startsWith('bafy')) return
    const links = v => typeof v === 'string' ? read.isCid(v) ? [v] : [] : v && typeof v === 'object' ? Object.values(v).flatMap(links) : []
    for (const next of links(read.cbor(data))) await gather(next, seen)
  }

  async function codes() {
    for (const address of config.contracts) {
      const code = await settle(read.code(address))
      if (code instanceof Error || !code.length) say(`${address}: no code found`)
      else read.files.put(write.cid(code), code)
    }
  }

  async function peer(where) {
    let root = where
    if (where.startsWith('http')) root = (await (await fetch(where + '/root', { signal: AbortSignal.timeout(12000) })).text()).trim().replace('ipfs://', '')
    const p = await read.publisher(where, read.isCid(root) ? root : undefined)
    const checks = p.top.checks ? JSON.parse(Buffer.from(await read.block(p.top.checks))) : {}
    const list = v => Array.isArray(v) ? v.filter(read.isCid) : []
    return { where, proofs: p.proofs, checker: String(checks.checker), accepted: list(checks.accepted), refused: list(checks.refused),
      names: Object.keys(checks.read || {}).filter(read.isName).slice(0, 1000) }
  }

  async function run() {
    const lean = await checker({ program: config.program, folder: blocks, cache: config.cache })
    try {
      // Another version of the checker looks at everything again
      if (state.checker !== lean.version) Object.assign(state, { checker: lean.version, accepted: [], failed: {} })
      const accepted = new Set(state.accepted), refused = () => Object.keys(state.failed).filter(cid => state.failed[cid] > 1)
      await codes()
      const peers = []
      for (const where of config.peers) {
        const p = await settle(peer(where))
        if (p instanceof Error) say(`${where}: ${p.message}`); else peers.push(p)
      }

      // What the publishers have. If a name cannot be read now, the last known root counts.
      const mine = new Set(config.check), found = new Map(), roots = {}
      const add = (x, checked) => { const key = x.rule + x.contract; found.has(key) || found.set(key, []); found.get(key).push({ ...x, checked }) }
      for (const name of new Set([...config.check, ...config.list, ...peers.flatMap(p => p.names)])) {
        let p = await settle(read.publisher(name))
        if (p instanceof Error && state.roots[name]) p = await settle(read.publisher(name, state.roots[name]))
        if (p instanceof Error) { say(`${name}: ${p.message}`); continue }
        roots[name] = p.root
        say(`${name}: ${p.rules.length} rules, ${p.proofs.length} proofs${mine.has(name) ? '' : ', not checked here'}`)
        if (!mine.has(name)) { p.proofs.slice(0, FROM_OTHERS).forEach(x => add(x, false)); continue }
        for (const rule of p.rules) { await settle(gather(rule.cid)); if (rule.names) await settle(read.block(rule.names)) }
        for (const x of p.proofs) add(x, true)
      }
      for (const p of peers) p.proofs.slice(0, PER_INDEX * INDEXES).forEach(x => add(x, false))
      state.roots = { ...state.roots, ...roots }

      // Only proofs of the chosen domains get a check
      const waiting = []
      for (const x of [...found.values()].flat().filter(x => x.checked && !accepted.has(x.cid) && !(state.failed[x.cid] > 1))) {
        const answer = await settle((async () => {
          const proof = await read.proof(x.cid)
          if (proof.rule !== x.rule || proof.contract !== x.contract) throw Error('is about something else than the list says')
          await gather(x.rule)
          if (proof.library) await gather(proof.library)
          const code = await settle(read.block(write.codeCid(x.contract)))
          if (code instanceof Error) throw Error('needs the code of the contract, which is not published')
          return lean.accepts(proof, code, await read.inputs(x.rule))
        })())
        if (answer === true) { accepted.add(x.cid); delete state.failed[x.cid] }
        else if (answer === false) state.failed[x.cid] = (state.failed[x.cid] || 0) + 1
        if (answer !== true) { waiting.push(x.cid); say(`  ${x.cid} ${answer instanceof Error ? answer.message : answer === false ? 'was not accepted' : 'could not be checked'}`) }
        state.accepted = [...accepted].sort()
        save(at, JSON.stringify(state, null, 1))
      }

      // One proof for each rule and contract: an accepted one, then one of a chosen domain, then the first by its ID
      const no = new Set(refused()), rank = x => accepted.has(x.cid) ? 0 : x.checked ? 1 : 2
      const chosen = [...found.values()].map(all => all.filter(x => !no.has(x.cid)).sort((a, b) => rank(a) - rank(b) || (a.cid < b.cid ? -1 : 1))[0]).filter(Boolean)
        .sort((a, b) => rank(a) - rank(b) || (a.rule + a.contract < b.rule + b.contract ? -1 : 1))
      const lists = []
      for (let i = 0; i < Math.min(chosen.length, PER_INDEX * INDEXES); i += PER_INDEX) {
        const proofs = {}
        for (const x of chosen.slice(i, i + PER_INDEX)) (proofs[x.rule] ??= {})[x.contract] = x.cid
        lists.push(write.index(proofs))
      }
      const listed = new Set(chosen.map(x => x.cid))
      const checks = write.json({ format: 'pcc-checks-v1', checker: lean.version, accepted: [...accepted].filter(c => listed.has(c)).sort(), refused: [...no].sort(), read: roots })
      const root = write.json({ format: 'pcc-root-v1', checks: checks.cid, ...lists.length ? { proofs: lists.map(l => l.cid) } : {} })
      for (const { cid, data } of [...lists, checks, root]) read.files.put(cid, data)
      save(path.join(out, 'root'), 'ipfs://' + root.cid + '\n')
      state.accepted = [...accepted].sort()
      save(at, JSON.stringify(state, null, 1))

      const count = chosen.filter(x => accepted.has(x.cid)).length
      say(`${chosen.length} proofs listed: ${count} accepted, ${chosen.length - count} claimed. ${no.size} refused.`)
      const differ = []
      for (const p of peers) {
        if (p.checker !== lean.version) { say(`${p.where}: uses another checker, ${p.checker}`); continue }
        const theirs = new Set(p.accepted), against = new Set(p.refused)
        const wrong = [...p.accepted.filter(c => no.has(c)), ...[...accepted].filter(c => against.has(c))]
        say(`${p.where}: the same answer for ${[...accepted].filter(c => theirs.has(c)).length + [...no].filter(c => against.has(c)).length}, another one for ${wrong.length}`)
        for (const cid of wrong) { say(`  ${cid} ${no.has(cid) ? 'is accepted there and refused here' : 'is refused there and accepted here'}`); differ.push({ where: p.where, cid }) }
      }
      say(`Root ipfs://${root.cid}`)
      return { root: root.cid, accepted, refused: no, listed, waiting, differ }
    } finally { lean.close() }
  }

  /** Blocks under /ipfs/ like a gateway, and the root under /root. */
  const serve = (port = config.port) => new Promise(done => {
    const server = createServer((request, response) => {
      const [, kind, cid] = request.url.split('?')[0].split('/')
      const file = kind === 'root' ? path.join(out, 'root') : kind === 'ipfs' && read.isCid(cid || '') ? place(cid) : ''
      response.setHeader('access-control-allow-origin', '*')
      response.setHeader('x-content-type-options', 'nosniff')
      if (request.method !== 'GET' && request.method !== 'HEAD' || !file || !fs.existsSync(file)) { response.writeHead(404).end(); return }
      const data = fs.readFileSync(file)
      response.writeHead(200, { 'content-type': kind === 'root' ? 'text/plain' : 'application/vnd.ipld.raw', 'content-length': data.length, 'cache-control': kind === 'root' ? 'no-cache' : 'public, max-age=31536000, immutable' })
      response.end(request.method === 'HEAD' ? undefined : data)
    }).listen(port, () => done(server))
  })
  return { config, run, serve, place }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  const [command = 'run', folder = '.'] = process.argv.slice(2)
  if (!['run', 'serve'].includes(command)) { say('usage: node indexer.js [run|serve] [FOLDER]'); process.exit(64) }
  const it = await open(folder)
  if (command === 'run') await it.run()
  else {
    await it.serve()
    say(`Serving on port ${it.config.port}`)
    for (;;) {
      const failed = await settle(it.run())
      if (failed instanceof Error) say(failed.message)
      await new Promise(done => setTimeout(done, it.config.every * 60000))
    }
  }
}
