# 名前の漢字さがし

子どもの名前に使える漢字（常用漢字＋人名用漢字、3,000字体）を絞り込み、候補を家族とURLで共有するサイトです。
画面は `public/` の静的ファイルだけで動きます（サーバー処理なし）。

## ローカルで確認する

```bash
cd public && python3 -m http.server 8765
```

`http://localhost:8765/` を開きます。`fetch` を使うので、HTMLを直接開くと動きません。

## 公開（Cloudflare Pages）

公開URLは `https://kanji-namer.pages.dev`（独自ドメインは未取得）。`main` に push すると自動で公開されます。

初回だけ、Cloudflare のダッシュボードで次を設定します。

1. Workers & Pages → 作成 → Pages → 「Git に接続」で、このリポジトリを選ぶ
2. プロジェクト名 `kanji-namer`、本番ブランチ `main`
3. フレームワーク「なし」、ビルドコマンドは空、ビルド出力ディレクトリ `public`

設定は `wrangler.toml`、HTTPヘッダーは `public/_headers` にあります。

## データ

- 再生成：`python3 -I scripts/build_data.py`（`pdftotext` が必要）。字数（常用2,136、合計3,000）を assert で確かめます。
- 出典と取得手順：`data/raw/SOURCES.md`
- 日本語の意味（監査済み）：`data/processed/meaning_ja.tsv`。直すときはこのファイルを編集して再生成します。
- KANJIDIC2 の更新：EDRDG のライセンスは定期的な更新を求めているため、GitHub Actions（`.github/workflows/update-kanjidic2.yml`）が毎月2日に最新版を取得し、`kanji.json` が変わったときだけコミットします。

## ライセンス

- `public/data/kanji.json`：CC BY-SA 4.0（KANJIDIC2 由来の項目を含むため）。詳細は `public/data/LICENSE.txt`
- `data/raw/kanjidic2/`：KANJIDIC2 © James William Breen and the Electronic Dictionary Research and Development Group、CC BY-SA 4.0
- EDRDG のライセンス上、広告などで収益が出る場合は EDRDG への寄付が推奨されています（義務ではありません）。
