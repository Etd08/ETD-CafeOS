"use strict";
const {randomBytes, createHash} = require("node:crypto");
const {onCall, HttpsError} = require("firebase-functions/v2/https");
const {onSchedule} = require("firebase-functions/v2/scheduler");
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
const CYCLE = 30 * 24 * L.HOUR;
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
  batch.set(db.collection("auditLogs").doc(), {by: user.uid, role: user.role, action, cafeId, details, at: Date.now()});

// Fixed window counter. expireAt lets a Firestore TTL policy delete old counters.
async function rateLimit(key, limit, windowMs = L.HOUR) {
  const window = Math.floor(Date.now() / windowMs);
  const ref = db.collection("rateLimits").doc(sha(`${key}:${window}`));
  await db.runTransaction(async tx => {
    const count = (await tx.get(ref)).data()?.count || 0;
    if (count >= limit) fail("resource-exhausted", "Too many attempts. Please wait a few minutes.");
    tx.set(ref, {count: count + 1, expireAt: new Date((window + 2) * windowMs)});
  });
}
// Reads inside a transaction, so a suspension or removal cannot slip in between check and write.
async function txActiveCafe(tx, cafeId) {
  const cafe = (await tx.get(cafeRef(cafeId))).data();
  if (!L.isActive(cafe, Date.now())) fail("failed-precondition", "This cafe is not active right now");
  return cafe;
}
async function newAccount(data, claims) {
  const email = text(data.email, "Email", 100);
  const password = String(data.password || "");
  if (password.length < 10) fail("invalid-argument", "Password needs at least 10 characters");
  let user;
  try { user = await getAuth().createUser({email, password}); }
  catch (error) { fail("invalid-argument", error.code === "auth/email-already-exists" ? "Email already in use" : "Invalid email or password"); }
  try { await getAuth().setCustomUserClaims(user.uid, claims); }
  catch (error) { await getAuth().deleteUser(user.uid); throw error; }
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
  const accent = String(d.accent || "");
  if (accent && !/^#[0-9a-fA-F]{6}$/.test(accent)) fail("invalid-argument", "Choose a valid colour");
  try { await cafeRef(cafeId).create({name, plan: d.plan, expiresAt, branding: {accent, tagline: "", logo: ""}, suspended: false, credits: 0, settings: {}, createdAt: Date.now()}); }
  catch { fail("already-exists", "Cafe ID already exists"); }
  let admin;
  try { admin = await newAccount(d, {role: "cafeAdmin", cafeId}); }
  catch (error) { await cafeRef(cafeId).delete(); throw error; }
  const batch = db.batch();
  batch.set(cafeRef(cafeId).collection("staff").doc(admin.uid), {email: admin.email, role: "cafeAdmin", active: true});
  audit(batch, user, "createCafe", cafeId, {plan: d.plan, expiresAt, adminId: admin.uid});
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
  if (d.name) change.name = text(d.name, "Cafe name");
  if (d.suspended !== undefined) change.suspended = d.suspended === true;
  if (d.expiresOn) {
    change.expiresAt = Date.parse(d.expiresOn + "T23:59:59+05:30");
    if (!Number.isFinite(change.expiresAt)) fail("invalid-argument", "Bad date");
  }
  const delta = Number(d.creditChange || 0);
  if (!Number.isInteger(delta) || Math.abs(delta) > 1000000) fail("invalid-argument", "Credits must be a whole number");
  // The same requestId is sent again on a retry, so credits are never applied twice.
  const requestId = String(d.requestId || "");
  if (delta && !/^[A-Za-z0-9-]{16,64}$/.test(requestId)) fail("invalid-argument", "Missing request ID");
  if (!delta && !Object.keys(change).length) fail("invalid-argument", "Nothing to change");
  await db.runTransaction(async tx => {
    const cafe = (await tx.get(cafeRef(cafeId))).data();
    if (!cafe) fail("not-found", "Cafe not found");
    const ledger = delta ? cafeRef(cafeId).collection("creditTransactions").doc(requestId) : null;
    if (ledger && (await tx.get(ledger)).exists) return;
    const update = {...change};
    if (delta) {
      const balance = cafe.credits + delta;
      if (balance < 0) fail("failed-precondition", "Balance cannot go below zero");
      update.credits = balance;
      tx.create(ledger, {amount: delta, balance, by: user.uid, at: Date.now()});
      audit(tx, user, delta > 0 ? "addCredits" : "deductCredits", cafeId, {amount: delta, balance});
    }
    if (Object.keys(change).length) {
      const before = Object.fromEntries(Object.keys(change).map(key => [key, cafe[key]]));
      audit(tx, user, "changeSubscription", cafeId, {before, after: change});
    }
    tx.update(cafeRef(cafeId), update);
  });
  return {ok: true};
});

exports.createStaff = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const d = request.data || {};
  const cafeId = ownCafe(user, d.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const staff = cafeRef(cafeId).collection("staff");
  // Reserve a slot first. Writing to the cafe doc makes parallel requests conflict and retry.
  const slot = staff.doc();
  await db.runTransaction(async tx => {
    const cafe = await txActiveCafe(tx, cafeId);
    const current = await tx.get(staff.where("role", "==", "staff"));
    if (current.size >= L.PLANS[cafe.plan].staffLimit) fail("resource-exhausted", "Staff limit reached for this plan");
    tx.set(slot, {role: "staff", active: false});
    tx.update(cafeRef(cafeId), {staffChangedAt: Date.now()});
  });
  let account;
  try {
    account = await newAccount(d, {role: "staff", cafeId});
    const batch = db.batch();
    batch.delete(slot);
    batch.set(staff.doc(account.uid), {email: account.email, role: "staff", active: true});
    audit(batch, user, "createStaff", cafeId, {staffId: account.uid});
    await batch.commit();
  } catch (error) {
    if (account) await getAuth().deleteUser(account.uid);
    await slot.delete();
    throw error;
  }
  return {ok: true};
});

exports.removeStaff = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const ref = cafeRef(cafeId).collection("staff").doc(text(request.data?.staffId, "Staff ID", 128));
  if ((await ref.get()).data()?.role !== "staff") fail("not-found", "Staff not found");
  const disable = db.batch();
  disable.update(ref, {active: false});
  audit(disable, user, "removeStaff", cafeId, {staffId: ref.id});
  await disable.commit();
  try { await getAuth().deleteUser(ref.id); }
  catch (error) { if (error.code !== "auth/user-not-found") throw error; } // unfinished slot
  await ref.delete();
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
  const active = await Promise.all(["loyalty", "birthday"].map(type => ref.collection("coupons").where("type", "==", type).where("status", "==", "active").get()));
  const automatic = await Promise.all(active.flatMap(list).filter(c => c.expiresAt > Date.now()).map(async c => {
    const customer = (await ref.collection("customers").doc(c.customerId).get()).data();
    return {code: c.id, type: c.type, name: c.customerName, percent: c.percent, expiresAt: c.expiresAt, phone: customer?.phone, consent: !!customer?.consent && !customer?.optedOut};
  }));
  // Login token hashes never leave the server.
  const safe = list(customers).map(({tokenHash, ...rest}) => rest);
  return {cafe: cafe.data(), customers: safe, staff: list(staff), redeemed: redemptions.data().count, automatic};
});

exports.cafeOverview = onCall(async request => {
  const user = need(request, "superAdmin");
  const cafeId = slugOf(request.data?.cafeId);
  const ref = cafeRef(cafeId);
  const cafe = (await ref.get()).data();
  if (!cafe) fail("not-found", "Cafe not found");
  const latest = (query, field, limit = 100) => query.orderBy(field, "desc").limit(limit).get();
  const [customers, coupons, staff, credits, logs, messages] = await Promise.all([
    latest(ref.collection("customers"), "createdAt"),
    latest(ref.collection("coupons"), "createdAt"),
    ref.collection("staff").get(),
    latest(ref.collection("creditTransactions"), "at", 50),
    latest(db.collection("auditLogs").where("cafeId", "==", cafeId), "at", 50),
    latest(ref.collection("messages"), "at")
  ]);
  const list = snap => snap.docs.map(doc => ({id: doc.id, ...doc.data()}));
  // Viewing customer data is itself recorded.
  const batch = db.batch();
  audit(batch, user, "viewCafe", cafeId);
  await batch.commit();
  return {cafe, customers: list(customers).map(({tokenHash, ...rest}) => rest), coupons: list(coupons), staff: list(staff), credits: list(credits), logs: list(logs), messages: list(messages)};
});

exports.updateSettings = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const settings = {};
  for (const [key, label] of [["minBill", "Minimum bill"], ["maxDiscount", "Maximum discount"]]) {
    const value = Number(request.data?.[key] || 0); // 0 means no limit
    if (!Number.isInteger(value) || value < 0 || value > 100000) fail("invalid-argument", `${label} must be a whole number from 0 to 100000`);
    settings[key] = value;
  }
  await db.runTransaction(async tx => {
    const cafe = await txActiveCafe(tx, cafeId);
    tx.update(cafeRef(cafeId), {settings});
    audit(tx, user, "changeSettings", cafeId, {before: cafe.settings || {}, after: settings});
  });
  return {settings};
});

exports.cafeInfo = onCall(async request => {
  const snap = await cafeRef(slugOf(request.data?.cafeId)).get();
  if (!L.isActive(snap.data(), Date.now())) return {active: false};
  return {active: true, name: snap.data().name, games: snap.data().plan === "main", branding: snap.data().branding || {}};
});

exports.registerCustomer = onCall(async request => {
  const d = request.data || {};
  const cafeId = slugOf(d.cafeId);
  const name = text(d.name, "Name");
  const phone = L.normalisePhone(d.phone);
  if (!phone) fail("invalid-argument", "Enter a valid 10 digit Indian mobile number");
  const now = Date.now();
  const age = L.ageOn(d.dob, now);
  if (age === null || age < 0 || age > 120) fail("invalid-argument", "Enter a valid date of birth");
  // Cafe Wi-Fi shares one IP, so the IP limit only stops scripted bursts. The phone limit stops repeat tries.
  await rateLimit(`register-ip:${cafeId}:${request.rawRequest.ip}`, 60, L.HOUR / 6);
  await rateLimit(`register-phone:${cafeId}:${phone}`, 5);
  const ref = cafeRef(cafeId);
  const phoneRef = ref.collection("phoneIndex").doc(phone);
  const customer = ref.collection("customers").doc();
  const code = randomBytes(5).toString("hex").toUpperCase();
  const coupon = {type: "welcome", customerId: customer.id, customerName: name, phoneLast4: phone.slice(-4),
    percent: L.welcomeDiscount(), createdAt: now, expiresAt: now + 12 * L.HOUR, status: "active"};
  const consent = d.consent === true;
  const token = randomBytes(24).toString("hex"); // lets this device see its own coupons later
  await db.runTransaction(async tx => {
    const cafe = await txActiveCafe(tx, cafeId);
    coupon.terms = {minBill: cafe.settings?.minBill || 0, maxDiscount: cafe.settings?.maxDiscount || 0};
    if ((await tx.get(phoneRef)).exists) fail("already-exists", "This number is already registered at this cafe");
    tx.create(phoneRef, {customerId: customer.id});
    tx.create(customer, {name, phone, dob: d.dob, createdAt: now, consent, consentAt: consent ? now : null, optedOut: false,
      tokenHash: sha(token), nextLoyaltyAt: now + CYCLE, birthday: d.dob.slice(5)});
    tx.create(ref.collection("coupons").doc(code), coupon);
    audit(tx, {uid: "public", role: "customer"}, "issueWelcomeCoupon", cafeId, {customerId: customer.id, percent: coupon.percent});
  });
  await notify(cafeId, customer.id, code, "welcome");
  return {code, percent: coupon.percent, expiresAt: coupon.expiresAt, terms: coupon.terms, customerId: customer.id, token};
});

// Issues at most one coupon per due date: the customer's next date moves in the same transaction.
async function issueLoyalty(cafeId, customerId) {
  const ref = cafeRef(cafeId);
  const customerRef = ref.collection("customers").doc(customerId);
  const code = randomBytes(5).toString("hex").toUpperCase();
  const issued = await db.runTransaction(async tx => {
    const cafe = (await tx.get(cafeRef(cafeId))).data();
    const customer = (await tx.get(customerRef)).data();
    const now = Date.now();
    if (!L.isActive(cafe, now) || !customer || !(customer.nextLoyaltyAt <= now)) return false;
    const next = customer.nextLoyaltyAt + CYCLE;
    const percent = L.loyaltyDiscount();
    tx.create(ref.collection("coupons").doc(code), {type: "loyalty", customerId, customerName: customer.name,
      phoneLast4: customer.phone.slice(-4), percent, createdAt: now, expiresAt: now + 48 * L.HOUR, status: "active",
      terms: {minBill: cafe.settings?.minBill || 0, maxDiscount: cafe.settings?.maxDiscount || 0}, messageStatus: "not_sent"});
    tx.update(customerRef, {nextLoyaltyAt: next > now ? next : now + CYCLE}); // no backlog of old coupons
    audit(tx, {uid: "system", role: "system"}, "issueLoyaltyCoupon", cafeId, {customerId, percent});
    return true;
  });
  if (issued) await notify(cafeId, customerId, code, "loyalty");
  return issued;
}
// Main plan only. lastBirthdayYear is checked and written in one transaction: one coupon per year.
async function issueBirthday(cafeId, customerId) {
  const ref = cafeRef(cafeId);
  const customerRef = ref.collection("customers").doc(customerId);
  const code = randomBytes(5).toString("hex").toUpperCase();
  const issued = await db.runTransaction(async tx => {
    const cafe = (await tx.get(cafeRef(cafeId))).data();
    const customer = (await tx.get(customerRef)).data();
    const now = Date.now();
    const {year, days} = L.birthdaysToday(now);
    if (!L.isActive(cafe, now) || cafe.plan !== "main" || !customer || !days.includes(customer.birthday) || customer.lastBirthdayYear >= year) return false;
    // A birth date is self-declared, so only customers registered for 30 days or more qualify.
    if (!(customer.createdAt <= now - CYCLE)) return false;
    const percent = L.birthdayDiscount();
    tx.create(ref.collection("coupons").doc(code), {type: "birthday", customerId, customerName: customer.name,
      phoneLast4: customer.phone.slice(-4), percent, createdAt: now, expiresAt: now + 48 * L.HOUR, status: "active",
      terms: {minBill: cafe.settings?.minBill || 0, maxDiscount: cafe.settings?.maxDiscount || 0}, messageStatus: "not_sent"});
    tx.update(customerRef, {lastBirthdayYear: year});
    audit(tx, {uid: "system", role: "system"}, "issueBirthdayCoupon", cafeId, {customerId, percent});
    return true;
  });
  if (issued) await notify(cafeId, customerId, code, "birthday");
  return issued;
}
async function issueDueCoupons() {
  const cafes = await db.collection("cafes").get();
  let issued = 0, failed = 0;
  for (const cafe of cafes.docs) {
    if (!L.isActive(cafe.data(), Date.now())) continue;
    for (;;) {
      const due = await cafeRef(cafe.id).collection("customers").where("nextLoyaltyAt", "<=", Date.now()).limit(200).get();
      let progress = 0;
      for (const customer of due.docs) {
        try { if (await issueLoyalty(cafe.id, customer.id)) progress++; }
        catch (error) { failed++; console.error("loyalty", cafe.id, customer.id, error.message); }
      }
      issued += progress;
      if (due.docs.length < 200 || !progress) break;
    }
    if (cafe.data().plan !== "main") continue;
    for (const day of L.birthdaysToday(Date.now()).days) {
      const born = await cafeRef(cafe.id).collection("customers").where("birthday", "==", day).get();
      for (const customer of born.docs) {
        try { if (await issueBirthday(cafe.id, customer.id)) issued++; }
        catch (error) { failed++; console.error("birthday", cafe.id, customer.id, error.message); }
      }
    }
  }
  return {issued, failed};
}
exports.dailyLoyalty = onSchedule({schedule: "every day 10:00", timeZone: "Asia/Kolkata", timeoutSeconds: 540}, async () => { await issueDueCoupons(); });
exports.runLoyalty = onCall(async request => {
  const user = need(request, "superAdmin");
  const result = await issueDueCoupons();
  const batch = db.batch();
  audit(batch, user, "runLoyalty", null, result);
  await batch.commit();
  return result;
});

exports.myCoupons = onCall(async request => {
  const cafeId = slugOf(request.data?.cafeId);
  await rateLimit(`mine:${cafeId}:${request.rawRequest.ip}`, 200, L.HOUR / 6);
  await liveCafe(cafeId);
  const customerId = String(request.data?.customerId || "");
  const token = String(request.data?.token || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(customerId) || !/^[0-9a-f]{48}$/.test(token)) fail("permission-denied", "Not allowed");
  const customer = (await cafeRef(cafeId).collection("customers").doc(customerId).get()).data();
  if (!customer || customer.tokenHash !== sha(token)) fail("permission-denied", "Not allowed");
  const snap = await cafeRef(cafeId).collection("coupons").where("customerId", "==", customerId).get();
  const all = snap.docs.map(doc => ({code: doc.id, ...doc.data()}));
  const usable = c => c.status === "active" && c.expiresAt > Date.now();
  const coupons = all.filter(usable).map(c => ({code: c.code, type: c.type, percent: c.percent, expiresAt: c.expiresAt, terms: c.terms || {}}));
  const past = all.filter(c => !usable(c)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 20)
    .map(c => ({code: c.code, percent: c.percent, status: c.status === "redeemed" ? "redeemed" : "expired", expiresAt: c.expiresAt, redeemedAt: c.redeemedAt || null}));
  return {coupons, past, nextLoyaltyAt: customer.nextLoyaltyAt || null, consent: !!customer.consent, optedOut: !!customer.optedOut};
});

const visitRef = (cafeId, customerId, at) => cafeRef(cafeId).collection("visits").doc(`${customerId}_${L.periods(at).day}`);

exports.recordVisit = onCall(async request => {
  const user = need(request, "staff");
  await needActiveMember(user, user.cafeId);
  await rateLimit(`staff:${user.uid}`, 300);
  const phone = L.normalisePhone(request.data?.phone);
  if (!phone) fail("invalid-argument", "Enter a valid 10 digit mobile number");
  const ref = cafeRef(user.cafeId);
  return db.runTransaction(async tx => {
    await txActiveCafe(tx, user.cafeId);
    const found = (await tx.get(ref.collection("phoneIndex").doc(phone))).data();
    if (!found) fail("not-found", "This number is not registered at this cafe");
    const now = Date.now();
    const visit = visitRef(user.cafeId, found.customerId, now);
    const name = L.publicName((await tx.get(ref.collection("customers").doc(found.customerId))).data()?.name);
    if ((await tx.get(visit)).exists) return {name, counted: false};
    tx.create(visit, {customerId: found.customerId, staffId: user.uid, at: now});
    audit(tx, user, "recordVisit", user.cafeId, {customerId: found.customerId});
    return {name, counted: true};
  });
});

async function staffContext(request) {
  const user = need(request, "staff");
  await needActiveMember(user, user.cafeId);
  await rateLimit(`staff:${user.uid}`, 300);
  const code = String(request.data?.code || "").trim().toUpperCase();
  if (!/^[0-9A-F]{10}$/.test(code)) fail("invalid-argument", "Invalid coupon code");
  return {user, ref: cafeRef(user.cafeId).collection("coupons").doc(code)};
}
function usable(coupon) {
  if (!coupon) fail("not-found", "Coupon not found");
  if (coupon.status !== "active") fail("failed-precondition", "Coupon already used");
  if (coupon.expiresAt <= Date.now()) fail("failed-precondition", "Coupon has expired");
}

exports.verifyCoupon = onCall(async request => {
  const {user, ref} = await staffContext(request);
  await liveCafe(user.cafeId);
  const coupon = (await ref.get()).data();
  usable(coupon);
  return {customerName: coupon.customerName, phoneLast4: coupon.phoneLast4, percent: coupon.percent, expiresAt: coupon.expiresAt, terms: coupon.terms || {}};
});

exports.redeemCoupon = onCall(async request => {
  const {user, ref} = await staffContext(request);
  return db.runTransaction(async tx => {
    await txActiveCafe(tx, user.cafeId);
    const member = (await tx.get(cafeRef(user.cafeId).collection("staff").doc(user.uid))).data();
    if (member?.active !== true) fail("permission-denied", "Account disabled");
    const coupon = (await tx.get(ref)).data();
    usable(coupon);
    let totals;
    try { totals = L.bill(request.data.amount, coupon.percent, coupon.terms); }
    catch (error) { fail("invalid-argument", error.message); }
    const now = Date.now();
    const visit = visitRef(user.cafeId, coupon.customerId, now);
    const visited = (await tx.get(visit)).exists; // all reads must come before writes
    tx.update(ref, {status: "redeemed", redeemedAt: now, redeemedBy: user.uid, ...totals});
    if (!visited) tx.create(visit, {customerId: coupon.customerId, staffId: user.uid, at: now});
    audit(tx, user, "redeemCoupon", user.cafeId, {couponId: ref.id, ...totals});
    return totals;
  });
});

// Turns ranked totals into names. Only "First L." and a count, never phone numbers or IDs.
async function leaders(cafeId, visits) {
  const starts = L.periods(Date.now());
  const out = {};
  for (const period of ["week", "month", "year"]) {
    out[period] = await Promise.all(L.ranking(visits, starts[period]).map(async t => ({
      name: L.publicName((await cafeRef(cafeId).collection("customers").doc(t.customerId).get()).data()?.name), visits: t.visits})));
  }
  return out;
}
const visitsOf = async query => (await query.get()).docs.map(doc => doc.data());
const boards = new Map(); // short cache so page views do not re-read every visit

exports.leaderboard = onCall(async request => {
  const cafeId = slugOf(request.data?.cafeId);
  await rateLimit(`board:${cafeId}:${request.rawRequest.ip}`, 100, L.HOUR / 6);
  const cafe = await liveCafe(cafeId);
  if (cafe.plan !== "main") return {available: false};
  const hit = boards.get(cafeId);
  if (hit && hit.until > Date.now()) return hit.value;
  const since = Date.parse(L.periods(Date.now()).week < L.periods(Date.now()).year
    ? L.periods(Date.now()).week : L.periods(Date.now()).year); // a week can start in the previous year
  const visits = await visitsOf(cafeRef(cafeId).collection("visits").where("at", ">=", since - 6 * L.HOUR));
  const value = {available: true, ...await leaders(cafeId, visits)};
  boards.set(cafeId, {value, until: Date.now() + 5 * 60000});
  return value;
});

exports.analytics = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const ref = cafeRef(cafeId);
  const cafe = (await ref.get()).data();
  if (!cafe) fail("not-found", "Cafe not found");
  if (cafe.plan !== "main") return {available: false};
  const [visits, customers] = await Promise.all([visitsOf(ref.collection("visits")), ref.collection("customers").count().get()]);
  const perCustomer = new Map();
  for (const v of visits) perCustomer.set(v.customerId, (perCustomer.get(v.customerId) || 0) + 1);
  const total = customers.data().count;
  const returning = [...perCustomer.values()].filter(n => n > 1).length;
  return {available: true, total, returning, percent: total ? Math.round(returning * 1000 / total) / 10 : 0, ...await leaders(cafeId, visits)};
});

// Staff see only their own redemptions. Cafe Admin and Super Admin see all, plus credit history. No phone numbers.
exports.history = onCall(async request => {
  const user = need(request, "staff", "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role !== "superAdmin") await needActiveMember(user, cafeId);
  const ref = cafeRef(cafeId);
  const staffOnly = user.role === "staff";
  if (staffOnly) await liveCafe(cafeId);
  const query = staffOnly ? ref.collection("coupons").where("redeemedBy", "==", user.uid) : ref.collection("coupons");
  const [redeemed, staff, credits] = await Promise.all([
    query.orderBy("redeemedAt", "desc").limit(50).get(), // only redeemed coupons have redeemedAt
    staffOnly ? null : ref.collection("staff").get(),
    staffOnly ? null : ref.collection("creditTransactions").orderBy("at", "desc").limit(50).get()
  ]);
  const emails = new Map(staff?.docs.map(doc => [doc.id, doc.data().email]));
  return {
    redemptions: redeemed.docs.map(doc => doc.data()).map(c => ({at: c.redeemedAt, name: c.customerName, type: c.type, percent: c.percent,
      billAmount: c.billAmount, discountAmount: c.discountAmount, finalAmount: c.finalAmount,
      ...(staffOnly ? {} : {staff: emails.get(c.redeemedBy) || "Removed staff"})})),
    credits: staffOnly ? [] : credits.docs.map(doc => ({at: doc.data().at, amount: doc.data().amount, balance: doc.data().balance, reason: doc.data().reason || "manual"})),
    messages: staffOnly ? [] : (await ref.collection("messages").orderBy("at", "desc").limit(50).get()).docs.map(doc => doc.data())
      .map(m => ({at: m.at, name: m.name, category: m.category, status: m.status, cost: m.cost}))
  };
});

const platformRef = () => db.collection("platformSettings").doc("main");
const platformData = async () => ({messageCost: 10, contact: "", ...(await platformRef().get()).data()});

// MOCK WhatsApp. It runs only on the local emulator, so a live cafe can never be charged for a message
// that was not really sent. A real Meta provider will replace this check.
async function notify(cafeId, customerId, couponId, category) {
  if (process.env.FUNCTIONS_EMULATOR !== "true") return;
  try {
    const {messageCost} = await platformData();
    const ref = cafeRef(cafeId);
    await db.runTransaction(async tx => {
      const cafe = (await tx.get(cafeRef(cafeId))).data();
      const customer = (await tx.get(ref.collection("customers").doc(customerId))).data();
      const message = ref.collection("messages").doc(couponId); // one message per coupon
      if ((await tx.get(message)).exists) return;
      if (!L.isActive(cafe, Date.now()) || !customer?.consent || customer.optedOut) return;
      const record = {customerId, couponId, category, name: customer.name, at: Date.now(), provider: "mock"};
      if (cafe.credits < messageCost) return tx.create(message, {...record, status: "skipped_no_credits", cost: 0});
      const balance = cafe.credits - messageCost;
      tx.create(message, {...record, status: "mock_sent", cost: messageCost});
      tx.create(ref.collection("creditTransactions").doc("msg-" + couponId), {amount: -messageCost, balance, by: "system", reason: category + " message", at: Date.now()});
      tx.update(cafeRef(cafeId), {credits: balance});
      audit(tx, {uid: "system", role: "system"}, "sendMockMessage", cafeId, {couponId, cost: messageCost});
    });
  } catch (error) { console.error("message", cafeId, couponId, error.message); } // the coupon stays valid
}

// The customer can stop (or allow again) promotional messages from the same phone they registered on.
exports.setConsent = onCall(async request => {
  const cafeId = slugOf(request.data?.cafeId);
  await rateLimit(`consent:${cafeId}:${request.rawRequest.ip}`, 30);
  const customerId = String(request.data?.customerId || "");
  const token = String(request.data?.token || "");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(customerId) || !/^[0-9a-f]{48}$/.test(token)) fail("permission-denied", "Not allowed");
  const ref = cafeRef(cafeId).collection("customers").doc(customerId);
  if ((await ref.get()).data()?.tokenHash !== sha(token)) fail("permission-denied", "Not allowed");
  const allow = request.data.allow === true;
  const batch = db.batch();
  batch.update(ref, allow ? {consent: true, optedOut: false, consentAt: Date.now()} : {optedOut: true, optedOutAt: Date.now()});
  audit(batch, {uid: "public", role: "customer"}, allow ? "consentGiven" : "optOut", cafeId, {customerId});
  await batch.commit();
  return {allow};
});

exports.updateBranding = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const d = request.data || {};
  const accent = String(d.accent || "");
  if (accent && !/^#[0-9a-fA-F]{6}$/.test(accent)) fail("invalid-argument", "Choose a valid colour");
  const tagline = String(d.tagline || "").trim();
  if (tagline.length > 80) fail("invalid-argument", "Tagline is too long (max 80 characters)");
  const logo = d.logo === undefined ? undefined : String(d.logo);
  // Only small raster images. SVG is refused because it can carry scripts.
  if (logo && !(logo.length <= 150000 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo))) fail("invalid-argument", "Logo must be a small PNG, JPG or WebP");
  await db.runTransaction(async tx => {
    const cafe = await txActiveCafe(tx, cafeId);
    tx.update(cafeRef(cafeId), {branding: {accent, tagline, logo: logo === undefined ? cafe.branding?.logo || "" : logo}});
    audit(tx, user, "changeBranding", cafeId, {accent, tagline, logoChanged: logo !== undefined});
  });
  return {ok: true};
});

exports.customerHistory = onCall(async request => {
  const user = need(request, "cafeAdmin", "superAdmin");
  const cafeId = ownCafe(user, request.data?.cafeId);
  if (user.role === "cafeAdmin") await needActiveMember(user, cafeId);
  const id = text(request.data?.customerId, "Customer", 128);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) fail("invalid-argument", "Invalid customer");
  const ref = cafeRef(cafeId);
  const customer = (await ref.collection("customers").doc(id).get()).data();
  if (!customer) fail("not-found", "Customer not found");
  const [visits, coupons] = await Promise.all(["visits", "coupons"].map(name => ref.collection(name).where("customerId", "==", id).get()));
  return {name: customer.name, visits: visits.docs.map(doc => doc.data().at).sort((a, b) => b - a),
    coupons: coupons.docs.map(doc => ({code: doc.id, ...doc.data()})).sort((a, b) => b.createdAt - a.createdAt)
      .map(c => ({code: c.code, type: c.type, percent: c.percent, createdAt: c.createdAt, expiresAt: c.expiresAt, status: c.status}))};
});

// Permanent. The cafe must be suspended first and its ID typed again.
exports.deleteCafe = onCall(async request => {
  const user = need(request, "superAdmin");
  const cafeId = slugOf(request.data?.cafeId);
  if (request.data?.confirm !== cafeId) fail("invalid-argument", "Type the cafe ID again to confirm");
  const cafe = (await cafeRef(cafeId).get()).data();
  if (!cafe) fail("not-found", "Cafe not found");
  if (cafe.suspended !== true) fail("failed-precondition", "Suspend the cafe before deleting it");
  const batch = db.batch();
  audit(batch, user, "deleteCafe", cafeId, {name: cafe.name});
  await batch.commit();
  const members = await cafeRef(cafeId).collection("staff").get();
  for (const member of members.docs) {
    try { await getAuth().deleteUser(member.id); }
    catch (error) { if (error.code !== "auth/user-not-found") throw error; }
  }
  await db.recursiveDelete(cafeRef(cafeId));
  return {ok: true};
});

exports.activity = onCall(async request => {
  need(request, "superAdmin");
  const snap = await db.collection("auditLogs").orderBy("at", "desc").limit(50).get();
  return snap.docs.map(doc => doc.data()).map(l => ({at: l.at, action: l.action, role: l.role, cafeId: l.cafeId}));
});

exports.platform = onCall(async request => {
  const user = need(request, "superAdmin");
  const d = request.data || {};
  if (d.messageCost !== undefined || d.contact !== undefined) {
    const messageCost = Number(d.messageCost);
    if (!Number.isInteger(messageCost) || messageCost < 1 || messageCost > 1000) fail("invalid-argument", "Message cost must be 1 to 1000 credits");
    const contact = String(d.contact || "").trim();
    if (contact.length > 60) fail("invalid-argument", "Contact is too long");
    const batch = db.batch();
    batch.set(platformRef(), {messageCost, contact});
    audit(batch, user, "changePlatformSettings", null, {messageCost, contact});
    await batch.commit();
  }
  return platformData();
});

exports.publicInfo = onCall(async () => ({contact: (await platformData()).contact}));
