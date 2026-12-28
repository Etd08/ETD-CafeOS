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
test("loyalty discount distribution", () => {
  const n = 100000, c = {5: 0, 7: 0, 10: 0, 15: 0};
  for (let i = 0; i < n; i++) c[L.loyaltyDiscount()]++;
  for (const [percent, share] of [[5,.5],[7,.25],[10,.2],[15,.05]]) assert(Math.abs(c[percent]/n - share) < 0.01);
});
test("birthday odds and leap day", () => {
  const n = 100000, c = {20: 0, 22: 0, 25: 0};
  for (let i = 0; i < n; i++) c[L.birthdayDiscount()]++;
  for (const [percent, share] of [[20,.5],[22,.3],[25,.2]]) assert(Math.abs(c[percent]/n - share) < 0.01);
  const on = d => L.birthdaysToday(Date.parse(d + "T10:00:00+05:30")).days;
  assert.deepEqual(on("2027-02-28"), ["02-28", "02-29"]);
  assert.deepEqual(on("2028-02-28"), ["02-28"]);
  assert.deepEqual(L.birthdaysToday(Date.parse("2026-12-31T19:00:00Z")), {year: 2027, days: ["01-01"]});
});
test("periods, names and ranking", () => {
  const at = s => Date.parse(s + "+05:30");
  assert.deepEqual(L.periods(at("2027-01-01T00:30:00")), {day: "2027-01-01", week: "2026-12-28", month: "2027-01-01", year: "2027-01-01"});
  assert.equal(L.publicName("  asha  rani verma "), "asha V.");
  assert.equal(L.publicName("Priya"), "Priya");
  const v = (customerId, s) => ({customerId, at: at(s)});
  const list = L.ranking([v("b", "2026-12-29T10:00:00"), v("a", "2026-12-28T10:00:00"), v("c", "2026-12-20T10:00:00")], "2026-12-28");
  assert.deepEqual(list.map(x => x.customerId), ["a", "b"]);
});
