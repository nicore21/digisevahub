import { test } from "node:test";
import assert from "node:assert/strict";
import { priceFor, applyDebit, applyCredit, effectivePlan, planExpiry, buildUpiLink } from "../src/wallet.js";
import { getService } from "../src/services.js";
import { hashPassword, verifyPassword, makeSession, verifySession } from "../src/auth.js";
import { getApiService, runApiService, apiConfigured } from "../src/api_services.js";

test("wallet debit and insufficient balance", () => {
  assert.deepEqual(applyDebit(10000, 3000), { ok: true, balanceAfter: 7000 });
  assert.equal(applyDebit(2000, 3000).ok, false);
  assert.equal(applyDebit(10000, -5).ok, false);
  assert.deepEqual(applyDebit(5000, 0), { ok: true, balanceAfter: 5000 });
});

test("wallet credit", () => {
  assert.deepEqual(applyCredit(1000, 500), { ok: true, balanceAfter: 1500 });
  assert.equal(applyCredit(1000, 0).ok, false);
});

test("priceFor per plan", () => {
  const svc = getService("aadhaar-pvc-order");
  assert.equal(priceFor(svc, "free"), 8000);
  assert.equal(priceFor(svc, "pro"), 6000);
  assert.equal(priceFor(svc, "premium"), 4500);
  assert.equal(priceFor(svc, "business"), 3500);
  assert.equal(priceFor(getService("pan-apply"), "free"), 25000);
  assert.equal(priceFor(getService("passport-photo"), "business"), 0);
  assert.equal(priceFor(svc, "unknown-plan"), 8000);
});

test("expired plan falls back to free; buying extends", () => {
  const now = Date.now();
  const active = { plan: "pro", plan_expires_at: new Date(now + 86400000).toISOString() };
  const expired = { plan: "pro", plan_expires_at: new Date(now - 86400000).toISOString() };
  assert.equal(effectivePlan(active, now), "pro");
  assert.equal(effectivePlan(expired, now), "free");
  const extended = new Date(planExpiry(active, "pro", now)).getTime();
  assert.ok(extended > now + 30 * 86400000);
});

test("password hash verify", async () => {
  const { hash, salt } = await hashPassword("secret123");
  assert.equal(await verifyPassword("secret123", salt, hash), true);
  assert.equal(await verifyPassword("wrong", salt, hash), false);
  const other = await hashPassword("secret123");
  assert.notEqual(other.salt, salt);
});

test("session sign/verify", async () => {
  const token = await makeSession("s3cret", { uid: 7 });
  assert.equal((await verifySession("s3cret", token)).uid, 7);
  assert.equal(await verifySession("other", token), null);
  assert.equal(await verifySession("s3cret", "garbage"), null);
});

test("UPI link builder", () => {
  const link = buildUpiLink({ upiId: "shop@upi", name: "My Shop", amountPaise: 15050, note: "Recharge" });
  assert.ok(link.startsWith("upi://pay?"));
  assert.ok(link.includes("pa=shop%40upi"));
  assert.ok(link.includes("am=150.50"));
  assert.ok(link.includes("cu=INR"));
});

// ---- API plug-in layer ----
function fakeWallet(startPaise) {
  const state = { balance: startPaise, logs: [] };
  return {
    state,
    debit: async (amt) => {
      const r = applyDebit(state.balance, amt);
      if (r.ok) state.balance = r.balanceAfter;
      return r;
    },
    credit: async (amt) => { state.balance += amt; return { ok: true, balanceAfter: state.balance }; },
    log: async (key, price, note) => state.logs.push({ key, price, note }),
  };
}

test("API service: coming soon when key missing, no charge", async () => {
  const svc = getApiService("pan_details");
  const w = fakeWallet(100000);
  assert.equal(apiConfigured({}), false);
  const out = await runApiService({}, svc, { pan: "ABCDE1234F" }, priceFor(svc, "free"), w);
  assert.equal(out.ok, false);
  assert.equal(out.comingSoon, true);
  assert.equal(w.state.balance, 100000);
});

test("API service: debit then refund on provider failure", async () => {
  const svc = getApiService("vehicle_rc_details");
  const w = fakeWallet(10000);
  const env = { API_BASE_URL: "https://provider.example", API_KEY: "test-key" };
  const fetchImpl = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const out = await runApiService(env, svc, { vehicle: "MH15AB1234" }, priceFor(svc, "free"),
    { ...w, fetchImpl });
  assert.equal(out.ok, false);
  assert.equal(out.refunded, true);
  assert.equal(w.state.balance, 10000); // fully refunded
  assert.equal(w.state.logs[0].note, "failed-refunded");
});

test("API service: success debits once and returns result", async () => {
  const svc = getApiService("mobile_info");
  const w = fakeWallet(10000);
  const env = { API_BASE_URL: "https://provider.example/", API_KEY: "test-key" };
  let seenUrl, seenAuth;
  const fetchImpl = async (url, opts) => {
    seenUrl = url; seenAuth = opts.headers.Authorization;
    return { ok: true, status: 200, json: async () => ({ success: true, name: "Test" }) };
  };
  const price = priceFor(svc, "pro");
  assert.equal(price, 3500);
  const out = await runApiService(env, svc, { mobile: "9876543210" }, price, { ...w, fetchImpl });
  assert.equal(out.ok, true);
  assert.equal(out.result.name, "Test");
  assert.equal(w.state.balance, 10000 - 3500);
  assert.equal(seenUrl, "https://provider.example/mobile-info");
  assert.equal(seenAuth, "Bearer test-key");
});

test("API service: insufficient balance, provider never called", async () => {
  const svc = getApiService("aadhaar_to_pan");
  const w = fakeWallet(100);
  const env = { API_BASE_URL: "https://provider.example", API_KEY: "k" };
  let called = false;
  const out = await runApiService(env, svc, { aadhaar: "123456789012" }, priceFor(svc, "free"),
    { ...w, fetchImpl: async () => { called = true; } });
  assert.equal(out.ok, false);
  assert.equal(called, false);
  assert.equal(w.state.balance, 100);
});

test("API service: invalid input rejected before debit", async () => {
  const svc = getApiService("pan_details");
  const w = fakeWallet(100000);
  const env = { API_BASE_URL: "https://provider.example", API_KEY: "k" };
  const out = await runApiService(env, svc, { pan: "bad" }, 5000, { ...w, fetchImpl: async () => ({}) });
  assert.equal(out.ok, false);
  assert.equal(w.state.balance, 100000);
});
