# ETD CafeOS (milestone 1, not yet production ready)

## Works (tested with an in-memory fake database, not yet on real Firebase or in a browser)
Super Admin: create cafe, list, change plan/expiry/status, add or deduct credits.
Super Admin: per-cafe overview (customers, coupons, staff, credits, activity).
Cafe Admin: latest 100 customers, add/remove staff (plan limit), basic stats.
Customer: register, welcome coupon (12 hours). Staff: verify and redeem.

## Not built yet
30-day and birthday coupons, WhatsApp, leaderboard, analytics, mini-games, visit entry without a coupon,
QR scanning, password reset/change screen, minimum bill/max discount settings screen, private coupon link,
App Check, MFA, backups, edit/delete cafe, the blueprint's extra sub-routes.

## Setup
1. Create a Firebase project. Enable Authentication (Email/Password) and Firestore (asia-south1).
2. In Authentication settings, turn OFF "Enable create (sign-up)".
3. Paste the web config into `liveConfig` in `assets/js/config.js`.
4. `cd functions && npm install && npm test`
5. `npx firebase-tools login`, then `npx firebase-tools deploy --project YOUR_ID` (needs Blaze plan).
6. Create your own user in the Firebase console, then from `functions`:
   `gcloud auth application-default login` and `node ../scripts/set-super-admin.js YOUR_ID you@example.com`
7. Push to GitHub repo `ETD-CafeOS`, enable Pages (main branch, root).
8. Open `/admin/`, create a cafe, then `node scripts/new-cafe.js <cafe-id>` and push (milk-cafe already exists).

## Local testing
`npx firebase-tools emulators:start --project demo-cafeos` and serve this folder with
`python -m http.server 5500`. On localhost the site uses the emulators (it always uses the `demo-cafeos` project).
Going live: follow `docs/GO-LIVE.md`.

## Security notes and known limits (Milestone 1)
- Roles: only Staff can verify or redeem. A cafe owner who serves at the counter needs a separate staff account.
- No age restriction. India's DPDP children's consent duty is expected to apply from about May 2027. Get legal advice before then.
- Phone numbers are not verified. Staff compare the last 4 digits at redemption; this is a weak check.
- Anyone can learn whether a number is registered at a cafe (limited to 5 tries per number per hour).
- IP limits can be bypassed by changing IP. No App Check, MFA or forced password change yet.
- A disabled Super Admin or a changed role stays in the login token for up to 1 hour.
- Audit logs cannot be written by browsers, but a project owner can edit them. Failed attempts are not logged.
- Add a Firestore TTL policy on rateLimits.expireAt to delete old counters.
- Real concurrency test: `cd functions && npm run test:emulator` (never run yet).

## Milestone 2
- Password change and reset (on the emulator the reset link is printed in the emulator terminal).
  Password changes happen in Firebase Auth and are not in the audit log. No forced change on first login.
- Coupon limits (minimum bill, maximum discount), fixed on each coupon when issued.
- Customer QR code with PNG download (assets/js/vendor/qrcode.js, qrcode-generator, MIT licence).
- ETD_08 style theme.

## 30-day loyalty coupon
- Both plans. 5/7/10/15% at 50/25/20/5 odds, valid 48 hours. Daily job at 10:00 IST, or the Super Admin button.
- No automatic messages. The customer sees it by opening the cafe page on the same phone and browser used to
  register; Cafe Admin sees active ones with phone and consent. Clearing browser data loses that access.
- Customers registered before this change get no loyalty coupon (they have no due date).
- Local test: Emulator UI (port 4000) > Firestore > a customer > set nextLoyaltyAt to 1 > press the button.

## Birthday coupon
- Main plan only. 20/22/25% at 50/30/20 odds, valid 48 hours, once per calendar year, issued by the same daily job.
- 29 February is celebrated on 28 February in other years. No automatic WhatsApp message.
- Only customers registered at least 30 days earlier qualify, because the birth date is self-declared.
- Local test: in the Emulator UI set the customer's createdAt to 1 (number), then run the job.
- A customer who registers on their birthday after the 10:00 job does not get it unless the job is run again that day.

## Visits and analytics
- One verified visit per customer per IST day, from a redemption or from staff entering the phone number.
- Main plan: returning % (more than one visit, out of all registered customers) and top 5 for the calendar
  week (from Monday), month and year. The public page shows only "First L." and counts, cached 5 minutes.
- Staff are trusted to record only real visits; entries are in the audit log.
- Analytics reads all visits of a cafe each time. Fine for a pilot, needs stored counters at larger scale.
- `npm.cmd run test:emulator` runs the emulator test in one command.

## Branding, history, settings, mock WhatsApp
- Cafe Admin: colour, tagline, small logo (stored in Firestore), per-customer visit and coupon history.
- Super Admin: platform settings (credits per message, website contact), all activity, delete a suspended cafe.
  Deleting removes data and accounts permanently; audit logs stay. Delete the cafe's folder by hand.
- WhatsApp is MOCK ONLY and works only on the emulator. Nothing is sent and nothing is charged on a live site.
  Meta signup, templates, webhooks and real sending are not built.
- Customers can stop or allow offers on the phone they registered with. There is no other opt-out route yet.
