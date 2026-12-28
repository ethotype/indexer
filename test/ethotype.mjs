#!/usr/bin/env node
// Stands in for the real program in the tests. The second line of a proof says what Lean would find.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
const args = process.argv.slice(2)
if (args[0] === '--version') { console.log('Ethotype 0 (checker 0123456789ab)'); process.exit() }
const cid = args[args.indexOf('--proof') + 1]
const ask = method => fetch(process.env.ETH_RPC_URL, { method: 'POST', body: JSON.stringify({ id: 1, method, params: [] }) }).then(r => r.json())
const code = Buffer.from((await ask('eth_getCode')).result.slice(2), 'hex')
const [head, truth] = zlib.inflateSync(fs.readFileSync(path.join(process.env.ETHOTYPE_BLOCKS, cid))).toString().split('\n')
fs.appendFileSync(path.join(process.env.ETHOTYPE_BLOCKS, '../../calls'), cid + '\n')
const said = { runtime_sha256: createHash('sha256').update(code).digest('hex') }
if (truth === 'crash') process.exit(1)
if (truth === 'hang') await new Promise(done => setTimeout(done, 60000))
if (truth === 'true') Object.assign(said, { proof: cid, verdict: head.split(' ')[1].replace('IFF', 'FAIL') })
else Object.assign(said, { verdict: 'UNKNOWN', reason: 'The supplied proof is not valid for this contract and rule.' })
console.log(JSON.stringify(said))
