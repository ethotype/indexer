// A link to share. Chats and social networks read no script, so the explorer alone shows them the same preview for
// everything. This page names what the link is about, and sends a person on to the explorer.
import { isName, isCid } from './read.js'

const esc = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
// Publishers write these texts. No control or direction marks, one line, and not longer than a preview shows.
const plain = (text, most) => {
  text = String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
  return text.length > most ? text.slice(0, most - 1).trimEnd() + '…' : text
}
const short = id => id.length > 20 ? id.slice(0, 8) + '…' + id.slice(-6) : id
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const HOME = { title: 'Ethotype, an open protocol', text: 'Trust code you have never seen. Platforms publish rules instead of allowlists, developers prove their code keeps them, and nobody stands in between.' }

/** What the explorer has a page for: a name, the ID of a rule, proof or model, the address or the hash of a contract. */
export const isLink = q => isName(q) || isCid(q) || /^(0x[0-9a-f]{40}|[0-9a-f]{64})$/.test(q)

/** Title and text for one of them, from what this indexer lists. The words are those of the explorer. */
export function about({ proofs, rules, writers, models }, contracts, q) {
  const label = cid => rules.get(cid)?.label || 'a rule', named = hash => contracts[hash]?.name || 'contract ' + short(hash)
  const says = x => x.claim[0] === 'I' ? (x.checked ? 'Depends on values' : 'Claims to depend on values') : (x.checked ? '' : 'Claims ') + x.claim
  if (isName(q)) {
    const w = writers.find(w => w.name === q)
    return { title: q, text: w ? `${count(w.rules, 'rule')} and ${count(w.proofs, 'proof')} about smart contracts, published with Ethotype.` : HOME.text }
  }
  const r = rules.get(q)
  if (r) {
    const state = !r.replaced ? '' : r.replaced.kind === 'wrong' ? ', withdrawn' : ', older version'
    return { title: (isName(r.by) ? r.by + '/' : '') + (r.label || short(q)) + state, text: [r.summary, r.proofs ? count(r.proofs, 'proof') + '.' : 'No proof yet.'].filter(Boolean).join(' ') }
  }
  const x = isCid(q) && proofs.find(x => x.cid === q)
  if (x) return { title: `${label(x.rule)} for ${named(x.contract)}`, text: [says(x) + '.', rules.get(x.rule)?.summary, isName(x.by) ? `Published by ${x.by}.` : ''].filter(Boolean).join(' ') }
  const model = models?.get(q)
  if (model) {
    const chains = Object.keys(model.chains).map(chain => chain === 'eip155:1' ? 'Ethereum' : chain)
    return { title: chains.length ? 'An environment for ' + chains.join(', ') : 'An environment',
      text: count(model.rules, 'rule') + ' by ' + model.by.join(', ') }
  }
  const hash = q.startsWith('0x') ? Object.keys(contracts).find(h => contracts[h].address?.toLowerCase() === q) : /^[0-9a-f]{64}$/.test(q) ? q : ''
  const theirs = hash ? proofs.filter(x => x.contract === hash) : []
  if (theirs.length) return { title: contracts[hash]?.name || 'Contract ' + short(q), text: `${count(theirs.length, 'proof')}: ${[...new Set(theirs.map(x => label(x.rule)))].join(', ')}.` }
  return q && !isCid(q) ? { title: 'Contract ' + short(q), text: HOME.text } : HOME
}

/** The page. self: its own address, picture: the address of the picture, to: where a person goes on. */
export const preview = ({ title, text }, self, picture, to) => {
  [title, text] = [esc(plain(title, 90)), esc(plain(text, 220))]
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<meta name="description" content="${text}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Ethotype">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${text}">
<meta property="og:url" content="${esc(self)}">
<meta property="og:image" content="${esc(picture)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Three stacked layers: a rule, a proof and a contract.">
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0;url=${esc(to)}">
</head>
<body><p><a href="${esc(to)}">${title}</a></p></body>
</html>
`
}
