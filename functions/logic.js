"use strict";
const {randomInt} = require("node:crypto");
const HOUR = 3600000;
const WELCOME = [[50,1,5],[30,6,10],[15,11,15],[5,16,20]];
const PLANS = {trial:{staffLimit:2}, main:{staffLimit:5}};

function welcomeDiscount(rand = randomInt) {
  let roll = rand(0, 100);
  for (const [weight, min, max] of WELCOME) {
    if (roll < weight) return rand(min, max + 1);
    roll -= weight;
  }
  throw new Error("Invalid probability table");
}
const LOYALTY = [[50,5],[25,7],[20,10],[5,15]];
function loyaltyDiscount(rand = randomInt) {
  let roll = rand(0, 100);
  for (const [weight, percent] of LOYALTY) {
    if (roll < weight) return percent;
    roll -= weight;
  }
  throw new Error("Invalid probability table");
}
const BIRTHDAY = [[50,20],[30,22],[20,25]];
function birthdayDiscount(rand = randomInt) {
  let roll = rand(0, 100);
  for (const [weight, percent] of BIRTHDAY) {
    if (roll < weight) return percent;
    roll -= weight;
  }
  throw new Error("Invalid probability table");
}
// Which stored "MM-DD" birthdays are celebrated today (IST). 29 Feb is celebrated on 28 Feb in other years.
function birthdaysToday(now) {
  const today = new Date(now + 5.5 * HOUR).toISOString();
  const year = Number(today.slice(0, 4)), md = today.slice(5, 10);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return {year, days: md === "02-28" && !leap ? [md, "02-29"] : [md]};
}
// IST calendar day, and the first day of the current week (Monday), month and year.
function periods(now) {
  const d = new Date(now + 5.5 * HOUR);
  const day = d.toISOString().slice(0, 10);
  const monday = new Date(Date.parse(day) - ((d.getUTCDay() + 6) % 7) * 24 * HOUR).toISOString().slice(0, 10);
  return {day, week: monday, month: day.slice(0, 7) + "-01", year: day.slice(0, 4) + "-01-01"};
}
function publicName(name) {
  const words = String(name || "").trim().split(/\s+/);
  return words.length > 1 ? `${words[0]} ${[...words.at(-1)][0].toUpperCase()}.` : words[0];
}
// Most visits first; on a tie, whoever reached that number earlier.
function ranking(visits, from, top = 5) {
  const totals = new Map();
  for (const v of visits) {
    if (periods(v.at).day < from) continue;
    const t = totals.get(v.customerId) || {customerId: v.customerId, visits: 0, last: 0};
    t.visits++; t.last = Math.max(t.last, v.at);
    totals.set(v.customerId, t);
  }
  return [...totals.values()].sort((a, b) => b.visits - a.visits || a.last - b.last).slice(0, top);
}
function normalisePhone(input) {
  const digits = String(input || "").replace(/[\s\-+()]/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}
function ageOn(dob, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob || "")) return null;
  const date = new Date(dob + "T00:00:00Z");
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0,10) !== dob) return null;
  const today = new Date(now + 5.5 * HOUR); // IST
  let age = today.getUTCFullYear() - date.getUTCFullYear();
  const md = d => d.toISOString().slice(5,10);
  if (md(today) < md(date)) age--;
  return age;
}
const isActive = (cafe, now) => !!cafe && cafe.suspended !== true && cafe.expiresAt > now;

function bill(amount, percent, settings = {}) {
  const paise = Math.round(Number(amount) * 100);
  if (!Number.isFinite(paise) || paise <= 0 || paise > 1e9) throw new Error("Enter a valid bill amount");
  if (settings.minBill && paise < settings.minBill * 100) throw new Error(`Minimum bill is Rs ${settings.minBill}`);
  let off = Math.round(paise * percent / 100);
  if (settings.maxDiscount) off = Math.min(off, settings.maxDiscount * 100);
  return {billAmount: paise/100, discountAmount: off/100, finalAmount: (paise-off)/100};
}
module.exports = {HOUR, PLANS, welcomeDiscount, loyaltyDiscount, birthdayDiscount, birthdaysToday, periods, publicName, ranking, normalisePhone, ageOn, isActive, bill};
