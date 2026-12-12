-- 公開・非公開で下書き行が消えた後も、最後に書き込んだ保存試行を識別する。
-- 応答を失った保存の再送を、別の書き手による競合と区別するために使う。
ALTER TABLE posts ADD COLUMN save_token TEXT;
