import {liveConfig} from "./config.js";
const V = "https://www.gstatic.com/firebasejs/11.0.2/";
const {initializeApp} = await import(V + "firebase-app.js");
const A = await import(V + "firebase-auth.js");
const F = await import(V + "firebase-functions.js");

const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
if (!isLocal && !liveConfig) {
  document.querySelector("#msg").textContent = "This site is not set up yet.";
  throw new Error("Paste your Firebase web config into assets/js/config.js");
}
const app = initializeApp(isLocal ? {apiKey: "demo-key", authDomain: "demo-cafeos.firebaseapp.com", projectId: "demo-cafeos", appId: "demo"} : liveConfig);
const auth = A.getAuth(app);
const functions = F.getFunctions(app, "asia-south1");
if (isLocal) {
  A.connectAuthEmulator(auth, "http://127.0.0.1:9099");
  F.connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}
export const $ = selector => document.querySelector(selector);
export const call = async (name, data) => (await F.httpsCallable(functions, name)(data)).data;
export const say = (message, bad = false) => { const el = $("#msg"); el.textContent = message; el.className = bad ? "bad" : ""; };
export const logout = () => A.signOut(auth);
export const termsText = (t = {}) => [t.minBill ? `Minimum bill Rs ${t.minBill}` : "", t.maxDiscount ? `Maximum discount Rs ${t.maxDiscount}` : ""].filter(Boolean).join(". ");

const AUTH_ERRORS = {"auth/invalid-credential": "Wrong email or password", "auth/wrong-password": "Wrong password",
  "auth/too-many-requests": "Too many attempts. Please wait a few minutes.", "auth/weak-password": "Choose a stronger password",
  "auth/network-request-failed": "No connection. Check the internet and try again.", "auth/invalid-email": "Enter a valid email"};
const friendly = error => AUTH_ERRORS[error.code] || error.message;

// Adds "Forgot password" to the login form and a "Change password" box for logged in users.
function passwordTools() {
  const forgot = document.createElement("button");
  forgot.type = "button"; forgot.className = "link"; forgot.textContent = "Forgot password?";
  forgot.onclick = async () => {
    const email = $("#login [name=email]").value.trim();
    if (!email) return say("Type your email first", true);
    try { await A.sendPasswordResetEmail(auth, email); }
    catch (error) { if (error.code !== "auth/user-not-found") return say(friendly(error), true); }
    say("If an account exists for that email, a reset link has been sent."); // same reply either way
  };
  $("#login").append(forgot);
  const box = document.createElement("details");
  box.id = "account"; box.hidden = true;
  box.innerHTML = `<summary>Change password</summary><form id="password">
<label>Current password<input name="current" type="password" required autocomplete="current-password"></label>
<label>New password (10+ characters)<input name="next" type="password" minlength="10" required autocomplete="new-password"></label>
<label>Repeat new password<input name="again" type="password" minlength="10" required autocomplete="new-password"></label>
<button>Change password</button></form>`;
  $("#logout").before(box);
  onSubmit("#password", async (d, form) => {
    if (d.next !== d.again) throw new Error("New passwords do not match");
    const user = auth.currentUser;
    await A.reauthenticateWithCredential(user, A.EmailAuthProvider.credential(user.email, d.current));
    await A.updatePassword(user, d.next);
    form.reset(); box.open = false; say("Password changed");
  });
}

// Runs a form handler with the button disabled, and shows errors.
export function onSubmit(selector, handler) {
  $(selector).addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target, button = event.submitter || form.querySelector("button");
    button.disabled = true; say("Please wait...");
    try { say(""); await handler(Object.fromEntries(new FormData(form)), form, button); }
    catch (error) { say(friendly(error), true); }
    finally { button.disabled = false; }
  });
}
// Shows #login or #panel. The server checks the role again on every request.
export function guard(roles, onReady) {
  onSubmit("#login", d => A.signInWithEmailAndPassword(auth, d.email, d.password));
  passwordTools();
  $("#logout").onclick = logout;
  A.onAuthStateChanged(auth, async user => {
    const claims = user ? (await user.getIdTokenResult(true)).claims : {};
    const allowed = roles.includes(claims.role) && (claims.role === "superAdmin" || claims.cafeId === cafeId);
    $("#login").hidden = !!user; $("#account").hidden = !user; $("#panel").hidden = !allowed; $("#logout").hidden = !user;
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

// Customer of the Week, Month and Year as three short lists.
export function showLeaders(target, data) {
  $(target).replaceChildren(...[["week", "This week"], ["month", "This month"], ["year", "This year"]].flatMap(([key, title]) => {
    const heading = document.createElement("h3"); heading.textContent = title;
    const list = document.createElement("ol");
    for (const c of data[key]) { const li = document.createElement("li"); li.textContent = `${c.name} - ${c.visits} visit${c.visits > 1 ? "s" : ""}`; list.append(li); }
    if (!data[key].length) { const li = document.createElement("li"); li.textContent = "No visits yet"; list.append(li); }
    return [heading, list];
  }));
}

// Cafe colour and logo. Button text switches to dark or light so it stays readable.
export function applyBrand(branding = {}) {
  if (!/^#[0-9a-f]{6}$/i.test(branding.accent || "")) return;
  const light = c => { const [r, g, b] = c.map(v => v / 255).map(v => v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  let rgb = [1, 3, 5].map(i => parseInt(branding.accent.slice(i, i + 2), 16));
  // The page is dark, so a dark cafe colour is lightened until it can be read as text.
  while (light(rgb) < 0.25) rgb = rgb.map(v => Math.ceil(v + (255 - v) * 0.1));
  const dark = light(rgb) > 0.18;
  document.documentElement.style.setProperty("--accent", `rgb(${rgb.join(",")})`);
  document.documentElement.style.setProperty("--on-accent", dark ? "#100d20" : "#ffffff");
}
export function tiles(target, items) {
  $(target).replaceChildren(...items.map(([label, value]) => {
    const box = document.createElement("div"), big = document.createElement("strong"), small = document.createElement("span");
    big.textContent = value; small.textContent = label; box.append(big, small); return box;
  }));
}
// Jump buttons for long dashboards, built from the section headings.
export function sectionNav(target) {
  $(target).replaceChildren(...[...document.querySelectorAll("#panel [data-tab]")].filter(s => !s.hidden).map(section => {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = section.dataset.tab;
    button.onclick = () => section.scrollIntoView({behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
    return button;
  }));
}
