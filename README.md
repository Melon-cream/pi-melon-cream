# pi-melon-cream

Melon-cream の pi 拡張をまとめたモノレポ。1 install で全部入り、`pi config` で個別 ON/OFF。

| 拡張 | 説明 |
| --- | --- |
| [classifier-adapter](packages/classifier-adapter/) | System One 分類エンドポイントを pi の classifier provider として登録する |

## インストール

```sh
pi install git:github.com/Melon-cream/pi-melon-cream
```

インストールされたもののうち使わない拡張は `pi config` で OFF にする（またはセッション内 `/plugins`）。
