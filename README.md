# ETD CafeOS (milestone 1, not yet production ready)

## Works (tested with an in-memory fake database, not yet on real Firebase or in a browser)
Super Admin: create cafe, list, change plan/expiry/status, add or deduct credits.
Cafe Admin: latest 100 customers, add/remove staff (plan limit), basic stats.
Customer: register (18+), welcome coupon (12 hours). Staff: verify and redeem.

## Not built yet
30-day and birthday coupons, WhatsApp, leaderboard, analytics, mini-games, visit entry without a coupon,
QR scanning, password reset/change screen, minimum bill/max discount settings screen, private coupon link,
App Check, MFA, backups, edit/delete cafe, the blueprint's extra sub-routes.

## Setup
1. Create a Firebase project. Enable Authentication (Email/Password) and Firestore (asia-south1).
2. In Authentication settings, turn OFF "Enable create (sign-up)".
3. Paste the web config into `assets/js/config.js`.
4. `cd functions && npm install && npm test`
5. `npx firebase-tools login`, then `npx firebase-tools deploy --project YOUR_ID` (needs Blaze plan).
6. Create your own user in the Firebase console, then from `functions`:
   `gcloud auth application-default login` and `node ../scripts/set-super-admin.js YOUR_ID you@example.com`
7. Push to GitHub repo `ETD-CafeOS`, enable Pages (main branch, root).
8. Open `/admin/`, create a cafe, then `node scripts/new-cafe.js <cafe-id>` and push (milk-cafe already exists).

## Local testing
`npx firebase-tools emulators:start --project demo-cafeos` and serve this folder with
`python -m http.server 5500`. On localhost the site uses the emulators (`config.js` projectId must be `demo-cafeos`).
