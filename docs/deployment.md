# 静的配信

Cloudflare Workers Static Assets に web/dist を配信する。同じ Worker のスクリプト（web/worker/）は `assets.run_worker_first`（挙げるパスは `web/wrangler.jsonc`）の `/api/*`、各ページの HTML、許諾を得たカード画像 `/card-images/*` を受ける。ページは LINE のアプリ内ブラウザーなら `?openExternalBrowser=1` 付きへ302で転送し、それ以外は `ASSETS` から返す。JS・CSS・データ・それ以外の画像は静的資産が直接返す。LINE のアプリ内ブラウザーから転送するページを足したら `run_worker_first` にも足す。県を選んだ一覧 `/pref/<slug>/` は、ビルドが県ごとに生成した HTML をそのまま返す（[検索用の静的ページ](../web/README.md#検索用の静的ページ)）。`_redirects` は使わない。本番の D1（`manhole-card-map` と `manhole-card-map-tombstones`、2026-11-10 作成）は `web/wrangler.jsonc` のトップレベルで `DB`・`TOMBSTONES` に結び付けている。プレビューは D1 を外した設定で上げるので、`/api/*` は JSON の 404 を返す（[API と D1](#api-と-d1)）。カード画像の KV（`manhole-card-map-card-images`、2026-11-16 作成）は `CARD_IMAGES` に結び付けている（[カード画像](#カード画像)）。公開先は独自ドメイン https://manhole-techo.com だけで、workers.dev は無効。PRの確認用に preview_urls を有効にしている。ドメインは Worker の Custom Domain としてダッシュボードで接続している。HTML処理・404は既定のままでSPAフォールバックは使わない。

## 配信の設定

設定済みの内容。作り直すときはこの順に行う。

1. GitHub secrets に CLOUDFLARE_API_TOKEN（対象アカウントの Workers と D1 の編集権限）、CLOUDFLARE_ACCOUNT_ID を登録する。
2. variables に PUBLIC_ORIGIN（https://manhole-techo.com）、必要に応じ VITE_MAP_STYLE_URL・VITE_ACCOUNTS_ENABLED を登録する。VITE_ 値は公開されるため秘密を入れない。値を変えたら main の Deploy を手動で実行する。
3. Cloudflare ダッシュボードで Worker に Custom Domain を接続する。workers.dev は `web/wrangler.jsonc` で無効にしている。zone の Speed → Early Hints はオフにする。応答に `preload`・`preconnect` の `Link` ヘッダーがないので新しいヒントは作られず、Early Hints の内部キャッシュの MISS が 504 として分析に数えられるだけになる（利用者への 504 ではない）。
4. 一般公開するなら PUBLIC_RELEASE を true にする。公開しないなら、Worker の Access を有効にして未認証のアクセスが遮断されることを確認する（[公開状態](#公開状態)）。
5. CLOUDFLARE_DEPLOY_ENABLED を true にする。main の手動 Deploy、または main の CI 成功後に配信する。通常は push が CI を起動し、Dependabot の自動マージ時はマージしたワークフローが CI を起動する。

CI の成功から始まる自動配信は、最初のジョブ（`guard`）で CI の対象コミットを今の main の先頭と比べ、違えば何もしない。古いコミットの CI を再実行しても、本番はそのコミットへ戻らない。新しい main はその CI の成功で配信される。この比較は対象コミットを取り出す前に Deploy ワークフロー自身が行うので、比較を持たない古いコミットでも効く。配信ジョブだけを再実行すると前の判定が使い回されるため、配信ジョブも取り出す前に同じ比較をして、違えば失敗する。手動の Deploy は起動した時点の main を配信し、この比較をしない。

PUBLIC_RELEASE が true でない間、Deploy は配信の前に node scripts/deploy/smoke-deploy.mjs --access-only を実行する。未認証のアクセスが Access のログインへの転送か 401/403 で遮断されなければ、配信せず失敗する。空の Worker が 404 を返す状態も未保護として扱う。

Access 自体はコードで作らない。noindex はアクセス制御の代用にならない。

## ビルドと確認

台帳と根拠を更新し、基準日を確認して python3 -B tools/build-real-data.py を実行する。web/ で bun install --frozen-lockfile、bun run build、node scripts/deploy/check-deploy.mjs の順に検査する。fixture は配信できない。

配信処理は [.github/workflows/deploy.yml](../.github/workflows/deploy.yml) を参照。配信後は PUBLIC_ORIGIN に対し node scripts/deploy/smoke-deploy.mjs で検査する。Access使用中にサービストークンがなければ、未認証のアクセスが遮断されることだけを確認し、画面と配信内容は人が確認する。secrets の CF_ACCESS_CLIENT_ID と CF_ACCESS_CLIENT_SECRET を登録すると、Access の内側の配信内容も自動で確認する。トークンを通すには Action が Service Auth のポリシーが必要。

_headers と .assetsignore は実データdistだけに配置する。[公式の除外書式](https://developers.cloudflare.com/workers/static-assets/binding/) はgitignore形式。圧縮済み副本とdata/quality.jsonは配信しない。ハッシュ付きassetsと `/data-v/*` を長期キャッシュし、他は既定の再検証を維持する。`cmd/builddata` が書く公開データは `full.json` だけで、ページが取得するファイルは Web のビルドがそこから切り出す（`web/scripts/build/served-data.ts`、切り出し方は `web/src/domain/public-views.ts`）。一覧は `full.json` を取得する。地図の最初の画面はファイルを取得しない（全国・地方の件数と詳細ファイルの一覧はHTMLに埋める）。県を選ぶとその県の施設所在地のファイル `places-NN.json`（施設の id・扱うカード・座標・状態・名前と隣県との境界線。地方を選んだ時点でその地方の県の分を低い優先度で先に取り、選んだ県の分がまだ届いていなければ低い要求をやめて高い優先度で取り直す）を、地図エンジンを初期化するとき（コードの取得ではなく、地図を作り始めるとき）に全国の `pins.json`（ピン、旧番号の対応表、基準日、詳細ファイルの一覧）を、検索を開いたときに全国の検索索引 `search.json` を、カードやピンを選んだときにそのカード番号の都道府県コードの詳細 `detail-NN.json`（県の登録がない発行元は `detail-00.json`）を取得する。地図を見るだけでは全国の詳細を取得しない。地図が都道府県へ移動したときは、その県の詳細を先に取得する。実データのビルドは配信する全データのハッシュを `manifest.json` に書き、そのハッシュから世代名を決め（`web/scripts/build/data-version.ts`）、`data/` のデータを `data-v/<世代名>/` にも置く。切り出し方だけを変えても世代名は変わる。地図と一覧はこの写しを取得する（`VITE_DATA_VERSION`）ので、再訪時にデータの再検証で往復しない。一覧のHTMLは最初に取得する `full.json` を `<link rel="preload" as="fetch" crossorigin>` で先に要求する。地図のHTMLはデータを先読みしない。一覧は全国表示の集計を、地図は全国・地方の件数と詳細ファイルの一覧を、同じデータからHTMLへ埋め込む。地図の件数と一覧は、同じ文書の中で地図へ切り替えられる画面（一覧・about・アカウント・フレンド）のHTMLにも埋める。地図のHTMLは検索バーと全国図（海岸線・地方の件数・出典）を最初から持ち（`web/src/pages/map/map-shell.tsx`）、HTMLの中の同期スクリプト（`web/src/map-stage-main.ts`）が最初の描画の前に全国図を画面に合わせて置く。その描画に使うCSSの規則だけをHTMLの `<style>` に入れ、画面のスタイルシートは全国図とそのスクリプトの後（`body` の末尾）でリンクするので、最初の描画はファイルを待たない。いずれもビルド後に `web/scripts/build/first-paint.mjs` が作る（`generate-static-pages.mjs` から呼ぶ。スクリプトは本番と同じ環境変数で別にビルドする）。地図のHTMLの中のスクリプトとスタイルは、実データのビルドが `dist/_headers` の全ページ共通（`/*`）のCSP（`script-src`・`style-src`）にそのハッシュを足して許す（`scripts/build/first-paint.mjs`。`deploy/_headers` は `'self'` のまま）。ハッシュが許すのはビルドが書いたその1つのスクリプトとスタイルだけなので、ほかのページの応答にも同じ許可が載る。地図のパスの規則で全体のCSPを外して（`! Content-Security-Policy`）付け直す形にはしない：Cloudflare の配信では外れず、CSPが2つ付いて厳しい方がスクリプトを止める（`wrangler dev` では1つになるので、手元では見つからない）。`check-deploy.mjs` は外す書き方を拒み、配信後は `smoke-deploy.mjs` が `/` の応答のCSPが1つで、ビルドが書いた `_headers` のポリシーと一致することを確かめる。地図の画面のコードは `modulepreload` で先に要求するが、地図エンジン（`card-map` と MapLibre 本体）は HTML では先読みせず、最初の画面が使えるようになってからの import に任せる（HTML で名指すと、最初の画面に要るファイルと回線を取り合う）。ビルドは、HTML の中のスクリプトだけで（ほかのファイルを読まずに）スマホの画面に全国図と件数が置かれることを確かめる（`checkFirstPaint`）。`check-deploy.mjs` は同じ検査に加えて、`/` のCSPがそのスクリプトとスタイルを許すこと、枠の中に検索バーがあること、地図エンジンを先読みしていないことも確かめる。`check-deploy.mjs` はpreloadの指す世代と集計の一致、地図の件数が地図へ切り替えられる画面のHTMLすべてにあって一致すること、`pins.json` が挙げる詳細ファイルと47都道府県の `places-NN.json` がそろっていることを確かめる。データを作り直すと世代名と入口JSのハッシュが変わり、再検証する HTML から新しいデータへ切り替わる。別の世代の内容が同じURLで返ることはない。配信の切り替えをまたいだページは、まだ取得していない前の世代のファイル（選んでいない県の詳細、開いていない検索索引、一覧の `full.json`）で404や410を受け取る。その応答もブラウザーに残るため、ページは失敗した取得をキャッシュを使わずに一度やり直す。それでも404・410なら、同じURLを取り直しても直らないので、詳細・検索・県図（`places-NN.json`）・一覧（`full.json`）は「再読み込み」を出す。再読み込みは現在のURL（地図で選択中のカードなら `/?card=…`）を保ったまま文書を開き直し、HTML の再検証で今の世代へ切り替わる（複数カードのピンの一覧はURLに載らないので、選び直しになる）。404・410以外の失敗（通信の失敗、5xxなど）では地図や一覧の目次を残し、詳細・検索・県図・一覧の「再試行」で同じファイルを取り直す。`pins.json` を取得できなかったときは動かせる地図を作らないが、県図（HTMLに埋めた詳細ファイルの一覧と、その県の `places-NN.json` から描く）、検索と、検索から開く詳細は動く（検索から開いた詳細はピンなしで表示する）。`/data/*.json` は従来どおり再検証され、カードページの生成、配信後の確認、検査スクリプトが使う。fixture と dev は `/data/` を読む（dev サーバーは `public/data/full.json` から同じ切り出しをその場で返す）。

## 公開入力が変わらない場合

Deploy の先行ジョブは、本番で配信中の Worker バージョンのメッセージ `sha=<40桁>;cfg=<16桁>` と比較する。公開時に `wrangler deploy --message` でこの印を残す。cfg は `tools/ci/publish_inputs.py` の `CONFIG_KEYS`（VITE_ACCOUNTS_ENABLED・VITE_MAP_STYLE_URL・PUBLIC_RELEASE・PUBLIC_ORIGIN）の値から計算した SHA-256 の先頭16桁で、値そのものは記録しない。

`wrangler deployments status --json` で100%配信中の版を特定し、`wrangler versions view <version-id> --json` の `annotations["workers/message"]` を読む。最新のアップロード版や前回のActions成功ではなく、ロールバック先も含む実際の本番の版を基準にする。JSON読み取りの前提は `tools/ci/publish_inputs.py` の1関数に集約する。

cfg が一致し、差分が公開に関わらないパスだけなら、生成・ビルド・公開を省略する。Preview も `tools/ci/publish_inputs.py` の同じパス判定を使う。省略対象はルート直下の Markdown、文書・開発ハーネス・lint・テスト専用のディレクトリや設定ファイル（`PRIVATE_DIRS`・`PRIVATE_FILES`）、次の配置・命名に当てはまるテスト（`PRIVATE_TEST_PATH`）。

- `cmd/`・`internal/` 配下の `*_test.go`
- `tools/db/`・`tools/map/`・`tools/research/` 直下の `test_*.py`
- `web/src/`・`web/worker/`・`web/scripts/` 配下の `*.test.ts`、`web/src/` 配下の `*.dom.test.tsx`。地図の CSS 生成時に Tailwind が読み取る `web/src/components/ui/` 配下は配信する。

未知のパスを含め、それ以外は公開入力として扱う。`web/package.json`、lockfile、依存パッチ、ビルド・配信スクリプト、台帳・生成入力、Preview / Deploy ワークフローも公開入力に含む。公開入力が1件でも変われば配信する。ファイルの移動では移動元と移動先をそれぞれ判定する。

本番の印の読み取り・形式・履歴・差分が不明、複数版への分割配信、cfg の変更は公開する。PUBLIC_RELEASE が true でなければ、省略時も軽量ジョブで従来の `--access-only` 検査を行う。

Secretsや設定の変更後などに強制的に再公開するには、main の Deploy を `workflow_dispatch` で手動実行する。手動実行は差分判定を省略するが、公開前後の検査は維持する。

## ロールバック

自動配信を止めるには CLOUDFLARE_DEPLOY_ENABLED を削除する。権限を持つ運用者が web/ で bun run wrangler rollback を実行し、配信確認を行う。Worker を戻しても D1 は戻らない。過去版へ戻るためmanifestはその版の生成物と比較する。次のCDは本番で配信中の版のSHAと比較するため、戻した版と公開入力が異なれば現在のmainを再配信する。

## PRプレビュー

PRを作成・更新すると Preview ワークフローが起動し、PRのbase SHAとの差分を先行ジョブで判定する。公開入力が変われば `wrangler versions upload --preview-alias pr-<番号>` で、本番を変えずに実データのビルドを配信して、URLをPRへコメントする。公開入力に変更がなければビルド・配信・URLコメントを省略する。data/ の下は Markdown も公開入力として扱う。

プレビューの版は `node scripts/deploy/wrangler-config.mjs preview wrangler.preview.json` が `wrangler.jsonc` から D1 の binding と `env` を除いて作った設定で上げる。版はその版の設定の binding を使うので、PR のコードが本番の D1 に触れない。生成した設定を Wrangler と同じ方法で読み直し、D1 が残っていれば失敗する。配信後の確認では `/api/health` が 404 であることを求める。カード画像の KV は公開する画像だけを持つので、プレビューにも残す。

プレビューは認証なしで開けるが `noindex` を付ける。CARTOのキーは本番のホストだけを許可するので、プレビューの背景地図はキーなしの既定URLを使う。誰にも見せたくない場合は、Worker の Access で Previews only を有効にする。ただし配信確認が未認証で失敗するので、サービストークンを secrets に登録して Preview ワークフローへ渡す変更も必要になる。

## カード画像

自治体が許諾したカード画像は Workers KV の namespace `manhole-card-map-card-images`（binding `CARD_IMAGES`）に置く。R2 はこのアカウントで有効にしていない。Worker（`web/worker/card-images.ts`）は `/card-images/<カード番号>-<16桁の16進>.webp` だけを KV から返し、`Content-Type: image/webp`、`Cache-Control: public, max-age=31536000, immutable`、`Cross-Origin-Resource-Policy: same-origin` を付ける。形の違うキー・KV にないキーは 404。Cache API に載せて KV の読み取りを減らす（workers.dev のプレビューでは Cache API が効かず、毎回 KV を読む）。`env.dev` には binding がないので、ローカルでは 404 になる。画像の追加は [取得・候補・レビューの手順](data-maintenance.md#カード画像の追加)。KV への書き込みは手元の `wrangler` で行い、Deploy は書き込まない。

## 公開状態

variable PUBLIC_RELEASE が true の間は一般公開で、Deploy は Access の検査を省略して配信内容を確認する。true でない間は未認証のアクセスが遮断されていなければ配信しない。

GKP一覧原本、配布情報、位置情報の利用条件は、権利者から指摘があった場合に見直す。GitHub のリポジトリも公開しており、利用条件の写し（`data/terms/`）、利用者の回答（`data/user-answers/`）も誰でも取得できる。調査で取得した原本（`data/evidence/`）は Git の履歴からも消した（Issue #238）。これも同じく、指摘があれば非公開化や削除で対応する。連絡先は manhole.techo@gmail.com。quality.json は内部出力のみとし公開しない。

## 非公開へ戻す

権利者などの指摘ですぐ公開を止める手順。

1. Workers & Pages → manhole-card-map → Access で、すべての Traffic を対象に Access を有効化する。急ぐ場合は Domains で Custom Domain を外してもよい。Custom Domain だけを外す場合は、Domains で Preview の Worker URL も無効にする。プレビューにも同じデータが載っている。
2. シークレットウィンドウと curl で https://manhole-techo.com/ が遮断されることを確認する。
3. variable PUBLIC_RELEASE を削除する。以後の Deploy は Access の遮断を確認してから配信する。
4. 内容の修正・削除は台帳と生成処理を直して再生成する。生成JSONを手で修正しない。解決後に Access を外し、PUBLIC_RELEASE を true に戻す。

## 存在しないURL

`web/wrangler.jsonc` の `assets.not_found_handling` は `404-page`。存在しないURLにはルートの `404.html` をHTTP 404で返す。`run_worker_first` に一致しない `/api`（末尾のスラッシュなし）も同じ404ページになる。`run_worker_first` を外すと、存在しないURLが 404 ページでなく Worker に渡る（`web/worker/worker.test.ts` で検査）。HTMLの正規化は既定の `auto-trailing-slash` を維持し、`/cards.html` → `/cards`、`/about.html` → `/about` の307を変えない。サイト内リンクは転送を挟まない拡張子なしURLを使う。SPAへのフォールバックは使わない。

404ページと一覧・about の転送は、配信前を `web/scripts/deploy/check-deploy.mjs`、配信後を `web/scripts/deploy/smoke-deploy.mjs` が確かめる。

## API と D1

`web/wrangler.jsonc` の `vars` に許可するオリジン（`ALLOWED_ORIGIN`）と RP ID（`RP_ID`）の本番値を置き、配信時に固定する。Host から組み立てない。ローカル用の値と D1 は `env.dev` に置き、配信しない。

- 状態を変える要求は、Origin が `ALLOWED_ORIGIN` と完全に一致し、本文が `application/json` のときだけ受け付ける。CORS は許可しない。
- `/api/*` の応答にはエラーも含めて `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: same-origin` を付ける。
- Workers Logs の自動の呼び出しログ（`invocation_logs`）は完全な URL を残すので無効にした。Worker が `/api/*` の1要求につき1行、ルートの雛形・状態コード・所要時間・エラーの種類・内部ユーザー ID・固定のイベント名だけを出す。ただし Workers Logs はこの行にも要求の URL とパス（`$workers.event.request`）を自動で付けるので、`redact_query_string` でクエリーだけを落とす。パスに入るカード ID と相手のユーザー ID は残る。
- Deploy の配信後の確認は `/api/health` を取得する。トップレベルに `DB` の binding がない間は 404、あれば 200 を求める。どちらでも上の3つのヘッダーを確かめる。
- 緊急停止は web/ で `bun run wrangler secret put API_DISABLED`（値は何でもよい）。`/api/*` が 503 を返し、地図とページは影響を受けない。secret は配信で上書きされない。再開は `bun run wrangler secret delete API_DISABLED`。
- Access を全トラフィックへ有効にすると `/api/*` も遮断される見込み。Custom Domain への効き方は確かめていない。

### D1 を作るとき

1. web/ で `bun run wrangler d1 create manhole-card-map --location=apac` と `bun run wrangler d1 create manhole-card-map-tombstones --location=apac` を実行する。
2. `web/wrangler.jsonc` のトップレベルに `d1_databases` を足す。`DB` は `migrations_dir: "migrations"`、`TOMBSTONES` は `migrations_dir: "migrations-tombstones"` で、`database_id` は手順1の出力の値にする。`env.dev` は変えない。
3. GitHub secret の CLOUDFLARE_API_TOKEN に D1 の編集権限を足す。
4. web/ で `bun run wrangler secret put CHALLENGE_SECRET` を実行し、32文字以上の乱数（例 `openssl rand -base64 48` の出力）を入れる。WebAuthn の challenge の署名に使う。ないと認証の API は503を返す。
5. main にマージすると、Deploy は Worker の配信より前に binding ごとに `wrangler d1 migrations apply <binding> --remote` を実行し（binding の一覧を読めなければ配信せず失敗する）、配信後に `/api/health` の 200 を求める。プレビューは binding を除くので 404 のまま。
6. マイグレーションは追加だけを原則にする。古い Worker が新しいスキーマで動く変更に限る。
7. 本番の `/api/health` が 200 になったら、GitHub variable `VITE_ACCOUNTS_ENABLED` を `true` にして、main の Deploy を手動で実行する。ここで初めて、ログイン・記録・フレンドの画面が本番に出る。変数を消して再配信すると、画面は元に戻る（データは消えない）。

### D1 を復元するとき

Time Travel の復元は DB 全体を戻すので、取り消した削除が戻らないよう tombstones を再適用する（[アカウント設計](account-design.md) の PR-6、OP-1）。

1. web/ で `bun run wrangler secret put API_DISABLED` を実行し、API を止める。
2. web/ で `node scripts/deploy/reconcile-tombstones.mjs --remote` を実行する。削除・解除・ブロックの途中で失敗して `pending` のままの記録を、本番の DB の applied_changes（操作が適用された印）と照合して片づける。実行先は最初の行に出る。先に `--dry-run` を付けると、何も変えずに件数だけを見られる。終了コードが0で、出力の `unknown` が0であることを確かめる。照合は復元の前に行う。復元すると、操作が適用されたかを確かめる印がなくなるため。
3. 今のブックマークを控えてから、Time Travel で復元する。
4. `state = 'done'` の tombstones を再適用し、全セッション・招待・回復コードを失効させる。この手順はまだスクリプトにしていない。
5. 確かめてから `bun run wrangler secret delete API_DISABLED` で API を再開する。

## 検索エンジンへの登録

本番は索引を許可し、プレビューだけ `noindex` にする。サイトマップは `https://manhole-techo.com/sitemap.xml`、robots.txt に `Sitemap:` 行を置く。Cloudflare の管理 robots.txt（content signals）は使っておらず、配信する `robots.txt` がそのまま返る。

Google Search Console への登録は利用者のアカウントで行う。

1. Search Console で「ドメイン」プロパティに `manhole-techo.com` を追加し、表示された TXT レコードを Cloudflare の DNS（manhole-techo.com のゾーン）に追加して確認する。
2. 「サイトマップ」に `sitemap.xml` を送信する。
3. 「URL検査」で `/`・`/cards`・県の一覧1件（例 `/pref/tokyo/`）・カードページ1件の公開URLをテストし、インデックス登録をリクエストする。
4. 数日後に「ページ」レポートで未登録の理由（重複、クロール済み未登録など）を確認する。順位と表示回数は「検索パフォーマンス」で検索語ごとに確認する。

Bing Webmaster Tools は Search Console からサイトを取り込める。一般公開中（PUBLIC_RELEASE=true）の Deploy は配信確認の後に `web/scripts/deploy/indexnow.mjs` でサイトマップのURLを IndexNow（Bing など）へ送る。鍵は公開前提の値で `/<鍵>.txt` に置く。送信の失敗は配信を失敗にしない。Google は IndexNow を使わないので Search Console で送る。
