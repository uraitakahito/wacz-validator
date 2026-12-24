# 署名の fixture

`wacz-auth/signature` の試験（`packages/core/test/wacz-auth-signature.test.ts`）が読む。どれも wacz-signer が実際に作った署名で、placeholder ではない。

| file | 何か |
|---|---|
| `datapackage.json` | 署名の対象のバイト列。試験はこのまま WACZ に入れる（generator の `datapackageBytes`） |
| `signed-data.json` | 上の `datapackage.json` の sha256 に、wacz-signer が署名した `signedData`（`hash`・`signature`・`domain`・`domainCert`） |
| `other-archive-signed-data.json` | wacz-signer の本物の署名だが、別の `datapackage.json` を覆う。**別のアーカイブの本物の署名**の見本 |

## 作り直し方

`datapackage.json` を変えたら、`signed-data.json` も作り直す（変えないと、正しい署名が「別のアーカイブの署名」になり、試験が落ちる）。鍵は一時の folder に作り、署名した後に folder ごと消す（repo には証明書と署名だけが入る）。

```sh
tmp=$(mktemp -d)
wacz-signer init --dir "$tmp/id" --domain sign.dev.local
wacz-signer sign --dir "$tmp/id" --file datapackage.json --out "$tmp/digest.json"
jq '.signedData | {hash, signature, domain, domainCert}' "$tmp/digest.json" > signed-data.json
rm -rf "$tmp"
```

timestamp（`timeSignature`・`timestampCert`）は写さない。この rule は鎖と timestamp を見ない（呼ぶ側の trust anchor が要る。`wacz-signer verify` の持ち場）。
