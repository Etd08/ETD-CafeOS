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
module.exports = {HOUR, PLANS, welcomeDiscount, loyaltyDiscount, normalisePhone, ageOn, isActive, bill};
