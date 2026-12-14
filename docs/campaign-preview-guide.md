# Campaign preview (Personal links and Public link)

Check a campaign before you go live. The old Test mode is gone: there is no Test status, no "Start test" button and no "Clear test data" button any more.

## Status of a campaign

Draft, then Live (ACTIVE). A live campaign can be Paused and resumed. Closed is final.

- Draft: nobody outside your company can open the link. People cannot order.
- Live: recipients can order.
- Paused: the link shows a paused page. Resume to go live again.
- Closed: the campaign has ended.

## Preview

On the campaign page of a Draft, Live or Paused campaign you see two buttons.

- **Open preview ↗** opens the recipient page in a new tab. The page shows a yellow bar: "Preview · nothing is ordered or sent · link works for 7 days".
- **Send me a preview** e-mails the preview to the address you signed in with. It never goes to a typed address and never to a recipient. The subject starts with "[Preview]" and the e-mail starts with a yellow note: "Preview only. Recipients get this e-mail after you activate the campaign." You can send at most 5 preview e-mails per campaign per hour.

While the campaign is a Draft, a box says "Check it before you go live".

Only members who may manage campaigns (permission redemption.manage) see and can use these buttons. The server checks this on every call.

## What a preview does and does not do

You can go through every step of the recipient page: choose items, enter a delivery address, review and submit. The same checks run as for a real request, so you see the same messages (limits, required address fields, unavailable items).

A preview never:

- creates an order or a request in your list,
- uses up a recipient's link or an e-mail address,
- reserves stock,
- e-mails anybody (no receipt, no approval notice).

The last page says: "Preview: this request was not saved. No stock was used, nothing will be shipped."

**Personal links:** the greeting uses the first name of the first recipient who is not revoked, or "Alex Sample" when the campaign has no recipients yet. No recipient e-mail or list is shown on the page.

**Public link:** the e-mail check (the 6-digit code) is skipped and shown as "skipped in preview". The captcha is not needed.

## The preview link

Each click on Open preview, and each preview e-mail, makes a new random link of the form `/redeem/?preview=…`. It works for 7 days. After that, or for any link that is unknown, the page says "This page is not available." A closed campaign has no preview.

The link is only a preview. The real link of your Public link, and the personal links of your recipients, work as before and are not changed.

## When it looks right

Click **Activate** on the campaign page. For Personal links, add your recipients, then send the invitations.

## Notes for Cyndi administrators

- The columns `orders.is_test` and `redemption_invites.is_test` stay in the database. Old test orders are still kept out of counts and lists and still cannot be shipped. Nothing creates new ones.
- A campaign that was in the old TEST status is read as Draft. Migration `0033_campaign_preview.sql` sets those campaigns to DRAFT and creates the table `redemption_previews` (a SHA-256 hash of each preview token, the campaign, the member who made it, and the 7-day expiry).
