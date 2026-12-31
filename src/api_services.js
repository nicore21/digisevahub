// API-backed services registry (plug-in layer).
// The provider is NOT wired yet: Abhi will supply the provider + API key later.
// Base URL and key come from env (API_BASE_URL, API_KEY) — never hardcode them.
// Until both env vars are set, these services show "Coming soon" and cannot
// be charged. Paths below are placeholders to adjust to the provider's docs.

const p = (free, pro, premium, business) => ({ free, pro, premium, business });

export const API_SERVICES = [
  { key: "aadhaar_to_pan", name: "Aadhaar to PAN Find", category: "Information Services",
    desc: "Aadhaar number se linked PAN ki jaankari.",
    fields: [{ name: "aadhaar", label: "Aadhaar Number", type: "text", pattern: "^[0-9]{12}$", placeholder: "12 digit Aadhaar" }],
    prices: p(5000, 4000, 3000, 2500),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/aadhaar-to-pan", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "pan_details", name: "PAN Details Info", category: "Information Services",
    desc: "PAN number se naam aur details.",
    fields: [{ name: "pan", label: "PAN Number", type: "text", pattern: "^[A-Za-z]{5}[0-9]{4}[A-Za-z]$", placeholder: "ABCDE1234F" }],
    prices: p(5000, 4000, 3000, 2500),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/pan-details", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "vehicle_rc_details", name: "Vehicle RC Details", category: "Vehicle Services",
    desc: "Gaadi number se RC / owner details.",
    fields: [{ name: "vehicle", label: "Vehicle Number", type: "text", pattern: "^[A-Za-z0-9-]{6,15}$", placeholder: "MH15AB1234" }],
    prices: p(3000, 2000, 1500, 1000),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/vehicle-rc", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "mobile_info", name: "Mobile Number Info", category: "Information Services",
    desc: "Mobile number se naam / operator jaankari.",
    fields: [{ name: "mobile", label: "Mobile Number", type: "tel", pattern: "^[6-9][0-9]{9}$", placeholder: "10 digit mobile" }],
    prices: p(5000, 3500, 2500, 2000),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/mobile-info", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "voter_details", name: "Voter Details Info", category: "Voter Services",
    desc: "EPIC number se voter details.",
    fields: [{ name: "epic", label: "EPIC / Voter ID Number", type: "text", pattern: "^[A-Za-z0-9]{8,16}$", placeholder: "EPIC number" }],
    prices: p(4000, 3000, 2500, 2000),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/voter-details", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "ration_details", name: "Ration Card Details", category: "Ration Services",
    desc: "Ration card number se member details.",
    fields: [{ name: "ration", label: "Ration Card Number", type: "text", pattern: "^[A-Za-z0-9-]{6,20}$", placeholder: "Ration card number" }],
    prices: p(4000, 3000, 2500, 2000),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/ration-details", method: "POST", authHeaderEnv: "API_KEY" } },
  { key: "dl_details", name: "DL Details Info", category: "Vehicle Services",
    desc: "Driving licence number se details.",
    fields: [
      { name: "dl", label: "DL Number", type: "text", pattern: "^[A-Za-z0-9-]{8,20}$", placeholder: "DL number" },
      { name: "dob", label: "Date of Birth", type: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" },
    ],
    prices: p(5000, 4000, 3000, 2500),
    provider: { baseUrlEnv: "API_BASE_URL", path: "/dl-details", method: "POST", authHeaderEnv: "API_KEY" } },
];

export const getApiService = (key) => API_SERVICES.find((s) => s.key === key) || null;

export function apiConfigured(env) {
  return !!(env && env.API_BASE_URL && env.API_KEY);
}

// Validate submitted input against the field spec. Returns {ok} or {ok:false,error}.
export function validateApiInput(service, input) {
  const clean = {};
  for (const f of service.fields) {
    const v = String(input?.[f.name] ?? "").trim();
    if (!v) return { ok: false, error: `${f.label} zaroori hai.` };
    if (f.pattern && !new RegExp(f.pattern).test(v))
      return { ok: false, error: `${f.label} sahi format me nahi hai.` };
    clean[f.name] = v;
  }
  return { ok: true, input: clean };
}

// Call the provider. fetchImpl injectable for tests. Throws on failure/timeout.
export async function callProvider(env, service, input, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const base = String(env[service.provider.baseUrlEnv] || "").replace(/\/$/, "");
  const key = env[service.provider.authHeaderEnv];
  if (!base || !key) throw new Error("API not configured");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(base + service.provider.path, {
      method: service.provider.method || "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-API-Key": key },
      body: JSON.stringify(input),
      signal: ctrl.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Provider error (${res.status})`);
    if (data && data.success === false) throw new Error(data.message || "Provider ne result nahi diya");
    return data;
  } finally {
    clearTimeout(timer);
  }
}

// Full paid-API flow with injected wallet ops (so it is unit-testable):
// check config -> debit -> call -> success: log & return; failure: refund & log.
// deps: { debit(amount)->{ok,error,balanceAfter}, credit(amount,note), log(key,price,note), fetchImpl }
export async function runApiService(env, service, input, pricePaise, deps) {
  if (!apiConfigured(env))
    return { ok: false, comingSoon: true, error: "Yeh service jald aa rahi hai (Coming soon)." };
  const valid = validateApiInput(service, input);
  if (!valid.ok) return { ok: false, error: valid.error };

  const debit = await deps.debit(pricePaise, service.name, service.key);
  if (!debit.ok) return { ok: false, error: debit.error };

  try {
    const result = await callProvider(env, service, valid.input, { fetchImpl: deps.fetchImpl });
    await deps.log(service.key, pricePaise, "success");
    return { ok: true, result, balanceAfter: debit.balanceAfter };
  } catch (e) {
    await deps.credit(pricePaise, `Refund: ${service.name} fail`, service.key);
    await deps.log(service.key, 0, "failed-refunded");
    return { ok: false, refunded: true, error: "Service fail ho gayi, paisa wallet me wapas kar diya gaya hai." };
  }
}
