# 認証・デプロイ

## Cloudflare構成

リポジトリ側の設定の正本は [cloudflare.config.ts](../cloudflare.config.ts) です。ここでは設定と運用手順を記し、Cloudflare側の現在のデプロイ・データ・ポリシーの状態を保証するものではありません。

| 項目             | 設定                                             |
| ---------------- | ------------------------------------------------ |
| Worker           | `blog`                                           |
| 公開ドメイン     | `amas.dev`（Custom Domain）                      |
| Workerエントリー | `dist/_worker.js`                                |
| 静的アセット     | `dist/`、binding `ASSETS`                        |
| D1               | `blog-posts`、binding `DB`                       |
| R2               | `blog-images`、binding `IMAGES`                  |
| 定期処理         | 毎時17分、未参照AVIF/SVGの回収                   |
| Access設定       | `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD`              |
| MCP用Access設定  | `MCP_ACCESS_AUD` / `MCP_ACCESS_SCOPES`（省略可） |

workers.devとpreview URLは無効です。R2の画像はWorker経由で配信し、r2.dev公開やR2カスタムドメインを前提にしません。Qwikのアダプターとエントリーファイル名に `cloudflare-pages` が残っていますが、公開先はWorkersです。

## Accessによる管理者認証

公開記事は認証不要です。ログインボタンは置かず、`https://amas.dev/auth/login` に直接アクセスし、Access認証後に `/` へ戻ります。Cloudflare AccessのSelf-hostedアプリは `amas.dev/auth/login` を保護し、許可ポリシーを管理者に限定します。公開ルート全体をAccessで保護する構成ではありません。

AccessアプリのAudienceとチームドメインを `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN` に合わせます。認証Cookieは `/auth/login` 限定にせず、公開ルートにも送られるホスト全体のPath `/` を使います。CookieはHttpOnly・SameSite=Laxを使用します。Accessアプリを変更したらAUDも更新します。

`src/server/access.ts` は保護パスの `Cf-Access-Jwt-Assertion`、ヘッダーがない場合の `CF_Authorization` Cookieを検証します。署名、issuer、audience、有効期限、利用者トークンの条件を確認し、メールヘッダーだけでは許可しません。不正なヘッダーがある場合にCookieへフォールバックしません。

preview・本番では未設定・未認証・不正なトークンの管理操作を拒否します。記事作成・保存・削除、画像アップロード・整理はサーバーで再検証し、変更リクエストに同一Originを要求します。下書きのHTML・Qwikデータ・Markdown、画像管理、元画像取得も保護します。公開記事と配信用画像は認証不要です。

devには別の管理者目線切替があります。[開発・検証](development.md) の接続先と権限の表を参照してください。`amas.dev` のCookieはlocalhostへ共有されないため、previewで本番ログインを引き継げるとは扱いません。

公開パスではAccessポリシーの再評価ではなく、WorkerによるJWT検証を行います。独自のユーザー・セッションDBや即時失効照会はなく、期限切れ後は `/auth/login` で再認証します。セッション期間はこの動作に合わせて設定します。

SSRとloader/action応答は `private, no-store`。管理者の一覧をIndexedDB/sessionStorageに保存しません。署名付き認可のローカル検証は [開発・検証](development.md) にあります。

## 標準MCPエンドポイント

`/mcp` は標準MCP（Streamable HTTP）のステートレスなエンドポイントです。JSON-RPC 2.0の単一オブジェクトをPOSTで受け付け、通知には202で応答し、サーバー開始のストリームは持ちません。ツール一覧・入力スキーマは `src/webmcp/catalog.ts` のサーバー実行ツールから生成し、実行はブラウザーのWebMCPと同じ保存・公開の処理を使います。

公開記事の検索・取得は認証不要です。下書きの読み取り・保存、公開・削除には、Cloudflare Accessで認証されたアイデンティティと、それに割り当てたスコープが必要です。マシンクライアントは `/mcp` 用のAccessアプリのサービストークンで認証され、ブラウザーの管理者は既存の `/auth/login` のセッション（`CF_Authorization` Cookie）で従来どおり扱われます。

### Access側の設定

Cloudflareのダッシュボードで次を設定します。リポジトリ側の設定は `MCP_ACCESS_AUD` と `MCP_ACCESS_SCOPES` だけです。

1. Zero Trust → Access controls → Applications → Add an application → Self-hosted を選び、ドメイン `amas.dev`、パス `mcp` のアプリを作ります。
2. ポリシーを次の順序で並べます。
   1. Service Auth（Include: 使うサービストークン）
   2. Bypass（Include: Everyone）

   Bypass と Service Auth は Allow より先に評価され、並び順で Service Auth が先に当たります。そのためサービストークン付きの要求だけが認証されてJWTが `Cf-Access-Jwt-Assertion` ヘッダーに注入され、認証なしの要求は公開読み取りとして素通りします。Allow ポリシーは Bypass に先行されて効かないため置きません。ブラウザーの管理者セッションは既存の `/auth/login` のCookieで判定します。

3. アプリの Application Audience (AUD) Tag を [cloudflare.config.ts](../cloudflare.config.ts) の `MCP_ACCESS_AUD` に設定します。
4. サービストークンは Zero Trust → Access controls → Service credentials → Service Tokens で相手ごとに発行します。Client Secret は作成時に一度だけ表示されます。クライアントは `CF-Access-Client-Id` / `CF-Access-Client-Secret` ヘッダーを付けて `POST https://amas.dev/mcp` へ送ります。

Workerは注入されたJWTの署名、issuer、audience、有効期限を検証し、利用者は `email`、サービストークンは `common_name`（Client ID）で識別します。ヘッダーがある場合はCookieにフォールバックしません。`MCP_ACCESS_AUD` が空・未設定ならサービストークン経路は無効で、公開読み取りと `/auth/login` のセッションだけが動きます。

### スコープ

認証済みアイデンティティとスコープの対応は、環境変数 `MCP_ACCESS_SCOPES` にJSON配列で書きます。秘密は含まないため、シークレットにはしません。

```json
[
  { "identity": "サービストークンのClient ID", "scopes": ["draft-write"] },
  { "identity": "/mcp 用アプリで認証した利用者の email", "scopes": ["draft-read"] }
]
```

スコープは弱い順に `read` < `draft-read` < `draft-write` < `publish` < `admin` で、上の段階は下の段階を含みます。`publish_saved_post` には `publish`、消すと戻せない `delete_post`・`cleanup_unused_images` には `admin` が必要です。ブラウザーでは削除の前に確認を挟みますが、MCP には確認がないため、エージェントのトークンには `admin` を渡さないでおきます。ポータルのサービストークンは `draft-write` までにし、公開と削除はブラウザーの `/auth/login` のセッションから行います。

対応付けは `/mcp` 用アプリのトークン（サービストークンの Client ID、または利用者の email）にだけ当てます。email は大文字小文字を区別しません。対応付けのない `/mcp` 用トークン、未設定や解析できないJSONは読み取りだけになります。形式が不正な要素と未知のスコープは無視します。

`CF-Access-Client-Id` を送ったのに検証済みのJWTが無いツール呼び出し（期限切れ・取り消し・誤った秘密）は、公開ツールでも401で返し、匿名の読み取りにはしません。

`/auth/login` のセッションは、サイトの管理画面と同じく email を持つ利用者だけを管理者として扱い、常に全スコープ（`admin` まで）を許します。同じCookieで管理画面を使えるため、MCPだけを狭める対応付けは置きません。`/auth/login` のアプリに Service Auth を加えても、サービストークンは管理者になりません。

Workerは対応付けを要求ごとに読むため、値を差し替えればWorkerの再デプロイなしで反映されます。ただし deploy の正本は `cloudflare.config.ts` なので、恒久的な対応付けは設定ファイルに書きます。ダッシュボードだけで変えた値は次の `pnpm deploy` で設定ファイルの値に戻ります。

認証のない書き込みには401、スコープが足りない呼び出しには403を返します。認証済みでも対応付けのないサービストークンの書き込みは403です。

`/mcp` は `Content-Type: application/json` の要求だけを受け付けます。Originヘッダーがある要求は同一生成元だけを受け付け、ブラウザーからの要求は `Sec-Fetch-Site` が `same-origin` か `none` のときだけ受け付けます。`/auth/login` のCookieで認証する要求は、同一生成元のOriginを必須にします。ブラウザー外のMCPクライアントはヘッダー（Service Auth）で認証するため、Originを送らなくてかまいません。CORS には応じないため、別のサイトのページから動くMCPクライアントは公開ツールも使えません。本文は署名を検証できた資格情報（Access のヘッダーか Cookie）があれば560,000バイトまで、なければ公開ツールに足りる16,384バイトまでで、`Content-Length` が超えていれば読まずに断ります。匿名でも `search_posts` は公開記事の本文全体を走査するため、Cloudflare の WAF で `POST /mcp` と `POST /api/webmcp` にレート制限を設定します（コードでは持ちません）。

ツールが内部の理由（D1 や R2 の失敗など）で失敗したとき、その文言は `/auth/login` の利用者にだけ返し、サービストークンと匿名の呼び出しには `FAILED: 処理できませんでした` を返します。

書き込み以上の操作は `{"event":"mcp.write",...}` の1行をログに出します。Workers Logs を切っているため、見るときは `wrangler tail` などで受けます。

旧 `MCP_CLIENTS` シークレットと `Authorization: Bearer` トークンは不要になりました。登録していれば削除してよい。

## マイグレーションと公開

本番への公開時だけ、次のコマンドを使います。

```sh
pnpm deploy
```

`deploy` はビルド後に `deploy:built` を実行します。`deploy:built` は `db:migrate:remote` で本番D1の未適用マイグレーションを適用し、成功した場合だけ `cf deploy --prebuilt` します。直接 `cf deploy --prebuilt` する設定ではマイグレーションが省略されます。

Workers Buildsを使う場合のコマンドは次の組み合わせです。Node 26・pnpm 12とlockfileを使用し、本番デプロイは本番ブランチに限定します。

| 項目     | コマンド                |
| -------- | ----------------------- |
| ビルド   | `pnpm run build`        |
| デプロイ | `pnpm run deploy:built` |

マイグレーションは `0001`（初期スキーマ）、`0002`・`0003`（WebMCPリクエスト管理）、`0004`〜`0007`（メディア台帳統合・関連履歴・回収猶予・旧表削除）、`0008`（作業下書き・下書きメディア参照）です。既に適用したマイグレーションを変更しても適用済みDBは更新されません。以後のスキーマ変更は追加マイグレーションで行います。

WorkerのロールバックはDBを巻き戻しません。旧Workerと互換性を保つスキーマ変更を先に適用します。初期開発時の旧スキーマの破棄や `db:reset:local` を、本番の更新手順として使いません。seedの本番投入も公開コマンドには含みません。

公開後は対象Workerの更新、公開ページ、Accessログイン、管理操作をそれぞれ確認します。ローカルのビルド・dry-run・テストの成功と、本番への反映・ログイン確認は分けて記録します。

メディア統合の移行・監査は [メディア配信](media-delivery.md) を参照。0004で共通台帳、0005で画像原本の関連履歴削除時記録を追加する。0006でlease終了後の回収猶予を統一し、0007で移行済み旧メディア4表を削除する。0007以後は旧スキーマ用Workerへ単純rollbackしない。Worker entryはbuild.serverの末尾でfetchとscheduledを公開する形に仕上げる。

## 作業下書きの導入（0008）

`0008_post_drafts.sql` は既存の `posts` と公開メディア参照を変更せず、作業下書き用テーブル・参照ビュー・回収トリガーを追加します。公開中の記事は移行前と同じ内容・URL・日時で配信されます。新Workerはこのマイグレーション後に公開してください。

作業下書きを保存し始めた後に旧Workerへ戻すと、旧版の画像回収処理は下書き参照を認識しません。ロールバックが必要な場合は両版の参照を保護する互換版を使ってください。テーブル削除やresetによる巻戻しは行いません。
