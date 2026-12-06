# 名前の漢字さがし

子どもの名前に使える漢字（常用漢字＋人名用漢字、3,000字体）を絞り込み、候補を家族とURLで共有するサイトです。
Cloudflare Workers（画面と API）＋ D1（ログインと候補の保存）。作りはドット絵バトル（`Desktop\cfgames\game-mock`）にそろえてある。

- 公開先: https://kanji-namer.game-mock.workers.dev （独自ドメインは未取得。`game-mock` はアカウントの workers.dev の名前）
- 公開の流れ: `main` に push → Cloudflare Workers Builds が `npm run deploy`（D1 の表の更新 → Worker の公開）

## 作り

| 場所 | 中身 |
|---|---|
| `public/` | 画面（Cloudflare がそのまま配る）。`index.html` 1 つに画面・CSS・JS。`_headers` でブラウザ向けのヘッダー |
| `public/vendor/` | パスキーの画面側のライブラリ（SimpleWebAuthn。版番号つき。`npm run vendor` で写す） |
| `src/index.js` | `/api/*` だけを受ける Worker（ログイン・家族の合言葉・パスキー・候補の保存・守り） |
| `migrations/` | D1 の表。足すときは番号の続きで新しいファイルを作る（既存のファイルは書き換えない） |
| `tests/account.e2e.mjs` | ログインと保存の通しの試験 |

## ログインと保存

ログインしなくても使える（候補は端末のブラウザの `localStorage` の `kn2`）。「わたしの候補」の上の「ログイン・家族で使う」から始めると、候補をサーバーにも置く。合言葉を家族に渡すと、みんなが同じ記録（同じ候補）を見て変えられる。

作りはドット絵バトルとほぼ同じ。違うのは、招待コードがないこと・1 日に始められる数・引き継ぎコードの代わりに家族の合言葉があること。直すときは game-mock の `src/index.js` と見比べる。

- 匿名。記録の名前だけで始め、サーバーが作った端末の鍵を Cookie（`__Host-kn`・HttpOnly・400 日）に入れる。サーバーには鍵の SHA-256 だけを置く（`sessions`。端末ごとに 1 つ）。
- 家族の合言葉（`family_codes`）: 12 文字（`XXXX-XXXX-XXXX`）。始めた時に作る。入っている人なら誰でも見られ、URL（`/#j=合言葉`）で送れる。何度でも使え、入ってもほかの端末は切れない（1 つの記録に 100 台まで）。作り直すと前の合言葉と URL は使えなくなる（入っている端末はそのまま）。見せ直せるように、合言葉は SHA-256 にせずそのまま置いている（漏れて起きるのはその記録の候補を見られ・変えられることだけで、作り直せば止まる）。
- 別の記録に入っていた端末が合言葉で入ると、前の記録からは抜ける（端末に記録は 1 つ）。
- パスキー（任意）: どの端末からでも「パスキーで続きから」で戻れ、その端末に session が増える。rpID はアクセスしたホスト名なので、URL（独自ドメインなど）を変えると、それまでのパスキーは使えなくなる。
- 保存: 変えてから 1.2 秒後にまとめて `PUT /api/save`（`base` に最後に受け取った `updated_at`）。ほかの人が先に書いていたら 409 と今の中身が返り、画面はその中身にこの端末でまだ送っていない字だけを重ねて送り直す。まだ送っていない字は `localStorage` の `kn2sync` に残る。
- 受け取り: 画面を出している間は 10 秒ごと（`POLL_MS`）と、画面に戻ったとき（`visibilitychange`）にサーバーの中身を受け取る。変わった字だけを描き直す（一覧の見ている場所は動かない）。
- この端末で初めてある記録に入ったとき（始める・合言葉・パスキー）は、端末の候補を記録に足す（記録の印が優先。上書きしない）。
- ログアウトしても、端末の候補はそのまま残る。どの記録と合わせていたかも覚えておき、同じ記録に戻ったときは、ほかの人が外した字を生き返らせない。

### 公開しているための守り

| 守り | 上限 | 場所 |
|---|---|---|
| 接続元（IP）ごとの速さ | /api 全部で 120 回/分 | `wrangler.jsonc` の `RL_IP` |
| 始める・パスキーで入る・合言葉で入る | 接続元ごと 20 回/分 | `RL_AUTH` |
| 書き込み（候補の保存など） | 使う人ごと 60 回/分 | `RL_PLAYER` |
| 新しく始める: 接続元ごと | 1 日 20 回 | `STARTS_PER_IP_DAY`（D1 の `ip_starts`。IP はその日だけの乱数と混ぜた SHA-256 でだけ置く） |
| 新しく始める: 全体 | 1 日 1,000 人（日本時間 0 時に戻る） | `STARTS_PER_DAY` |
| 大きさ | 候補 128 KB・送る中身 160 KB・名前 20 文字・パスキー 1 人 10 個 | `src/index.js` の先頭 |

- 書き込みの API は同じサイトの画面からだけ（Origin を確かめる）。
- 毎日 3:23（日本時間）に掃除する（`scheduled`）: 期限切れの問題、400 日使われていない session、誰も入っておらず 400 日使われていない合言葉、もう誰もたどり着けない記録（session もパスキーも合言葉もない、1 日以上前の記録）、前の日までの接続元の数。
- 版ごとのプレビュー URL は出さない（`preview_urls: false`）。
- 速さの上限の `namespace_id` は game-mock（1001〜1003）と分けて 2001〜2003。

## 手元で動かす

```bash
npm install
npm run db:migrate:local
npm run dev
```

http://localhost:8787 を開く（パスキーは `localhost` でしか動かない。`127.0.0.1` では不可）。

## 試験

ログインと保存の通しの試験（Playwright の Chromium と仮想の認証器を使う。始める → パスキー → 合言葉の URL で家族が入る → 2 台で同時に変える → 待つと相手の変更が届く → 合言葉を打って入る → 作り直す → ログアウト → パスキーで戻る）。`npm run dev` を動かした状態で:

```bash
npx playwright install chromium   # 初回だけ
npm run test:account
```

## Cloudflare の設定（済み・作り直すとき用）

- D1 `kanji-namer`（id は `wrangler.jsonc`）。
- Worker `kanji-namer` の「設定 → ビルド」で GitHub の `haraguchi5656/kanji-site` につなぐ。ブランチ `main`、ビルドコマンドは空、デプロイコマンド `npm run deploy`。
- GitHub の「Cloudflare Workers and Pages」アプリが、このリポジトリを見られること。

## データ

- 再生成：`python3 -I scripts/build_data.py`（`pdftotext` が必要）。字数（常用2,136、合計3,000）を assert で確かめます。
- 出典と取得手順：`data/raw/SOURCES.md`
- 日本語の意味（監査済み）：`data/processed/meaning_ja.tsv`。直すときはこのファイルを編集して再生成します。
- KANJIDIC2 の更新：EDRDG のライセンスは定期的な更新を求めているため、GitHub Actions（`.github/workflows/update-kanjidic2.yml`）が毎月2日に最新版を取得し、`kanji.json` が変わったときだけコミットします。

## ライセンス

- `public/data/kanji.json`：CC BY-SA 4.0（KANJIDIC2 由来の項目を含むため）。詳細は `public/data/LICENSE.txt`
- `data/raw/kanjidic2/`：KANJIDIC2 © James William Breen and the Electronic Dictionary Research and Development Group、CC BY-SA 4.0
- EDRDG のライセンス上、広告などで収益が出る場合は EDRDG への寄付が推奨されています（義務ではありません）。
