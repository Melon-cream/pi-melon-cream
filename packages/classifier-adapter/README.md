# pi-classifier-adapter

ローカルの System One 分類エンドポイントを pi の provider として登録する拡張。

## これは何

System One 形式 (`.../systemone`) に noul 質問を投げる分類サービスを、pi の classifier
provider として使えるようにする。判定は 2 段階。高速段は 1 文字 (`0` = 許可 / `1` = 詳細段へ)
を返すだけ。詳細段は `classifier_decision` ツール呼び出し (`decision` / `tier` / `reason`)
を返す。両段の結果を pi の stream イベントとして組み立てる。

## 特徴

- ネットワークは標準の `fetch` のみ。追加の依存を要求しない
- 接続先・モデル名・しきい値は環境変数で差し替えられる
- 分類器が落ちていても pi の起動は妨げない (呼び出し時にエラーとして返る)

## インストール

このレポジトリは pi 拡張のモノレポで、root を 1 回インストールすると全拡張が登録される。

```sh
pi install git:github.com/Melon-cream/pi-melon-cream
```

使わない拡張は `pi config` で OFF にする。

## 設定

| 環境変数 | 既定値 | 意味 |
| --- | --- | --- |
| `PI_CLASSIFIER_BASE_URL` | `http://127.0.0.1:4080/typesafe/v1` | 分類エンドポイントのベース URL。実際の宛先は `<base>/systemone` |
| `PI_CLASSIFIER_MODEL` | `decision-router` | 判定に使うモデル名 |
| `PI_CLASSIFIER_FAST_THRESHOLD` | `0.8` | 高速段が「許可」を返す確率の下限。これ未満は詳細段へ回す |
| `PI_CLASSIFIER_DECISION_THRESHOLD` | `0.25` | 詳細段が「許可」を返す確率の下限。これ未満はブロック |

登録される provider 名は `systemone-classifier`。モデルは 2 つ。

| モデル ID | 役割 |
| --- | --- |
| `<PI_CLASSIFIER_MODEL>` | classifier モデル。`classify()` を直接呼ぶ拡張から使う |
| `<PI_CLASSIFIER_MODEL>-chat` | chat API 経由の判定モデル |

`PI_CLASSIFIER_MODEL` を変えた場合は `-chat` 側の ID も追随する。

## ライセンス

MIT
