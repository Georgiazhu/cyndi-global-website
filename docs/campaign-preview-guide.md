# Campaign preview (Personal links and Public link)

Check a campaign before you go live. The old Test mode is gone: there is no Test status, no "Start test" button and no "Clear test data" button any more.

## Status of a campaign

Draft, then Live (ACTIVE). A live campaign can be Paused and resumed. Closed is final.

- Draft: nobody outside your company can open the link. People cannot order.
- Live: recipients can order.
- Paused: the link shows a paused page. Resume to go live again.
- Closed: the campaign has ended.

## Preview

On the campaign page of a Draft, Live or Paused campaign you see the preview button first in the row.
- **Personal links:** in a Draft the row is **Open preview ↗**, **Send me a preview**, **Activate**, **Edit**, **Close**. In a Live or Paused campaign, Pause or Resume takes the place of Activate.
- **Public link:** there is no **Send me a preview**. In a Draft the row is **Open preview ↗**, **Activate**, **Edit**, **Update link**, **Close**. In a Live or Paused campaign, Pause or Resume takes the place of Activate. A Public link sends no e-mail to the requester or to you at this stage, so there is nothing to e-mail as a preview. The server refuses a preview e-mail for a Public link with "Preview e-mails are for Personal links only."
- **Open preview ↗** opens the recipient page in a new tab. The page shows a yellow bar: "Preview · nothing is ordered or sent · link works for 7 days".
- **Send me a preview** (Personal links only) e-mails the preview to the address you signed in with. It never goes to a typed address and never to a recipient. The subject starts with "[Preview]" and the e-mail starts with a yellow note: "Preview only. Recipients get this e-mail after you activate the campaign." You can send at most 5 preview e-mails per campaign per hour. An e-mail that the mail service refuses does not count, and its link is deleted.
While the campaign is a Draft, a box says "Check it before you go live". For a Public link it reads: "Open the preview to check the request page. Nothing is ordered. When it looks right, click Activate."
Only members who may manage campaigns (permission redemption.manage) see and can use these buttons. The server checks this on every call. **Open preview** can be used at most 20 times per campaign per hour.

## E-mail preview in the Personal links form

On step 1 (Basics) of a new or edited Personal links campaign, the right column shows an **E-mail preview** card. Click **✉ Preview e-mail** under the message and sign-off fields to see the invitation as recipients will get it: To, Subject and the e-mail itself. Click it again to show the current values. It never refreshes by itself, and the button label does not change.

The server builds the e-mail with the same code that sends it. The greeting is the first name of the first recipient who is not revoked (when you edit a campaign that has recipients), otherwise "Alex Sample". The button in the e-mail does nothing in the preview. Nothing is saved or sent, and no preview link is made. The text limits are the same as when you save. You can preview 30 times per hour. Step 2 and the Review step show the Summary. The Public link form has no e-mail preview.

## What a preview does and does not do

You can go through every step of the recipient page: choose items, enter a delivery address, review and submit. The same checks run as for a real request, so you see the same messages: required address fields, unavailable items, the limit per person, the limit of orders and units of the whole campaign, and an address that already has a request. A preview of a full campaign says so, like a recipient would be told.

A preview never:

- creates an order or a request in your list,
- uses up a recipient's link or an e-mail address,
- reserves stock,
- e-mails anybody (no receipt, no approval notice).

The one thing a preview request does write is the anti-abuse counter of the public page: a count of requests per visitor address and hour, the same counters every visit to a recipient page uses. They hold no names or e-mail addresses and are not part of any campaign.

The last page says: "Preview: this request was not saved. No stock was used, nothing will be shipped."

**Personal links:** the greeting uses the first name of the first recipient who is not revoked, or "Alex Sample" when the campaign has no recipients yet. No recipient e-mail or list is shown on the page. The preview submits as that first recipient, so once that person has ordered, the preview says "This link has already been redeemed", the same as their own link. Nothing about that recipient is changed.

**Public link:** the e-mail check (the 6-digit code) is skipped and shown as "skipped in preview". The captcha is not needed.

## The preview link

Each click on Open preview, and each Personal links preview e-mail, makes a new random link of the form `/redeem/?preview=…`. It works for 7 days. After that, or for any link that is unknown, the page says "This page is not available." A closed campaign has no preview.

The page follows the end date of the campaign: after the end date a preview shows "This offer has ended.", like the real link, and Open preview and Send me a preview (Personal links) are refused with "This campaign has ended, so it has no preview.".
A preview link also stops working when the member who made it is no longer an active member of your company with the permission to manage campaigns. It then shows "This page is not available.".
The link is only a preview. The real link of your Public link, and the personal links of your recipients, work as before and are not changed.

## When it looks right

Click **Activate** on the campaign page. For Personal links, add your recipients, then send the invitations.

## Notes for Cyndi administrators

- The columns `orders.is_test` and `redemption_invites.is_test` stay in the database. Nothing creates new test rows. Old test rows (`is_test = 1`) are kept out of every count and list a client sees (request counts, waiting-for-approval count and queue, recipients, units used), are never mailed (send, resend, reminder), and still cannot be shipped.
- A campaign that was in the old TEST status is read as Draft. Migration `0033_campaign_preview.sql` does three things for those campaigns: it deletes their old test orders, claims, stock lines and test recipients (the same as the old "Clear test data" button did), it gives every real recipient that a test order had used a new link and the state "not sent, not redeemed", and it sets the campaign to DRAFT. It also creates the table `redemption_previews` (a SHA-256 hash of each preview token, the campaign, the member who made it, and the 7-day expiry) and its indexes. Real orders and recipients are never deleted, and a campaign in any other status is not touched. A second run changes nothing.
- The staff list of campaigns also reads a leftover TEST status as Draft.
