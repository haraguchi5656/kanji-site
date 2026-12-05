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
| `src/index.js` | `/api/*` だけを受ける Worker（ログイン・引き継ぎ・パスキー・候補の保存・守り） |
| `migrations/` | D1 の表。足すときは番号の続きで新しいファイルを作る（既存のファイルは書き換えない） |
| `tests/account.e2e.mjs` | ログインと保存の通しの試験 |

## ログインと保存

ログインしなくても使える（候補は端末のブラウザの `localStorage` の `kn2`）。「わたしの候補」の上の「ログインして保存」から始めると、候補をサーバーにも置く。

作りはドット絵バトルと同じ（違うのは招待コードがないことと、1 日に始められる数）。直すときは game-mock の `src/index.js` と見比べる。

- 匿名。名前だけで始め、サーバーが作った合言葉を Cookie（`__Host-kn`・HttpOnly・400 日）に入れる。サーバーには合言葉の SHA-256 だけを置く（`sessions`。端末ごとに 1 つ）。
- 引き継ぎコード: 10 文字・30 分・1 回だけ。「移す」: 使うと前の端末の session は全部消える（前の端末の候補は端末に残る）。
- パスキー（任意）: どの端末からでも「パスキーで続きから」で戻れ、その端末に session が増える。rpID はアクセスしたホスト名なので、URL（独自ドメインなど）を変えると、それまでのパスキーは使えなくなる。
- 保存: 変えてから 1.2 秒後にまとめて `PUT /api/save`（`base` に最後に受け取った `updated_at`）。別の端末が先に書いていたら 409 と今の中身が返り、画面はその中身にこの端末でまだ送っていない字だけを重ねて送り直す。画面に戻ったとき（`visibilitychange`）にサーバーの中身を受け取る。まだ送っていない字は `localStorage` の `kn2sync` に残る。
- この端末で初めてある記録に入ったとき（始める・パスキー・引き継ぎ）は、端末の候補を記録に足す（記録の印が優先。上書きしない）。
- ログアウトしても、端末の候補はそのまま残る。

### 公開しているための守り

| 守り | 上限 | 場所 |
|---|---|---|
| 接続元（IP）ごとの速さ | /api 全部で 120 回/分 | `wrangler.jsonc` の `RL_IP` |
| 始める・パスキーで入る・引き継ぎコードを使う | 接続元ごと 20 回/分 | `RL_AUTH` |
| 書き込み（候補の保存など） | 使う人ごと 60 回/分 | `RL_PLAYER` |
| 新しく始める: 接続元ごと | 1 日 20 回 | `STARTS_PER_IP_DAY`（D1 の `ip_starts`。IP はその日だけの乱数と混ぜた SHA-256 でだけ置く） |
| 新しく始める: 全体 | 1 日 1,000 人（日本時間 0 時に戻る） | `STARTS_PER_DAY` |
| 大きさ | 候補 128 KB・送る中身 160 KB・名前 20 文字・パスキー 1 人 10 個 | `src/index.js` の先頭 |

- 書き込みの API は同じサイトの画面からだけ（Origin を確かめる）。
- 毎日 3:23（日本時間）に掃除する（`scheduled`）: 期限切れの問題・引き継ぎコード、400 日使われていない session、もう誰もたどり着けない記録（session もパスキーも使える引き継ぎコードもない、1 日以上前の記録）、前の日までの接続元の数。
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

ログインと保存の通しの試験（Playwright の Chromium と仮想の認証器を使う。始める → パスキー → 引き継ぎ → 2 台で同時に変える → ログアウト）。`npm run dev` を動かした状態で:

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
