# 台帳データベースの設計

配布施設の台帳を SQLite の表で持つ。正本は2つで、スキーマ `tools/db/schema.sql` と、表ごとの行ファイル `data/db/<表>.jsonl` である。SQLite ファイルはこの2つから作る生成物で、Git に入れない。

`tools/build-real-data.py` は表から書き出した台帳を `cmd/builddata` に渡し、公開データを作る。配布施設の根拠原本は読まない。一覧の保存 HTML と照合済みの入力は読む。表の検査は `tools/db/test_ledgerdb.py` にあり、CI の backend ジョブが `go test ./...` から呼ぶ。

行ファイルは Git にあり、変更はすべて PR の差分で見える。位置の判断の履歴を守る検査は、表の中ではなくこの差分に対して行う（[差分の検査](#差分の検査)）。

行の `source_ref`・根拠の文には、今はないファイル（`data/national`・`data/evidence` の下）のパスがある。判断した当時の記録として残している。`data/evidence` は Git の履歴からも消してあり（Issue #238）、読めない。原本が要るときは出典 URL から取り直す。原本の置き場と、Git に残すものは [データ保守](data-maintenance.md#原本の置き場) にある。

## Python と SQLite

Pythonは `mise.toml` では固定せず、CIの通常ジョブはランナーのPythonを使う。対話SQLにはPython 3.12以降の `python3 -m sqlite3` または `sqlite3` コマンドを使う。STRICTテーブルに対応するSQLite 3.37以降とJSON関数が必要。実環境は `python3 -c "import sqlite3; print(sqlite3.sqlite_version)"` で確認する。

## 台帳と公開生成の検査境界

`schema.sql`・`ledgerdb.py` は行ファイルとSQLiteの整合性を検査する。`cmd/builddata/ledger.go` は `-places` から受け取るJSONを公開データへ適用する入口を検査する。Goへ渡す入力はSQLite接続ではないため、台帳の検査済みと仮定して検査を省かない。共通化のための別言語の呼び出しは導入しない。

規則を変更するときは、次の両側と `tools/db/test_ledgerdb.py`・`cmd/builddata/ledger_test.go` の関連テストを確認する。

| 規則 | 台帳側 | Go側 |
| --- | --- | --- |
| 同じカード・施設の期間の重なり（NULL端は開放） | `CROSS_ROW_CHECKS` | `effectiveRelation` |
| 開始が終了以前 | `relation` CHECK | `relationStatus` |
| 配布状態の値 | `relation.status` CHECK | `validStatus` |
| 根拠URLのhttp/https・ホスト・利用者名禁止 | `evidence` CHECKと`load` | `validateEvidence` |
| 確認主体ai/human・該当箇所・確認方法 | `evidence` CHECK | `validateEvidence` |
| 原本sha256の64桁小文字16進 | `evidence` CHECK | `snapshotDigest` |
| 一覧指紋の64桁16進 | `relation.source_hash` CHECK（小文字のみ） | `applyPlaceLedger`（大文字も受理） |
| 緯度経度の範囲 | `location_decision` CHECK | `validGeographicCoordinate` |
| 位置レビューの状態・理由・座標・日付 | `location_decision` CHECKと`export_ledger` | `validateLocationReview` |
| 施設ID・旧IDの重複 | `facility`・`facility_legacy_id`主キー | `applyPlaceLedger` |

両側の表現は同一ではない。台帳は位置判断の履歴を持ち、export時に現在の判断をconfirmed/withdrawnへ変換する。根拠の確認時刻もexport時に日付へ切り詰める。Goはその変換後の形を検査する。履歴と公開用の現在値の責務を保ち、規則変更時に境界をまたぐ入力と変換を確かめる。

## カード属性と台帳の責務

カード属性は現時点で全面的に台帳へ移さない。一覧の保存 HTML、`data/overrides/cards.json`、照合済み JSON（`data/work/` の `ocr.json`・`municheck.json`・`geocoded-c.json`・`addresses-sources.json`）は Git 追跡済みの生成入力である。表へ複製するだけでは正確性は上がらず、二重管理になる。

- カード属性の訂正は `data/overrides/cards.json`、一覧更新の差分確認は `cmd/listdiff` が担う。公開済み番号・別名・除外は `data/card-ids.json` と台帳のカード番号の表、画像の許諾・配信情報は `data/card-images.json` が担う。
- 採用した施設位置とカード・施設の配布関係は、引き続き台帳で管理する。生成時は一覧からの抽出に台帳の関係・状態を反映する。`place:` は台帳の施設へ未統合の抽出 ID であり、位置未確定を意味しない。
- カード訂正や蓋位置の判断履歴、または安定 ID による参照に具体的な必要が生じたら、必要な属性だけの台帳化を再検討する。

## 道具

| ファイル | 役割 |
| --- | --- |
| `tools/db/schema.sql` | 表の定義。外部キー・NOT NULL・CHECK・UNIQUE で不変条件を表す。すべて STRICT 表 |
| `tools/db/ledgerdb.py build` | 行ファイルを検査して SQLite ファイルを作る。既定の出力先は `data/work/ledger.sqlite3`。`--check` を付けるとメモリ上で検査だけする |
| `tools/db/ledgerdb.py dump` | SQLite ファイルを検査し直してから、行ファイルを正規形で書く |
| `tools/db/ledgerdb.py export-ledger` | PlaceLedger schema 1 の JSON を書く。`--db` を省くと行ファイルからメモリ上で組み立てる。`tools/build-real-data.py` はこの出力を使う |
| `tools/db/ledgerdb.py summary --as-of 日付` | 表だけを入力に件数と再確認の一覧を JSON で書く（[表の件数](#表の件数)） |
| `tools/db/ledgerdb.py import-card-ids` | `data/card-ids.json` の内容で `card`・`card_alias`・`card_excluded` を置き換え、検査してから行ファイルを書く |
| `tools/ci/ledger_history.py` | 基準のコミットと比べて、位置の判断の書き換えと、判断を足さない名称・住所の変更を止める（[差分の検査](#差分の検査)） |

SQLite を直接開くときは、接続ごとに `PRAGMA foreign_keys = ON` を実行する。SQLite は既定で外部キーを検査しない。

## 表

### card、card_alias、card_excluded

`data/card-ids.json` と同じ内容を持つ。

- `card.id` は公開したことのあるカード番号。番号は消さずに残す。
- `card_alias` は旧番号 `old_id` から現番号 `target_id` への対応。どちらも `card` に存在すること、自分自身を指さないことを要求する。
- `card_excluded` は除外した番号と、空でない理由。

別名の連鎖と、別名かつ除外の重複は、組み立てのときに検査する。別名の先が今のカードにあるかどうかは、生成したカードと突き合わせる `cmd/builddata` が検査する。

### evidence

出典の記録。施設・配布関係・位置の判断が `evidence_id` で参照する。

| 列 | 意味 |
| --- | --- |
| `id` | 重複しない ID。`evidence:` で始める（[根拠を足す](#根拠を足す)） |
| `source_url` | 出典 URL。http か https |
| `snapshot_sha256` | 原本の sha256。どの行でも必須 |
| `source_locator` | 原本の中の該当箇所 |
| `checked_at` | 確認日か、時差付きの時刻。新しい行では、原本を取得して内容を確かめた時刻を時差付きで入れる（[根拠を足す](#根拠を足す)） |
| `actor_type` | 確認した主体。`ai` か `human` |
| `verification_method` | 確認の方法 |

- 内容が同じ根拠は1行にまとめる。`id` を除く6列の組に UNIQUE をかける。
- 誤記は行を直接直してよい。取り直して内容が変わった原本は、新しい行として足す。
- 原本は Git にもその履歴にも置かない。原本が要るときは `source_url` から取り直し、`snapshot_sha256` と照合する。

### facility、facility_legacy_id

- `facility` は施設の ID・名称・住所・電話番号と、施設の同定に使った根拠 `identity_evidence_id`。電話番号がない施設は空文字にする。
- 同定の根拠は位置の根拠で置き換えない。位置の根拠は `location_decision` に置く。
- 根拠の URL にはホスト名が要り、利用者名を含めない。この検査は組み立てで行う。
- `facility_legacy_id` は元の抽出 ID。`legacy_id` は全施設を通じて一意にする。

### relation

カードと施設の配布関係。

- `id` は関係そのものの、重複しない ID で、カードや施設を直しても変えない。新しく足す行は任意の文字列にしてよい。
- `card_id` は `card`、`facility_id` は `facility` への外部キー。
- `valid_from`・`valid_to` は適用期間。開始は終了以前とする。同じカードと施設でも、期間が重ならなければ別の行として持てる（[期間の違う配布関係](#期間の違う配布関係)）。NULL の端は開いているとみなすので、期間を持たない行は同じカードと施設のほかの行とかならず重なる。重なりは組み立てで検査する。
- `status` は `active`・`upcoming`・`suspended`・`ended`・`unknown` のいずれか。
- `condition` が NULL なら、一覧から抽出した条件をそのまま使う。空文字なら、条件なしで上書きする。`cmd/builddata` はこの2つを区別する。確認期限切れや原典指紋の不一致で再確認待ちになる関係は、condition の上書きも applies の付与も行わず、抽出値を保持する。
- `applies` は窓口を使う日の条件を表す nullable な JSON TEXT。NULL は未整備で、公開時はキーを省略する。SQL はオブジェクトと kind を検査し、export-ledger は relation の `id` も内部JSONへ渡す。builddata は relation のID・カードID・施設IDが分かる段階でデコードし、これらをエラーに含めて kind ごとのキー、曜日、月日、深さ32未満、同カードの別窓口への参照と期間の被覆を検査する。`requireMultipleApplies` は現在 false。true にした場合は、生成後の公開の関係から数えた複数窓口について、台帳行のない関係と、全期間行のうち applies が NULL の行を別のエラーで拒否する。台帳の `closedDayOf.placeId` は `facility_id` で、公開時も同じ ID を使う。型の意味は [配布条件](distribution-design.md#窓口を使う日の条件) を参照する。
- `hours` は配布時間の文の並び。`maintenance_notes` は保守の注記の並びで、NULL ならキーを出さない。
- `review_until` は原典を見直す期限。
- `change_*` の4列は公式に記載された別窓口を足したときの記録（台帳の `change`）。4列はそろって値を持つか、そろって NULL にする。`change_previous_place_ids` は元の抽出 ID の並びで、施設の表にない ID も含むため外部キーにしない。
- `source_hash` は原典の配布案内の指紋。`evidence_id` は関係の根拠。

### extracted_relation_exclusion

一覧から抽出された関係を、根拠付きで公開対象から除く表。カード番号 `card_id` と元の抽出施設ID `extracted_place_id` の組を主キーにする。同じ組が複数回抽出される場合は全行を除く。

- `kind` は `heading`（建物見出し）、`time`（時刻）、`duplicate`（重複）、`old-counter`（旧窓口）、`placeholder`（仮の行）。
- `reason` に除外理由、`evidence_id` に照合した原本の根拠を記録する。
- `old-counter` は同じカードの置き換え先 `replacement_relation_id` を必須とする。他の種別も参照先を指定した場合は同じカードに限る。旧窓口・重複の置き換え先が `ended` の場合は拒否する。生成時には基準日時点で適用期間が終了した置き換え先も拒否し、開始前の `upcoming` は許す。
- 書き出した台帳の `exclusions` を Go が検証する。対象が抽出されなくなった場合、採用済み関係との衝突、重複指定、除外後にカードの配布場所が0件になる場合は生成を止める。
- 施設の位置が不明なだけでは除外しない。実在の保留窓口は検索・詳細に残す。

除外を足すときは、対象の原本と台帳の置き換え先を読み、根拠を `evidence` に足してから行を追加する。`build --check` と実データ生成を通し、前後の関係をカード番号・施設名・種別・根拠付きで PR に列挙する。`quality.json` の `excludedRelations` は種別ごとの除外した抽出行数（主キー数ではない）。原本変更で対象IDが消えたら、自動で除外を引き継がず再確認する。

### location_decision

施設位置の判断を追記していく履歴。主キーは施設と連番 `seq` で、`seq` が最大の行が今の状態を表す。行は足すだけで、変えも消しもしない（[差分の検査](#差分の検査)）。

| 列 | 意味 |
| --- | --- |
| `action` | `adopt`（採用）、`reaffirm`（再確認）、`correct`（訂正）、`withdraw`（撤回）。`adopt` は `seq = 1` だけに置ける |
| `lat`・`lng` | その判断の後の位置。撤回では NULL、それ以外では必須 |
| `scope` | 採用した点の種類（建物代表点、施設代表点、入口、利用者指定）。分かっているときだけ |
| `evidence_id` | 位置の根拠 |
| `provenance` | 根拠の行に収まらない位置の由来（JSON オブジェクト。[下を参照](#provenance)） |
| `reviewed_at` | 判断の日付 |
| `reason` | 判断の理由。採用の後の判断では必須。採用の行では、持つ行と持たない行がある |
| `source_version` | 位置の元資料の版 |

`reason` と `reviewed_at` はそろって値を持つか、そろって NULL にする。組み立てでは次も検査する。

- 連番に抜けがない。
- 判断の日付はその根拠の確認日（時刻付きなら日付の部分）より前にしない。
- 採用の後の判断の日付は直前の判断の日付より前にしない。直前の判断が日付を持たなければ、その根拠の確認日と比べる。
- 再確認は位置を変えない。訂正は位置を変える。

台帳への書き出しは次のとおり。

- 施設の `evidence` は今の判断の根拠にする。判断がない施設では同定の根拠にする。確認日は日付だけを出す。
- `coordinate` は今の判断の位置にする。
- 今の判断が `reason` を持つ施設には `locationReview` を出す。`status` は撤回なら `withdrawn`、それ以外は `confirmed`。ほかに `reason`・`reviewedAt`・`sourceVersion` を出す。公開データに出るのは `status` と `reason` だけである。

#### provenance

位置の由来のうち、根拠の行に収まらないもの。出典ごとに形が違うので、JSON オブジェクトのまま持つ。使っている項目は次のとおり。新しい行も、当てはまる項目はこの名前で書く。

| 項目 | 内容 |
| --- | --- |
| `datasetEvidence` | 公開データセットの提供者・名称・基準年月・座標系（`originalCRS`）・軸の順（`originalAxisOrder`）・加工方法（`processing`）・ライセンス・出典の表示、カタログと規約の根拠 |
| `identityReview` | データセットの施設と配布窓口の照合、移転の有無、点の精度の限界 |
| `supportingEvidence` | 位置を取り出すのに使った補助の資料（公式地図のリンク先、地図の実装など）の URL・sha256・取得時刻・役割 |
| `positionValidation`・`usageTerms`・`coordinateSource` | 利用者が指定した点の、位置の検証・利用条件・座標の出どころ |
| `independentReview` | 別の担当による独立した判読。判定・候補点・採用点との距離・根拠（文字列だけの行もある） |
| `adjudication` | 調査候補と独立候補が食い違ったときに、どちらをどう採ったか |
| `researchComparison` | 最初の調査の結論・座標と、照合し直して決めた結論 |
| `uncertainty` | 採用した点に残る不確かさ（窓口の位置を測っていない、など） |

### 差分の検査

`tools/ci/ledger_history.py` は、基準のコミットと比べて次の2つを止める。

- 基準にある `location_decision` の行を変える・消す変更。比べるのは両方にある列だけなので、列を足す・消す変更は止めない。列の変更は `schema.sql` の差分としてレビューする。
- 施設の `name` か `address` を変えたのに、その施設に判断の行を足さない変更。変更後に位置を持つ施設だけが対象で、足す行は再確認・訂正・撤回のどれでもよい。同じ建物グループの施設が変わったときは、グループの施設のうち位置を持つすべてに判断の行を求める。電話番号の変更は止めない。

基準は次のとおり。

| 動かす場所 | 基準 |
| --- | --- |
| CI の changes ジョブ（`--ci`） | PR では base のコミット、main への push では push 前のコミット。どちらも HEAD との merge-base を使う。手動実行では比べない。基準が得られなければ失敗する |
| pre-commit（`--staged`） | HEAD と比べて、index の行ファイルを検査する |
| 手元（`--base 参照`） | 指定した参照と HEAD の merge-base |

誤記の訂正などで過去の判断の行を直す必要が出たら、その PR でこの検査を一時的に外し、外す理由と直す行をレビューする。

### building_group、building_group_member

同じ建物にある施設の組。

- `building_group` はグループの ID と、同じ建物だと裏付ける根拠 `evidence_id`。
- `building_group_member` は所属する施設。主キーが施設なので、1つの施設は1つのグループにしか入らない。
- グループには施設が2つ以上要る。組み立てで検査する。
- 1つの施設の名称・住所を直すと、グループの施設すべてに判断の行が要る（[差分の検査](#差分の検査)）。

### location_research

位置を持たない施設について、何を調べ、なぜ保留したかの記録。同じ施設を一から調べ直さないために残す。主キーは施設と `source_ref`。

| 列 | 意味 |
| --- | --- |
| `source_ref` | 調べた記録の場所。Issue・PR・ファイルとその中の位置など、施設ごとに一意な文字列 |
| `work_unit` | 調べた作業の名前 |
| `researched_at` | 調べた日付か、時差付きの時刻。分からなければ NULL |
| `status`・`stage` | 作業が付けた状態と段階。作業ごとに値が違い、共通の語彙はない |
| `blockers` | 阻害要因の並び（JSON 配列） |
| `finding` | 調べて分かったこと |
| `stop_condition`・`resume_condition`・`next_action` | 停止条件・再開条件・次の行動 |
| `next_source_urls` | 次に当たる出典の URL の並び（JSON 配列） |
| `next_source` | 次に当たる出典の説明。項目に分けて書くときは、1項目1行で `<項目名>: <文>` とする |

- 文は元の記録から書き換えずに写す。要約・言い換え・推測で補わない。
- AI の調査を人の確認として記録しない。利用者の回答は `user_answer` に、電話・現地の確認はこの表に入れない。
- 位置を採用した施設には行を持たせない。今の判断が採用・再確認・訂正の施設に行があると、組み立ては止まる。位置を採用するときは、同じ変更でその施設の行を消す。撤回した施設には行を持たせてよい。
- 少なくとも1つの列が値を持つ。次の出典だけを記録した行も置ける。

### location_research_attempt

調査記録が試した取得の一覧。同じ取得を繰り返さないために残す。主キーは調査記録（施設と `source_ref`）と、試した順の `position`（0から連番）。

| 列 | 意味 |
| --- | --- |
| `kind` | 取得の種類 |
| `source_url` | 取得した URL。保存済みの資料を読み直したときなどは NULL |
| `http_status` | HTTP の状態コード |
| `result`・`error` | 結果とエラー |
| `attempted_at` | 取得した日付か、時差付きの時刻。開始と終了があれば終了の時刻 |
| `snapshot_sha256` | 取得した内容の sha256 |

- 原本のパスは持たない（[データ保守](data-maintenance.md#原本の置き場)）。
- `source_url`・`result`・`error` のどれか1つは値を持つ。

### location_candidate

位置を持たない施設の、採用しなかった位置の候補。採用の行と混ざらないよう、`location_decision` とは別の表にした。主キーは施設と `source_ref`。

- 緯度経度、`scope`、根拠の出典 URL・該当箇所・確認日は、候補の値をそのまま持つ。
- `review_ref`・`review_status`・`review_reason` は、その候補を読んだレビューの記録の場所・判断・理由。レビューがなければ NULL にする。
- `location_research` と同じく、位置を採用した施設には行を持たせない。位置を採用する変更で、その施設の行を消す。

### location_recheck

位置は採用済みだが、調査が移転や座標の競合を挙げていた施設。案内先が誤っている危険が比較的高いので、再確認の候補として残す。主キーは施設と `source_ref`。

- `kind` は理由の種類、`text` は理由の文。
- 「再確認が済んだ」という状態は持たない。再確認したら `location_decision` に判断の行を足し、この表の行を消す。今の位置を持たない施設には行を持たせない。

### user_answer、user_answer_facility

利用者が答えた内容。人の確認は取り直せないので、位置を採用した後も残す。

| 列 | 意味 |
| --- | --- |
| `source_ref` | 回答の原文の場所（主キー。[利用者の回答を記録する](#利用者の回答を記録する)） |
| `work_unit` | 回答を受けた作業の名前 |
| `actor_type` | 回答者の種別。`human` だけを置ける |
| `answered_at` | 回答を受け取った日付か、時差付きの時刻 |
| `question` | 質問の文。なければ NULL |
| `answer` | 回答の文 |

- `user_answer_facility` は回答が対象とする施設。回答には施設が1つ以上要る。
- 回答の文は元の記録から書き換えずに写す。AI の調査や推論はこの表に入れない。
- 回答の原文と、この表に入らない回答（施設 ID がないもの、利用者が示した座標など）は `data/user-answers/` に残す（[データ保守](data-maintenance.md#原本の置き場)）。

### source_review、source_review_evidence、source_review_target

位置の出典の利用条件の点検。利用条件の写しは `data/terms/` に置く。

- `source_review` は点検の ID、出典の名前・版・加工方法、状態、確認日、確認主体、条件、注記。状態は `unreviewed`・`needs-review`・`conditional`・`usable`・`prohibited` のいずれか。`conditional` と `usable` も記載した用途と加工の条件での点検の結果であり、位置の採用の承認ではない。
- `source_review_evidence` は点検の根拠の URL・該当箇所・確認日。主キーは点検・URL・該当箇所。根拠は1件以上要り、確認日は点検の確認日より後にしない。
- `source_review_target` は点検が読んだ位置の判断。主キーは施設と `seq` で、`location_decision` を指す。1つの判断を2つの点検が読むことはない。後から足した判断は、点検してその `seq` の行を足すまで点検の対象にならない。今の判断を点検が読んだかどうかは、`ledgerdb.py summary` が数える。

### 表で検査しないこと

- 原本の sha256 をファイルと照合すること。原本は採用とレビューの後に持たない。`cmd/builddata` も原本のファイルを開かず、`snapshotSHA256` が64桁の16進小文字であることだけを検査する。
- 判断の理由と根拠の中身、独立レビューが済んだこと。PR の手順で確かめる（[独立レビューと明示採用](data-maintenance.md#独立レビューと明示採用)）。

## JSON の列

JSON の列は8つある。SQLite の中では空白を入れない JSON 文字列として持つ。

- 文字列の並びは6列：`relation.hours`、`relation.maintenance_notes`、`relation.change_previous_place_ids`、`relation.change_raw`、`location_research.blockers`、`location_research.next_source_urls`。どれも順序に意味があり、要素は他の表を参照しない。並びを子の表に分けると、順序の列が増えるだけで検査できることは増えない。スキーマは `json_valid` と配列型を CHECK で検査し、組み立ては要素が文字列であることを検査する。
- オブジェクトは `relation.applies` と `location_decision.provenance`。後者は項目が出典ごとに違い、入れ子の形も行ごとに違う（[provenance](#provenance)）。

applies と provenance 以外の入れ子のオブジェクト（根拠、位置、`change`、`locationReview`、建物グループ）は、すべて列か別の表に分けた。

## 件数の取り方

件数は対象の集合と基準日を添えて、次の2つの出力から取る。台帳の表の件数は `ledgerdb.py summary`、表示や確認状態のように生成して決まる件数は `quality.json` が出す。

### 表の件数

`ledgerdb.py summary --as-of 日付` は、表だけを入力に次の値を JSON で書く。`--db` を省くと行ファイルからメモリ上で組み立てる。定義は `ledgerdb.py` の `SUMMARY_VIEWS`（一時ビュー）と `SUMMARY_QUERIES`（問い合わせ）にあり、`:as_of` が基準日である。

```sh
python3 -B tools/db/ledgerdb.py summary --as-of 2026-11-19
```

| 出力 | 内容 |
| --- | --- |
| `facilities` | 施設の総数と、今の位置の状態別の数。`located` は位置あり、`withdrawn` は撤回、`none` は判断なし |
| `relations` | 配布関係の状態別の数と、`review_until` が基準日より前の関係（見直しが要る） |
| `unlocated` | 位置を持たない施設のうち、調査記録・次の出典・位置の候補・利用者の回答がある数と、調査記録がない施設の一覧 |
| `locationRechecks` | 再確認の候補の施設数と、`kind` 別の数 |
| `sourceReviews` | 点検の状態別の数と、位置を持つ施設を、今の判断を読んだ点検の状態別に数えたもの。読んだ点検がない施設は `none` |

- 基準日を過ぎても配布関係は失効させない。期限を過ぎた行を並べるだけである。
- `review_until` が基準日と同じ日なら、過ぎたとは数えない。
- 表示の有無と、生成された確認状態は数えない（[生成物の件数](#生成物の件数)）。

位置を持たない施設の一覧は、表に問い合わせて出す。`ledgerdb.py build` で作った `data/work/ledger.sqlite3` をPython 3.12以降の `python3 -m sqlite3`（または `sqlite3` コマンド）で開いて実行する。

```sql
SELECT f.id, f.name FROM facility f
WHERE coalesce((SELECT action FROM location_decision WHERE facility_id = f.id ORDER BY seq DESC LIMIT 1),
               'withdraw') = 'withdraw'
ORDER BY f.id;
```

### 生成物の件数

`python3 -B tools/build-real-data.py` は、Git 管理外の `data/work/internal-data/quality.json` に、生成したデータの件数を書く。

| 項目 | 内容 |
| --- | --- |
| `evaluatedAt` | 件数の基準日（`tools/build-real-data.py` の `AS_OF`）。件数を引くときは、この日付を添える |
| `updated` | 一覧の原本を取得した日。基準日ではない |
| `cards` | カードの数。蓋のピンの数ではない |
| `places` | 施設の数。台帳の施設と、一覧から抽出して台帳にない施設（`place:` で始まる ID）の両方を含むので、実在する施設の数とは違う |
| `relations` | 配布関係の行の数。同じカードと施設の組が2行以上になることがある |
| `excludedRelations` | 種別（`heading`・`time`・`duplicate`・`old-counter`・`placeholder`）ごとの除外した抽出行数。除外表の主キー数ではない |
| `coordinates` | 施設の座標の状態別の数。`candidate` は一覧の住所から求めた座標で、確認済みではない |
| `reviews` | 配布関係の確認状態（`verified`・`needs-review`）別の行数。配布の状態（`active` など）とは別に数える |
| `pins` | ピンの種類（`place`・`lid`）別の数 |
| `cardDisplay` | カードと施設の組のうち施設ピンに出る組が、全部（`all`）・一部（`partial`）・なし（`none`）のカードの数。配布関係のないカードは `none` に入る |
| `displayedPlaces` | 施設ピンの数 |
| `locatedVerifiedPairs` | 確認済みで、施設の位置もあるカードと施設の組の、配布の状態別の数 |
| `cardsWithoutPlaces` | 配布関係のないカード |
| `applies` | 生成後の関係行について、未整備（`missing`）、木の内部に text がある関係（`text`）、開館カレンダー未評価（openDays / closedDayOf を含む `calendarUnevaluated`）を、それぞれ `total`・`multiple`・`single` で計数。複数窓口は生成後の公開の関係で同カードの異なる施設 ID が2つ以上。`missingLedgerRow` は、その複数窓口のカードで台帳行がなく applies を付けられない関係数（`total` と `multiple` は同数、`single` は0）。NULL 行も含む `missing` の内数。ノード数ではなく関係数 |
| `sourceHashes` | カードごとの原典の指紋（[配布関係を直す](#配布関係を直す)） |

- `cardDisplay`・`locatedVerifiedPairs` は、同じカードと施設の組を1つと数える。
- `locatedVerifiedPairs` の `active` は受け取れる窓口の数ではない。営業時間・条件・在庫・窓口の実際の位置までは保証しない。

## 行ファイルの正規形

- 1行に1レコードを書く。行の順は主キーの順（SQLite の BINARY 照合）とする。
- キーは表の列の定義順に並べ、値が NULL の列も `null` で書く。
- JSON の列は文字列ではなく、配列やオブジェクトのまま書く。
- `json.dumps(行, ensure_ascii=False)` の出力に改行を足す。区切りは `, ` と `: `。行がない表は空のファイルにする。

`build` は列の順と行の順を問わずに読む。値は列の型どおりに書く。SQLite は STRICT の表でも、真偽値を整数に、数字の文字列や `1.0` を整数に、数値を文字列に、NaN を NULL に変えて受け付けるので、組み立てはこうした値を SQLite に入れる前に拒否する。拒否するのは、文字列の列の文字列以外、整数の列の整数以外（真偽値を含む）、実数の列の有限の数以外、JSON の列の NaN と Infinity、1つの行で繰り返したキーである。

正規形にそろえるのは `dump` である。`test_ledgerdb.py` は、リポジトリの行ファイルが「組み立て → 書き戻し」で1バイトも変わらないことを検査する。

## 行を直す手順

表を直接直し、最後に書き戻しが検査を通って、行ファイルの差分をレビューできる状態にする。直し方は2通りある。

SQL で直して書き戻す。`sqlite3` コマンドがなくても、Python 3.12 以降の標準の `python3 -m sqlite3` で開ける。

```sh
python3 -B tools/db/ledgerdb.py build
python3 -m sqlite3 data/work/ledger.sqlite3
python3 -B tools/db/ledgerdb.py dump
```

- 開いたら、最初に `PRAGMA foreign_keys = ON;` を実行する。`python3 -m sqlite3` は1行に1文を実行し、文ごとに確定する。`.quit` で終える。
- 1文だけなら `python3 -m sqlite3 data/work/ledger.sqlite3 "UPDATE …"` でも実行できる。この形は複数の文を受け付けないので、外部キーの検査は `dump` に任せる。
- `dump` は SQLite ファイルの行を新しい DB に入れ直して、すべての検査をしてから書く。違反があれば、表名と主キーを示して止まる。そのときは行ファイルを書かない。

行ファイルを直す。

```sh
python3 -B tools/db/ledgerdb.py build --check
python3 -B tools/db/ledgerdb.py build
python3 -B tools/db/ledgerdb.py dump
```

- 行ファイルを編集してから `build --check` で検査する。違反は表名と主キーを示して非ゼロで終わる。
- 通ったら `build` と `dump` で正規形にそろえる。

どちらでも、直したら `python3 -B tools/build-real-data.py` で公開データを作り直し、変わった施設と関係を確かめる。コミットすると、pre-commit が [差分の検査](#差分の検査) を行う。

### 根拠を足す

根拠の行を足すときは、`snapshot_sha256` にレビューした原本の sha256、`checked_at` にその原本の取得記録の `fetchedAt` を時差付きのまま入れる。原本を取得して内容を確かめた時刻なので、いつ取得した内容の sha256 かが分かる。`id` は `evidence:` に続けて、ほかの行と重ならない文字列にする。ほかの行と同じ形（24桁の16進数）にするなら、`python3 -c "import secrets; print('evidence:' + secrets.token_hex(12))"` で作る。

### 位置を採用する

位置を持たない施設に、判断の行を1つ足す。

1. 判断がない施設には `seq = 1` の `adopt`、撤回した施設には次の `seq` の `correct` を足す。
2. `lat`・`lng`・`scope`・`evidence_id`（位置の根拠）・`reviewed_at`（判断の日付）・`reason` を入れる。根拠の行がまだなければ先に足す（[根拠を足す](#根拠を足す)）。座標系・加工方法・利用条件・補助の資料など、根拠の行に収まらない由来は `provenance` に入れる（下の例）。
3. 同じ変更で、その施設の `location_research_attempt`・`location_research`・`location_candidate` の行を消す。`user_answer` は消さない。
4. `build --check` を通す。判断の日付が `tools/build-real-data.py` の基準日 `AS_OF` より後だと、公開データを作り直すときに `cmd/builddata` が止まる（`location decision is after evaluatedAt`）。基準日は、新しい根拠を確かめてから更新する。
5. 出典の利用条件を点検したときは、`source_review` の行と、その判断の `seq` を指す `source_review_target` の行を足す。

`provenance` の例。公開データセットの点を採用し、座標系と加工方法を残す。

```json
{"datasetEvidence": {"publisher": "<提供者>", "dataset": "<データセット名と版>", "referenceDate": "<基準年月>", "originalCRS": "EPSG:6668 / JGD2011", "originalAxisOrder": "longitude, latitude", "processing": "<点の取り出し方と加工。座標変換の有無>"}}
```

- 座標系は `originalCRS`、軸の順は `originalAxisOrder`、加工方法は `processing` に書く。精度は `processing` の文に書く。
- 補助の資料は `supportingEvidence` の並びに入れる。施設の同定の根拠と同じ資料は入れない。原本のパスも入れない。

### 位置の判断を足す

再確認（`reaffirm`）・訂正（`correct`）・撤回（`withdraw`）では、次の `seq` の行を足す。既存の行は直さない。

1. `action`、`evidence_id`、`reviewed_at`（直前の判断と根拠の確認日より前にしない）、`reason` を入れる。必要なら `scope`・`provenance`・`source_version` も入れる。
2. 位置は再確認では直前と同じ、訂正では直前と違う値にする。撤回では `lat`・`lng` を NULL にする。
3. その施設の `location_recheck` の行を消す。撤回した施設には再確認の候補を残せない。
4. 新しい判断の出典を点検したときは、その `seq` を指す `source_review_target` の行を足す。
5. `build --check` を通す。判断の日付と基準日 `AS_OF` の関係は、採用と同じである。

### 施設の名称・住所を直す

`facility` の名称・住所を直すときは、同じ変更で、その施設に判断の行（再確認・訂正・撤回）を足す（[位置の判断を足す](#位置の判断を足す)）。建物グループに入っている施設なら、グループの施設のうち位置を持つすべてに足す。足さないと、[差分の検査](#差分の検査) が止める。位置を持たない施設と、電話番号だけの変更では足さなくてよい。

元の抽出 ID が変わったときは `facility_legacy_id` に行を足す。

### 建物グループを作る

`building_group` に ID と、同じ建物だと裏付ける根拠を足し、`building_group_member` に施設を2つ以上足す。1つの施設は1つのグループにしか入れない。住所や座標が同じだけでは、グループにしない。

### 配布関係を直す

`relation` の行は判断の履歴ではないので、状態・時間・条件・期限・根拠・`source_hash` を直接直す。`source_hash` は `cmd/builddata` が `data/work/internal-data/quality.json` に出す原典の指紋で、原文と公式情報を確かめてから入れる。公式に記載された別窓口を足すときは、[施設と配布関係を足す](#施設と配布関係を足す)。

### 施設と配布関係を足す

施設は `facility`、配布関係は `relation` に行を足す。先に根拠の行を足しておく（[根拠を足す](#根拠を足す)）。

足す施設が一覧から抽出されているかを、`python3 -B tools/build-real-data.py` の出力 `data/work/internal-data/full.json` で確かめる。台帳にない抽出の施設は `places` に `place:` で始まる ID のまま残り、そのカードの `relations` が同じ ID を指す。

| 場合 | `facility.id` | `facility_legacy_id` | `relation.change_*` |
| --- | --- | --- | --- |
| 一覧から抽出された施設 | `facility:<地方>-<place: の後の20桁>` | その `place:` の ID を足す | 4列とも NULL |
| 公式に記載があり、抽出されていない別窓口 | `facility:<地方>-<窓口を表す英小文字の名前>` | 足さない | 4列をそろえて入れる |

- `<地方>` は既存の ID の接頭辞（`north`・`kanto-north`・`kanto-south`・`chubu-east`・`chubu-west`・`kinki`・`kyushu` など）に合わせる。ID は重複しなければよい。
- `identity_evidence_id` は、その窓口がそこにあることを示す根拠にする。位置の根拠は流用しない。
- `cmd/builddata` は、抽出の ID を持つ施設には、そのどれかが今の一覧から抽出されていることを求める。抽出の ID を持たない施設には、`change_*` を持つ配布関係を1つ以上求める。
- `source_hash` には `data/work/internal-data/quality.json` の `sourceHashes` から、そのカード番号の値を入れる。原文と公式情報を確かめてから入れる。値が合わない関係は、公開データで `needs-review` になる。
- 一覧にない関係では、`change_kind` を `addition`、`change_reason` を足した理由、`change_raw` を公式の記載の文の並びにする。`change_previous_place_ids` には、並べて残す同じカードの抽出の関係を `place:` の ID で入れる。指す関係を決めないときは空の配列でよい。`cmd/builddata` は、並べた ID がそのカードの抽出の関係にあることを検査する。
- 一覧にある関係に `change_*` を入れると、`cmd/builddata` が拒否する。

例。`< >` の値は形を示す仮のものである。

`facility.jsonl` に足す行は次のとおり。

```json
{"id": "facility:kyushu-<place: の後の20桁>", "name": "<施設名と窓口>", "address": "<住所>", "phone": "", "identity_evidence_id": "evidence:<24桁>"}
{"id": "facility:kyushu-<窓口の名前>", "name": "<施設名と窓口>", "address": "<住所>", "phone": "", "identity_evidence_id": "evidence:<24桁>"}
```

`facility_legacy_id.jsonl` に足す行は次のとおり。

```json
{"legacy_id": "place:<20桁>", "facility_id": "facility:kyushu-<place: の後の20桁>"}
```

`relation.jsonl` に足す行は次のとおり。

```json
{"id": "relation:<重複しない文字列>", "card_id": "<カード番号>", "facility_id": "facility:kyushu-<place: の後の20桁>", "valid_from": null, "valid_to": null, "status": "active", "condition": "", "applies": null, "hours": ["<配布時間>"], "review_until": null, "maintenance_notes": null, "change_kind": null, "change_reason": null, "change_previous_place_ids": null, "change_raw": null, "source_hash": "<sourceHashes のカード番号の値>", "evidence_id": "evidence:<24桁>"}
{"id": "relation:<重複しない文字列>", "card_id": "<カード番号>", "facility_id": "facility:kyushu-<窓口の名前>", "valid_from": null, "valid_to": null, "status": "active", "condition": "<条件>", "applies": null, "hours": ["<配布時間>"], "review_until": null, "maintenance_notes": null, "change_kind": "addition", "change_reason": "<足した理由>", "change_previous_place_ids": [], "change_raw": ["<公式の記載の文>"], "source_hash": "<sourceHashes のカード番号の値>", "evidence_id": "evidence:<24桁>"}
```

足したら `build --check` を通し、`python3 -B tools/build-real-data.py` で作り直す。`data/work/internal-data/full.json` で、足した関係の `review` が `verified` になっていることを確かめる。施設の位置は別に採用の行を足すまで出ない（[位置を採用する](#位置を採用する)）。

一覧の誤抽出（建物見出し・時刻・重複）は、根拠付きで `extracted_relation_exclusion` に登録して公開対象から除外する。`change_kind=addition` は既存の抽出関係を残し、`ended` も公開からの削除を意味しない。非実在窓口を実施設の別名として登録して除外の代わりにしない。

### 期間の違う配布関係

時期によって時間や条件が変わる配布は、期間ごとに `relation` の行を分ける（例：4〜5月と9〜10月）。それぞれ `valid_from`・`valid_to` を持ち、期間は重ねない。新しい行の `id` は重複しない文字列にする。

- `cmd/builddata` は、生成の基準日（`-as-of`）に当てはまる行を1つ選ぶ。期間に基準日を含む行があればその行、なければ次に始まる行、それもなければ最後に終わった行である。
- 選んだ行の状態・時間・条件・applies・期間と、根拠の出典URL・確認日が、そのカードと施設の関係として公開データに出る。`review_until` と根拠のほかの項目は内部データだけに出る。期間の外では、1行だけの関係と同じく、開始前は `upcoming`、終了後は `ended` になる。
- 選んだ行より後に始まる行は、その関係の `upcoming` に開始日の順で出る（今後の変更）。各項目は開始日・終了日・行の状態・時間・条件・applies を持つ。詳細と静的カードページは、開始日・状態と、今と違う条件（一時中止・終了でない行は時間・曜日の条件も）だけを「基準日時点の予定」として添える。ピン・カードの状態・受取先の数・行き先の判断には使わず、ブラウザーの日付でも現在の情報に切り替えない（現在の内容が同じでも将来の予定が異なる行は、予定を落とさないため表示行を分ける）。開始日を過ぎたら基準日を更新して再生成する。
- 選んだ行が確認期限切れか原典指紋の不一致で再確認待ちなら、`upcoming` は出さない。後の行も同じ検査をし、通らない行とそれより後の行は出さない。`review_until` は確認の期限で、再開日として扱わない。選んだ行より前の行は公開データに出ない。
- 期間が重なる行と、期間を持たない行をほかの行と並べることは、組み立て（`build --check`）と `cmd/builddata` のどちらも拒否する。
- 別窓口を足した関係（`change_*`）を期間で分けるときは、すべての行に同じ `change_*` を入れる。違えば `cmd/builddata` が拒否する。

### カード番号を足す・直す

`data/card-ids.json` を直すか `python3 -B tools/build-real-data.py --update-card-ids` で番号を足したら、表に写す。

```sh
python3 -B tools/db/ledgerdb.py import-card-ids
```

配布関係が使う番号を `ids` から消すと、外部キーの検査で止まる。

### 調査記録を足す

位置を持たない施設を調べたら、`location_research` に行を足す。`source_ref` は施設ごとに一意な文字列で、調査を記録した Issue や PR を指す。試した取得は `location_research_attempt` に `position` の順で足す。取得した原本は Git に入れない（[データ保守](data-maintenance.md#原本の置き場)）。

### 利用者の回答を記録する

1. 回答の原文と受領の記録（受け取った日時と経路）を、`data/user-answers/<Issue など>/` のファイルに置く。置いた後は書き換えない。
2. `user_answer` に1回答1行を足す。`source_ref` は置いたファイルのリポジトリのルートからのパスに、回答の位置を付けたものにする。位置は、JSON なら `#` と JSON ポインタ、Markdown なら `#L<開始行>-L<終了行>` で書く。
3. `user_answer_facility` に、回答が対象とする施設を足す。

`data/user-answers/issue<番号>/answers.json` の `answers` の0番目の回答を記録する例を示す。

```json
{"source_ref": "data/user-answers/issue<番号>/answers.json#/answers/0", "work_unit": "issue<番号>", "actor_type": "human", "answered_at": "<受領の記録の日付か時刻>", "question": "<質問の文>", "answer": "<回答の文を書き換えずに>"}
```

```json
{"source_ref": "data/user-answers/issue<番号>/answers.json#/answers/0", "facility_id": "<施設 ID>"}
```

- `work_unit` は、ファイルを置いたディレクトリの名前にする。
- 質問の文がなければ `question` を NULL にする。
