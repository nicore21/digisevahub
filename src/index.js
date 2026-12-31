// DigiSevaHub — cyber-cafe services portal on Cloudflare Workers + D1.
// Retailer login (mobile+password), wallet with UPI-QR recharge approved by
// admin, plans with discounted rates, browser-only file tools, and paid
// order requests that admin processes manually. No data-lookup services.
import { SERVICES, CATEGORIES, PLANS, PLAN_KEYS, getService } from "./services.js";
import { hashPassword, verifyPassword, makeSession, verifySession, sessionSecret } from "./auth.js";
import {
  priceFor, effectivePlan, applyDebit, applyCredit, planExpiry,
  buildUpiLink, qrImageUrl, formatRupees, normaliseMobile, isValidMobile,
} from "./wallet.js";
import { API_SERVICES, getApiService, apiConfigured, runApiService } from "./api_services.js";

const esc = (s) => String(s ?? "").replace(/[&<>\"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type", ...extra } });
const html = (body, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
const redirect = (to, extra = {}) => new Response(null, { status: 302, headers: { Location: to, ...extra } });
const cookieVal = (req, name) => {
  const m = (req.headers.get("Cookie") || "").match(new RegExp(name + "=([^;]+)"));
  return m ? decodeURIComponent(m[1]) : null;
};
const setCookie = (name, value, maxAge = 7 * 24 * 3600) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// ---------- auth helpers ----------
async function currentUser(env, req) {
  const data = await verifySession(sessionSecret(env), cookieVal(req, "cp_session"));
  if (!data?.uid) return null;
  return env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(data.uid).first();
}
async function isAdmin(env, req) {
  if (!env.ADMIN_PASSWORD) return false;
  const data = await verifySession(sessionSecret(env), cookieVal(req, "cp_admin"));
  return !!data?.admin;
}

// ---------- wallet DB ops (conditional update prevents negative balance) ----------
async function debitWallet(env, userId, amountPaise, note, ref) {
  if (amountPaise === 0) {
    const u = await env.DB.prepare("SELECT wallet_paise FROM users WHERE id=?").bind(userId).first();
    return { ok: true, balanceAfter: u.wallet_paise };
  }
  const res = await env.DB.prepare(
    "UPDATE users SET wallet_paise = wallet_paise - ? WHERE id = ? AND wallet_paise >= ?"
  ).bind(amountPaise, userId, amountPaise).run();
  if (!res.meta.changes) return { ok: false, error: "Wallet balance kam hai. Pehle recharge karein." };
  const u = await env.DB.prepare("SELECT wallet_paise FROM users WHERE id=?").bind(userId).first();
  await env.DB.prepare(
    "INSERT INTO wallet_txns (user_id,type,amount_paise,balance_after,note,ref) VALUES (?,?,?,?,?,?)"
  ).bind(userId, "debit", amountPaise, u.wallet_paise, note || "", ref || "").run();
  return { ok: true, balanceAfter: u.wallet_paise };
}
async function creditWallet(env, userId, amountPaise, note, ref) {
  await env.DB.prepare("UPDATE users SET wallet_paise = wallet_paise + ? WHERE id = ?")
    .bind(amountPaise, userId).run();
  const u = await env.DB.prepare("SELECT wallet_paise FROM users WHERE id=?").bind(userId).first();
  await env.DB.prepare(
    "INSERT INTO wallet_txns (user_id,type,amount_paise,balance_after,note,ref) VALUES (?,?,?,?,?,?)"
  ).bind(userId, "credit", amountPaise, u.wallet_paise, note || "", ref || "").run();
  return { ok: true, balanceAfter: u.wallet_paise };
}
const logService = (env, userId, key, price) =>
  env.DB.prepare("INSERT INTO service_logs (user_id,service_key,price_paise) VALUES (?,?,?)")
    .bind(userId, key, price).run();

// ---------- layout ----------
function layout(title, body, user) {
  const nav = user
    ? `<a href="/dashboard">Dashboard</a><a href="/wallet">Wallet ${formatRupees(user.wallet_paise)}</a><a href="/orders">Orders</a><a href="/logs">Logs</a><a href="/plans">Plans</a><a href="#" onclick="logout();return false">Logout</a>`
    : `<a href="/#services">Services</a><a href="/#plans">Plans</a><a href="/login">Login</a><a class="btn small" href="/register">Register</a>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} — DigiSevaHub</title>
<style>
*{box-sizing:border-box}body{font-family:-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:#f4f7fb;color:#16233a}
header{background:#0b2a5b;color:#fff}header .wrap{display:flex;align-items:center;gap:18px;padding:14px 16px;flex-wrap:wrap}
.logo{font-size:22px;font-weight:800;color:#fff;text-decoration:none}.logo span{color:#ffb703}
nav{margin-left:auto;display:flex;gap:16px;align-items:center;flex-wrap:wrap}nav a{color:#dbe7ff;text-decoration:none;font-size:15px}
.wrap{max-width:1080px;margin:auto;padding:20px 16px}
.hero{background:linear-gradient(120deg,#0b2a5b,#1256a0);color:#fff;padding:56px 16px;text-align:center}
.hero h1{font-size:36px;margin:0 0 10px}.hero p{opacity:.92;max-width:640px;margin:auto}
.btn{display:inline-block;background:#ffb703;color:#16233a;border:0;border-radius:10px;padding:11px 20px;font-weight:700;cursor:pointer;text-decoration:none;font-size:15px}
.btn.small{padding:7px 14px}.btn.alt{background:#fff;color:#0b2a5b;border:1px solid #c9d6ee}
.btn.danger{background:#b3261e;color:#fff}.btn.green{background:#12805c;color:#fff}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
.card{background:#fff;border:1px solid #dde6f2;border-radius:14px;padding:18px}
.card h3{margin:0 0 6px;font-size:17px}.muted{color:#5b6b82;font-size:14px}
.price{font-weight:800;color:#0b2a5b;font-size:18px}.free{color:#12805c;font-weight:800}
input,select,textarea{padding:11px;border:1px solid #c9d6ee;border-radius:10px;font-size:16px;width:100%;margin:6px 0 12px}
label{font-size:14px;font-weight:600}form.card{max-width:440px;margin:24px auto}
table{width:100%;border-collapse:collapse;font-size:14px;background:#fff}td,th{padding:9px 8px;border-bottom:1px solid #e7eef8;text-align:left}
.badge{padding:2px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#eef2fa}
.pending{background:#fff3d6}.approved,.done,.confirmed{background:#e2f4ec}.rejected,.cancelled{background:#fdecec}.processing{background:#e3ecfd}
.msg{min-height:20px;color:#b3261e;font-weight:600}.ok{color:#12805c}
footer{background:#0b2a5b;color:#c9d6ee;padding:26px 16px;text-align:center;font-size:14px;margin-top:40px}
canvas{max-width:100%;border:1px solid #dde6f2;background:#fff}
</style></head><body>
<header><div class="wrap"><a class="logo" href="/">Cyber<span>Portal</span></a><nav>${nav}</nav></div></header>
${body}
<footer>DigiSevaHub ek independent cyber-cafe service platform hai. Yeh koi government website nahi hai.<br>
Sirf customer ki apni official file print/process karein.</footer>
<script>
async function api(path, body){ const r = await fetch(path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});
  const d = await r.json().catch(()=>({})); if(!r.ok) throw new Error(d.error||"Something went wrong"); return d; }
async function logout(){ await api("/api/logout"); location.href="/"; }
</script></body></html>`;
}

function serviceCards(plan) {
  return CATEGORIES.map((cat) => `
    <h2>${esc(cat)}</h2><div class="grid">
    ${SERVICES.filter((s) => s.category === cat).map((s) => {
      const price = priceFor(s, plan);
      const href = s.type === "tool" ? `/tool/${s.key}` : `/order/${s.key}`;
      return `<div class="card"><h3>${esc(s.name)}</h3><p class="muted">${esc(s.desc)}</p>
        <p>${price === 0 ? '<span class="free">FREE</span>' : `<span class="price">${formatRupees(price)}</span>`}</p>
        <a class="btn small" href="${href}">${s.type === "tool" ? "Open Tool" : "Order Karein"}</a></div>`;
    }).join("")}</div>`).join("");
}

function plansHtml(currentPlan) {
  return `<div class="grid">${PLAN_KEYS.map((k) => {
    const pl = PLANS[k];
    return `<div class="card"><h3>${pl.name}</h3>
      <p class="price">${pl.pricePaise === 0 ? "₹0" : formatRupees(pl.pricePaise) + " / month"}</p>
      <p class="muted">${k === "free" ? "Sab free tools + normal rate par paid services." : "Paid services par discounted rate."}</p>
      ${currentPlan === k ? '<span class="badge approved">Current Plan</span>'
        : k === "free" ? "" : `<button class="btn small" onclick="buyPlan('${k}')">Wallet se Buy Karein</button>`}
    </div>`;
  }).join("")}</div>
  <script>async function buyPlan(k){ if(!confirm(k+" plan wallet se buy karein?"))return;
    try{ await api("/api/plans/buy",{plan:k}); alert("Plan activate ho gaya!"); location.reload(); }
    catch(e){ alert(e.message); } }</script>`;
}

// ---------- pages ----------
function landingPage(env) {
  return layout("Cyber Cafe Services", `
  <div class="hero"><h1>Smart print, fast kaam.</h1>
    <p>Aapke cyber cafe ke liye print layout, PDF/photo tools aur card order services — ek hi portal par.</p>
    <p style="margin-top:20px"><a class="btn" href="/register">Free Register Karein</a>
    <a class="btn alt" href="/login">Login</a></p></div>
  <div class="wrap" id="services">${serviceCards("free")}${apiCards("free", apiConfigured(env), {})}
    <h2 id="plans">Plans</h2>${plansHtml(null)}
    <h2>Aksar pooche jaane wale sawaal</h2>
    <div class="card"><p><b>Kya yeh government website hai?</b><br>Nahi. Yeh ek independent platform hai, kisi government department se juda nahi hai.</p>
    <p><b>Wallet recharge kaise hota hai?</b><br>UPI QR par payment karke UTR submit karein. Admin verify karke wallet me balance add kar deta hai.</p>
    <p><b>Tools me file upload hoti hai kya?</b><br>Nahi. Print/PDF/photo tools aapke browser me hi chalte hain, file server par nahi jaati.</p>
    <p><b>Card order kaise milega?</b><br>Order request wallet se payment ke saath submit hoti hai. Admin manually process karke status update karta hai.</p></div>
  </div>`, null);
}

function loginPage() {
  return layout("Login", `<div class="wrap"><form class="card" onsubmit="return doLogin(event)">
    <h2>Retailer Login</h2>
    <label>Mobile Number</label><input id="mobile" inputmode="numeric" maxlength="10" required>
    <label>Password</label><input id="password" type="password" required>
    <button class="btn" style="width:100%">Login</button><p class="msg" id="msg"></p>
    <p class="muted">Account nahi hai? <a href="/register">Register karein</a></p></form></div>
  <script>async function doLogin(e){ e.preventDefault();
    try{ await api("/api/login",{mobile:mobile.value,password:password.value}); location.href="/dashboard"; }
    catch(err){ msg.textContent=err.message; } return false; }</script>`, null);
}

function registerPage() {
  return layout("Register", `<div class="wrap"><form class="card" onsubmit="return doRegister(event)">
    <h2>Register Karein</h2>
    <label>Poora Naam</label><input id="name" required>
    <label>Mobile Number</label><input id="mobile" inputmode="numeric" maxlength="10" required>
    <label>Email (optional)</label><input id="email" type="email">
    <label>Password (kam se kam 6 akshar)</label><input id="password" type="password" minlength="6" required>
    <button class="btn" style="width:100%">Account Banayein</button><p class="msg" id="msg"></p>
    <p class="muted">Account hai? <a href="/login">Login karein</a></p></form></div>
  <script>async function doRegister(e){ e.preventDefault();
    try{ await api("/api/register",{name:name.value,mobile:mobile.value,email:email.value,password:password.value});
      location.href="/dashboard"; }
    catch(err){ msg.textContent=err.message; } return false; }</script>`, null);
}

async function walletPage(env, user) {
  const { results: txns } = await env.DB.prepare(
    "SELECT * FROM wallet_txns WHERE user_id=? ORDER BY id DESC LIMIT 50").bind(user.id).all();
  const { results: reqs } = await env.DB.prepare(
    "SELECT * FROM recharge_requests WHERE user_id=? ORDER BY id DESC LIMIT 20").bind(user.id).all();
  const upiId = env.UPI_ID || "";
  const upiLink = upiId ? buildUpiLink({ upiId, name: env.UPI_NAME || "DigiSevaHub", note: "Wallet recharge " + user.mobile }) : "";
  return layout("Wallet", `<div class="wrap"><h2>Wallet</h2>
    <div class="card"><p class="muted">Balance</p><p class="price">${formatRupees(user.wallet_paise)}</p></div>
    <div class="grid" style="margin-top:14px">
      <div class="card"><h3>UPI se Recharge</h3>
        ${upiId ? `<p class="muted">QR scan karke payment karein, phir UTR submit karein. Admin verify karke balance add karega.</p>
        <img src="${qrImageUrl(upiLink)}" width="240" height="240" alt="UPI QR">
        <p><b>UPI ID:</b> ${esc(upiId)} <button class="btn small alt" onclick="navigator.clipboard.writeText('${esc(upiId)}')">Copy</button></p>
        <p><a class="btn small" href="${esc(upiLink)}">UPI App se Pay Karein</a></p>`
        : '<p class="msg">UPI ID abhi set nahi hai. Admin se sampark karein.</p>'}
      </div>
      <form class="card" style="margin:0" onsubmit="return doRecharge(event)"><h3>Payment ke baad UTR Submit Karein</h3>
        <label>Amount (₹)</label><input id="amount" type="number" min="10" step="1" required>
        <label>UTR / Transaction ID</label><input id="utr" required>
        <button class="btn">Submit Karein</button><p class="msg" id="msg"></p></form>
    </div>
    <h3>Recharge Requests</h3>
    <table><tr><th>Date</th><th>Amount</th><th>UTR</th><th>Status</th></tr>
    ${reqs.map((r) => `<tr><td>${esc(r.created_at)}</td><td>${formatRupees(r.amount_paise)}</td><td>${esc(r.utr)}</td><td><span class="badge ${esc(r.status)}">${esc(r.status)}</span></td></tr>`).join("") || '<tr><td colspan="4">Koi request nahi.</td></tr>'}</table>
    <h3>Transaction History</h3>
    <table><tr><th>Date</th><th>Type</th><th>Amount</th><th>Balance</th><th>Note</th></tr>
    ${txns.map((t) => `<tr><td>${esc(t.created_at)}</td><td>${esc(t.type)}</td><td>${formatRupees(t.amount_paise)}</td><td>${formatRupees(t.balance_after)}</td><td>${esc(t.note || "")}</td></tr>`).join("") || '<tr><td colspan="5">Koi transaction nahi.</td></tr>'}</table>
  </div>
  <script>async function doRecharge(e){ e.preventDefault();
    try{ await api("/api/wallet/recharge",{amount:Number(amount.value),utr:utr.value});
      msg.className="msg ok"; msg.textContent="Request submit ho gayi. Admin approve karega."; setTimeout(()=>location.reload(),1200); }
    catch(err){ msg.textContent=err.message; } return false; }</script>`, user);
}

async function ordersPage(env, user) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM service_orders WHERE user_id=? ORDER BY id DESC LIMIT 100").bind(user.id).all();
  return layout("Orders", `<div class="wrap"><h2>Mere Orders</h2>
    <table><tr><th>Date</th><th>Service</th><th>Price</th><th>Status</th></tr>
    ${results.map((o) => `<tr><td>${esc(o.created_at)}</td><td>${esc(getService(o.service_key)?.name || o.service_key)}</td><td>${formatRupees(o.price_paise)}</td><td><span class="badge ${esc(o.status)}">${esc(o.status)}</span></td></tr>`).join("") || '<tr><td colspan="4">Koi order nahi. <a href="/dashboard">Services dekhein</a></td></tr>'}
    </table></div>`, user);
}

async function logsPage(env, user) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM service_logs WHERE user_id=? ORDER BY id DESC LIMIT 100").bind(user.id).all();
  return layout("Service Logs", `<div class="wrap"><h2>Service Logs</h2>
    <table><tr><th>Date</th><th>Service</th><th>Price</th></tr>
    ${results.map((l) => `<tr><td>${esc(l.created_at)}</td><td>${esc(getService(l.service_key)?.name || l.service_key)}</td><td>${l.price_paise ? formatRupees(l.price_paise) : "FREE"}</td></tr>`).join("") || '<tr><td colspan="3">Koi log nahi.</td></tr>'}
    </table></div>`, user);
}

function plansPage(user) {
  return layout("Plans", `<div class="wrap"><h2>Plans & Upgrade</h2>
    <p class="muted">Plan wallet balance se buy hota hai, 30 din valid rehta hai. Bade plan me paid services sasti padti hain.</p>
    ${plansHtml(effectivePlan(user))}</div>`, user);
}

function orderPage(user, service) {
  const price = priceFor(service, effectivePlan(user));
  return layout(service.name, `<div class="wrap">
    <form class="card" onsubmit="return doOrder(event)"><h2>${esc(service.name)}</h2>
      <p class="muted">${esc(service.desc)}</p>
      <p class="price">${formatRupees(price)} <span class="muted" style="font-size:14px">(wallet se katega, balance ${formatRupees(user.wallet_paise)})</span></p>
      <label>Customer ka Naam</label><input id="cname" required>
      <label>Customer Mobile</label><input id="cmobile" inputmode="numeric" maxlength="10" required>
      <label>Address / Details</label><textarea id="details" rows="4" required placeholder="Poora address aur zaroori details likhein"></textarea>
      <button class="btn" style="width:100%">Order Submit Karein</button><p class="msg" id="msg"></p>
    </form></div>
  <script>async function doOrder(e){ e.preventDefault();
    if(!confirm("Wallet se ${formatRupees(price)} katega. Order karein?")) return false;
    try{ await api("/api/orders",{service:"${service.key}",details:{name:cname.value,mobile:cmobile.value,details:details.value}});
      msg.className="msg ok"; msg.textContent="Order submit ho gaya! Status Orders page par dekhein.";
      setTimeout(()=>location.href="/orders",1200); }
    catch(err){ msg.textContent=err.message; } return false; }</script>`, user);
}

// ---------- API services UI ----------

async function apiEnabledMap(env) {
  const { results } = await env.DB.prepare("SELECT key,value FROM settings WHERE key LIKE 'api_enabled:%'").all();
  const map = {};
  for (const r of results) map[r.key.slice(12)] = r.value === "1";
  return map; // missing = enabled by default once API configured
}

function apiCards(plan, configured, enabledMap) {
  const cats = [...new Set(API_SERVICES.map((s) => s.category))];
  return cats.map((cat) => `<h2>${esc(cat)}</h2><div class="grid">
    ${API_SERVICES.filter((s) => s.category === cat).map((s) => {
      const price = priceFor(s, plan);
      const live = configured && enabledMap[s.key] !== false;
      return `<div class="card"><h3>${esc(s.name)}</h3><p class="muted">${esc(s.desc)}</p>
        <p><span class="price">${formatRupees(price)}</span></p>
        ${live ? `<a class="btn small" href="/api-service/${s.key}">Use Karein</a>`
               : '<span class="badge pending">Coming Soon</span>'}</div>`;
    }).join("")}</div>`).join("");
}

function apiServicePage(user, service) {
  const price = priceFor(service, effectivePlan(user));
  const fields = service.fields.map((f) => `
    <label>${esc(f.label)}</label>
    <input id="f_${esc(f.name)}" type="${esc(f.type)}" ${f.pattern ? `pattern="${esc(f.pattern)}"` : ""}
      placeholder="${esc(f.placeholder || "")}" required>`).join("");
  return layout(service.name, `<div class="wrap">
    <form class="card" onsubmit="return doApi(event)"><h2>${esc(service.name)}</h2>
      <p class="muted">${esc(service.desc)}</p>
      <p class="price">${formatRupees(price)} <span class="muted" style="font-size:14px">(wallet se katega; fail hone par auto-refund)</span></p>
      ${fields}
      <button class="btn" style="width:100%">Submit Karein</button><p class="msg" id="msg"></p>
      <pre id="result" style="white-space:pre-wrap;background:#f4f7fb;padding:12px;border-radius:10px;display:none"></pre>
    </form></div>
  <script>async function doApi(e){ e.preventDefault(); msg.textContent="Processing...";
    const input={}; ${service.fields.map((f) => `input["${f.name}"]=document.getElementById("f_${f.name}").value;`).join("")}
    try{ const d=await api("/api/api-services/${service.key}",{input});
      msg.className="msg ok"; msg.textContent="Ho gaya! Balance: "+d.balance;
      result.style.display="block"; result.textContent=JSON.stringify(d.result,null,2); }
    catch(err){ msg.className="msg"; msg.textContent=err.message; } return false; }</script>`, user);
}

// ---------- browser tool pages (files never leave the browser) ----------
const TOOL_JS = {
  "passport-photo": `
    <input type="file" id="file" accept="image/*"><button class="btn" onclick="make()">8 Photo Sheet Banayein</button>
    <p class="muted">Photo center se 35x45mm crop hogi, A4 par 8 photo ki sheet milegi.</p><canvas id="cv"></canvas>
    <p><a class="btn alt" id="dl" download="passport-photos.png" style="display:none">Download PNG</a></p>
    <script>function make(){ const f=file.files[0]; if(!f)return alert("Photo chunein");
      const img=new Image(); img.onload=()=>{ const pw=413,ph=531,cols=4,rows=2,gap=30;
        cv.width=cols*pw+(cols+1)*gap; cv.height=rows*ph+(rows+1)*gap;
        const c=cv.getContext("2d"); c.fillStyle="#fff"; c.fillRect(0,0,cv.width,cv.height);
        const r=35/45; let sw=img.width,sh=sw/r; if(sh>img.height){sh=img.height;sw=sh*r;}
        const sx=(img.width-sw)/2, sy=Math.max(0,(img.height-sh)/4);
        for(let i=0;i<8;i++){ const x=gap+(i%cols)*(pw+gap), y=gap+Math.floor(i/cols)*(ph+gap);
          c.drawImage(img,sx,sy,sw,sh,x,y,pw,ph); c.strokeStyle="#ccc"; c.strokeRect(x,y,pw,ph); }
        dl.href=cv.toDataURL("image/png"); dl.style.display="inline-block"; };
      img.src=URL.createObjectURL(f); }</script>`,
  "photo-resize": `
    <input type="file" id="file" accept="image/*">
    <label>Target size (KB)</label><input id="kb" type="number" value="50" min="5">
    <label>Width (px)</label><input id="w" type="number" value="600" min="50">
    <button class="btn" onclick="make()">Resize Karein</button><p class="muted" id="info"></p>
    <p><a class="btn alt" id="dl" download="photo.jpg" style="display:none">Download JPG</a></p>
    <script>async function make(){ const f=file.files[0]; if(!f)return alert("Photo chunein");
      const img=new Image(); img.onload=async()=>{ const cv=document.createElement("canvas");
        cv.width=Number(w.value); cv.height=Math.round(img.height*cv.width/img.width);
        cv.getContext("2d").drawImage(img,0,0,cv.width,cv.height);
        let q=0.92, blob; do{ blob=await new Promise(r=>cv.toBlob(r,"image/jpeg",q)); q-=0.07; }
        while(blob.size>Number(kb.value)*1024 && q>0.1);
        info.textContent="Size: "+Math.round(blob.size/1024)+" KB";
        dl.href=URL.createObjectURL(blob); dl.style.display="inline-block"; };
      img.src=URL.createObjectURL(f); }</script>`,
  "signature-resize": `
    <input type="file" id="file" accept="image/*">
    <label>Target size (KB)</label><input id="kb" type="number" value="20" min="3">
    <button class="btn" onclick="make()">Resize Karein</button><p class="muted" id="info"></p>
    <p><a class="btn alt" id="dl" download="signature.jpg" style="display:none">Download JPG</a></p>
    <script>async function make(){ const f=file.files[0]; if(!f)return alert("Signature image chunein");
      const img=new Image(); img.onload=async()=>{ const cv=document.createElement("canvas");
        cv.width=300; cv.height=Math.round(img.height*300/img.width);
        const c=cv.getContext("2d"); c.fillStyle="#fff"; c.fillRect(0,0,cv.width,cv.height);
        c.drawImage(img,0,0,cv.width,cv.height);
        let q=0.9, blob; do{ blob=await new Promise(r=>cv.toBlob(r,"image/jpeg",q)); q-=0.08; }
        while(blob.size>Number(kb.value)*1024 && q>0.1);
        info.textContent="Size: "+Math.round(blob.size/1024)+" KB";
        dl.href=URL.createObjectURL(blob); dl.style.display="inline-block"; };
      img.src=URL.createObjectURL(f); }</script>`,
  "image-compress": `
    <input type="file" id="file" accept="image/*">
    <label>Quality (10-100)</label><input id="q" type="number" value="70" min="10" max="100">
    <button class="btn" onclick="make()">Compress Karein</button><p class="muted" id="info"></p>
    <p><a class="btn alt" id="dl" download="image.jpg" style="display:none">Download JPG</a></p>
    <script>function make(){ const f=file.files[0]; if(!f)return alert("Image chunein");
      const img=new Image(); img.onload=()=>{ const cv=document.createElement("canvas");
        cv.width=img.width; cv.height=img.height; cv.getContext("2d").drawImage(img,0,0);
        cv.toBlob(b=>{ info.textContent="Pehle "+Math.round(f.size/1024)+" KB, ab "+Math.round(b.size/1024)+" KB";
          dl.href=URL.createObjectURL(b); dl.style.display="inline-block"; },"image/jpeg",Number(q.value)/100); };
      img.src=URL.createObjectURL(f); }</script>`,
  "image-to-pdf": `
    <input type="file" id="files" accept="image/*" multiple>
    <button class="btn" onclick="make()">PDF Banayein</button>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"></script>
    <script>async function make(){ if(!files.files.length)return alert("Images chunein");
      const { jsPDF }=window.jspdf; const doc=new jsPDF({unit:"mm",format:"a4"});
      for(let i=0;i<files.files.length;i++){ const url=await new Promise(r=>{const fr=new FileReader();
          fr.onload=()=>r(fr.result); fr.readAsDataURL(files.files[i]);});
        const img=new Image(); await new Promise(r=>{img.onload=r;img.src=url;});
        if(i>0)doc.addPage(); const ratio=Math.min(190/img.width,277/img.height);
        doc.addImage(url,"JPEG",10,10,img.width*ratio,img.height*ratio); }
      doc.save("images.pdf"); }</script>`,
  "pdf-merge": `
    <input type="file" id="files" accept="application/pdf" multiple>
    <button class="btn" onclick="make()">Merge Karein</button>
    <script src="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js"></script>
    <script>async function make(){ if(files.files.length<2)return alert("Kam se kam 2 PDF chunein");
      const out=await PDFLib.PDFDocument.create();
      for(const f of files.files){ const src=await PDFLib.PDFDocument.load(await f.arrayBuffer());
        const pages=await out.copyPages(src,src.getPageIndices()); pages.forEach(pg=>out.addPage(pg)); }
      const bytes=await out.save(); const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"})); a.download="merged.pdf"; a.click(); }</script>`,
  "pdf-split": `
    <input type="file" id="file" accept="application/pdf">
    <label>Pages (jaise 1,3,5-7)</label><input id="pages" placeholder="1,3,5-7">
    <button class="btn" onclick="make()">Split Karein</button>
    <script src="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js"></script>
    <script>async function make(){ const f=file.files[0]; if(!f)return alert("PDF chunein");
      const src=await PDFLib.PDFDocument.load(await f.arrayBuffer()); const idx=[];
      pages.value.split(",").forEach(part=>{ part=part.trim(); if(!part)return;
        if(part.includes("-")){ const [a,b]=part.split("-").map(Number);
          for(let i=a;i<=b;i++)idx.push(i-1); } else idx.push(Number(part)-1); });
      const out=await PDFLib.PDFDocument.create();
      const copied=await out.copyPages(src,idx.filter(i=>i>=0&&i<src.getPageCount()));
      copied.forEach(pg=>out.addPage(pg));
      const bytes=await out.save(); const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"})); a.download="split.pdf"; a.click(); }</script>`,
  "pdf-compress": `
    <input type="file" id="file" accept="application/pdf">
    <button class="btn" onclick="make()">Compress Karein</button><p class="muted" id="info"></p>
    <script src="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js"></script>
    <script>async function make(){ const f=file.files[0]; if(!f)return alert("PDF chunein");
      const doc=await PDFLib.PDFDocument.load(await f.arrayBuffer());
      const bytes=await doc.save({useObjectStreams:true});
      info.textContent="Pehle "+Math.round(f.size/1024)+" KB, ab "+Math.round(bytes.length/1024)+" KB (image-heavy PDF me zyada fark nahi padta)";
      const a=document.createElement("a");
      a.href=URL.createObjectURL(new Blob([bytes],{type:"application/pdf"})); a.download="compressed.pdf"; a.click(); }</script>`,
  "pvc-layout": `
    <label>Front side (image ya PDF)</label><input type="file" id="front" accept="image/*,application/pdf">
    <label>Back side (image ya PDF, optional)</label><input type="file" id="back" accept="image/*,application/pdf">
    <button class="btn" onclick="make()">PVC Layout Banayein</button>
    <p class="muted">CR80 card size (85.6 x 54mm) A4 sheet par. Print karte time "Actual size / 100%" chunein.</p>
    <canvas id="cv"></canvas>
    <p><a class="btn alt" id="dl" download="pvc-layout.png" style="display:none">Download PNG</a>
    <button class="btn alt" onclick="window.print()">Print</button></p>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
    <script>pdfjsLib.GlobalWorkerOptions.workerSrc="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    async function loadImg(f){ if(!f)return null;
      if(f.type==="application/pdf"){ const pdf=await pdfjsLib.getDocument({data:await f.arrayBuffer()}).promise;
        const page=await pdf.getPage(1); const vp=page.getViewport({scale:3});
        const c=document.createElement("canvas"); c.width=vp.width; c.height=vp.height;
        await page.render({canvasContext:c.getContext("2d"),viewport:vp}).promise; return c; }
      const img=new Image(); await new Promise(r=>{img.onload=r;img.src=URL.createObjectURL(f);}); return img; }
    async function make(){ const fr=await loadImg(front.files[0]); if(!fr)return alert("Front file chunein");
      const bk=await loadImg(back.files[0]);
      const dpi=300, mm=dpi/25.4; cv.width=Math.round(210*mm); cv.height=Math.round(297*mm);
      const c=cv.getContext("2d"); c.fillStyle="#fff"; c.fillRect(0,0,cv.width,cv.height);
      const cw=85.6*mm, ch=54*mm, x=(cv.width-cw)/2;
      c.drawImage(fr,x,20*mm,cw,ch); c.strokeStyle="#999"; c.strokeRect(x,20*mm,cw,ch);
      if(bk){ c.drawImage(bk,x,84*mm,cw,ch); c.strokeRect(x,84*mm,cw,ch); }
      dl.href=cv.toDataURL("image/png"); dl.style.display="inline-block"; }</script>`,
  "qr-generator": `
    <label>Text / Link</label><input id="text" placeholder="https://example.com">
    <button class="btn" onclick="make()">QR Banayein</button><div id="qr" style="margin-top:14px"></div>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
    <script>function make(){ if(!text.value.trim())return alert("Text likhein");
      qr.innerHTML=""; new QRCode(qr,{text:text.value.trim(),width:256,height:256}); }</script>`,
  "stamp-maker": `
    <label>Shop / Naam</label><input id="line1" placeholder="SHARMA CYBER CAFE">
    <label>Doosri line (sheher/mobile)</label><input id="line2" placeholder="Nashik">
    <button class="btn" onclick="make()">Stamp Banayein</button><br><canvas id="cv" width="600" height="600"></canvas>
    <p><a class="btn alt" id="dl" download="stamp.png" style="display:none">Download PNG</a></p>
    <script>function make(){ const c=cv.getContext("2d"); c.clearRect(0,0,600,600);
      c.strokeStyle="#1a3a8f"; c.lineWidth=10; c.beginPath(); c.arc(300,300,270,0,7); c.stroke();
      c.lineWidth=4; c.beginPath(); c.arc(300,300,215,0,7); c.stroke();
      c.fillStyle="#1a3a8f"; c.textAlign="center";
      c.font="bold 44px sans-serif"; c.fillText(line1.value.toUpperCase(),300,290);
      c.font="36px sans-serif"; c.fillText(line2.value,300,350);
      dl.href=cv.toDataURL("image/png"); dl.style.display="inline-block"; }</script>`,
};

function toolPage(user, service) {
  const price = priceFor(service, effectivePlan(user));
  return layout(service.name, `<div class="wrap"><div class="card">
    <h2>${esc(service.name)}</h2><p class="muted">${esc(service.desc)}</p>
    <p>${price === 0 ? '<span class="free">FREE</span>' : `<span class="price">${formatRupees(price)}</span>`}
    <span class="muted">— file aapke browser me hi rehti hai, server par upload nahi hoti.</span></p>
    <div id="gate"><button class="btn" onclick="start()">Tool Shuru Karein</button><p class="msg" id="msg"></p></div>
    <div id="tool" style="display:none">${TOOL_JS[service.tool] || "<p>Tool jald aa raha hai.</p>"}</div>
  </div></div>
  <script>async function start(){ try{ await api("/api/tools/use",{service:"${service.key}"});
      gate.style.display="none"; tool.style.display="block"; }
    catch(e){ msg.textContent=e.message; } }</script>`, user);
}

// ---------- admin ----------
function adminPage() {
  return layout("Admin", `<div class="wrap"><h2>Admin Panel</h2>
  <form class="card" id="loginBox" onsubmit="return adminLogin(event)">
    <label>Admin Password</label><input id="pw" type="password" required>
    <button class="btn">Login</button><p class="msg" id="msg"></p></form>
  <div id="panel" style="display:none">
    <h3>API Settings</h3><div class="card" id="apiStatus">Loading...</div>
    <h3>Pending Recharge Requests</h3><div id="recharges"></div>
    <h3>Service Orders</h3><div id="orders"></div>
    <h3>Users</h3><div id="users"></div>
  </div></div>
<script>
async function adminLogin(e){ e.preventDefault();
  try{ await api("/api/admin/login",{password:pw.value}); show(); }
  catch(err){ msg.textContent=err.message; } return false; }
async function getJson(path){ const r=await fetch(path); if(!r.ok) throw new Error("login"); return r.json(); }
function esc(s){ return String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c])); }
const rs=p=>"₹"+(p/100).toFixed(2);
async function show(){ loginBox.style.display="none"; panel.style.display="block"; loadAll(); }
async function loadAll(){
  const d=await getJson("/api/admin/overview");
  apiStatus.innerHTML="<p>Provider API: <b>"+(d.api.configured?"Configured (key set hai)":"Not configured — API services Coming Soon dikhengi")+"</b></p>"+
    d.api.services.map(s=>'<p>'+esc(s.name)+' — '+(s.enabled?"Enabled":"Disabled")+
      ' <button class="btn small alt" onclick="toggleApi(\\''+s.key+'\\','+(!s.enabled)+')">'+(s.enabled?"Disable":"Enable")+"</button></p>").join("");
  recharges.innerHTML="<table><tr><th>User</th><th>Amount</th><th>UTR</th><th>Date</th><th></th></tr>"+
    d.recharges.map(r=>"<tr><td>"+esc(r.name)+"<br>"+esc(r.mobile)+"</td><td>"+rs(r.amount_paise)+"</td><td>"+esc(r.utr)+"</td><td>"+esc(r.created_at)+
      '</td><td><button class="btn small green" onclick="decideRecharge('+r.id+",'approved')\\">Approve</button> "+
      '<button class="btn small danger" onclick="decideRecharge('+r.id+",'rejected')\\">Reject</button></td></tr>").join("")+"</table>";
  orders.innerHTML="<table><tr><th>User</th><th>Service</th><th>Details</th><th>Price</th><th>Status</th><th></th></tr>"+
    d.orders.map(o=>"<tr><td>"+esc(o.name)+"<br>"+esc(o.mobile)+"</td><td>"+esc(o.service_key)+"</td><td>"+esc(o.details_json)+"</td><td>"+rs(o.price_paise)+
      '</td><td><span class="badge '+o.status+'">'+o.status+'</span></td><td>'+
      ["processing","done","rejected"].map(st=>'<button class="btn small alt" onclick="setOrder('+o.id+",'"+st+"')\\">'+st+"</button>").join(" ")+"</td></tr>").join("")+"</table>";
  users.innerHTML="<table><tr><th>Name</th><th>Mobile</th><th>Plan</th><th>Wallet</th><th>Manual Credit/Debit (₹)</th></tr>"+
    d.users.map(u=>"<tr><td>"+esc(u.name)+"</td><td>"+esc(u.mobile)+"</td><td>"+esc(u.plan)+"</td><td>"+rs(u.wallet_paise)+
      '</td><td><input id="amt_'+u.id+'" type="number" style="width:110px;display:inline"> '+
      '<button class="btn small green" onclick="adjust('+u.id+",'credit')\\">Credit</button> "+
      '<button class="btn small danger" onclick="adjust('+u.id+",'debit')\\">Debit</button></td></tr>").join("")+"</table>";
}
async function decideRecharge(id,status){ await api("/api/admin/recharges/"+id,{status}); loadAll(); }
async function setOrder(id,status){ await api("/api/admin/orders/"+id,{status}); loadAll(); }
async function toggleApi(key,enabled){ await api("/api/admin/api-toggle",{key,enabled}); loadAll(); }
async function adjust(id,type){ const amount=Number(document.getElementById("amt_"+id).value);
  if(!amount)return alert("Amount likhein");
  try{ await api("/api/admin/wallet-adjust",{userId:id,type,amount}); loadAll(); }catch(e){ alert(e.message); } }
getJson("/api/admin/overview").then(show).catch(()=>{});
</script>`, null);
}

// ---------- API handlers ----------
async function readBody(req) { try { return await req.json(); } catch { return {}; } }

async function handleApi(env, req, url) {
  const path = url.pathname;
  const body = req.method === "POST" ? await readBody(req) : {};

  if (path === "/api/register") {
    const name = String(body.name || "").trim();
    const mobile = normaliseMobile(body.mobile);
    const email = String(body.email || "").trim() || null;
    const password = String(body.password || "");
    if (name.length < 2) return json({ error: "Naam likhein." }, 400);
    if (!isValidMobile(mobile)) return json({ error: "Sahi 10 digit mobile number likhein." }, 400);
    if (password.length < 6) return json({ error: "Password kam se kam 6 akshar ka ho." }, 400);
    const existing = await env.DB.prepare("SELECT id FROM users WHERE mobile=?").bind(mobile).first();
    if (existing) return json({ error: "Yeh mobile pehle se registered hai. Login karein." }, 409);
    const { hash, salt } = await hashPassword(password);
    const res = await env.DB.prepare(
      "INSERT INTO users (name,mobile,email,pass_hash,salt) VALUES (?,?,?,?,?)"
    ).bind(name, mobile, email, hash, salt).run();
    const token = await makeSession(sessionSecret(env), { uid: res.meta.last_row_id });
    return json({ ok: true }, 200, { "Set-Cookie": setCookie("cp_session", token) });
  }

  if (path === "/api/login") {
    const mobile = normaliseMobile(body.mobile);
    const user = await env.DB.prepare("SELECT * FROM users WHERE mobile=?").bind(mobile).first();
    if (!user || !(await verifyPassword(String(body.password || ""), user.salt, user.pass_hash)))
      return json({ error: "Mobile number ya password galat hai." }, 401);
    const token = await makeSession(sessionSecret(env), { uid: user.id });
    return json({ ok: true }, 200, { "Set-Cookie": setCookie("cp_session", token) });
  }

  if (path === "/api/logout")
    return json({ ok: true }, 200, { "Set-Cookie": setCookie("cp_session", "", 0) });

  // ----- admin -----
  if (path === "/api/admin/login") {
    if (!env.ADMIN_PASSWORD) return json({ error: "ADMIN_PASSWORD secret set nahi hai." }, 500);
    if (String(body.password || "") !== env.ADMIN_PASSWORD)
      return json({ error: "Password galat hai." }, 401);
    const token = await makeSession(sessionSecret(env), { admin: true });
    return json({ ok: true }, 200, { "Set-Cookie": setCookie("cp_admin", token) });
  }
  if (path.startsWith("/api/admin/")) {
    if (!(await isAdmin(env, req))) return json({ error: "Admin login zaroori hai." }, 401);

    if (path === "/api/admin/overview") {
      const enabledMap = await apiEnabledMap(env);
      const recharges = (await env.DB.prepare(
        `SELECT r.*,u.name,u.mobile FROM recharge_requests r JOIN users u ON u.id=r.user_id
         WHERE r.status='pending' ORDER BY r.id DESC`).all()).results;
      const orders = (await env.DB.prepare(
        `SELECT o.*,u.name,u.mobile FROM service_orders o JOIN users u ON u.id=o.user_id
         ORDER BY o.id DESC LIMIT 100`).all()).results;
      const users = (await env.DB.prepare(
        "SELECT id,name,mobile,email,plan,plan_expires_at,wallet_paise,created_at FROM users ORDER BY id DESC LIMIT 200").all()).results;
      return json({ recharges, orders, users, api: {
        configured: apiConfigured(env),
        services: API_SERVICES.map((s) => ({ key: s.key, name: s.name, enabled: enabledMap[s.key] !== false })),
      }});
    }
    const rechargeMatch = path.match(/^\/api\/admin\/recharges\/(\d+)$/);
    if (rechargeMatch) {
      const id = Number(rechargeMatch[1]);
      const status = body.status === "approved" ? "approved" : "rejected";
      const row = await env.DB.prepare("SELECT * FROM recharge_requests WHERE id=?").bind(id).first();
      if (!row || row.status !== "pending") return json({ error: "Request nahi mili ya pehle decide ho chuki hai." }, 404);
      await env.DB.prepare("UPDATE recharge_requests SET status=?, decided_at=datetime('now') WHERE id=?")
        .bind(status, id).run();
      if (status === "approved")
        await creditWallet(env, row.user_id, row.amount_paise, "Wallet recharge (UTR " + row.utr + ")", "recharge:" + id);
      return json({ ok: true });
    }
    const orderMatch = path.match(/^\/api\/admin\/orders\/(\d+)$/);
    if (orderMatch) {
      const status = ["pending", "processing", "done", "rejected"].includes(body.status) ? body.status : null;
      if (!status) return json({ error: "Galat status." }, 400);
      await env.DB.prepare("UPDATE service_orders SET status=? WHERE id=?")
        .bind(status, Number(orderMatch[1])).run();
      return json({ ok: true });
    }
    if (path === "/api/admin/api-toggle") {
      if (!getApiService(body.key)) return json({ error: "Service nahi mili." }, 404);
      await env.DB.prepare(
        "INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
      ).bind("api_enabled:" + body.key, body.enabled ? "1" : "0").run();
      return json({ ok: true });
    }
    if (path === "/api/admin/wallet-adjust") {
      const amountPaise = Math.round(Number(body.amount) * 100);
      if (!amountPaise || amountPaise <= 0) return json({ error: "Sahi amount likhein." }, 400);
      const target = await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(body.userId).first();
      if (!target) return json({ error: "User nahi mila." }, 404);
      if (body.type === "credit") await creditWallet(env, body.userId, amountPaise, "Admin credit", "admin");
      else {
        const r = await debitWallet(env, body.userId, amountPaise, "Admin debit", "admin");
        if (!r.ok) return json({ error: r.error }, 400);
      }
      return json({ ok: true });
    }
    return json({ error: "Not found." }, 404);
  }

  // ----- logged-in user -----
  const user = await currentUser(env, req);
  if (!user) return json({ error: "Pehle login karein." }, 401);
  const plan = effectivePlan(user);

  if (path === "/api/wallet/recharge") {
    const amountPaise = Math.round(Number(body.amount) * 100);
    const utr = String(body.utr || "").trim();
    if (!amountPaise || amountPaise < 1000) return json({ error: "Kam se kam ₹10 recharge karein." }, 400);
    if (utr.length < 6) return json({ error: "Sahi UTR / Transaction ID likhein." }, 400);
    await env.DB.prepare("INSERT INTO recharge_requests (user_id,amount_paise,utr) VALUES (?,?,?)")
      .bind(user.id, amountPaise, utr).run();
    return json({ ok: true });
  }

  if (path === "/api/plans/buy") {
    const pl = PLANS[body.plan];
    if (!pl || pl.pricePaise === 0) return json({ error: "Galat plan." }, 400);
    const debit = await debitWallet(env, user.id, pl.pricePaise, pl.name + " plan (30 din)", "plan:" + pl.key);
    if (!debit.ok) return json({ error: debit.error }, 400);
    await env.DB.prepare("UPDATE users SET plan=?, plan_expires_at=? WHERE id=?")
      .bind(pl.key, planExpiry(user, pl.key), user.id).run();
    return json({ ok: true, balanceAfter: debit.balanceAfter });
  }

  if (path === "/api/tools/use") {
    const service = getService(body.service);
    if (!service || service.type !== "tool") return json({ error: "Tool nahi mila." }, 404);
    const price = priceFor(service, plan);
    const debit = await debitWallet(env, user.id, price, service.name, service.key);
    if (!debit.ok) return json({ error: debit.error }, 400);
    await logService(env, user.id, service.key, price);
    return json({ ok: true, balanceAfter: debit.balanceAfter });
  }

  if (path === "/api/orders") {
    const service = getService(body.service);
    if (!service || service.type !== "order") return json({ error: "Service nahi mili." }, 404);
    const d = body.details || {};
    if (!String(d.name || "").trim() || !isValidMobile(d.mobile) || !String(d.details || "").trim())
      return json({ error: "Naam, sahi mobile aur details zaroori hain." }, 400);
    const price = priceFor(service, plan);
    const debit = await debitWallet(env, user.id, price, service.name, service.key);
    if (!debit.ok) return json({ error: debit.error }, 400);
    const res = await env.DB.prepare(
      "INSERT INTO service_orders (user_id,service_key,details_json,price_paise) VALUES (?,?,?,?)"
    ).bind(user.id, service.key, JSON.stringify(d), price).run();
    await logService(env, user.id, service.key, price);
    return json({ ok: true, orderId: res.meta.last_row_id, balanceAfter: debit.balanceAfter });
  }

  const apiMatch = path.match(/^\/api\/api-services\/([\w-]+)$/);
  if (apiMatch) {
    const service = getApiService(apiMatch[1]);
    if (!service) return json({ error: "Service nahi mili." }, 404);
    const enabledMap = await apiEnabledMap(env);
    if (enabledMap[service.key] === false)
      return json({ error: "Yeh service abhi band hai." }, 403);
    const price = priceFor(service, plan);
    const outcome = await runApiService(env, service, body.input || {}, price, {
      debit: (amt, note, ref) => debitWallet(env, user.id, amt, note, ref),
      credit: (amt, note, ref) => creditWallet(env, user.id, amt, note, ref),
      log: (key, p) => logService(env, user.id, key, p),
    });
    if (!outcome.ok) return json({ error: outcome.error, comingSoon: !!outcome.comingSoon, refunded: !!outcome.refunded }, outcome.comingSoon ? 503 : 400);
    return json({ ok: true, result: outcome.result, balance: formatRupees(outcome.balanceAfter) });
  }

  return json({ error: "Not found." }, 404);
}

// ---------- router ----------
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "OPTIONS") return json({ ok: true });
    try {
      if (path.startsWith("/api/")) return await handleApi(env, req, url);

      if (path === "/") {
        const user = await currentUser(env, req);
        if (user) return redirect("/dashboard");
        return html(landingPage(env));
      }
      if (path === "/login") return html(loginPage());
      if (path === "/register") return html(registerPage());
      if (path === "/admin") return html(adminPage());

      const user = await currentUser(env, req);
      if (!user) return redirect("/login");
      if (path === "/dashboard") {
        const enabledMap = await apiEnabledMap(env);
        return html(layout("Dashboard", dashboardBody(user, env, enabledMap), user));
      }
      if (path === "/wallet") return html(await walletPage(env, user));
      if (path === "/orders") return html(await ordersPage(env, user));
      if (path === "/logs") return html(await logsPage(env, user));
      if (path === "/plans") return html(plansPage(user));

      const toolMatch = path.match(/^\/tool\/([\w-]+)$/);
      if (toolMatch) {
        const service = getService(toolMatch[1]);
        if (!service || service.type !== "tool") return html(layout("Not Found", '<div class="wrap"><h2>Tool nahi mila.</h2></div>', user), 404);
        return html(toolPage(user, service));
      }
      const orderMatch = path.match(/^\/order\/([\w-]+)$/);
      if (orderMatch) {
        const service = getService(orderMatch[1]);
        if (!service || service.type !== "order") return html(layout("Not Found", '<div class="wrap"><h2>Service nahi mili.</h2></div>', user), 404);
        return html(orderPage(user, service));
      }
      const apiPageMatch = path.match(/^\/api-service\/([\w-]+)$/);
      if (apiPageMatch) {
        const service = getApiService(apiPageMatch[1]);
        if (!service) return html(layout("Not Found", '<div class="wrap"><h2>Service nahi mili.</h2></div>', user), 404);
        const enabledMap = await apiEnabledMap(env);
        if (!apiConfigured(env) || enabledMap[service.key] === false)
          return html(layout(service.name, `<div class="wrap"><div class="card"><h2>${esc(service.name)}</h2>
            <p><span class="badge pending">Coming Soon</span></p>
            <p class="muted">Yeh service jald shuru hogi.</p></div></div>`, user));
        return html(apiServicePage(user, service));
      }
      return html(layout("Not Found", '<div class="wrap"><h2>Page nahi mila.</h2></div>', user), 404);
    } catch (e) {
      console.error(e);
      return path.startsWith("/api/")
        ? json({ error: "Server error. Dobara try karein." }, 500)
        : html(layout("Error", '<div class="wrap"><h2>Kuch galat ho gaya. Dobara try karein.</h2></div>', null), 500);
    }
  },
};

function dashboardBody(user, env, enabledMap) {
  const plan = effectivePlan(user);
  return `<div class="wrap">
    <h2>Namaste, ${esc(user.name)}</h2>
    <div class="grid">
      <div class="card"><p class="muted">Wallet Balance</p><p class="price">${formatRupees(user.wallet_paise)}</p>
        <a class="btn small" href="/wallet">Recharge Karein</a></div>
      <div class="card"><p class="muted">Current Plan</p><p class="price">${PLANS[plan].name}</p>
        <p class="muted">${plan === "free" ? "Discount ke liye plan upgrade karein." : "Valid till " + esc(String(user.plan_expires_at).slice(0, 10))}</p>
        <a class="btn small alt" href="/plans">Plans Dekhein</a></div>
    </div>
    ${user.wallet_paise < 10000 ? '<div class="card" style="margin-top:14px;background:#fff8e1"><b>Low Wallet Balance:</b> Balance ₹100 se kam hai. Paid services ke liye <a href="/wallet">recharge karein</a>.</div>' : ""}
    ${serviceCards(plan)}
    ${apiCards(plan, apiConfigured(env), enabledMap)}
  </div>`;
}
