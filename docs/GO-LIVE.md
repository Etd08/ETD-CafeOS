# Go live (pilot)

Cost: Cloud Functions need the Blaze plan (a billing card). Small pilot usage is often within the free
quota, but it is not guaranteed. A budget alert only emails you, it does not stop charges.
Pilot with your own test numbers first. Do not add real customers yet.

## 1. Firebase console (console.firebase.google.com)
1. Create a project. Note the Project ID.
2. Upgrade to Blaze. In Google Cloud Billing > Budgets, add a small budget alert.
3. Authentication > Sign-in method: enable Email/Password.
4. Authentication > Settings > User actions: turn OFF "Enable create (sign-up)".
5. Authentication > Settings > Authorized domains: add `etd08.github.io`.
6. Firestore Database > Create database > production mode > location asia-south1.
7. Project settings > Your apps > Web app: copy the config.

## 2. Code
Paste the config into `liveConfig` in `assets/js/config.js`, then commit and push to `master`.

## 3. Deploy the backend (PowerShell, project folder)
    cd functions
    npm.cmd install
    cd ..
    npx.cmd firebase-tools@14 login
    npx.cmd firebase-tools@14 deploy --project YOUR_PROJECT_ID
If it offers an artifact cleanup policy, accept it.

## 4. Super Admin
1. Console > Authentication > Add user (strong password).
2. Install the Google Cloud CLI, then:
    gcloud auth application-default login
    cd functions
    node ..\scripts\set-super-admin.js YOUR_PROJECT_ID you@example.com
Never download a service account key into the project folder.

## 5. Firestore clean-up rule
Google Cloud console > Firestore > Time-to-live: collection group `rateLimits`, field `expireAt`.

## 6. GitHub Pages
Repo Settings > Pages > Deploy from a branch > `master`, `/ (root)`.
Site: https://etd08.github.io/ETD-CafeOS/
GitHub Pages is not meant for running a commercial SaaS. Read its terms before charging cafes.

## 7. Test on your phone
Super Admin creates `milk-cafe` > Cafe Admin adds staff and downloads the QR > scan it, register >
Staff redeems. Also check: staff cannot open the admin page, and password reset email arrives.
