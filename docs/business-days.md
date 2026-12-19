# Branch business days

## Enable one branch

1. Sign in as owner and select Masters > Business Day. Check the branch name.
2. Select Require manual day opening, choose the automatic closing time in IST and optionally enter a closing report address. The default time is 03:00. Use branches with IST outlets.
3. Save between services. Transactions pause immediately. Check the proposed date, then choose Start business day. The first opening uses the current calendar date, so enable before the first overnight service begins.
4. Under Branch logins & permissions, grant Start business day and Close business day separately to trusted staff. Previous-day bar counts require the correction permission and applicable bar permissions.

## During service

Select a single branch and use Manage day to check its status. The date stays with that branch until closing. A day started for 19 December with a 03:00 cutoff includes transactions at 02:59 on 20 December. At 03:00 new transactions are blocked. Reports and setup remain available.

Review pending orders, KOTs, unpaid bills and bar drafts before closing. Confirm the physical bar count separately. Automatic closure does not estimate consumption or settle bills. Closing early is allowed. After closing, use Start business day to begin the next date, even before 03:00. Its deadline follows the new business date. Check the date carefully because closed days cannot be reopened through this screen.

A bill issued on the 19th and paid during the next business day appears on the 19th in issuance reports. Collections and settled sales use the payment day. Actual timestamps remain available. For an administrator reset, orders and their linked transactions follow the order date.

## Administrator transaction reset

Preview the selected dates across all branches before confirming. Reset removes matching open and closed days, day start and close events and queued closing reports. It preserves branch configuration, master records, the platform reset audit and history outside the range. A deleted active day pauses posting until staff start a day again. The next opening follows the usual date rules. Clearing today allows a fresh start today if no later business day is recorded. Reset does not enable backdating or recall emails already sent.

## Closing report

The optional closing address replaces the scheduled branch sales email while manual opening is enabled. Leaving it blank turns off automatic closing emails for that branch. Configure SMTP on the server. Check the last 30 sessions under Business Day for opening, closing and mail status.

The report captures the balances posted at close. Unconfirmed counter balances exclude drafts. Corrections after closing do not revise mail already sent. A failed SMTP send is retried up to twice, at least five minutes apart. Changing the address cancels pending and failed deliveries to the previous address.
