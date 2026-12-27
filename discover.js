// Finds publishers without a list. Whoever sets the text record of Ethotype leaves an entry in the log of Ethereum.
// The entry is only a hint: the caller reads the record of each name that comes out of here.
import * as read from './read.js'

export const SERVICES = ['https://gateway.tenderly.co/public/mainnet', 'https://eth.drpc.org']
const topic = text => '0x' + read.hex(read.keccak256(new TextEncoder().encode(text)))
const NEW = topic('TextUpdated(uint256,string,string,string)'), OLD = topic('TextChanged(bytes32,string,string,string)'), OURS = topic(read.KEY)
const START = 26721000, STEP = 1400, NAMES = 50
const number = n => '0x' + n.toString(16)

/** ENS names in a transaction. The new resolvers take a name as it stands in DNS: a length before each part. */
export function names(input, node) {
  const data = Buffer.from(input.replace('0x', ''), 'hex'), found = new Set()
  for (let i = 0; i < data.length; i++) {
    const parts = []
    let at = i
    while (data[at] > 0 && data[at] < 64 && at + data[at] < data.length) { parts.push(data.toString('latin1', at + 1, at + 1 + data[at])); at += data[at] + 1 }
    if (data[at] === 0 && parts.length > 1 && parts.at(-1) === 'eth' && read.isName(parts.join('.'))) { found.add(parts.join('.')); i = at }
  }
  // The old ones take only the hash, but some transactions have the name as text
  if (node) for (const [word] of data.toString('latin1').matchAll(/[a-z0-9][a-z0-9.-]{2,250}/g)) {
    const name = word.endsWith('.eth') ? word : word + '.eth'
    if (read.isName(name) && '0x' + read.hex(read.namehash(name)) === node) found.add(name)
  }
  return [...found].slice(0, NAMES)
}

/** Names whose record changed after a block, and the block to go on from. */
export async function changed(from = START, services = SERVICES) {
  const head = Number(await read.rpc('eth_blockNumber', [], services)), found = new Set(), seen = new Set()
  for (let at = from; at <= head; at += STEP) {
    const logs = await read.rpc('eth_getLogs', [{ fromBlock: number(at), toBlock: number(Math.min(at + STEP - 1, head)), topics: [[NEW, OLD], null, OURS] }], services, Array.isArray)
    for (const log of logs) {
      if (seen.has(log.transactionHash)) continue
      seen.add(log.transactionHash)
      const { input } = await read.rpc('eth_getTransactionByHash', [log.transactionHash], services, v => typeof v?.input === 'string')
      names(input, log.topics[0] === OLD ? log.topics[1] : '').forEach(name => found.add(name))
    }
  }
  // A few blocks again next time, in case the last ones are replaced
  return { names: [...found], next: Math.max(from, head - 5) }
}

/** The name that the verified source of a contract has. */
export async function title(address, service = 'https://sourcify.dev/server') {
  try {
    const answer = await fetch(`${service}/v2/contract/1/${address}?fields=compilation.name`, { signal: AbortSignal.timeout(10000) })
    const { compilation } = await answer.json()
    return /^[\w$]{1,80}$/.test(compilation?.name) ? compilation.name : ''
  } catch { return '' }
}
