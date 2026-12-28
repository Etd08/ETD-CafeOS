// Runs the real function handlers against an in-memory stand-in for Firestore and Auth.
// It checks logic and permissions. It does NOT replace an emulator test.
const test = require("node:test"), assert = require("node:assert"), Module = require("node:module");
const docs = new Map(), users = new Map();
let n = 0, lock = Promise.resolve();
const snapOf = path => ({id: path.split("/").pop(), exists: docs.has(path), data: () => docs.has(path) ? {...docs.get(path)} : undefined});
function doc(path) {
  return {id: path.split("/").pop(), path, collection: c => col(`${path}/${c}`),
    get: async () => snapOf(path), delete: async () => docs.delete(path),
    create: async v => { if (docs.has(path)) throw new Error("exists"); docs.set(path, v); }};
}
function col(path, filters = []) {
  const get = async () => {
    const list = [...docs.keys()].filter(k => k.startsWith(path + "/") && !k.slice(path.length + 1).includes("/"))
      .filter(k => filters.every(([f, op, v]) => op === "has" ? docs.get(k)[f] !== undefined : op === "<=" ? docs.get(k)[f] <= v : op === ">=" ? docs.get(k)[f] >= v : docs.get(k)[f] === v)).map(snapOf);
    return {docs: list, size: list.length};
  };
  const q = {get, doc: id => doc(`${path}/${id || "id" + ++n}`), where: (f, op, v) => col(path, [...filters, [f, op, v]]),
    orderBy: f => col(path, [...filters, [f, "has"]]), limit: () => q, count: () => ({get: async () => { const s = await get(); return {data: () => ({count: s.size})}; }})};
  return q;
}
const writer = () => ({set: (r, v) => docs.set(r.path, v), update: (r, v) => docs.set(r.path, {...docs.get(r.path), ...v}),
  delete: r => docs.delete(r.path), create: (r, v) => { if (docs.has(r.path)) throw new Error("exists"); docs.set(r.path, v); }, get: r => r.get(), commit: async () => {}});
const db = {collection: c => col(c), batch: writer,
  recursiveDelete: async r => { for (const k of [...docs.keys()]) if (k === r.path || k.startsWith(r.path + "/")) docs.delete(k); },
  runTransaction: fn => { const run = lock.then(() => fn(writer())); lock = run.catch(() => {}); return run; }};
const auth = {createUser: async ({email}) => { const uid = "u" + ++n; users.set(uid, {email}); return {uid}; },
  setCustomUserClaims: async (uid, c) => { users.get(uid).claims = c; }, deleteUser: async uid => users.delete(uid)};
const load = Module._load;
Module._load = function (name, ...rest) {
  if (name === "firebase-admin/app") return {initializeApp() {}};
  if (name === "firebase-admin/firestore") return {getFirestore: () => db};
  if (name === "firebase-admin/auth") return {getAuth: () => auth};
  return load.call(this, name, ...rest);
};
const fn = require("../index");

const run = (name, data, token, uid = "root") => fn[name].run({data, auth: token && {uid, token}, rawRequest: {ip: "1.1.1.1"}});
const as = (name, data, email) => { const [uid, u] = [...users].find(([, u]) => u.email === email); return run(name, data, u.claims, uid); };
const boss = {role: "superAdmin"};
const no = (promise, code) => assert.rejects(promise, e => e.code === code);

test("full flow and access rules", async () => {
  const cafe = (cafeId, email) => run("createCafe", {cafeId, name: cafeId, plan: "trial", expiresOn: "2099-01-01", email, password: "password1234"}, boss);
  await cafe("milk-cafe", "a@t.in"); await cafe("tea-cafe", "b@t.in");
  await no(run("listCafes", {}), "unauthenticated");
  await no(as("listCafes", {}, "a@t.in"), "permission-denied");
  for (const i of [1, 2]) await as("createStaff", {email: `s${i}@t.in`, password: "password1234"}, "a@t.in");
  await no(as("createStaff", {email: "s3@t.in", password: "password1234"}, "a@t.in"), "resource-exhausted");
  await no(as("dashboard", {cafeId: "milk-cafe"}, "s1@t.in"), "permission-denied");
  const reg = {cafeId: "milk-cafe", name: "Rahul", phone: "9876543210", dob: "2000-01-01", consent: false};
  const c = await run("registerCustomer", reg);
  await no(run("registerCustomer", reg), "already-exists");
  await run("registerCustomer", {...reg, cafeId: "tea-cafe"});
  await no(as("verifyCoupon", {code: c.code}, "b@t.in"), "permission-denied");
  await as("createStaff", {email: "tea@t.in", password: "password1234"}, "b@t.in");
  await no(as("verifyCoupon", {code: c.code}, "tea@t.in"), "not-found");
  await no(as("redeemCoupon", {code: c.code, amount: 500}, "tea@t.in"), "not-found");
  const both = await Promise.allSettled([1, 2].map(() => as("redeemCoupon", {code: c.code, amount: 500}, "s1@t.in")));
  assert.equal(both.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await as("dashboard", {cafeId: "tea-cafe"}, "a@t.in")).cafe.name, "milk-cafe");
  await no(run("updateCafe", {cafeId: "milk-cafe", creditChange: -1, requestId: "request-neg-0000001"}, boss), "failed-precondition");
  await run("updateCafe", {cafeId: "milk-cafe", suspended: true}, boss);
  await no(run("registerCustomer", {...reg, phone: "9876500000"}), "failed-precondition");
  assert.deepEqual(await run("cafeInfo", {cafeId: "milk-cafe"}), {active: false});
});

test("role separation", async () => {
  await run("createCafe", {cafeId: "role-cafe", name: "R", plan: "main", expiresOn: "2099-01-01", email: "ra@t.in", password: "password1234"}, boss);
  await as("createStaff", {email: "rs@t.in", password: "password1234"}, "ra@t.in");
  const c = await run("registerCustomer", {cafeId: "role-cafe", name: "A", phone: "9000000001", dob: "2015-01-01"});
  for (const name of ["verifyCoupon", "redeemCoupon"]) {
    await no(as(name, {code: c.code, amount: 100}, "ra@t.in"), "permission-denied");
    await no(run(name, {code: c.code, amount: 100}, boss), "permission-denied");
    await no(run(name, {code: c.code, amount: 100}), "unauthenticated");
  }
  for (const name of ["dashboard", "createStaff", "removeStaff"]) await no(as(name, {cafeId: "role-cafe"}, "rs@t.in"), "permission-denied");
  for (const email of ["rs@t.in", "ra@t.in"]) for (const name of ["createCafe", "listCafes", "updateCafe", "cafeOverview"])
    await no(as(name, {cafeId: "role-cafe"}, email), "permission-denied");
  assert.equal((await as("verifyCoupon", {code: c.code}, "rs@t.in")).phoneLast4, "0001");
  const view = await run("cafeOverview", {cafeId: "role-cafe"}, boss);
  assert.equal(view.customers.length, 1); assert.equal(view.coupons.length, 1); assert.equal(view.staff.length, 2);
});

test("removed staff is blocked even with an old token; actions are audited", async () => {
  const [uid, u] = [...users].find(([, x]) => x.email === "rs@t.in");
  const change = {cafeId: "role-cafe", creditChange: 100, requestId: "request-0000000001"};
  await run("updateCafe", change, boss); await run("updateCafe", change, boss);
  await run("updateCafe", {cafeId: "role-cafe", creditChange: -40, requestId: "request-0000000002"}, boss);
  await run("updateCafe", {cafeId: "role-cafe", plan: "trial"}, boss);
  assert.equal((await run("cafeOverview", {cafeId: "role-cafe"}, boss)).cafe.credits, 60);
  await as("removeStaff", {staffId: uid}, "ra@t.in");
  await no(run("verifyCoupon", {code: "0000000000"}, u.claims, uid), "permission-denied");
  const actions = [...docs].filter(([k, v]) => k.startsWith("auditLogs/") && v.cafeId === "role-cafe").map(([, v]) => v.action);
  for (const a of ["createCafe", "createStaff", "removeStaff", "addCredits", "deductCredits", "changeSubscription", "issueWelcomeCoupon", "viewCafe"])
    assert(actions.includes(a), a);
  assert.equal(actions.filter(a => a === "addCredits").length, 1);
});

test("coupon limits: roles, validation, fixed at issue", async () => {
  await run("createCafe", {cafeId: "set-cafe", name: "S", plan: "trial", expiresOn: "2099-01-01", email: "set@t.in", password: "password1234"}, boss);
  await as("createStaff", {email: "sets@t.in", password: "password1234"}, "set@t.in");
  await no(as("updateSettings", {minBill: 100}, "sets@t.in"), "permission-denied");
  await no(as("updateSettings", {minBill: -1}, "set@t.in"), "invalid-argument");
  await as("updateSettings", {cafeId: "tea-cafe", minBill: 200, maxDiscount: 1}, "set@t.in"); // other cafeId is ignored
  assert.equal(docs.get("cafes/tea-cafe").settings.minBill, undefined);
  const c = await run("registerCustomer", {cafeId: "set-cafe", name: "A", phone: "9000000077", dob: "2000-01-01"});
  assert.deepEqual(c.terms, {minBill: 200, maxDiscount: 1});
  await as("updateSettings", {minBill: 900}, "set@t.in");
  await no(as("redeemCoupon", {code: c.code, amount: 150}, "sets@t.in"), "invalid-argument");
  const r = await as("redeemCoupon", {code: c.code, amount: 500}, "sets@t.in"); // old terms still apply
  assert(r.discountAmount <= 1);
});

test("30-day coupon: once per due date, private to its owner", async () => {
  await run("createCafe", {cafeId: "loop-cafe", name: "L", plan: "trial", expiresOn: "2099-01-01", email: "l@t.in", password: "password1234"}, boss);
  const reg = await run("registerCustomer", {cafeId: "loop-cafe", name: "A", phone: "9000000088", dob: "2000-01-01"});
  const me = {cafeId: "loop-cafe", customerId: reg.customerId, token: reg.token};
  const loyalty = () => [...docs].filter(([k, v]) => k.startsWith("cafes/loop-cafe/coupons/") && v.type === "loyalty");
  await run("runLoyalty", {}, boss);
  assert.equal(loyalty().length, 0, "not due yet");
  const path = "cafes/loop-cafe/customers/" + reg.customerId;
  const makeDue = () => docs.set(path, {...docs.get(path), nextLoyaltyAt: Date.now() - 1000});
  makeDue();
  await run("updateCafe", {cafeId: "loop-cafe", suspended: true}, boss);
  await run("runLoyalty", {}, boss);
  assert.equal(loyalty().length, 0, "suspended cafe");
  await run("updateCafe", {cafeId: "loop-cafe", suspended: false}, boss);
  await Promise.all([run("runLoyalty", {}, boss), run("runLoyalty", {}, boss)]);
  assert.equal(loyalty().length, 1);
  const [, coupon] = loyalty()[0];
  assert([5, 7, 10, 15].includes(coupon.percent));
  assert.equal(coupon.expiresAt - coupon.createdAt, 48 * 3600000);
  assert((await run("myCoupons", me)).coupons.some(c => c.type === "loyalty"));
  await no(run("myCoupons", {...me, token: "0".repeat(48)}), "permission-denied");
  await no(run("myCoupons", {...me, cafeId: "tea-cafe"}), "permission-denied");
  await no(as("runLoyalty", {}, "l@t.in"), "permission-denied");
  const view = await as("dashboard", {}, "l@t.in");
  assert.equal(view.automatic.length, 1);
  assert.equal(view.customers[0].tokenHash, undefined);
});

test("birthday coupon: main plan, 30 days old, once a year", async () => {
  const today = require("../logic").birthdaysToday(Date.now()).days[0];
  const make = async (cafeId, plan, phone) => {
    await run("createCafe", {cafeId, name: "B", plan, expiresOn: "2099-01-01", email: cafeId + "@t.in", password: "password1234"}, boss);
    return run("registerCustomer", {cafeId, name: "A", phone, dob: "2000-" + today});
  };
  const main = await make("bday-main", "main", "9000000091");
  await make("bday-trial", "trial", "9000000092");
  const age = (cafe, id, days) => { const p = `cafes/${cafe}/customers/${id}`; docs.set(p, {...docs.get(p), createdAt: Date.now() - days * 24 * 3600000}); };
  const count = cafe => [...docs].filter(([k, v]) => k.startsWith(`cafes/${cafe}/coupons/`) && v.type === "birthday").length;
  age("bday-main", main.customerId, 29);
  await run("runLoyalty", {}, boss);
  assert.equal(count("bday-main"), 0, "registered less than 30 days ago");
  age("bday-main", main.customerId, 31);
  await Promise.all([run("runLoyalty", {}, boss), run("runLoyalty", {}, boss)]);
  await run("runLoyalty", {}, boss);
  assert.equal(count("bday-main"), 1);
  assert.equal(count("bday-trial"), 0);
  const mine = await run("myCoupons", {cafeId: "bday-main", customerId: main.customerId, token: main.token});
  assert([20, 22, 25].includes(mine.coupons.find(c => c.type === "birthday").percent));
});

test("visits once a day; analytics and leaderboard", async () => {
  await run("createCafe", {cafeId: "visit-cafe", name: "V", plan: "main", expiresOn: "2099-01-01", email: "v@t.in", password: "password1234"}, boss);
  await as("createStaff", {email: "vs@t.in", password: "password1234"}, "v@t.in");
  const reg = (name, phone) => run("registerCustomer", {cafeId: "visit-cafe", name, phone, dob: "2000-01-01"});
  const a = await reg("Rahul Sharma", "9000000061"); await reg("Priya", "9000000062");
  await no(as("recordVisit", {phone: "9000000061"}, "v@t.in"), "permission-denied");
  await no(as("recordVisit", {phone: "9000000099"}, "vs@t.in"), "not-found");
  const both = await Promise.all([1, 2].map(() => as("recordVisit", {phone: "9000000061"}, "vs@t.in")));
  assert.equal(both.filter(r => r.counted).length, 1);
  await as("redeemCoupon", {code: a.code, amount: 300}, "vs@t.in"); // same day: no second visit
  const visits = () => [...docs].filter(([k]) => k.startsWith("cafes/visit-cafe/visits/"));
  assert.equal(visits().length, 1);
  docs.set("cafes/visit-cafe/visits/older", {customerId: a.customerId, at: Date.now() - 400 * 24 * 3600000});
  const stats = await as("analytics", {}, "v@t.in");
  assert.deepEqual([stats.total, stats.returning, stats.percent], [2, 1, 50]);
  assert.deepEqual(stats.year, [{name: "Rahul S.", visits: 1}]);
  const board = await run("leaderboard", {cafeId: "visit-cafe"});
  assert.deepEqual(board.week, [{name: "Rahul S.", visits: 1}]);
  assert(!JSON.stringify(board).includes("9000000061"));
  await no(as("analytics", {}, "vs@t.in"), "permission-denied");
  await run("updateCafe", {cafeId: "visit-cafe", plan: "trial"}, boss);
  assert.deepEqual(await as("analytics", {}, "v@t.in"), {available: false});
});

test("games link only for main plan", async () => {
  assert.equal((await run("cafeInfo", {cafeId: "bday-main"})).games, true);
  assert.equal((await run("cafeInfo", {cafeId: "bday-trial"})).games, false);
});

test("redemption history: own for staff, all for admin, no other cafe", async () => {
  const mine = await as("history", {cafeId: "tea-cafe"}, "vs@t.in");
  assert.equal(mine.redemptions.length, 1);
  assert.equal(mine.redemptions[0].staff, undefined);
  assert.deepEqual(mine.credits, []);
  const all = await as("history", {cafeId: "milk-cafe"}, "v@t.in"); // other cafeId ignored
  assert.equal(all.redemptions.length, 1);
  assert.equal(all.redemptions[0].staff, "vs@t.in");
  assert(!JSON.stringify(all).includes("9000000061"));
  await as("createStaff", {email: "vs2@t.in", password: "password1234"}, "v@t.in");
  assert.equal((await as("history", {}, "vs2@t.in")).redemptions.length, 0);
  await no(run("history", {cafeId: "visit-cafe"}), "unauthenticated");
  await run("updateCafe", {cafeId: "visit-cafe", name: "New Name"}, boss);
  assert.equal(docs.get("cafes/visit-cafe").name, "New Name");
});

test("mock messages: consent, credits, opt out, never outside the emulator", async () => {
  await run("createCafe", {cafeId: "msg-cafe", name: "M", plan: "main", expiresOn: "2099-01-01", email: "m@t.in", password: "password1234"}, boss);
  await run("updateCafe", {cafeId: "msg-cafe", creditChange: 15, requestId: "request-msg-000001"}, boss);
  const reg = (phone, consent) => run("registerCustomer", {cafeId: "msg-cafe", name: "A", phone, dob: "2000-01-01", consent});
  const credits = () => docs.get("cafes/msg-cafe").credits;
  await reg("9000000071", true);
  assert.equal(credits(), 15, "live mode: nothing sent, nothing charged");
  process.env.FUNCTIONS_EMULATOR = "true";
  try {
    await reg("9000000072", false); assert.equal(credits(), 15, "no consent");
    const c = await reg("9000000073", true); assert.equal(credits(), 5);
    await reg("9000000074", true); assert.equal(credits(), 5, "not enough credits, never negative");
    const me = {cafeId: "msg-cafe", customerId: c.customerId, token: c.token};
    await run("setConsent", {...me, allow: false});
    await no(run("setConsent", {...me, token: "0".repeat(48), allow: true}), "permission-denied");
    await run("updateCafe", {cafeId: "msg-cafe", creditChange: 100, requestId: "request-msg-000002"}, boss);
    const p = "cafes/msg-cafe/customers/" + c.customerId; docs.set(p, {...docs.get(p), nextLoyaltyAt: 1});
    await run("runLoyalty", {}, boss); assert.equal(credits(), 105, "opted out");
    const view = await as("history", {}, "m@t.in");
    assert.deepEqual(view.messages.map(m => m.status).sort(), ["mock_sent", "skipped_no_credits"]);
  } finally { delete process.env.FUNCTIONS_EMULATOR; }
});

test("branding, customer history, platform settings, protected delete", async () => {
  await no(as("updateBranding", {accent: "red"}, "m@t.in"), "invalid-argument");
  await no(as("updateBranding", {logo: "data:image/svg+xml;base64,AAAA"}, "m@t.in"), "invalid-argument");
  await as("updateBranding", {accent: "#112233", tagline: "Hi", logo: "data:image/png;base64,AAAA"}, "m@t.in");
  await as("updateBranding", {accent: "#445566"}, "m@t.in");
  assert.equal((await run("cafeInfo", {cafeId: "msg-cafe"})).branding.logo, "data:image/png;base64,AAAA");
  const [path] = [...docs].find(([k]) => k.startsWith("cafes/msg-cafe/customers/"));
  const id = path.split("/").pop();
  assert.equal((await as("customerHistory", {customerId: id}, "m@t.in")).coupons.length >= 1, true);
  await no(as("customerHistory", {customerId: id}, "v@t.in"), "not-found");
  await no(as("platform", {}, "m@t.in"), "permission-denied");
  await no(as("activity", {}, "m@t.in"), "permission-denied");
  await run("platform", {messageCost: 20, contact: "Call us"}, boss);
  assert.deepEqual(await run("publicInfo", {}), {contact: "Call us"});
  await no(as("deleteCafe", {cafeId: "msg-cafe", confirm: "msg-cafe"}, "m@t.in"), "permission-denied");
  await no(run("deleteCafe", {cafeId: "msg-cafe", confirm: "msg-cafe"}, boss), "failed-precondition");
  await run("updateCafe", {cafeId: "msg-cafe", suspended: true}, boss);
  await no(run("deleteCafe", {cafeId: "msg-cafe", confirm: "x"}, boss), "invalid-argument");
  await run("deleteCafe", {cafeId: "msg-cafe", confirm: "msg-cafe"}, boss);
  assert(![...docs.keys()].some(k => k.startsWith("cafes/msg-cafe")));
  assert(![...users.values()].some(u => u.email === "m@t.in"));
  assert(docs.has("cafes/visit-cafe"));
});

test("shared Wi-Fi: 40 customers can register; one number cannot hammer", async () => {
  await run("createCafe", {cafeId: "wifi-cafe", name: "W", plan: "trial", expiresOn: "2099-01-01", email: "w@t.in", password: "password1234"}, boss);
  const reg = i => run("registerCustomer", {cafeId: "wifi-cafe", name: "A", phone: "9" + String(100000000 + i), dob: "2000-01-01"});
  for (let i = 0; i < 40; i++) await reg(i);
  for (let i = 0; i < 4; i++) await no(reg(0), "already-exists");
  await no(reg(0), "resource-exhausted");
});

test("cafe accent at creation, and past coupons for the customer", async () => {
  const base = {cafeId: "tint-cafe", name: "T", plan: "trial", expiresOn: "2099-01-01", email: "tint@t.in", password: "password1234"};
  await no(run("createCafe", {...base, accent: "blue"}, boss), "invalid-argument");
  await run("createCafe", {...base, accent: "#0a7d55"}, boss);
  assert.equal((await run("cafeInfo", {cafeId: "tint-cafe"})).branding.accent, "#0a7d55");
  const c = await run("registerCustomer", {cafeId: "tint-cafe", name: "A", phone: "9000000091", dob: "2000-01-01"});
  const me = {cafeId: "tint-cafe", customerId: c.customerId, token: c.token};
  const path = "cafes/tint-cafe/coupons/" + c.code;
  docs.set(path, {...docs.get(path), status: "redeemed", redeemedAt: 5});
  const mine = await run("myCoupons", me);
  assert.equal(mine.coupons.length, 0);
  assert.deepEqual(mine.past.map(p => [p.code, p.status, p.redeemedAt]), [[c.code, "redeemed", 5]]);
});
