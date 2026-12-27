import {firebaseConfig} from "./config.js";
const V = "https://www.gstatic.com/firebasejs/11.0.2/";
const {initializeApp} = await import(V + "firebase-app.js");
const A = await import(V + "firebase-auth.js");
const F = await import(V + "firebase-functions.js");

const app = initializeApp(firebaseConfig);
const auth = A.getAuth(app);
const functions = F.getFunctions(app, "asia-south1");
if (["localhost", "127.0.0.1"].includes(location.hostname)) {
  A.connectAuthEmulator(auth, "http://127.0.0.1:9099");
  F.connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}
export const $ = selector => document.querySelector(selector);
export const call = async (name, data) => (await F.httpsCallable(functions, name)(data)).data;
export const say = (message, bad = false) => { const el = $("#msg"); el.textContent = message; el.className = bad ? "bad" : ""; };
export const logout = () => A.signOut(auth);

// Runs a form handler with the button disabled, and shows errors.
export function onSubmit(selector, handler) {
  $(selector).addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target, button = event.submitter || form.querySelector("button");
    button.disabled = true; say("Please wait...");
    try { say(""); await handler(Object.fromEntries(new FormData(form)), form, button); }
    catch (error) { say(error.message, true); }
    finally { button.disabled = false; }
  });
}
// Shows #login or #panel. The server checks the role again on every request.
export function guard(roles, onReady) {
  onSubmit("#login", d => A.signInWithEmailAndPassword(auth, d.email, d.password));
  $("#logout").onclick = logout;
  A.onAuthStateChanged(auth, async user => {
    const claims = user ? (await user.getIdTokenResult(true)).claims : {};
    const allowed = roles.includes(claims.role) && (claims.role === "superAdmin" || claims.cafeId === cafeId);
    $("#login").hidden = !!user; $("#panel").hidden = !allowed; $("#logout").hidden = !user;
    if (user && !allowed) return say("This account has no access to this page", true);
    if (allowed) onReady(claims).catch(error => say(error.message, true));
  });
}
// /ETD-CafeOS/milk-cafe/staff/ -> "milk-cafe"
const parts = location.pathname.split("/").filter(p => p && p !== "index.html");
if (["admin", "staff"].includes(parts.at(-1))) parts.pop();
export const cafeId = parts.at(-1) || "";

// Table rows built with textContent, so customer input can never run as HTML.
export function rows(target, items) {
  $(target).replaceChildren(...items.map(cells => {
    const tr = document.createElement("tr");
    for (const cell of cells) { const td = document.createElement("td"); td.append(cell); tr.append(td); }
    return tr;
  }));
}
