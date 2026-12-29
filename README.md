# Ethotype indexer

Finds [Ethotype](https://www.npmjs.com/package/ethotype) proofs and shows who published them. The [explorer](https://ethotype.eth.limo/#explore) reads from it. Anyone can run one.

```sh
git clone https://github.com/ethotype/indexer && cd indexer
node indexer.js serve
```

```
wallet.winterlock.app: 4 rules, 6 proofs
ann.eth: 0 rules, 2 proofs
8 proofs of 2 names listed, 6 accepted, 0 refused
```

## Get listed

Publish under your ENS name. The indexer sees the change in the log of Ethereum and lists your proofs within 5 minutes.

For a domain, or to name the address of your contract:

```sh
curl https://ethoindex.winterlock.app/add -d '{"name": "example.org", "contracts": ["0x6B17…"]}'
```

Without a name, hand over the proofs of your project:

```sh
ethotype publish --to https://ethoindex.winterlock.app
```

This sends a document that has the proofs inside. Without the tool, add who has published the rule:

```sh
curl "https://ethoindex.winterlock.app/document?name=example.org" --data-binary @proof.cbor
```

- If your proof is for a rule of a name that this indexer has [chosen](#choose-what-to-check), it gets a check with Lean, whoever you are. A proof that Lean accepts goes before all that nobody has checked.
- Whoever publishes a proof first gets the credit. A copy does not change that. A proof without a name waits for one.
- One publisher gets at most three rows on a page. All of them are on their own page.

## Ask it

| | |
|---|---|
| `/feed` | Current rules, new proofs, publishers and the environments the rules use |
| `/feed?q=transfer` | Search. Also `rule=CID`, `contract=SHA256`, `by=NAME` and `skip=40` |
| `/document` | Its own document, with every proof that it lists |
| `/ipfs/CID` | Every block it has, also when the publisher is offline |
| `/link/NAME` | A link to share. A chat shows what it is about, and a person lands in the explorer. Also accepts a rule, proof or model CID, a contract address or a runtime hash |

The first page lists rule IDs in `shown`, newest first, up to three per owner. Search filters this list too. A rule can appear before anyone has proved it. Look up its details in `rules[ID]`. The `model` field names the environment by CID. It is empty if the original model of a replaced rule is unknown.

The unfiltered first page also lists up to 40 environments in `models`, most distinct current rules first, then by CID. For example, one entry at `models[CID]` could be

```json
{
  "rules": 4,
  "by": ["dex.example.org", "lending.example.org", "wallet.example.org"],
  "chains": { "eip155:1": [1746612311, 1764798551, 1765290071, 1767747671] },
  "said": [
    { "by": "dex.example.org", "name": "evm", "summary": "Executes contract code", "gaps": "Gas costs are omitted" }
  ]
}
```

`by` lists the named publishers of those rules. Each chain lists the distinct version starts that named publishers give for this model in their `places` rows, in Unix seconds, earliest first. A proof applies to the version it was written for. A model can have rules without a named chain. Searches, filtered views and subsequent pages return an empty `models` object.

`said` lists each publisher's own description, sorted by publisher name. A publisher can describe a model without writing a rule. Missing summaries and gaps are empty strings. Descriptions never change a verdict. Read the publisher's document for `details` or when `said` is absent. Older feeds omit it, as does a feed where the full list for a model would exceed 1 MiB.

## Choose what to check

`indexer.json`:

```json
{
  "check": ["johba37.eth", "wallet.winterlock.app", "lending.winterlock.app", "dex.winterlock.app"],
  "list": ["somebody.org"],
  "peers": ["https://their-indexer.example"],
  "contracts": ["0x6B175474E89094C44Da98b954EedeAC495271d0F"],
  "hide": ["spam.eth"]
}
```

- `check`: Lean checks the proofs of these names, and the proofs that anybody else has for their rules. This needs `npm install -g ethotype`. All others are listed as claims and cost no check, however many there are.
- `minutes`: how much time in each hour goes into the proofs of others, 10 if you do not say it. Whoever has used the least of it is next, so nobody can keep the rest waiting. With 0 they are only listed.
- `list`: names to read besides those in the log of Ethereum.
- `peers`: other indexers. Yours takes over the names it does not know, copies blocks that it lacks, and compares the answers.
- `contracts`: addresses whose code it shares, so that others can check too.
- `hide`: names that it does not show, with everything below them.
- `space`: megabytes for blocks, 20,000 if you do not say it. When three quarters of it are full, whoever has the most loses blocks first. So nobody can push out the others with many large proofs, and the names in `check` keep everything.

- `address`: where others reach it, like `https://index.example.org`. A link to share names its picture with it. Say it behind a proxy.
- `explorer`: where a link to share leads, `https://ethotype.eth.limo` if you do not say it.

`port`, `host` and `every` (minutes) are optional.

## Run it on a server

With Node 22 or later, nginx and certbot, as root:

```sh
git clone https://github.com/ethotype/indexer /opt/ethotype-indexer
useradd --system --create-home --home-dir /var/lib/ethotype-indexer ethotype
install -o ethotype /opt/ethotype-indexer/indexer.json /var/lib/ethotype-indexer/
cp /opt/ethotype-indexer/deploy/ethotype-indexer.service /etc/systemd/system/
systemctl enable --now ethotype-indexer
cp /opt/ethotype-indexer/deploy/nginx.conf /etc/nginx/sites-enabled/ethoindex
nginx -t && systemctl reload nginx
certbot --nginx -d ethoindex.winterlock.app
```

## What it publishes

A [document](https://github.com/ethotype/protocol) like that of every publisher, with up to four proofs for each rule and contract. A proof that Lean has refused is not among them, and one that decides the question goes before one that is good for some values only. Older proofs move into pages, which change only when a proof in them goes. One more entry, `checks`, links its notes:

```json
{"accepted":["bafkrei…"],"checker":"3d42af42ff2d","format":"ethotype-checks-v1","read":{"johba37.eth":"bafyrei…"},"refused":["bafkrei…"]}
```

- `accepted`: Lean accepted these proofs. What each one proves is in its first line.
- `refused`: the check failed twice. Up to 5,000 that somebody still lists.
- `checker`: the version from `ethotype --version`. Answers are compared only between equal versions. If `ethotype.eth` calls this version wrong, nothing counts as accepted until there is a newer one.
- `read`: the names and what they led to, so anybody can repeat it.

Two indexers that read the same names and check the same proofs come to the same answers. `ethotype check` never reads the notes.

[MIT](LICENSE)
