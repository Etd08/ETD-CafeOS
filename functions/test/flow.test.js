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
      .filter(k => filters.every(([f, v]) => docs.get(k)[f] === v)).map(snapOf);
    return {docs: list, size: list.length};
  };
  const q = {get, doc: id => doc(`${path}/${id || "id" + ++n}`), where: (f, _, v) => col(path, [...filters, [f, v]]),
    orderBy: () => q, limit: () => q, count: () => ({get: async () => { const s = await get(); return {data: () => ({count: s.size})}; }})};
  return q;
}
const writer = () => ({set: (r, v) => docs.set(r.path, v), update: (r, v) => docs.set(r.path, {...docs.get(r.path), ...v}),
  delete: r => docs.delete(r.path), get: r => r.get(), commit: async () => {}});
const db = {collection: c => col(c), batch: writer,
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
  await no(as("verifyCoupon", {code: c.code}, "b@t.in"), "not-found");
  const both = await Promise.allSettled([1, 2].map(() => as("redeemCoupon", {code: c.code, amount: 500}, "s1@t.in")));
  assert.equal(both.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await as("dashboard", {cafeId: "tea-cafe"}, "a@t.in")).cafe.name, "milk-cafe");
  await no(run("updateCafe", {cafeId: "milk-cafe", creditChange: -1}, boss), "failed-precondition");
  await run("updateCafe", {cafeId: "milk-cafe", suspended: true}, boss);
  await no(run("registerCustomer", {...reg, phone: "9876500000"}), "failed-precondition");
  assert.deepEqual(await run("cafeInfo", {cafeId: "milk-cafe"}), {active: false});
});
