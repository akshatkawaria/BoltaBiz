# WhatsApp reminders

## What BoltaBiz does today (Phase 4)

BoltaBiz **prepares** payment reminders. It does **not send** anything.

1. From a reminder (Udhaar → Reminders) or a customer's page, the owner or staff opens
   **Prepare WhatsApp reminder**.
2. BoltaBiz drafts a polite message in Hindi or English. The draft includes the business name, the
   customer's name, the bill number(s), the amount pending and the due date. A missing due date is
   written as "due date not set" and is never invented. The total is shown when an advance makes it
   differ from the bill. Wording is neutral: no threats, penalties or legal language.
3. The owner reviews and edits the text. **Open in WhatsApp** then opens WhatsApp's official
   click-to-chat link, `https://wa.me/<91XXXXXXXXXX>?text=<message>`, in WhatsApp on their own phone
   or computer. They decide whether to send it.
4. BoltaBiz records only what it can know:
   - `WHATSAPP_OPENED`: the link was opened, with the final text.
   - `WHATSAPP_PREPARED`: "Save as prepared" was pressed.

   It never records or shows "sent" or "delivered".

**Phone numbers.** Only Indian mobile numbers are accepted. A valid number has 10 digits starting
with 6–9, and may be written as `98765 43210`, `098765…`, `91…` or `+91…` with spaces, dashes or
brackets. Landlines, other countries and malformed numbers are rejected rather than guessed, so a
link never opens a chat with the wrong person.

**Consent and opt-out.**

- Anyone can record that a customer does not want WhatsApp reminders (`PATCH
/udhaar/whatsapp/parties/:id {optOut: true, reason}`). Preparation and recording are then
  blocked.
- Only the owner can turn reminders back on, or record that the customer agreed to
  business-initiated WhatsApp messages (`optIn: true` sets `whatsappOptInAt`).
- Click-to-chat does not need the recorded opt-in, because the owner sends each message manually
  from their own WhatsApp. Any future automated sending must require it.

**API.**

| Method | Path                                                 | Notes                                                                        |
| ------ | ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| GET    | `/udhaar/whatsapp/draft?partyId&billId?&lang=hi\|en` | Facts, message, click-to-chat link; `blockedReason` if it cannot be prepared |
| POST   | `/udhaar/whatsapp/record`                            | `{partyId, event: PREPARED\|OPENED, message, billId?, reminderId?}`          |
| PATCH  | `/udhaar/whatsapp/parties/:id`                       | `{optOut?, optIn?, reason?}`                                                 |

`blockedReason` can be:

- `OPTED_OUT`
- `NO_PHONE`
- `INVALID_PHONE`
- `NOTHING_DUE`: the customer owes nothing, for example because an advance covers it.

## Automated sending: what the Meta WhatsApp Business Platform requires

Automated reminders, sent by BoltaBiz without the owner pressing send, would have to use Meta's
**WhatsApp Business Platform (Cloud API)**. Unofficial automation of the WhatsApp or WhatsApp
Business apps (web scraping, "WhatsApp Web" bots) is against WhatsApp's terms and must not be used.

Before anything could be sent, the following would be needed. Check Meta's current documentation
before building this, because requirements, pricing and limits change.

- **Accounts:**
  - A Meta Business account (business verification is typically needed to scale beyond trial
    limits).
  - A WhatsApp Business Account.
  - A phone number registered to the platform. A number in use on the WhatsApp app must be migrated
    or a new one used.
  - An approved display name.
- **Credentials:**
  - A long-lived system-user access token and the _phone number ID_, kept in the server's
    environment only. Never put them in the repository, the web app or the logs.
  - Webhook verification and an app secret, if status webhooks are added.
- **Templates:**
  - Business-initiated messages outside the 24-hour customer-service window must use
    **pre-approved message templates**. A payment reminder would be a _utility_ template with
    variables such as name, amount, bill and due date, in Hindi and English.
  - Free text is only allowed within 24 hours of the customer's last message.
- **Consent:**
  - The customer must have **opted in** to receive WhatsApp messages from the business.
  - Opt-out requests must be honoured promptly.
  - BoltaBiz stores `whatsappOptInAt` / `whatsappOptOut` for this.
- **Pricing and limits:**
  - Template messages are charged by Meta, by category and country.
  - New numbers have messaging limits that rise with quality.
  - A low quality rating, for example from customers blocking the number, can restrict sending.
- **Delivery status:**
  - The send API only confirms that Meta _accepted_ a request.
  - "Sent", "delivered" and "read" arrive later through **webhooks**. Only those could justify
    showing a delivered status.
- **Data protection:**
  - Customer names, phone numbers and amounts are personal data. India's Digital Personal Data
    Protection Act, 2023 applies.
  - Keep only what is needed, explain its use to customers, and honour deletion and opt-out
    requests.

## Foundation in the code (disabled)

`apps/api/src/modules/whatsapp/cloudApi.ts` is a small Cloud API client that can send one approved
template. It is **disabled by default and not wired to any route, scheduler or environment
variable**. It:

- refuses unless explicitly `enabled` with a phone number ID, token and API version;
- refuses opted-out recipients and recipients without a recorded opt-in;
- refuses numbers that are not valid Indian mobiles;
- returns only `ACCEPTED` (never "delivered");
- never includes the token in errors.

It is covered by mock tests (`apps/api/test/unit/whatsapp-cloud-api.test.ts`) that use a fake
`fetch`. No real request or credential is used.

Turning it on would need:

- approved templates;
- server configuration for the credentials;
- a sending job that respects reminders, opt-out and consent;
- status webhooks;
- an explicit owner setting;
- a review of the points above.
