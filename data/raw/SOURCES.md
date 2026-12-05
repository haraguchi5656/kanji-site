# data/raw 出典メモ（取得日 2026-12-01）
- kanjidic2/kanjidic2.xml.gz : EDRDG KANJIDIC2（13,108字）。利用条件は EDRDG ライセンス（帰属表示必須）
- bunka/joyokanjihyo_20101130.pdf : 文化庁 常用漢字表（平成22年内閣告示第2号, 2,136字）
- egov/koseki_rule.json : e-Gov 戸籍法施行規則（2026-06-26施行版）。漢字の表は別表第三（画像）
- egov/img/*.jpg : 別表第三の画像5枚（1-3=一の表, 4-5=二の表）
- wikipedia/jinmei_ichiran.html : 人名用漢字一覧（二次資料。別表第三の864字体を文字化）
- wiktionary/jinmei.html : 二次資料（参考）
- egov/ocr_*.txt : Haikuによる画像の書き起こし（照合用。誤読あり、確定データには使わない）
## 検証状況
- processed/jinmei_wikipedia.csv: 一の表652字体＋二の表212字体=864字体（公式の字数と一致）
- 原画像（e-Gov別表第三の5枚）を拡大し、期待配列と全マス照合済み（一の表652・二の表212、全一致）。Haiku書き起こしは誤読が多く不採用
- 二の表の異体は互換漢字などのコードポイント違いを含む可能性あり（見た目は通用字と同形の組がある）
## 生成物
- public/data/kanji.json : `python3 -I scripts/build_data.py` で再生成。常用2,136＋人名用652＋人名用の常用異体212=3,000字体
- 検査: 常用はPDF抽出とKANJIDIC2(grade 1-6,8)が2,136字で完全一致。スクリプト内assertで字数を固定
- 注意: kanji.json にはKANJIDIC2由来の項目を含む（CC BY-SA、帰属表示とShareAlike条件の確認が公開前に必要）
## 日本語の意味（meaning_ja）
- 出典: 公開オープンデータは見つからず（Wiktionary日本語版はAPIが429で一括取得不可）。KANJIDIC2の英語の意味を根拠に、Haikuで下書き→低確信度25字と抜き取り45字を監査。自作テキストのため外部ライセンスは付かない
- 確信度「低」は meaning_ja_conf で保持。画面表示前に人の確認が望ましい。異体字は元の字の意味を引き継ぐ
- 制約: 縁起・由来・イメージ分類は未作成
