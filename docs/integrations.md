# 外のサイトとの連携(相手側の実装ガイド)

1. サーバーの管理者が、Lumi の `/integration create name:<名前>`(またはダッシュボードの「連携」)で、**接続用トークン**を発行します(1回だけ表示・15分で失効)。
2. 相手のサイトが、トークンと「使いたい機能」を送ります。

```
POST https://<Lumiのアドレス>/internal/register
{ "token": "lumi_…",
  "manifest": {
    "name": "ご当地めし帖", "description": "店の共有サイト",
    "capabilities": ["notify", "members", "rank", "grant", "currency"],
    "settings": [ { "key": "min_posts", "type": "number", "label": "付与する投稿数", "help": "…" } ] } }
→ 200 { "integrationId": "int_…", "secret": "…(この1回だけ)", … }
```

- `capabilities` は許可リスト(`notify` お知らせ投稿 / `members` メンバー確認 / `rank` 活動ランク / `grant` ロール付与 / `currency` 通貨の残高確認・引き落とし)だけ。ほかは捨てられます。
- `settings` の `type` は `channel` `role` `toggle` `text` `number`。Lumi のダッシュボードに、設定の画面が自動でできます。管理者が選んだ値は `GET /internal/settings` で読めます(チャンネル・ロールのIDは返しません)。
- 管理者が、ダッシュボードで機能をオンにし、チャンネル・ロールを選ぶまで、各APIは 403 です。宛先のチャンネル・ロールは、リクエストでは指定できません。

3. 以降の呼び出しは、署名つきです。

```
X-Integration-Id: int_…
X-Timestamp: <ミリ秒。60秒を超えて古い/先のものは401>
X-Signature: HMAC-SHA256(secret, X-Timestamp + "." + 本文) の16進
```
同じ署名の再送は 409。

| 機能 | API |
|---|---|
| `notify` | `POST /internal/meshi-notify` `{ "embed": { title, url, description, fields, author:{name}, timestamp, image:{url} }, "route"?, "thread"? }`(下の「宛先」) |
| `members` | `GET /internal/members/:discordUserId` → `{ member, roles, joinedAt }`(なければ404) |
| `rank` | `GET /internal/users/:discordUserId/rank` → `{ messages, rankRole, rankRoleId }`(なければ404) |
| `grant` | `POST /internal/roles/grant` `{ "userId", "reason" }` → `{ ok, already? }` |
| `currency` | 下の「通貨」。`GET /internal/currency/:userId`(残高)・`POST /internal/currency/spend`(引き落とし)・`POST /internal/currency/refund`(取り消し) |

## 通貨(`currency`)

管理者が、ダッシュボードの「連携」でオンにするまで、3つとも 403。残高を**増やすAPIは、ありません**(返金は、自分が引き落とした額だけ)。対象のサーバーは、連携が属するサーバーで決まります(リクエストでは、指定できません)。上限は、ダッシュボードで決めます(1回: 空欄は 5000 / 1人が1日に: 空欄は 20000)。

- `GET /internal/currency/:userId` → `{ exists, wallet, currency: { name, emoji }, limits: { maxSpend, dailyLeft } }`。手持ちだけを返します(銀行は返しません)。口座は作りません(なければ `exists:false, wallet:0`)。メンバーでなければ 404 / 通貨機能がオフなら 409 `economy_disabled`
- `POST /internal/currency/spend` `{ "userId", "amount", "reason"?, "key" }` → `{ ok, spent, wallet, key, already? }`
  - `amount` は 1 以上の整数(違えば 400)。1回の上限を超えると 422 `over_limit`、1日の上限を超えると 422 `daily_limit`、手持ちが足りないと 402 `insufficient`(借金の設定に関係なく、引きません)
  - `key`(8〜64文字の英数字・`_`・`-`)は必須。同じ連携・同じ `key` の再送は、二重に引かず、最初の結果を返します(`already:true`)。金額やユーザーが違うと 409 `key_conflict`
  - 連携ごとに、1分に30回まで(超えたら 429)
- `POST /internal/currency/refund` `{ "key" }` → `{ ok, refunded, wallet }`。自分が引き落とした `key` だけ・10分以内・1回だけ(2回目は `already:true`)。見つからなければ 404、10分を過ぎたら 410 `expired`
- 引き落としと返金は、ダッシュボードの「通貨 → 操作の記録」に残ります(操作した人は「連携: 名前」)。

## 宛先(`notify` の `route` と `thread`)
- `route`(任意): `hokkaido_tohoku` / `kanto` / `chubu` / `kinki` / `chugoku_shikoku` / `kyushu_okinawa`。manifest の `settings` に、`type: "channel"` で `channel_<route>` を入れておくと、管理者が地域ごとの投稿先を選べます。選ばれていない地域・不正な `route` は、通常の通知先に送ります。
- `thread`(任意): 名前(100文字まで。改行・メンションは取り除きます)。manifest の `settings` に `thread_by_pref`(`toggle`)があり、管理者がオンにしていれば、選ばれたチャンネルの中で、同じ名前のスレッドを探して投稿します。なければ、公開スレッドを作ります(フォーラムなら、その名前の投稿を作ります)。作れない・見つからないときは、スレッドなしでチャンネルに送ります。
- 宛先のチャンネルIDは、リクエストでは指定できません(`GET /internal/settings` も、チャンネル・ロールの項目は、ID ではなく「選ばれているか(true/false)」だけを返します)。
- 返事: `{ "ok": true, "thread": true/false, "created": true/false, "routed": true/false }`。
- `settings` は最大16件、`embed.image.url` は https のみ。

### 送り分け(管理者の設定)
ダッシュボードの「連携」で、管理者が、`notify` の送り分けを選びます(相手が `route` を付けても付けなくても、動きます)。
- **地域ごとに分ける**(既定): 地域のチャンネルが選ばれていれば、そこへ。未選択なら、通常のチャンネルへ。
- **全部、通常のチャンネルにまとめる**: `route` は、無視します。
- **両方**: 地域のチャンネルにも、通常のチャンネルにも、送ります(スレッドの設定は、どちらにも、かかります)。
返事の `mode` と `sent`(実際に送った宛先の数)で、確かめられます。
