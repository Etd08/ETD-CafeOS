"use strict";
const {randomBytes, createHash} = require("node:crypto");
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {setGlobalOptions} = require("firebase-functions/v2");
const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore} = require("firebase-admin/firestore");
const L = require("./logic");

initializeApp();
const db = getFirestore();
setGlobalOptions({region: "asia-south1", maxInstances: 5});

const RESERVED = ["admin","assets","functions","templates","scripts","docs","login","register"];
const fail = (code, message) => { throw new HttpsError(code, message); };
const text = (value, label, max = 60) => {
  const out = String(value || "").trim();
  if (!out || out.length > max) fail("invalid-argument", `${label} is required (max ${max} characters)`);
  return out;
};
const slugOf = value => {
  const slug = String(value || "");
  if (!/^[a-z0-9][a-z0-9-]{2,30}$/.test(slug) || RESERVED.includes(slug)) fail("invalid-argument", "Invalid cafe ID");
  return slug;
};
const sha = value => createHash("sha256").update(value).digest("hex");
const cafeRef = id => db.collection("cafes").doc(id);

// Role comes from the signed login token, never from the request body.
function need(request, ...roles) {
  const token = request.auth && request.auth.token;
  if (!token) fail("unauthenticated", "Please log in");
  if (!roles.includes(token.role)) fail("permission-denied", "Not allowed");
  return {uid: request.auth.uid, role: token.role, cafeId: token.cafeId};
}
const ownCafe = (user, requested) => user.role === "superAdmin" ? slugOf(requested) : user.cafeId;

// Disabled or deleted accounts keep a valid token for up to 1 hour, so check the record too.
async function needActiveMember(user, cafeId) {
  const snap = await cafeRef(cafeId).collection("staff").doc(user.uid).get();
  if (!snap.exists || snap.data().active !== true) fail("permission-denied", "Account disabled");
}
async function liveCafe(cafeId) {
  const snap = await cafeRef(cafeId).get();
  if (!L.isActive(snap.data(), Date.now())) fail("failed-precondition", "This cafe is not active right now");
  return snap.data();
}
const audit = (batch, user, action, cafeId, details = {}) =>
  batch.set(db.collection("auditLogs").doc(), {by: user.uid, action, cafeId, details, at: Date.now()});

async function rateLimit(key, limit) {
  const ref = db.collection("rateLimits").doc(sha(key + Math.floor(Date.now() / L.HOUR)));
  await db.runTransaction(async tx => {
    const count = (await tx.get(ref)).data()?.count || 0;
    if (count >= limit) fail("resource-exhausted", "Too many attempts. Try again later.");
    tx.set(ref, {count: count + 1});
  });
}
async function newAccount(data, claims) {
  const email = text(data.email, "Email", 100);
  const password = String(data.password || "");
  if (password.length < 10) fail("invalid-argument", "Password needs at least 10 characters");
  let user;
  try { user = await getAuth().createUser({email, password}); }
  catch (error) { fail("invalid-argument", error.code === "auth/email-already-exists" ? "Email already in use" : "Invalid email or password"); }
  await getAuth().setCustomUserClaims(user.uid, claims);
  return {uid: user.uid, email};
}

exports.createCafe = onCall(async request => {
  const user = need(request, "superAdmin");
  const d = request.data || {};
  const cafeId = slugOf(d.cafeId);
  const name = text(d.name, "Cafe name");
  if (!L.PLANS[d.plan]) fail("invalid-argument", "Plan must be trial or main");
  const expiresAt = Date.parse(d.expiresOn + "T23:59:59+05:30");
  if (!(expiresAt > Date.now())) fail("invalid-argument", "Expiry date must be in the future");
  try { await cafeRef(cafeId).create({name, plan: d.plan, expiresAt, suspended: false, credits: 0, settings: {}, createdAt: Date.now()}); }
  catch { fail("already-exists", "Cafe ID already exists"); }
  let admin;
  try { admin = await newAccount(d, {role: "cafeAdmin", cafeId}); }
  catch (error) { await cafeRef(cafeId).delete(); throw error; }
  const batch = db.batch();
  batch.set(cafeRef(cafeId).collection("staff").doc(admin.uid), {email: admin.email, role: "cafeAdmin", active: true});
  audit(batch, user, "createCafe", cafeId, {plan: d.plan});
  await batch.commit();
  return {cafeId};
});

exports.listCafes = onCall(async request => {
  need(request, "superAdmin");
  const snap = await db.collection("cafes").limit(200).get();
  return snap.docs.map(doc => ({cafeId: doc.id, ...doc.data()}));
});

exports.updateCafe = onCall(async request => {
  const user = need(request, "superAdmin");
  const d = request.data || {};
  const cafeId = slugOf(d.cafeId);
  const change = {};
  if (d.plan !== undefined) { if (!L.PLANS[d.plan]) fail("invalid-argument", "Bad plan"); change.plan = d.plan; }
  if (d.suspended !== undefined) change.suspended = d.suspended === true;
  if (d.expiresOn) {
    change.expiresAt = Date.parse(d.expiresOn + "T23:59:59+05:30");
    if (!Number.isFinite(change.expiresAt)) fail("invalid-argument", "Bad date");
  }
  const delta = Number(d.creditChange || 0);
  if (!Number.isInteger(delta) || Math.abs(delta) > 1000000) fail("invalid-argument", "Credits must be a whole number");
  await db.runTransaction(async tx => {
    const cafe = (await tx.get(cafeRef(cafeId))).data();
    if (!cafe) fail("not-found", "Cafe not found");
    if (delta) {
      const balance = cafe.credits + delta;
      if (balance < 0) fail("failed-precondition", "Balance cannot go below zero");
      change.credits = balance;
      tx.set(cafeRef(cafeId).collection("creditTransactions").doc(), {amount: delta, balance, by: user.uid, at: Date.now()});
    }
    if (!Object.keys(change).length) fail("invalid-argument", "Nothing to change");
    tx.update(cafeRef(cafeId), change);
    audit(tx, user, "updateCafe", cafeId, change);
  });
  return {ok: true};
});

exports.createStaff = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const d = request.data || {};
  const cafeId = ownCafe(user, d.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const cafe = await liveCafe(cafeId);
  const staff = cafeRef(cafeId).collection("staff");
  // Reserve a slot inside a transaction so two requests cannot pass the limit together.
  const slot = staff.doc();
  await db.runTransaction(async tx => {
    const current = await tx.get(staff.where("role", "==", "staff"));
    if (current.size >= L.PLANS[cafe.plan].staffLimit) fail("resource-exhausted", "Staff limit reached for this plan");
    tx.set(slot, {role: "staff", active: false});
  });
  let account;
  try { account = await newAccount(d, {role: "staff", cafeId}); }
  catch (error) { await slot.delete(); throw error; }
  const batch = db.batch();
  batch.delete(slot);
  batch.set(staff.doc(account.uid), {email: account.email, role: "staff", active: true});
  audit(batch, user, "createStaff", cafeId, {staffId: account.uid});
  await batch.commit();
  return {ok: true};
});

exports.removeStaff = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const ref = cafeRef(cafeId).collection("staff").doc(text(request.data?.staffId, "Staff ID", 128));
  if ((await ref.get()).data()?.role !== "staff") fail("not-found", "Staff not found");
  await getAuth().deleteUser(ref.id);
  const batch = db.batch();
  batch.delete(ref);
  audit(batch, user, "removeStaff", cafeId, {staffId: ref.id});
  await batch.commit();
  return {ok: true};
});

exports.dashboard = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const ref = cafeRef(cafeId);
  const [cafe, customers, staff, redemptions] = await Promise.all([
    ref.get(),
    ref.collection("customers").orderBy("createdAt", "desc").limit(100).get(),
    ref.collection("staff").where("role", "==", "staff").get(),
    ref.collection("coupons").where("status", "==", "redeemed").count().get()
  ]);
  const list = snap => snap.docs.map(doc => ({id: doc.id, ...doc.data()}));
  return {cafe: cafe.data(), customers: list(customers), staff: list(staff), redeemed: redemptions.data().count};
});

exports.cafeInfo = onCall(async request => {
  const snap = await cafeRef(slugOf(request.data?.cafeId)).get();
  if (!L.isActive(snap.data(), Date.now())) return {active: false};
  return {active: true, name: snap.data().name};
});

exports.registerCustomer = onCall(async request => {
  const d = request.data || {};
  const cafeId = slugOf(d.cafeId);
  await rateLimit(`register:${cafeId}:${request.rawRequest.ip}`, 30); // cafe Wi-Fi shares one IP
  await liveCafe(cafeId);
  const name = text(d.name, "Name");
  const phone = L.normalisePhone(d.phone);
  if (!phone) fail("invalid-argument", "Enter a valid 10 digit Indian mobile number");
  const now = Date.now();
  const age = L.ageOn(d.dob, now);
  if (age === null || age > 120) fail("invalid-argument", "Enter a valid date of birth");
  if (age < 18) fail("failed-precondition", "Registration is for ages 18 and above");
  const ref = cafeRef(cafeId);
  const phoneRef = ref.collection("phoneIndex").doc(phone);
  const customer = ref.collection("customers").doc();
  const code = randomBytes(5).toString("hex").toUpperCase();
  const coupon = {type: "welcome", customerId: customer.id, customerName: name, percent: L.welcomeDiscount(),
    createdAt: now, expiresAt: now + 12 * L.HOUR, status: "active"};
  const consent = d.consent === true;
  await db.runTransaction(async tx => {
    if ((await tx.get(phoneRef)).exists) fail("already-exists", "This number is already registered at this cafe");
    tx.set(phoneRef, {customerId: customer.id});
    tx.set(customer, {name, phone, dob: d.dob, createdAt: now, consent, consentAt: consent ? now : null, optedOut: false});
    tx.set(ref.collection("coupons").doc(code), coupon);
  });
  return {code, percent: coupon.percent, expiresAt: coupon.expiresAt};
});

async function staffContext(request) {
  const user = need(request, "staff", "cafeAdmin");
  await needActiveMember(user, user.cafeId);
  await rateLimit(`staff:${user.uid}`, 300);
  const cafe = await liveCafe(user.cafeId);
  const code = String(request.data?.code || "").trim().toUpperCase();
  if (!/^[0-9A-F]{10}$/.test(code)) fail("invalid-argument", "Invalid coupon code");
  return {user, cafe, ref: cafeRef(user.cafeId).collection("coupons").doc(code)};
}
function usable(coupon) {
  if (!coupon) fail("not-found", "Coupon not found");
  if (coupon.status !== "active") fail("failed-precondition", "Coupon already used");
  if (coupon.expiresAt <= Date.now()) fail("failed-precondition", "Coupon has expired");
}

exports.verifyCoupon = onCall(async request => {
  const {ref} = await staffContext(request);
  const coupon = (await ref.get()).data();
  usable(coupon);
  return {customerName: coupon.customerName, percent: coupon.percent, expiresAt: coupon.expiresAt};
});

exports.redeemCoupon = onCall(async request => {
  const {user, cafe, ref} = await staffContext(request);
  return db.runTransaction(async tx => {
    const coupon = (await tx.get(ref)).data();
    usable(coupon);
    let totals;
    try { totals = L.bill(request.data.amount, coupon.percent, cafe.settings); }
    catch (error) { fail("invalid-argument", error.message); }
    const now = Date.now();
    tx.update(ref, {status: "redeemed", redeemedAt: now, redeemedBy: user.uid, ...totals});
    tx.set(cafeRef(user.cafeId).collection("visits").doc(), {customerId: coupon.customerId, staffId: user.uid, at: now});
    return totals;
  });
});
