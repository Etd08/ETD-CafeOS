// Run from the functions folder after: gcloud auth application-default login
// node ../scripts/set-super-admin.js PROJECT_ID you@example.com
const path = require("node:path");
const load = name => require(require.resolve(name, {paths: [path.join(__dirname, "../functions")]}));
const {initializeApp} = load("firebase-admin/app"), {getAuth} = load("firebase-admin/auth"), {getFirestore} = load("firebase-admin/firestore");
const [projectId, email] = process.argv.slice(2);
if (!email) throw new Error("Usage: node set-super-admin.js PROJECT_ID EMAIL");
initializeApp({projectId});
getAuth().getUserByEmail(email)
  .then(async u => {
    await getAuth().setCustomUserClaims(u.uid, {role: "superAdmin"});
    await getFirestore().collection("auditLogs").add({by: "setup-script", action: "grantSuperAdmin", details: {uid: u.uid}, at: Date.now()});
  })
  .then(() => console.log("Super Admin set. Log out and log in again."));
