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

In Masters > Business Day, choose a branch and enable Send closing reports by email. Enter up to five comma-separated recipients and save. Use Send test email to check the saved addresses. The test sends a short message without sales data. SENT means the SMTP server accepted the message. Check the inbox and spam folder to confirm delivery.

V68 retires the separate scheduled sales email. Existing Business Day recipients take priority. A branch with no closing address inherits its previous Day-End Email addresses. Check the email switch and enable manual opening before relying on closing reports. The former fixed schedule no longer sends email.

Manual and automatic closing queue the Cash Sheet and Stock Report workbooks together. Cash Sheet includes open bills for that date and paid bills by settlement date. Payments and collections exclude pending amounts. Stock separates Kitchen, Main Bar and Bar Counter. Same-day opening entries appear in adjustments. Counter balances exclude drafts and mark unconfirmed counts.

The last 30 sessions show delivery status. SMTP failures retry twice at five-minute intervals. Owners can retry failed reports from history. If a snapshot could not be prepared at close, retry builds it from the records then available. Changing recipients or disabling reports cancels queued and failed deliveries. Pre-upgrade messages already queued keep their original text format.
