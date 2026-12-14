# 認証・デプロイ

保存の再送を識別する版を公開する前に、D1に `0010_post_save_token.sql` を適用します。既存の本文や版は書き換えません。公開版の保存識別子は記事と版に結び付けた別表に置くため、旧Workerの出力には加わらず、旧Workerが記事の版を更新した後も古い識別子を再利用しません。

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

スコープは弱い順に `read` < `draft-read` < `draft-write` < `publish` < `admin` で、上の段階は下の段階を含みます。ツールごとの段階は `src/server/mcp-auth.ts` の `toolScopes` に明示し、catalog の注釈からは導きません。

| 段階          | ツール                                                                                   |
| ------------- | ---------------------------------------------------------------------------------------- |
| `read`        | `search_posts`・`list_posts`・`list_tags`・`get_post`・`get_post_outline`・`export_post` |
| `draft-read`  | `list_images`・`export_original_image`・`list_drafts`・`get_draft`                       |
| `draft-write` | `save_draft`・`create_draft`                                                             |
| `publish`     | `publish_saved_post`                                                                     |
| `admin`       | `delete_post`・`cleanup_unused_images`                                                   |

消すと戻せない `delete_post`・`cleanup_unused_images` には `admin` が必要です。ブラウザーでは削除の前に確認を挟みますが、MCP には確認がないため、エージェントのトークンには `admin` を渡さないでおきます。ポータルのサービストークンは `draft-write` までにし、公開と削除はブラウザーの `/auth/login` のセッションから行います。

対応付けは `/mcp` 用アプリのトークン（サービストークンの Client ID、または利用者の email）にだけ当てます。検証した email は小文字にそろえて照合・記録し、Client ID は大文字小文字を含めそのまま照合・記録します。対応付けのない `/mcp` 用トークン、未設定や解析できないJSONは読み取りだけになります。形式が不正な要素と未知のスコープは無視します。

明示的な資格情報はヘッダーで検証し、Cookie では代用しません。両方のアプリの AUD を持つ場合、ヘッダーは `mcp`、Cookie は `login` を優先します。ヘッダーの資格情報を検証できない要求は、公開ツールでも401で返し、匿名の読み取りにはしません。`Cf-Access-Jwt-Assertion` ヘッダーの署名・期限・AUDを確かめられないときと、`CF-Access-Client-Id` を送ったのに検証済みのJWTが無いとき（期限切れ・取り消し・誤った秘密でAccessが受け付けなかった）が当たります。どのメソッドかを知るには本文が要るため、この判定は本文を読む前に行い、`initialize` や `tools/list` も含めて401（JSON-RPC のエラー、`id` は `null`）で返します。大きな本文でも413より先に401を返します。検証できない `CF_Authorization` Cookie はブラウザーが自動で送るものなので、匿名として扱います。

`/auth/login` のセッションは、サイトの管理画面と同じく email を持つ利用者だけを管理者として扱い、常に全スコープ（`admin` まで）を許します。同じCookieで管理画面を使えるため、MCPだけを狭める対応付けは置きません。`/auth/login` のアプリに Service Auth を加えても、サービストークンは管理者になりません。

Workerは対応付けを要求ごとに読むため、値を差し替えればWorkerの再デプロイなしで反映されます。ただし deploy の正本は `cloudflare.config.ts` なので、恒久的な対応付けは設定ファイルに書きます。ダッシュボードだけで変えた値は次の `pnpm deploy` で設定ファイルの値に戻ります。

資格情報が無い・検証できない呼び出しは HTTP 401 と JSON-RPC のエラー（`code: -32001`）で返します。資格情報は検証できたのに段階が足りない呼び出し（対応付けのないサービストークンの書き込みなど）は、MCP クライアントがツールのエラーとして表示できるよう、HTTP 200 の結果 `{"isError": true}` と本文 `FORBIDDEN: 権限が不足しています` で返します。

`tools/list` は呼び出し元の段階で使えるツールだけを返します。匿名と対応付けのないトークンは `read` のツール、対応付けたトークンはその段階まで、`/auth/login` の利用者はすべてです。

`/mcp` は `Content-Type: application/json` の要求だけを受け付けます。Originヘッダーがある要求は同一生成元だけを受け付け、ブラウザーからの要求は `Sec-Fetch-Site` が `same-origin` か `none` のときだけ受け付けます。`/auth/login` のCookieで認証する要求は、同一生成元のOriginを必須にします。ブラウザー外のMCPクライアントはヘッダー（Service Auth）で認証するため、Originを送らなくてかまいません。CORS には応じないため、別のサイトのページから動くMCPクライアントは公開ツールも使えません。本文は署名を検証できた資格情報（Access のヘッダーか Cookie。dev サーバーでは管理者 Cookie）があれば3,400,000バイトまで、なければ公開ツールに足りる16,384バイトまでで、`Content-Length` が超えていれば読まずに断ります。入力の実際の上限は catalog の `validateInput`（JSONにした入力が550,000 UTF-16単位まで、本文は `parsePostInput` で500,000単位まで）で、バイトの上限はそれを先に断らない大きさにしています。1単位は UTF-8 で最大3バイト、`\uXXXX` のエスケープ（Python の `json.dumps` の既定など）では6バイトなので、550,000 × 6 に外枠の余裕を足した値です。`POST /api/webmcp` も同じ2段階の上限で、大きな本文はサイトの管理者（`/auth/login` のセッション、dev では管理者 Cookie）にだけ許します。匿名でも `search_posts` は公開記事の本文全体を走査するため、Cloudflare の WAF で `POST /mcp` と `POST /api/webmcp` にレート制限を設定します（コードでは持ちません）。

ツールが内部の理由（D1 や R2 の失敗など）で失敗したとき、その文言は `/auth/login` の利用者にだけ返し、サービストークンと匿名の呼び出しには `FAILED: 処理できませんでした` を返します。`/api/webmcp` も同じく、管理者以外には `FAILED`（処理できませんでした）だけを返します。保存・公開の検証で断ったもの（`ValidationError`）は理由ごと `REJECTED`、版の競合は `CONFLICT` で、どの呼び出し元にも返します。

### サービストークンの取り消し

サービストークンを取り消しても、Access が取り消し前に発行したJWT（`Cf-Access-Jwt-Assertion`）は有効期限まで署名の検証を通ります。WorkerはAccessの取り消し状態を照会しないため、そのJWTを控えた相手は期限までヘッダーに付けて再生できます。`CF-Access-Client-Id` による401は、クライアントがそのヘッダーを送り続けたときにしか効きません。

- すぐに止めるには、`MCP_ACCESS_SCOPES` からそのアイデンティティを外します。Workerは要求ごとに読むため、外した時点で対応付けのない読み取りだけになります（ダッシュボードだけで変えた値は次の deploy で戻るため、設定ファイルからも外します）。
- 再生できる期間の上限は、`/mcp` 用Accessアプリのセッション期間（JWTの有効期限）です。Cloudflare側の設定なので、短くしておきます。

Workerでは発行時刻（`iat`）からの経過で断る検査をしていません。Accessが要求ごとに新しいJWTを発行するとは確かめられないためです。

### 操作の記録（mcp_audit）

`/mcp` の `draft-write` 以上のツール（`create_draft`・`save_draft`・`publish_saved_post`・`delete_post`・`cleanup_unused_images`）は、実行の前に D1 の `mcp_audit` に行を足し、実行の後にその結果を書きます（`0009_mcp_audit.sql`）。Workers Logs を切っているため、ログではなくこの表が記録の正本です。

| 列                                | 内容                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operation_id`                    | 1回の操作で共通の識別子（分割した行の取得・保持に使用）                                                                                                     |
| `at`                              | 行を足した時刻（実行の前）                                                                                                                                  |
| `caller`                          | サービストークンの Client ID か email（資格情報を検証できた呼び出し元だけを記録する）                                                                       |
| `origin`                          | 資格情報の出所。`mcp`（`/mcp` 用アプリ）、`login`（`/auth/login` のセッション）、`dev`（開発サーバーの管理者 Cookie）                                       |
| `scope`                           | 呼び出し元に許した段階（`read`〜`admin`）                                                                                                                   |
| `tool`・`post_id`                 | ツール名と記事ID（作成は実行の後に書く）                                                                                                                    |
| `outcome`                         | `started`（結果未記録。実行中または結果不明）、`ok`、`failed`、`denied`                                                                                     |
| `note`                            | 補足。失敗したツールのエラーコード、`warning`（削除後の画像整理の失敗）、`unchanged`（何も変えない保存）、`snapshot pruned`（合計の上限で前の状態を消した） |
| `version`・`pinned`               | `version` は前の状態を記録した保存・公開が成功したときの新しい版。`pinned` は下書きの保存で消さない前の状態を示す印                                         |
| `previous_json`・`previous_bytes` | 置き換える前の状態（JSON）とそのバイト数                                                                                                                    |

- 入力を catalog で検証してから前の状態を読みます。入力が不正なら行を足しません。別名で指定された場合も、前の状態を読んだ記事の ID で実行します。
- `save_draft` は作業下書きを重ねた内容（`get_draft` と同じ、`editing_state` を除く）を `editable` に残します。題・本文などが今の内容と同じ保存は前の状態を残さず `note` を `unchanged` にします。
- `publish_saved_post` は公開で置き換わる記事本体（公開中の記事、未公開なら記事本体の下書き）を `base` に残します。
- `delete_post` は `editable` と、作業下書きがあればその下の記事本体を `base` に残します。2つ合わせて1行（D1 の1行の上限に合わせて約1.8MB）に収まらなければ `base` と `editable` を別の行にします。2行は1行ずつ別の文にし、1つの batch（トランザクション）で足します。同じ `operation_id` の行は同時刻に記録し、容量・行数は各行の分を合算して操作単位で整理します。同じ優先度では操作内の最大の行IDが大きい順に残し、境界で片方だけ残すことはありません。
- 置き換わる内容が1行に収まらない `save_draft`・`publish_saved_post`・`delete_post` は、何も変えずに `AUDIT_UNAVAILABLE` で断ります。保存入力の長さの上限（[文書仕様](tiptap-document-spec-v1.md) 第2章。ブラウザーの保存と MCP で共通）により、通常の記事は1行に収まります。上限ができる前に保存した長すぎる記事は、ブラウザーの編集画面でも上限内に縮めるまで保存できません。縮めてから操作します（公開・削除はブラウザーから行えば記録されません）。
- 渡された `expectedVersion` が今の版と違うときや記事が無いときは、行を足さず、ツールも実行せずに `CONFLICT`・`NOT_FOUND` で断ります（前の状態を読んだ後に別の保存が版を合わせても、前の状態なしで実行されることはありません）。作業下書きがあるのに記事本体が見つからない場合も、公開・削除は `NOT_FOUND` で断ります。
- 実行開始後に `CONFLICT`・`REJECTED`・`INVALID_INPUT`・`NOT_FOUND` で断った場合は、変更前の失敗と分かるため前の状態を消します。それ以外の失敗では途中まで進んだ可能性があるため残します。
- `publish_saved_post`・`delete_post`・`cleanup_unused_images` と、内容を置き換える `save_draft`（前の状態を残す行があるもの）は、実行の前の行を足せなければ何も変えずに `AUDIT_UNAVAILABLE` で断ります。何も置き換えない `create_draft` と、`unchanged` の `save_draft` は行を足せなくても実行し、結果に `auditRecorded: false` を付けます（MCP だけの扱いで、ブラウザーの編集画面の保存は影響を受けません）。
- 実行に成功しても結果の記録に失敗した場合、更新行数が実行前の行数と違う場合、必要な復旧用JSONが欠けている場合やバイト数が一致しない場合は、成功結果のまま `auditRecorded: false` と `warning` を返します。既存の警告も保持します。実行前の記録を確認し、書き込みは再実行しません。
- 前の状態を読めない（D1 の読み取りや記事の解読に失敗した）ときは、記録の失敗（`AUDIT_UNAVAILABLE`）とは区別し、その失敗をそのまま返します（管理者本人以外には一般的な文言）。
- 記事を消した後の配信用画像の整理に失敗しても、削除は成功として結果に `warning` を付けて返します（再試行させない）。残った配信用画像は毎時の定期処理が回収します。
- 資格情報を検証できた呼び出し元が段階の不足（`FORBIDDEN`）で断られた書き込みの試みは、前の状態なしの `denied` 行として残します。呼び出し元ごとに直近1分に20行を超える拒否は残さず（上限の確認と挿入は1つの文で行い、同時の要求でも超えません）、拒否の行は呼び出し元ごとに新しい100行までにします。拒否の行は同じ呼び出し元の拒否の行だけを押し出し、書き込みや他の呼び出し元の記録を消しません。
- 匿名の呼び出しと、資格情報を検証できない呼び出し（`UNAUTHORIZED`）は残しません。`/mcp` はだれでも届くため、資格情報なしで D1 への書き込みを起こせないようにしています。
- `started` は結果の記録が未完了の操作です。処理停止と結果更新の失敗を区別できず、記事の変更が済んでいる可能性があります。経過時間から失敗を推定せず、再実行前に記事の現状と記録を照合します。実行終了を保証する短い期限はないため、結果が記録されるか通常の保持期限を過ぎるまで、操作の全行と復旧用JSONを容量・行数による整理から保護します。
- 書き込みの記録前に古い操作を整理します。拒否の記録後にも保持期限と拒否の行数を確認します。定期削除は行わず、操作内の最新の `at` から30日を過ぎた操作は、未完了のものも含めて次の整理時にまとめて削除します。
  - 復旧用JSONはUTF-8のバイト数に1行あたり1,000バイトを加え、全体で50,000,000バイトまでです。管理者本人・固定分・未完了分も数えます。整理に失敗した場合も、同一batch内の各INSERTで自分の操作ID以外の既存分と今回の全断片の合計を確認します。上限を超える場合は全断片を見送り、復旧用記録が必要な操作は `AUDIT_UNAVAILABLE` で断ります。
  - 未完了分を確保し、完了分は公開・削除、固定した下書き、その他の順に優先し、同じ優先度では新しい操作を残します。整理した行は `note` に `snapshot pruned` を足します。下書きの作成・保存では公開・削除と固定分を保護し、公開・削除・画像整理の際は完了した固定分も整理の対象です。
  - `save_draft` で管理者本人（`login`・`dev`）が置き換える前の状態は常に固定します。`mcp` では、同じ記事・呼び出し元・出所・段階で保存または公開に成功した記録の `version` が、置き換える版と一致する場合だけ固定しません。`create_draft` と `unchanged` の保存は、結果に版があっても記録の `version` は空です。
  - `mcp` の固定分は呼び出し元ごとに20MB（1行ごとの加算分を含む）までです。段階が変わっても合算し、`login`・`dev` の分は含めません。固定分を追加すると上限を超える `save_draft` は、何も変えずに `AUDIT_UNAVAILABLE` で断ります（判定と挿入は1つの文）。
  - 前の状態を持たない行（拒否以外）は未完了分を先に数え、残りは新しい順に計200行まで残します。未完了分だけで上限を超える間は、結果記録または期限切れ後の整理まで超過します。`publish_saved_post`・`delete_post`・`cleanup_unused_images` の行と、それ以外の行を別々に数えます。前の状態を持つ行はこの上限では消えません。そのため、`draft-write` のトークンが失敗する呼び出しや何も変えない保存を重ねても、手で戻すための前の状態と、公開・削除・掃除の記録は押し出されません。一方、前の状態を持たない下書きの行（`create_draft` の記録など）は、同じトークンの安い呼び出しで古いものから押し出されます。
- 整理はツールの実行前なので、保存が後で失敗しても、整理で消えた前の状態は戻りません。トークンの漏えいが疑われるときは、`previous_json` が消える前に記録を取り出してから対応付けを外します。
- 成功した書き込みは `{"event":"mcp.write",...}` の1行としてもログに出します（`wrangler tail` で受けるときのため）。
- ブラウザーの編集画面からの保存（`/api/posts/[id]`）とブラウザーの WebMCP（`/api/webmcp`）は記録しません。

本番の記録を読む例です。

```sh
cf d1 raw 74e71308-26ca-42d5-b319-6100b7823b4f --sql "SELECT id,operation_id,at,caller,origin,scope,tool,post_id,outcome,note,previous_bytes FROM mcp_audit ORDER BY id DESC LIMIT 20"
```

上書きや削除を手で戻すときは、対象行と同じ `operation_id` の全行から `previous_json` を取り出します。作業下書きのある記事の削除では、1行または2行に `base` と `editable` の両方があることを確認し、`editable` または `base` の題・本文（`body` は Tiptap JSON）などをブラウザーの編集画面か `save_draft` で書き戻します。

```sh
cf d1 raw 74e71308-26ca-42d5-b319-6100b7823b4f --sql "SELECT id,previous_json FROM mcp_audit WHERE operation_id=(SELECT operation_id FROM mcp_audit WHERE id=123) ORDER BY id"
```

本文が参照する配信用画像（`/images/variants/...`）は、記事を消したり別の本文で上書きしたりして参照がなくなると、猶予の後に定期処理が R2 と台帳から消します。元画像は消しません。そのため `previous_json` の本文を書き戻しても、画像のノードが既に消えた配信用画像を指していることがあります。書き戻す前に、本文の配信用画像が `list_images` の `variants` に残っているかを確かめます。消えていれば、該当する版の `editable.variantOriginals` または `base.variantOriginals` で配信用IDに対応する元画像IDを確認します。これは記録時の `media_variants` で `ready` の元画像IDを確認できた参照だけの対応表で、JSONの容量に含みます。旧記録で項目がない場合、空の対応表、対応のないIDはいずれも元画像不明です。記事履歴や順番から推定しません。対応が確認できた元画像を `/manage/images` から取り出し、ブラウザーの編集画面でその画像を挿入し直して配信用画像を作り直してから保存します（配信用画像への変換はブラウザーで行うため、`save_draft` だけでは作り直せません）。数式・Mermaid の描画も同じく編集画面で描画を保存し直します。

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

マイグレーションは `0001`（初期スキーマ）、`0002`・`0003`（WebMCPリクエスト管理）、`0004`〜`0007`（メディア台帳統合・関連履歴・回収猶予・旧表削除）、`0008`（作業下書き・下書きメディア参照）、`0009`（MCPの操作の記録）、`0010`（保存試行の識別）です。既に適用したマイグレーションを変更しても適用済みDBは更新されません。以後のスキーマ変更は追加マイグレーションで行います。

WorkerのロールバックはDBを巻き戻しません。旧Workerと互換性を保つスキーマ変更を先に適用します。初期開発時の旧スキーマの破棄や `db:reset:local` を、本番の更新手順として使いません。seedの本番投入も公開コマンドには含みません。

公開後は対象Workerの更新、公開ページ、Accessログイン、管理操作をそれぞれ確認します。ローカルのビルド・dry-run・テストの成功と、本番への反映・ログイン確認は分けて記録します。

メディア統合の移行・監査は [メディア配信](media-delivery.md) を参照。0004で共通台帳、0005で画像原本の関連履歴削除時記録を追加する。0006でlease終了後の回収猶予を統一し、0007で移行済み旧メディア4表を削除する。0007以後は旧スキーマ用Workerへ単純rollbackしない。Worker entryはbuild.serverの末尾でfetchとscheduledを公開する形に仕上げる。

## 作業下書きの導入（0008）

`0008_post_drafts.sql` は既存の `posts` と公開メディア参照を変更せず、作業下書き用テーブル・参照ビュー・回収トリガーを追加します。公開中の記事は移行前と同じ内容・URL・日時で配信されます。新Workerはこのマイグレーション後に公開してください。

作業下書きを保存し始めた後に旧Workerへ戻すと、旧版の画像回収処理は下書き参照を認識しません。ロールバックが必要な場合は両版の参照を保護する互換版を使ってください。テーブル削除やresetによる巻戻しは行いません。
