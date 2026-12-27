const test = require("node:test"), assert = require("node:assert");
const L = require("../logic");
test("welcome discount distribution", () => {
  const n = 100000, c = [0,0,0,0];
  for (let i = 0; i < n; i++) { const d = L.welcomeDiscount(); assert(d >= 1 && d <= 20); c[Math.ceil(d/5)-1]++; }
  [0.5,0.3,0.15,0.05].forEach((p,i) => assert(Math.abs(c[i]/n - p) < 0.01));
});
test("phone", () => { assert.equal(L.normalisePhone("+91 98765 43210"), "9876543210"); assert.equal(L.normalisePhone("12345"), null); });
test("age uses IST and rejects fake dates", () => {
  const now = Date.parse("2026-12-27T12:00:00+05:30");
  assert.equal(L.ageOn("2008-12-27", now), 18); assert.equal(L.ageOn("2008-12-28", now), 17); assert.equal(L.ageOn("2000-02-30", now), null);
});
test("active", () => { assert(L.isActive({expiresAt: 2}, 1)); assert(!L.isActive({expiresAt: 2, suspended: true}, 1)); assert(!L.isActive(undefined, 1)); });
test("bill", () => {
  assert.deepEqual(L.bill(500, 10), {billAmount:500, discountAmount:50, finalAmount:450});
  assert.equal(L.bill(500, 10, {maxDiscount:20}).finalAmount, 480);
  assert.throws(() => L.bill(50, 10, {minBill:100})); assert.throws(() => L.bill(-1, 10));
});
