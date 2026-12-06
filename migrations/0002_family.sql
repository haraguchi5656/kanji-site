-- 家族の合言葉。合言葉を知っている人は誰でも、同じ記録（候補）に入れる。何度でも使え、入っても前の端末は切れない。
-- 引き継ぎコード（1 回だけ・30 分・前の端末を切る）は、この合言葉に置き換えたので表ごと消す。
--
-- 合言葉は SHA-256 にせず、そのまま置く: 入っている人なら誰でも、いつでも合言葉を見て次の人を招けるようにするため。
-- 漏れたときに起きるのは「その記録の候補を見られる・変えられる」だけで、合言葉を変えれば止まる（入っている端末はそのまま）。
-- 端末ごとの合言葉（sessions の token）は今までどおり SHA-256 だけを置く。

DROP TABLE transfer_codes;

CREATE TABLE family_codes (
  code TEXT PRIMARY KEY,               -- 12 文字（区切りの - は入れない）
  player_id TEXT NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_used INTEGER                    -- 最後に誰かが入った時。400 日使われなければ掃除で消す
);
