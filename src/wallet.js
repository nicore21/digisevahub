// Pure wallet / pricing helpers. Money is always integer paise.
import { PLANS } from "./services.js";

export function priceFor(service, plan) {
  if (!service) return null;
  const key = PLANS[plan] ? plan : "free";
  return service.prices[key] ?? service.prices.free;
}

export function isPlanActive(user, now = Date.now()) {
  if (!user || !user.plan || user.plan === "free") return false;
  if (!user.plan_expires_at) return false;
  return new Date(user.plan_expires_at).getTime() > now;
}

// Plan actually used for pricing (expired paid plan falls back to free).
export function effectivePlan(user, now = Date.now()) {
  return isPlanActive(user, now) ? user.plan : "free";
}

export function applyDebit(balancePaise, amountPaise) {
  if (!Number.isInteger(amountPaise) || amountPaise < 0)
    return { ok: false, error: "Invalid amount." };
  if (amountPaise > balancePaise)
    return { ok: false, error: "Wallet balance kam hai. Pehle recharge karein." };
  return { ok: true, balanceAfter: balancePaise - amountPaise };
}

export function applyCredit(balancePaise, amountPaise) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0)
    return { ok: false, error: "Invalid amount." };
  return { ok: true, balanceAfter: balancePaise + amountPaise };
}

// New expiry when buying a plan: extend from current expiry if same plan active.
export function planExpiry(user, planKey, now = Date.now()) {
  const days = PLANS[planKey]?.days || 30;
  const base = user && user.plan === planKey && isPlanActive(user, now)
    ? new Date(user.plan_expires_at).getTime() : now;
  return new Date(base + days * 24 * 3600 * 1000).toISOString();
}

export function buildUpiLink({ upiId, name, amountPaise, note }) {
  const params = new URLSearchParams({ pa: upiId, pn: name || "DigiSevaHub", cu: "INR" });
  if (amountPaise > 0) params.set("am", (amountPaise / 100).toFixed(2));
  if (note) params.set("tn", note);
  return `upi://pay?${params.toString()}`;
}

export function qrImageUrl(data, size = 260) {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(data)}`;
}

export const formatRupees = (paise) =>
  "₹" + (paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const normaliseMobile = (m) => String(m || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
export const isValidMobile = (m) => /^[6-9]\d{9}$/.test(normaliseMobile(m));
