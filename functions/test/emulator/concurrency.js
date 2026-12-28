// Real concurrency test. Needs the Firebase emulators. Run from the project root:
// npx firebase-tools emulators:exec --project demo-cafeos --only auth,functions,firestore "node --test functions/test/emulator/concurrency.js"
const test = require("node:test"), assert = require("node:assert");
const P = "demo-cafeos", FN = `http://127.0.0.1:5001/${P}/asia-south1/`, AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/";
const post = async (url, body, headers = {}) => (await fetch(url, {method: "POST", headers: {"content-type": "application/json", ...headers}, body: JSON.stringify(body)})).json();
const call = (name, data, token) => post(FN + name, {data}, token ? {authorization: "Bearer " + token} : {});
const ok = r => { assert(!r.error, JSON.stringify(r.error)); return r.result; };
const login = async email => (await post(AUTH + "accounts:signInWithPassword?key=x", {email, password: "password1234", returnSecureToken: true})).idToken;
const parallel = (count, fn) => Promise.all(Array.from({length: count}, (_, i) => fn(i)));
const wins = results => results.filter(r => !r.error).length;

test("concurrent operations", {timeout: 120000}, async () => {
  const run = Date.now().toString(36), cafeId = "race-" + run;
  const su = await post(AUTH + "accounts:signUp?key=x", {email: `su-${run}@test.in`, password: "password1234"});
  await post(AUTH + `projects/${P}/accounts:update`, {localId: su.localId, customAttributes: '{"role":"superAdmin"}'}, {authorization: "Bearer owner"});
  const boss = await login(`su-${run}@test.in`);
  ok(await call("createCafe", {cafeId, name: "Race", plan: "trial", expiresOn: "2099-01-01", email: `a-${run}@test.in`, password: "password1234"}, boss));
  const admin = await login(`a-${run}@test.in`);

  const staff = await parallel(5, i => call("createStaff", {email: `s${i}-${run}@test.in`, password: "password1234"}, admin));
  assert.equal(wins(staff), 2, "staff limit: " + JSON.stringify(staff));

  const reg = phone => call("registerCustomer", {cafeId, name: "A", phone, dob: "2000-01-01"});
  const same = await parallel(5, () => reg("9876543210"));
  assert.equal(wins(same), 1, "duplicate registration: " + JSON.stringify(same));
  const codes = (await parallel(8, i => reg("900000000" + i))).map(r => ok(r).code);
  assert.equal(new Set(codes).size, 8);

  const token = await login(`s${staff.findIndex(r => !r.error)}-${run}@test.in`);
  const redeem = await parallel(5, () => call("redeemCoupon", {code: codes[0], amount: 500}, token));
  assert.equal(wins(redeem), 1, "double redemption: " + JSON.stringify(redeem));

  ok(await call("updateCafe", {cafeId, creditChange: 100, requestId: `add-${run}-0000000000`}, boss));
  const off = await parallel(5, i => call("updateCafe", {cafeId, creditChange: -30, requestId: `off-${run}-000000000${i}`}, boss));
  assert.equal(wins(off), 3, "deductions: " + JSON.stringify(off));
  await parallel(5, () => call("updateCafe", {cafeId, creditChange: 50, requestId: `dup-${run}-0000000000`}, boss));
  assert.equal(ok(await call("cafeOverview", {cafeId}, boss)).cafe.credits, 60);

  // Make one customer due (emulator-only direct write), then run the job five times at once.
  const view = ok(await call("cafeOverview", {cafeId}, boss));
  const patched = await fetch(`http://127.0.0.1:8080/v1/projects/${P}/databases/(default)/documents/cafes/${cafeId}/customers/${view.customers[0].id}?updateMask.fieldPaths=nextLoyaltyAt`,
    {method: "PATCH", headers: {"content-type": "application/json", authorization: "Bearer owner"}, body: JSON.stringify({fields: {nextLoyaltyAt: {integerValue: "1"}}})});
  assert(patched.ok);
  await parallel(5, () => call("runLoyalty", {}, boss));
  const after = ok(await call("cafeOverview", {cafeId}, boss));
  assert.equal(after.coupons.filter(c => c.type === "loyalty").length, 1, "one loyalty coupon per due date");

  ok(await call("updateCafe", {cafeId, plan: "main"}, boss));
  const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(5, 10);
  ok(await call("registerCustomer", {cafeId, name: "B", phone: "9111111111", dob: "2000-" + today}));
  // Too new at first, then made old enough with an emulator-only direct write.
  ok(await call("runLoyalty", {}, boss));
  const fresh = ok(await call("cafeOverview", {cafeId}, boss));
  assert.equal(fresh.coupons.filter(c => c.type === "birthday").length, 0, "new customer gets no birthday coupon");
  const newest = fresh.customers.find(c => c.phone === "9111111111");
  assert((await fetch(`http://127.0.0.1:8080/v1/projects/${P}/databases/(default)/documents/cafes/${cafeId}/customers/${newest.id}?updateMask.fieldPaths=createdAt`,
    {method: "PATCH", headers: {"content-type": "application/json", authorization: "Bearer owner"}, body: JSON.stringify({fields: {createdAt: {integerValue: "1"}}})})).ok);
  await parallel(5, () => call("runLoyalty", {}, boss));
  const born = ok(await call("cafeOverview", {cafeId}, boss)).coupons.filter(c => c.type === "birthday");
  assert.equal(born.length, 1, "one birthday coupon per year");

  const seen = await parallel(5, () => call("recordVisit", {phone: "9000000001"}, token));
  assert.equal(seen.map(ok).filter(r => r.counted).length, 1, "one visit per day");
  assert.equal(ok(await call("recordVisit", {phone: "9000000000"}, token)).counted, false, "redeeming already counted today");
  assert.equal(ok(await call("history", {cafeId}, token)).redemptions.length, 1);

  // Mock WhatsApp: many registrations at once must never push credits below zero.
  const cost = ok(await call("platform", {}, boss)).messageCost;
  const before = ok(await call("cafeOverview", {cafeId}, boss)).cafe.credits;
  await parallel(8, i => call("registerCustomer", {cafeId, name: "M", phone: "933333333" + i, dob: "2000-01-01", consent: true}));
  const end = ok(await call("cafeOverview", {cafeId}, boss));
  assert.equal(end.cafe.credits, before - cost * Math.min(8, Math.floor(before / cost)), "credits after mock messages");

  ok(await call("updateCafe", {cafeId, suspended: true}, boss));
  ok(await call("deleteCafe", {cafeId, confirm: cafeId}, boss));
  assert.equal((await call("cafeOverview", {cafeId}, boss)).error.status, "NOT_FOUND");
});
