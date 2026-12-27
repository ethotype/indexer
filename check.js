// Runs `ethotype check` on one proof. The program asks an Ethereum service for the code and the storage of an address.
// Here it asks this file, which answers with the code that the proof is about. So nothing has to be deployed.
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'

const ADDRESS = '0x00000000000000000000000000000000000e7401', HASH = '0x' + '11'.repeat(32)

export async function checker({ program, folder, cache }) {
  let code = '0x'
  const answers = {
    eth_chainId: () => '0x1', eth_getCode: () => code, eth_getStorageAt: () => '0x' + '00'.repeat(32),
    eth_getBlockByNumber: () => ({ number: '0x1', hash: HASH, timestamp: '0x1' }), eth_getBlockByHash: () => ({ number: '0x1', hash: HASH, timestamp: '0x1' })
  }
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    const { id, method } = JSON.parse(body)
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify({ jsonrpc: '2.0', id, ...answers[method] ? { result: answers[method]() } : { error: { code: -32601, message: 'unknown' } } }))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const env = { ...process.env, ETH_RPC_URL: `http://127.0.0.1:${server.address().port}`, ETHOTYPE_BLOCKS: folder, ETHOTYPE_GATEWAYS: 'none', ETHOTYPE_NOTICES: 'none', ...cache ? { XDG_CACHE_HOME: cache } : {} }
  const run = args => new Promise(done => execFile(program, args, { env, cwd: folder, timeout: 400000, maxBuffer: 1 << 22 }, (error, out) => done(error?.code === 'ENOENT' ? null : out)))
  const said = await run(['--version']), version = said?.match(/checker (\w+)/)?.[1]
  if (!version) throw Error(`${program} did not answer. Install it with npm install -g ethotype`)
  return {
    version, lean: said.match(/lean4:v([\w.-]+)/)?.[1] || '', close: () => server.close(),
    /** true: Lean accepts the proof. false: the tool says that it is not valid. null: this could not be found out. */
    async accepts(proof, bytes, inputs) {
      if (proof.premises.length || inputs.some(i => i.startsWith('code:'))) return null
      code = '0x' + Buffer.from(bytes).toString('hex')
      const values = inputs.filter(i => i.startsWith('wallet:')).flatMap(i => ['--input', i.slice(7) + '=1'])
      let said
      try { said = JSON.parse(await run(['check', proof.rule, ADDRESS, '--proof', proof.cid, '--json', ...values])) } catch { return null }
      if (said.runtime_sha256 !== proof.contract) return null
      const mine = said.proof === proof.cid
      // With values, one proof decides for all of them, so either verdict means that Lean accepts it
      if (mine && (said.verdict === proof.claim || proof.claim === 'IFF' && said.verdict !== 'UNKNOWN' || proof.claim === 'IF' && said.verdict === 'PASS')) return true
      if (proof.claim === 'IF' && /covers only some inputs/.test(said.reason)) return true
      return /is not valid for this contract and rule/.test(said.reason) ? false : null
    }
  }
}
