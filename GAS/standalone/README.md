# Standalone GAS Hub for LIFF + Multi Spreadsheet

This folder contains a standalone Google Apps Script design that treats multiple spreadsheets as one logical backend.

## Project goal

- Single Web App endpoint for all LIFF apps
- Multiple Spreadsheet IDs managed via Script Properties
- Service split by business domain

## Structure

- main.gs: doGet/doPost entry points
- router.gs: action router with backward compatibility
- config.gs: Script Properties loader
- auth.gs: webhook and token checks
- response.gs: JSON response helpers
- gateway_sheets.gs: Spreadsheet gateway and header mapping
- services/member.gs: member check and profile upsert
- services/distribution.gs: household reduction list and monthly confirmation
- services/bookroom.gs: reservation list and submit
- services/chat.gs: LINE webhook and postback processing
- services/line-push.gs: LINE multicast push sender for library calls
- services/notice.gs: monthly items and access logs
- services/attendance.gs: event lookup and attendance answer APIs
- jobs/chat_sync.gs: scheduled matching job

## Required Script Properties

Set these before deployment:

- SS_MEMBER_ID
- SS_BOOKROOM_ID
- SS_NOTICE_ID
- SS_VIEW_ID (required for the public view board)
- SS_ATTENDANCE_ID
- SS_CHAT_ID (optional, defaults to SS_BOOKROOM_ID)
- SHEET_MEMBER_MAIN (default: users)
- SHEET_CHILDREN (default: children)
- SHEET_DISTRIBUTION_HISTORY (default: distribution_history)
- SHEET_BOOKROOM_MAIN (default: booklist)
- SHEET_CHAT_LOG (default: chat)
- SHEET_WEBHOOK_LOG (default: webhook_log)
- SHEET_PUSH_LOG (default: push_log)
- SHEET_NOTICE_ITEMS (default: monthly_items)
- SHEET_AUDIT_LOG (default: access_log)
- SHEET_PUBLIC_VIEW_BOARD (default: 閲覧状況一覧)
- SHEET_ATTENDANCE_EVENTS (default: events)
- SHEET_ATTENDANCE_ANSWERS (default: answers)
- LINE_CHANNEL_ACCESS_TOKEN (optional if push API is not used)
- LINE_CHANNEL_SECRET
- WEBHOOK_SECRET (optional but recommended)
- LINE_SIGNATURE_VERIFY_REQUIRED (default: false)
- LIFF_TOKEN_VERIFY_ENABLED (true/false)
- CHAT_ADMIN_LINE_LOGIN_CHANNEL_ID (LINE Login channel ID used by the chat admin LIFF app)
- MEMBER_LINE_LOGIN_CHANNEL_ID (LINE Login channel ID used by the profile and distribution LIFF apps)
- REGISTER_FORM_URL

## Public view board

Safety-check LINE messages are recorded in the notice access log and trigger an
immediate view-board sync. The board supports the standard 14-column header and
the 15-column version with `最終チェック日時` after `状況判定`. Other header
layouts are rejected to avoid writing data under the wrong columns. Sync errors
are recorded in the webhook diagnostic log; the safety-check message remains
saved even if the board cannot be refreshed. Check the log and sheet permissions
or column settings, then run `syncPublicViewBoardWithRetry` from the GAS editor
to rebuild the board from the roster and access log. An empty or invalid roster
does not erase an existing board.

## Household and distribution setup

Before deploying, back up `SS_MEMBER_ID` and prepare these exact headers. Keep
existing columns and their data; add `family_id` to `users` if missing.

- `users`: `created_at`, `line_id`, `line_name`, `name_2nd`, `name_1st`,
  `kana_2nd`, `kana_1st`, `group`, `address`, `is_digital`, `can_view_notice`,
  `updated_at`, `role`, `alert`, `other`, `family_id`, `役員`, `班長`, `master`,
  `birthday`, `gender`.
- `children`: `child_id`, `family_id`, `group`, `name`, `kana`, `birth_date`,
  `updated_by`, `updated_at`, `family_name`.
- `distribution_history`: `target_month`, `confirmed_at`, `total_reduction`,
  `group_1` through `group_15`, `note`.

Create the two new tabs with these headers; they are not created automatically.
Use dates or `YYYY-MM-DD` text for `birth_date`, and text for `target_month`
(`YYYY-MM`).
Profile `birthday` and `gender` are optional; add both columns before deploying.
The `birthday` column may contain dates or `YYYY-MM-DD` text; `gender` is `男`,
`女`, or empty. These personal fields are returned only with the authenticated
member's own profile. The profile's categories continue to use `role`;
`family_id` is assigned by family linking rather than entered in the form.
After a profile update the GAS reads back `birthday` and `gender` and reports
which fields were verified. If the form reports that saving them could not be
confirmed, other profile fields may already have been saved. Update the existing
Web App deployment to a new version, then check the sheet and try again.
Set groups to the numbers `1` through `15`. Before deploying, add checkbox
columns named exactly `役員`, `班長`, and `master` to `users` and check them
for the appropriate members. These columns are required for profile and
distribution APIs. The `role` column remains for editable categories; legacy
`役員`, `班長`, or `マスター` text in it does not grant staff privileges.
Copy existing assignments to the checkboxes before switching, verify them, and
then remove the old staff labels from `role` if desired. Users cannot edit the
checkbox columns through the profile form. `班長` can view their own group's
distribution list; `master` can view all groups and confirm monthly counts.
`役員` alone does not grant distribution access. `PUSH_INCLUDE_ROLES` also
uses the checkbox columns for `役員`, `班長`, `マスター`, and `master`.
`MEMBER_LINE_LOGIN_CHANNEL_ID` must match the
LINE Login channel of both LIFF IDs configured in `common/app-config.js`; the
apps need the `profile` scope. The distribution LIFF currently reuses the
profile LIFF ID, whose endpoint must be the site's root so that the
`distribution/` path is within that endpoint.

All new family, child and distribution APIs verify the LINE access token with
LINE regardless of `LIFF_TOKEN_VERIFY_ENABLED`. Profile updates now do the
same and use the verified ID, not the submitted `line_id`. The old unauthenticated
GET `member_profile_get` is disabled; callers must use POST `member_self_get`.
Only the profile form's editable categories can be submitted as `role`; other
existing roles are preserved. For protection of these permissions, safety-check
registration no longer overwrites an existing user and accepts groups 1–15
(also written as `1班` etc.). Existing members should edit their own profile.

`is_digital` is `1` for smartphone only, `2` for paper, `3` for both; an empty
value means paper. A household counts as one reduction only if every registered
member is `1`. A mixture of `1` and any other value is shown as needing review
and is not counted. The displayed count is registered accounts, not necessarily
all household residents. Records without `family_id` are grouped by group and
surname; missing surname requires review. This fallback can combine different
families with the same surname or separate unlinked members from an existing
family ID. Verify the roster and link families before relying on counts.
Invalid/missing groups or a family ID spanning groups stop the list and monthly
confirmation rather than silently dropping records.

The distribution page on `localhost`, `127.0.0.1`, or a `file:` URL uses
sample data without LINE authentication or GAS requests. Filtering, sorting,
and monthly confirmation can be previewed; confirmations are held only in the
page and are never saved to the spreadsheet.

Family invitations expire after 10 minutes and can be used once; only share them
directly with the intended family member. Both accounts must have matching
surname and group. A linked account can view, edit, and delete every child in
that family. If two existing families are merged, child and member IDs are
updated under a script lock. Sheets does not provide a multi-sheet transaction:
if an operation fails midway, inspect both sheets and reconcile before retrying.
Changing the group of an account with a family ID requires a sheet administrator
to update the entire family and its children consistently.

Add `kana` and `family_name` headers to `children` before deploying this version.
Furigana is optional; existing blank values are retained. `family_name` is a
display label built from linked users, for example `山田（太郎・花子）`; for
different surnames it lists full names. New or edited child records, family
links and member name changes update the label. To populate existing rows,
back up the member spreadsheet and run `syncChildrenFamilyNames` once in the
GAS editor after deployment. It validates all family IDs and names before
writing; resolve any reported missing family or name first. Since Sheets writes
are not transactional, inspect the sheet before retrying if a write fails.

Run `installDistributionMonthlyTrigger` once from the GAS editor, authorize it,
and verify the installed trigger. It schedules `runMonthlyDistributionConfirmation`
on the 15th around 09:00 Asia/Tokyo; Apps Script can delay execution. The target
is the current Japan-time month. A master may manually confirm another month;
that saves the **current** roster counts, not a reconstruction of past data.
The first confirmation per month wins, and subsequent requests return the saved
row. Review trigger execution failures and avoid manually editing sheets during
confirmation. The triggering account needs spreadsheet permissions.

To send the launch announcement, set `DISTRIBUTION_LAUNCH_MESSAGE`, keep
`PUSH_DRY_RUN=true`, and run `sendDistributionLaunchNotice` from the GAS editor.
After checking the target count, set `PUSH_DRY_RUN=false` and run it once.
The process targets active registered LINE IDs regardless of `is_digital`;
recipients must be able to receive messages from the official LINE account.
Check `push_log` for errors. A failure after some chunks have been sent is not
automatically reversible; do not blindly rerun it or recipients may receive
duplicates.

The new actions all use POST JSON with `action` and `liff_token`. They return
`{ok:true,action,data}` or `{ok:false,action,error:{message,details}}`.
Actions: `member_self_get`, `family_invite_create`, `family_link` (`invite_code`),
`family_get`, `children_list`, `children_save` (`child_id` for edits, `name`,
`birth_date`, optional `kana`), `children_delete` (`child_id`), `distribution_list` (optional
`group`, `sort` = `kana_2nd` or `address`), and `distribution_confirm`
(`target_month`, optional `note`). Only masters may confirm; leaders can only
list their own group. Data for another group is never returned to a leader.

Attendance spreadsheet:

- `events` headers: `event_id`, `event_name`, `event_datetime`, `event_location`,
  `description`, `response_deadline`, `status`, `response_url`, `response_count`,
  `attending_count`, `absent_count`, `undecided_count`
- `answers` headers: `event_id`, `updated_at`, `member_name`, `group_name`,
  `answer`, `memo`, `line_id`
- Both tabs are in the spreadsheet configured by `SS_ATTENDANCE_ID`.
- Only events whose `status` is `受付中` accept answers. Links must include `?q=EVENT_ID`.
- Answers are upserted by `event_id` and `line_id`; member name and group are read from
  the `users` sheet in `SS_MEMBER_ID`.

Optional properties for multicast push:

- PUSH_MESSAGE_TEXT (required only for sendMulticastToFilteredMembers)
- PUSH_DRY_RUN (default: true)
- PUSH_REQUIRE_DIGITAL (default: true)
- PUSH_INCLUDE_ROLES (comma-separated, optional)
- PUSH_EXCLUDE_STATUSES (default: ng,suspended,blocked,inactive)
- PUSH_NOTIFICATION_DISABLED (default: false)
- DIALOG_TARGET_SHEET (default: users)
- HISTORY_SS_ID (optional, fallback: SS_MEMBER_ID)
- HISTORY_SHEET_NAME (default: line_send_history)

Webhook notes:

- If WEBHOOK_SECRET is set, configure LINE Developers webhook URL as:
   https://script.google.com/macros/s/XXXXX/exec?secret=YOUR_SECRET
- In GAS Web App, request headers may be unavailable depending on runtime/route.
   Keep LINE_SIGNATURE_VERIFY_REQUIRED=false unless you confirmed X-Line-Signature is readable.

Chat image notifications:

- Set `CHAT_IMAGE_FOLDER_ID` to the Drive folder ID, and authorize Drive access
  for the web app's execution account.
- Create an installable time-driven trigger for
  `processPendingChatImageNotifications`, running every minute. Create it using
  an account with access to the chat spreadsheet and permission to send LINE
  messages. Without this trigger, image notifications remain queued.
- Images received from the same user within 10 seconds are saved separately but
  sent as one administrator notification and one sender receipt. Notifications
  wait until the group is complete and the trigger runs, so they may be delayed
  by a minute or longer. Text notifications are unchanged.
- Pending notifications are stored in the `chat_image_notification_queue` tab
  of the chat spreadsheet. Do not edit that tab while notifications are pending.
  Failed sends are retried by the next trigger run; check `webhook_log` for
  `chat.image.queue.*`, `chat.admin.notify.error`, and
  `chat.sender.receipt.error`. A group that cannot finish image processing
  reports a processing failure after five minutes. If a send succeeds but its
  completion cannot be recorded, a retry can produce a duplicate notification.

Chat administrator images and authentication:

- Set `CHAT_ADMIN_LINE_LOGIN_CHANNEL_ID` to the LINE Login channel ID of the
  chat admin LIFF app (`2011489610` for the LIFF ID currently in
  `common/app-config.js`). The LIFF app must have the `profile` scope.
- Chat API requests verify the LINE access token and its channel with LINE,
  then check the verified user ID for `chat` permission in the users sheet.
  This applies regardless of `LIFF_TOKEN_VERIFY_ENABLED`. Set the property
  before deploying the updated web app or chat administration will be unavailable.
- Images in the configured `CHAT_IMAGE_FOLDER_ID` are returned to authorized
  administrators as Base64 and displayed in the chat screen without changing
  Drive sharing settings. JPEG, PNG, GIF, and WebP are supported. Images are
  loaded as they approach the visible area; loading errors are shown in the UI.
  Large images, network failures, or browser limitations can still prevent display.

Bookroom push notification notes:

- Reservation submit now sends a receipt message to applicant and approval request to admins.
- Admin approval/reject postback sends decision message to applicant.
- Required for these notifications:
   - LINE_CHANNEL_ACCESS_TOKEN must be valid (Messaging API channel token)
   - Member sheet must have alert column containing "bookroom" for admin rows
   - Applicant and admins must have friended the official LINE account

## Action mapping

GET:

- action=member_check
- action=bookroom_list
- action=notice_bootstrap&ym=YYYY-MM&user_id=LINE_USER_ID
- action=get_monthly_items&ym=YYYY-MM
- action=attendance_question&qid=EVENT_ID&uid=LINE_USER_ID

POST:

- action=bookroom_submit
- action=line_webhook
- action=attendance_answer
- action=member_profile_upsert
- action=member_self_get
- action=family_invite_create / family_link / family_get
- action=children_list / children_save / children_delete
- action=distribution_list / distribution_confirm
- action=log
- action=diagnostics_write

Diagnostics:

- GET `?action=diagnostics`
   - Returns runtime config flags and connectivity checks for bookroom/chat sheets.
   - Useful when reservation succeeds but webhook_log/push do not work.
- POST `{"action":"diagnostics_write","note":"manual test"}`
   - Writes a `diagnostics.manual` row to webhook_log to verify write path.

## Backward compatibility handled by router

- type=user&uid=... -> member_check
- GET without action -> bookroom_list
- qid=... -> attendance_question
- POST with events -> line_webhook
- POST with lineId + qid -> attendance_answer
- POST with date + room -> bookroom_submit

## Deployment notes

1. Create a standalone GAS project.
2. Copy all files in this folder into the project.
3. Set Script Properties.
4. Deploy as Web App with:
   - Execute as: User deploying the app
   - Who has access: Anyone
5. Replace each LIFF page GAS URL with the new single endpoint.

When updating an existing Web App, copying code into the editor does not update
the published version. In Deploy > Manage deployments, edit the existing Web App
deployment and select a new version, then deploy it. Confirm that its `/exec`
URL matches `SHARED_GAS_URL` in `common/app-config.js`. If the screen reports
that a required API is unavailable, an `Unknown POST action` response for
`member_self_get` indicates that the configured URL still serves an older
router, or points to a different GAS project. Do not fall back to the old
unauthenticated profile API.

## Library call (container-bound script)

You can call push from a bound script via library reference:

function onOpen() {
   SpreadsheetApp.getUi()
      .createMenu('LINE送信機能')
      .addItem('一括送信を実行', 'runPush')
      .addToUi();
}

function runPush() {
   var result = MainScript.sendMulticastToFilteredMembers();
   Logger.log(JSON.stringify(result));
}

Dialog flow (message input from UI) can call:

- MainScript.getTargetUsers()
- MainScript.executeLineMessage(targetIds, message, targetNames)
- MainScript.sendLineFromDialog(message)

## Trigger job

If chat matching is needed, set a time-driven trigger for runChatHistoryMatchJob.
