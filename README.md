# Ethotype indexer

Finds [Ethotype](https://www.npmjs.com/package/ethotype) proofs, checks the ones from names you choose, and compares its answers with other indexers. Anyone can run one.

```sh
npm install -g ethotype
git clone https://github.com/ethotype/indexer && cd indexer
node indexer.js serve
```

It looks again every hour and serves what it found on port 8080: the current root at `/root`, every block at `/ipfs/CID`. `node indexer.js run` does one round and ends.

## Choose what to check

`indexer.json`:

```json
{
  "check": ["johba37.eth", "winterlock.app"],
  "list": ["somebody.eth"],
  "peers": ["https://their-indexer.example"],
  "contracts": ["0x6B175474E89094C44Da98b954EedeAC495271d0F"]
}
```

- `check`: every proof of these names gets a check with Lean, once.
- `list`: proofs of these names are listed as claims. So are those from peers. They cost no check, however many there are.
- `peers`: other indexers, by address or by name. Yours copies the blocks it lacks from them and compares the answers.
- `contracts`: addresses whose code the indexer reads from Ethereum and shares.

```
johba37.eth: 3 rules, 5 proofs
winterlock.app: 4 rules, 6 proofs
11 proofs listed: 11 accepted, 0 claimed. 0 refused.
https://their-indexer.example: the same answer for 11, another one for 0
Root ipfs://bafkreieezwmx7q5avy32f4pwdhvy53uul35eaqhzoy36dwk22k7p3xerom
```

Two indexers that read the same names and check the same proofs publish the same root.

## What it publishes

A root like that of every publisher, `pcc-root-v1`, with a list of proofs, `pcc-index-v1`, and one more entry, `checks`:

```json
{"accepted":["bafkrei…"],"checker":"382a8248970f","format":"pcc-checks-v1","read":{"johba37.eth":"bafkrei…"},"refused":["bafkrei…"]}
```

- `accepted`: Lean accepted these proofs. What each one proves is in its first line.
- `refused`: the check failed twice.
- `checker`: the version from `ethotype --version`. Answers are compared only between equal versions.
- `read`: the names and the roots that were read, so anybody can repeat the round.

`ethotype check` never reads this list. It is for those who cannot run Lean, such as a web page, and they choose which indexers to ask.

```sh
npm test
```

[MIT](LICENSE)
