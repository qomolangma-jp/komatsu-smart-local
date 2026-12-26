# 家族・子供会・配布物管理の別ドメイン移植ガイド

## 目的と対象

2026年12月26日に `komatsu-smart-local` へ追加した家族連携、子供会名簿、配布物削減管理を、同サービスを使用する別ドメインへ導入するための資料です。移植元の参照基準はコミット `17411fc` です。移植先の既存実装やデザインを先に調査し、必要な機能を統合してください。**画面全体や設定値を丸ごと上書きしないでください。**

移植元を参照する場合は、利用者が許可した方法で、このリポジトリの `17411fc` または同等のソースを移植先の作業環境から参照できるようにしてください。参照できない場合は、下記の対象ファイルを**秘密情報や実データを含めずに**提供し、移植先のAIに渡してください。参照元と移植先のリポジトリが別で、AIから参照元を読めない場合は、必要なファイルを利用者が提供する必要があります。

> 別ドメインというだけでは、GASプロジェクト・スプレッドシート・LINE Loginチャネルが共有かどうかは分かりません。初めに利用者へ確認し、混同しないでください。以下の「既存バックエンドに統合」と「バックエンド共有」は異なります。

## 別ドメイン側のAIに渡すプロンプト

以下をコピーし、`<>` の項目を分かる範囲で記入して使用してください。不明な項目は空欄のままで構いません。秘密情報・トークン・実際の住民データは貼り付けないでください。

```text
あなたは移植先リポジトリの開発担当です。komatsu-smart-local の
2026年12月26日時点の家族連携・子供会名簿・配布物削減管理を、
この移植先に導入してください。

【参照元】
- リポジトリ: qomolangma-jp/komatsu-smart-local
- 基準コミット: 17411fc（または利用者が提供した同等のソース）
- ガイド: docs/family-distribution-porting-guide.md
- 参照元の場所: <参照可能なローカルパス、または提供したファイルの場所>

【移植先】
- 対象ドメイン・リポジトリ: <記入>
- 参照元とのGASプロジェクト共有: <共有 / 別 / 不明>
- SS_MEMBER_IDの共有: <共有 / 別 / 不明>
- LINE Loginチャネルの共有: <共有 / 別 / 不明>
- LIFF・GASのデプロイとシート編集: 実行前に利用者の明示的な承認が必要

【必ず最初に行うこと】
1. 移植先の画面、共通CSS・コンポーネント、スマホ表示、アクセシビリティ、
   API通信、LINE/LIFF初期化、GASルーター・認証・シート構造・テスト・
   デプロイ構成を調べる。移植元と違う既存仕様や利用中APIの呼び出し元を把握する。
2. 参照元のこのガイドと対象コードを読み、移植元と移植先の差分、
   コピー可能なロジック、統合が必要な箇所を示す。参照元が読めない場合、
   推測して実装せず、必要なファイルの提供を依頼する。
3. GAS・名簿・LINEチャネルが共有か独立かを確認する。特に共有GASの
   更新は他ドメインにも影響し、共有スプレッドシートの列や月次履歴、
   トリガーは共通である。用途と影響を確認してから進める。
4. 移植先の既存デザインに合う構成を考え、必要に応じて利用者に確認する。
   色、フォント、余白、ボタン、画面遷移、モーダル等を移植元で上書きしない。

【実装】
- ガイドの機能・API・権限・集計・境界条件を満たすこと。GAS側の権限チェックを
  必須とし、ブラウザーの表示制御やクライアントから送られるLINE IDを信用しない。
- 対象の表示は移植先の既存デザイン、レスポンシブ、文言、UI部品、操作フローに合わせる。
  移植元のHTML全体、ロゴ、CSS、LIFF ID、GAS URL、各種IDをそのままコピーしない。
- GASが共有なら、現行の公開API・認証・スプレッドシート・公開バージョンを調査し、
  既に対応済みの機能を重複実装しない。未対応なら他の利用元への影響を報告し、
  互換性・切替順序について確認する。GASが別なら関連関数を必要最小限で統合する。
- 既存の役職・カテゴリ、班の表記、名簿列、安否確認などの挙動を調べる。
  参照元には1〜15班、特定カテゴリ名、旧プロフィールGETの停止、
  既存ユーザーの安否確認登録による上書き禁止などの前提・互換性変更がある。
  そのまま採用できない場合は勝手に仕様を変えず、影響と対応案を確認する。
- シート、LINE・GAS設定、実サービスへの送信、トリガー設定、デプロイ、
  住民データの変更は自動実行しない。移行手順として示し、明示承認を得る。
- 認証情報や実データを出力・コミット・他サービスへ送信しない。

【検証・報告】
- 移植先の既存テストと変更箇所のテストを実行し、ガイドの受け入れ確認を
  ダミーデータで検証する。可能なら認証・APIをモックしてモバイル画面も確認する。
- 完了時は変更ファイル、移植先のデザインに合わせた点、互換性への影響、
  実施したテスト、未検証事項、設定・デプロイ・切り戻し手順を報告する。
- 不明な設定や設計判断は推測せず、必要な情報を利用者に確認する。
```

## 機能仕様

### 家族・子供

- 登録済み本人が連携コードを発行し、もう一方が入力する。コードは10分間有効、1回使用。両者の `name_2nd` と `group` の一致が必須。
- 既存 `family_id` があれば合流し、なければ採番する。2世帯の統合時は既存の世帯員と子供を移行する。双方の配布希望が異なれば画面に注意を表示する。
- 自分の世帯の子供だけを追加・編集・削除できる。氏名と生年月日を入力し、生年月日は年・月・日で選択。性別は扱わない。
- 学年は生年月日から日本時間の学校年度で表示し、保存しない。4月1日生まれと4月2日生まれの境界、および3月31日と4月1日の年度切替を確認する。表示は「未就学」「小1〜小6」「中1〜中3」、それ以上は「対象年齢外」。

### 配布・権限・月次

- `role` をカンマで分割し、`班長` は自班のみ、`マスター` は全班を閲覧。班長の他班指定はサーバー側で拒否。本人が管理権限を変更できないようにする。
- `is_digital` が `"1"` のみスマホのみ・削減対象。`"2"` は紙、`"3"` は両方、空欄は紙あり。全員が `"1"` の世帯のみ1部削減。`"1"` と紙あり・空欄が混在する世帯は紙あり・要確認。
- 世帯の単位は `family_id`、未設定時は「班＋氏」。一覧の人数は**登録アカウント数**で、住民全員の人数とは限らない。氏が空欄かつ世帯IDなしは要確認。
- 一覧は代表者の氏名・住所・登録者数・要確認フラグを表示し、姓カナまたは住所で並べ替える。マスターには班フィルタを表示する。
- 原則、毎月15日に日本時間の当月を確定。手動確定はマスターのみ。1か月につき1回の確定を基本とし、再実行は保存済み結果を返す。月次履歴には合計と1〜15班の数を保存する。
- 開始通知は既存LINE配信機能を利用し、事前にドライランする。配信失敗時は部分送信の可能性があるため、重複に注意する。

## コピー・統合対象

次の表は移植元側のファイルです。**「統合」は差分を読み、移植先に合わせて組み込むことであり、無条件の上書きではありません。** 参照先へのリンクはこのガイドからの相対パスです。

| 移植元 | 扱い・内容 |
|---|---|
| [distribution.gs](../GAS/standalone/services/distribution.gs) | 新規サービスの主な移植元。権限、世帯集計、一覧、月次確定・トリガー。依存する会員・シート関数も必要。 |
| [member.gs](../GAS/standalone/services/member.gs) | `handleMemberProfileUpsert` の本人認証後の保存と役職保護、`splitRoles_` 以降の表読み込み・本人・世帯・子供・学年処理を統合。既存の会員照会や予約管理者取得は消さない。 |
| [auth.gs](../GAS/standalone/auth.gs) | `verifyLineAccessToken_` と既存チャット認証との関係を統合。LINEへの照会・チャネル一致・有効期限・本人ID取得が必要。 |
| [router.gs](../GAS/standalone/router.gs) | 新POSTアクション、本人確認、プロフィール更新の変更、旧GET停止を統合。既存アクションを維持し、旧GET利用元を移行する。 |
| [config.gs](../GAS/standalone/config.gs) | `children` と `distributionHistory` のシート名設定を統合。 |
| [gateway_sheets.gs](../GAS/standalone/gateway_sheets.gs) | 新規シートが存在しないとき、別の既存シートに誤ってフォールバックしないことを確認し統合。 |
| [line-push.gs](../GAS/standalone/services/line-push.gs) | `sendDistributionLaunchNotice` と依存関数を統合。`isDigitalAllowed` は `"3"` もLINE配信対象とする変更があるため、既存運用への影響を確認。 |
| [safety_check.gs](../GAS/standalone/services/safety_check.gs) | 未認証の簡易登録から既存ユーザーの班を上書きできないようにする変更と、班の入力制約を確認・統合。既存安否確認フローへの影響を検討。 |
| [response.gs](../GAS/standalone/response.gs)、[main.gs](../GAS/standalone/main.gs) | 新APIが使う `okResponse` / `errorResponse`、POST JSONの受信方法を確認。既存の `doGet` / `doPost` を重複作成しない。`main.gs` の一時的なコメントは不要。 |
| [index.html](../index.html) | 登録画面に相当する部分だけを参考に統合。`member_self_get` による読み込み、家族・子供UI、権限別導線、保存時のトークン送信が必要。外観は移植先に合わせる。 |
| [family-settings.js](../common/family-settings.js) | 通信・UI処理の参考。DOMのIDや生成するクラスに依存するため、移植先の画面構造に合わせて調整する。 |
| [distribution/index.html](../distribution/index.html) | 一覧・フィルタ・月次確定の機能参考。デザイン、パス、認証初期化は移植先に合わせる。 |
| [app-config.js](../common/app-config.js) | `distribution` 相当の設定を移植先に追加。移植元のLIFF ID、GAS URLはコピーしない。 |
| [distribution-family.test.js](../tests/distribution-family.test.js)、[family-settings.test.js](../tests/family-settings.test.js) | 挙動の参考。移植先に合わせたテストとして統合し、既存機能のテストも実行する。 |
| [GAS運用手順](../GAS/standalone/README.md) | 移植先の実際の設定・互換性・運用方法に合わせて必要な手順を記載する。 |
| [deploy-gas.yml](../.github/workflows/deploy-gas.yml) | 参考のみ。移植元では `clasp push` に加えて既存デプロイIDへ `clasp deploy` を実行する。移植先のCI構成を確認し、設定・認証情報をコピーしない。 |

`family-settings.js` を流用する場合は、`familySettings`、`familyStatus`、`familyMembers`、`familyWarning`、`childrenList`、`inviteCreate`、`inviteCodeOut`、`inviteCodeIn`、`inviteJoin`、`childName`、`birthYear`、`birthMonth`、`birthDay`、`childSave`、`childCancel` の各IDとイベントの対応を確認してください。既存UIと合わない場合は、同じ挙動になるようにコードを適応させます。

## GAS API契約

新規アクションは POST JSON。共通項目は `action`、LINEアクセストークンの `liff_token`。認証した本人IDをGASが取得し、`line_id` などクライアント送信値から本人を判定しません。成功形は `{ok:true, action, data:{...}}`、失敗形は `{ok:false, action, error:{message, details}}`。

| アクション | 追加入力 | 成功時 `data` |
|---|---|---|
| `member_self_get` | なし | 未登録時 `{registered:false}`。登録済み時 `{registered:true, profile:{line_name,name_1st,name_2nd,kana_1st,kana_2nd,group,address,is_digital,role,other}, can_view_distribution}` |
| `family_invite_create` | なし | `{invite_code, expires_in_seconds}` |
| `family_link` | `invite_code` | 連携後の `{members:[{name,is_digital}], preference_mismatch}` |
| `family_get` | なし | `{members:[{name,is_digital}], preference_mismatch}` |
| `children_list` | なし | `{children:[{child_id,name,birth_date,grade}]}` |
| `children_save` | `name`, `birth_date`（`YYYY-MM-DD`）、編集時 `child_id` | `{child:{child_id,name,birth_date,grade}}` |
| `children_delete` | `child_id` | `{child_id}` |
| `distribution_list` | 任意 `group`、`sort`（`kana_2nd` / `address`） | `{role,group,total_reduction,households:[{group,name,kana_2nd,address,member_count,reduction,needs_review}]}`。`role` は `master` / `leader`。 |
| `distribution_confirm` | `target_month`（`YYYY-MM`）、任意 `note` | `{target_month,confirmed_at,total_reduction,group_1,...,group_15,note,already_confirmed}` |

既存 `member_profile_upsert` は別形式の `{status:"success"}` を返します。移植元ではLINE検証済みのIDを使用し、編集可能項目を制限します。`GET member_profile_get` は停止済みです。移植先で同一APIを利用する別画面・別クライアントがないか調べ、認証済み `member_self_get` への移行順序と互換性を確認してください。新APIの読み取りを、旧未認証GETにフォールバックさせないでください。

## シートと設定

`SS_MEMBER_ID` に以下を準備します。ヘッダーは既存列を残したまま追加し、既存データの削除・並べ替えはしません。新規シートは移植元では自動作成されません。

```text
users:
created_at, line_id, line_name, name_2nd, name_1st, kana_2nd, kana_1st, group, address, is_digital, can_view_notice, updated_at, role, alert, other, family_id

children:
child_id, family_id, group, name, birth_date, updated_by, updated_at

distribution_history:
target_month, confirmed_at, total_reduction, group_1, group_2, group_3, group_4, group_5, group_6, group_7, group_8, group_9, group_10, group_11, group_12, group_13, group_14, group_15, note
```

- `birth_date` は `YYYY-MM-DD`、`target_month` は `YYYY-MM` の文字列として扱う。移植元はこの2列への書き込み時にテキスト形式を指定する。
- `SHEET_CHILDREN` と `SHEET_DISTRIBUTION_HISTORY` は省略時それぞれ `children` と `distribution_history`。シート名を変更する場合は移植先のプロパティに設定する。
- `MEMBER_LINE_LOGIN_CHANNEL_ID` は**移植先で使用するLINE LoginチャネルのチャネルID**。アクセストークンを照会し、発行元を確認するために必要。LINE Developersで確認し、他ドメインや移植元の値を無条件に流用しない。移植元は単一チャネルを検証するため、プロフィール・一覧画面で異なるチャネルを使う場合は設計変更が必要。
- LIFFアプリには `profile` スコープが必要。LIFF IDとエンドポイントURLは移植先の設定に合わせ、ログイン後の遷移先と公開パスを確認する。
- 通知を使用する場合は移植先の `LINE_CHANNEL_ACCESS_TOKEN`、`DISTRIBUTION_LAUNCH_MESSAGE`、`PUSH_DRY_RUN` を確認する。トークン等を資料・ソース・チャットに貼らない。
- 移植元の `users` 読み込みでは `created_at`, `line_id`, `line_name`, `name_1st`, `name_2nd`, `kana_1st`, `kana_2nd`, `group`, `address`, `is_digital`, `role`, `other`, `family_id`, `updated_at` が必須。列不足はエラーとなる。

## 導入・切替手順

1. GASとシートが他サイトと共有か確認し、既存利用元・権限・公開URL・トリガー・自動デプロイの影響を洗い出す。スプレッドシートと現行コード・デプロイ設定をバックアップする。
2. テスト用のGAS・シート・LINE設定を準備し、架空データだけで先に動作確認する。必要な新列・新シートを作成し、既存データの班表記と権限を確認する。
3. 移植先に合ったLINE LoginチャネルIDなどをスクリプトプロパティに設定する。秘密情報はログ・コミットに含めない。
4. 既存GASの変更箇所を統合し、LIFFを含むすべての利用元の影響を確認する。特に旧プロフィールGET停止と保存方式変更の切替順序を決める。
5. Webアプリを公開する場合は、対象GASプロジェクトとデプロイIDを確認し、既存Webアプリの新バージョンをデプロイする。`clasp push` だけでは既存 `/exec` の公開バージョンは更新されない。移植元の現在のワークフローは push 後に `clasp deploy -i` を実行するが、共有GASでは全利用元に影響するため流用前に確認する。
6. 設定された移植先GAS URLとLIFF endpointを確認し、テストアカウントで実機検証後、フロントエンドを公開する。新旧の契約が不整合となる切替期間に注意する。
7. 15日の自動確定を利用する場合、GASエディタで `installDistributionMonthlyTrigger` を1回実行し、実行アカウント・トリガー・タイムゾーン・失敗通知を確認する。共有GAS/名簿では既存トリガーと重複させない。
8. 開始通知は、対象・文面・予算・送信可能なLINE公式アカウントを確認し、`PUSH_DRY_RUN=true` で件数を確認する。実送信は利用者の承認後に行う。

**切り戻し:** フロントエンドとGASの旧バージョン・公開URL・設定を事前に記録し、共有利用元への影響を確認してから戻します。旧GET停止や本人確認変更により、フロントエンドとGASを片方だけ戻すと動作しないことがあります。シートの `family_id`・子供情報・履歴はコードの切り戻しでは元に戻りません。復元はバックアップとその後の更新を照合し、管理者が判断してください。

## 受け入れ確認

- [ ] 未認証・無権限では家族情報、子供情報、一覧、確定にアクセスできない。他人のLINE IDを指定しても本人になれない。
- [ ] 班長は自班のみ取得でき、他班指定を拒否される。マスターは全班・班フィルタを使える。一般会員に導線を表示しない。
- [ ] 別の氏・班、期限切れ・使用済みコードで連携できない。既存世帯同士の連携でも双方の世帯員と子供を参照できる。
- [ ] 子供を両保護者で追加・編集・削除でき、他世帯から操作できない。不正日付・未来日を拒否し、年度・4月1日/2日境界の学年が正しい。
- [ ] `"1"` のみを1部削減。`"1"` と `"2"`・`"3"`・空欄の混在は紙あり・要確認。住所・姓カナ並べ替えと登録者数が正しい。
- [ ] 月次合計と各班の件数が一致し、同月の再確定で行が増えない。不正な班・同一世帯の班不一致では確定が停止する。
- [ ] 画面表示・入力・エラー・削除確認・キーボード操作・狭い画面が移植先のデザインや操作パターンに合う。
- [ ] 既存の住民登録、安否確認、その他のAPIと、`is_digital="3"` を含む既存通知先への影響を検証する。
- [ ] テスト版で認証、シートの読み書き、月次トリガー、通知ドライランを確認する。本番送信・本番データ操作は別途承認する。

## 運用上の注意とトラブル対応

- `family_id` がない場合の「班＋氏」は同姓の別世帯をまとめる一方、既にIDのある世帯と未連携の同居者は別世帯になり得る。名簿確認・家族連携後に集計する。
- シート間の世帯統合はロックするが、スプレッドシートに複数シートのトランザクションはない。途中失敗時は両シートの整合性を管理者が確認してから再実行する。
- 手動で過去月を確定しても、過去の名簿ではなく**実行時点**の名簿から集計する。記録済みの月は自動上書きしない。
- 世帯ID設定後の班変更は、移植元では本人画面から禁止。世帯員全員と子供の班を管理者が整合させる。
- `Unknown POST action` / `member_self_get` は、旧バージョンの公開GASまたは別のGAS URLを見ている可能性がある。対象プロジェクトと公開デプロイを確認する。
- `Script property is missing: MEMBER_LINE_LOGIN_CHANNEL_ID` は、そのプロパティの未設定を示す。対象のGASプロジェクトに正しいLINE LoginチャネルIDを設定する。プロパティ変更だけでは通常、Webアプリの新バージョン作成は不要。
- `missing column` や `Sheet not found` は対象スプレッドシート、シート名・ヘッダーを確認する。LINEトークンエラーは有効期限、正しいチャネル、LIFFの `profile` スコープを確認する。
