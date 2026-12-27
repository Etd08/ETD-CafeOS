// Run from the functions folder after: gcloud auth application-default login
// node ../scripts/set-super-admin.js PROJECT_ID you@example.com
const path = require("node:path");
const load = name => require(require.resolve(name, {paths: [path.join(__dirname, "../functions")]}));
const {initializeApp} = load("firebase-admin/app"), {getAuth} = load("firebase-admin/auth");
const [projectId, email] = process.argv.slice(2);
if (!email) throw new Error("Usage: node set-super-admin.js PROJECT_ID EMAIL");
initializeApp({projectId});
getAuth().getUserByEmail(email)
  .then(u => getAuth().setCustomUserClaims(u.uid, {role: "superAdmin"}))
  .then(() => console.log("Super Admin set. Log out and log in again."));
