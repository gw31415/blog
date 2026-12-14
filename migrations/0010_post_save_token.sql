-- 下書き行がなくなった後も、公開版ごとに実際に書き込んだ保存試行を確認する。
-- posts の列は変えない。旧 Worker の公開データと更新処理から識別子を分離する。
CREATE TABLE post_save_tokens (
  post_id TEXT PRIMARY KEY REFERENCES posts(id) ON DELETE CASCADE,
  post_version TEXT NOT NULL,
  save_token TEXT NOT NULL
);
