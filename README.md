# Ethotype indexer

Finds [Ethotype](https://www.npmjs.com/package/ethotype) proofs and shows who published them. The [explorer](https://ethotype.eth.limo/#explore) reads from it. Anyone can run one.

```sh
git clone https://github.com/ethotype/indexer && cd indexer
node indexer.js serve
```

```
wallet.winterlock.app: 4 rules, 6 proofs
ann.eth: 0 rules, 2 proofs, not checked here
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

- Whoever publishes a proof first gets the credit. A copy does not change that. A proof without a name waits for one.
- One publisher gets at most three rows on a page. All of them are on their own page.

## Ask it

| | |
|---|---|
| `/feed` | New proofs, rules that wait for a proof, and publishers |
| `/feed?q=transfer` | Search. Also `rule=CID`, `contract=SHA256`, `by=NAME` and `skip=40` |
| `/document` | Its own document, with every proof that it lists |
| `/ipfs/CID` | Every block it has, also when the publisher is offline |
| `/root` | The same list as a root of Ethotype 0.3 |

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

- `check`: proofs of these names get a check with Lean, once. This needs `npm install -g ethotype`. All others are listed as claims and cost no check, however many there are.
- `list`: names to read besides those in the log of Ethereum.
- `peers`: other indexers. Yours takes over the names it does not know, copies blocks that it lacks, and compares the answers.
- `contracts`: addresses whose code it shares, so that others can check too.
- `hide`: names that it does not show, with everything below them.

`port`, `host`, `every` (minutes) and `space` (megabytes) are optional.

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

A document like that of every publisher, `pcc-root-v2`, with up to four proofs for each rule and contract. Older proofs move into pages, `pcc-page-v1`, which change only when a proof in them goes. One more entry, `checks`, links its notes:

```json
{"accepted":["bafkrei…"],"checker":"3d42af42ff2d","format":"pcc-checks-v1","read":{"johba37.eth":"bafyrei…"},"refused":["bafkrei…"]}
```

- `accepted`: Lean accepted these proofs. What each one proves is in its first line.
- `refused`: the check failed twice.
- `checker`: the version from `ethotype --version`. Answers are compared only between equal versions. If `ethotype.eth` calls this version wrong, nothing counts as accepted until there is a newer one.
- `read`: the names and what they led to, so anybody can repeat it.

Two indexers that read the same names and check the same proofs come to the same answers. `ethotype check` never reads the notes.

[MIT](LICENSE)
