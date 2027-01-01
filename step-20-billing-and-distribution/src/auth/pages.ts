/**
 * The three HTML pages a person sees while connecting the server in Claude or
 * ChatGPT. They are static: all data comes from Better Auth's JSON API under
 * /api/auth, called from the small scripts below, and every value is shown
 * with textContent (never innerHTML), so nothing a client sends can inject HTML.
 *
 *   1. LOGIN_PAGE    sign in, or create an account
 *   2. COMPANY_PAGE  pick the company this connection is for
 *   3. CONSENT_PAGE  allow or deny the app
 *
 * and one more, outside the connect flow:
 *
 *   4. ACCEPT_INVITATION_PAGE  accept an invitation an admin made with the
 *      invite_member tool. It needs a signed-in browser session, and Better
 *      Auth's /organization/accept-invitation only accepts for a user whose
 *      VERIFIED email matches the invitation.
 *
 *   5. PLANS_PAGE  the company's plan, and for an admin the links to Stripe's
 *      own pages to pay, change or cancel (src/billing/routes.ts). It takes no
 *      card details, and coming back to it from Stripe changes nothing.
 *
 * Better Auth sends the browser to each page with a signed copy of the OAuth
 * request in the query string (ending in &sig=...). Each page passes that back
 * as `oauth_query`, so Better Auth can resume the same authorization.
 */

import { PLANS, PLANS_PAGE } from "../billing/plans";
import { SCOPE_TEXT, SIGN_IN_SCOPE_TEXT } from "./scopes";

export const LOGIN_PAGE = "/sign-in";
export const COMPANY_PAGE = "/select-company";
export const CONSENT_PAGE = "/consent";
export const ACCEPT_INVITATION_PAGE = "/accept-invitation";

const STYLE = `
  body{font-family:system-ui,sans-serif;max-width:26rem;margin:3rem auto;padding:0 1rem;color:#1d1d1f}
  h1{font-size:1.4rem} label{display:block;margin:.8rem 0 .2rem}
  input,select{width:100%;padding:.5rem;box-sizing:border-box;font:inherit}
  button{margin-top:1rem;padding:.6rem 1rem;font:inherit;cursor:pointer}
  .muted{color:#666;font-size:.9rem} .error{color:#b00020} .warn{background:#fff4e5;padding:.6rem}
  code{background:#f2f2f2;padding:0 .2rem}`;

/** Shared by every page: rebuild the signed OAuth query and call Better Auth. */
const COMMON_SCRIPT = `
  // Keep exactly the parameters Better Auth signed (listed in ba_param) plus sig.
  function oauthQuery() {
    const params = new URLSearchParams(location.search);
    if (!params.has("sig")) return undefined;
    const signed = new Set(params.getAll("ba_param"));
    const out = new URLSearchParams();
    for (const [k, v] of params) if (k === "sig" || k === "ba_param" || signed.has(k)) out.append(k, v);
    return out.toString();
  }
  async function api(path, body, base = "/api/auth") {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || data.error_description || data.error || res.statusText);
    return data;
  }
  // Better Auth answers a step of the flow with { redirect: true, url }.
  function follow(data) {
    if (data && data.url) location.assign(data.url);
  }
  function showError(e) {
    document.getElementById("error").textContent = e instanceof Error ? e.message : String(e);
  }`;

function page(title: string, body: string, script: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${STYLE}</style></head>
<body>${body}<p id="error" class="error" role="alert"></p>
<script>${COMMON_SCRIPT}
${script}</script></body></html>`;
}

const LOGIN_HTML = page(
  "Sign in",
  `<h1>Sign in to Stockroom sales</h1>
  <p class="muted">An app (such as Claude or ChatGPT) wants to connect to your company's sales data.</p>
  <form id="form">
    <div id="name-row" hidden><label for="name">Your name</label><input id="name" autocomplete="name"></div>
    <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
    <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" minlength="10" required>
    <button id="submit" type="submit">Sign in</button>
  </form>
  <p class="muted"><a href="#" id="toggle">New here? Create an account</a></p>`,
  `
  let signingUp = false;
  document.getElementById("toggle").addEventListener("click", (e) => {
    e.preventDefault();
    signingUp = !signingUp;
    document.getElementById("name-row").hidden = !signingUp;
    document.getElementById("name").required = signingUp;
    document.getElementById("submit").textContent = signingUp ? "Create account" : "Sign in";
    e.target.textContent = signingUp ? "Already have an account? Sign in" : "New here? Create an account";
  });
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("email").value;
    const password = document.getElementById("password").value;
    try {
      const data = signingUp
        ? await api("/sign-up/email", { name: document.getElementById("name").value, email, password, oauth_query: oauthQuery() })
        : await api("/sign-in/email", { email, password, oauth_query: oauthQuery() });
      // After a successful sign-in, Better Auth continues the OAuth request
      // and tells us where to go next (the company picker).
      follow(data);
    } catch (err) { showError(err); }
  });`,
);

const COMPANY_HTML = page(
  "Choose a company",
  `<h1>Which company is this connection for?</h1>
  <p class="muted">The app will only see this company's data. To use another company, connect again.</p>
  <form id="form"><label for="company">Company</label><select id="company" required></select>
  <button type="submit">Continue</button></form>`,
  `
  const select = document.getElementById("company");
  api("/organization/list").then((companies) => {
    for (const c of companies) {
      const option = document.createElement("option");
      option.value = c.id;
      option.textContent = c.name;
      select.append(option);
    }
    if (!companies.length) showError("You don't belong to any company yet.");
  }).catch(showError);
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      // The server checks membership here, and again before it issues a code.
      await api("/organization/set-active", { organizationId: select.value });
      follow(await api("/oauth2/continue", { postLogin: true, oauth_query: oauthQuery() }));
    } catch (err) { showError(err); }
  });`,
);

const CONSENT_HTML = page(
  "Allow access?",
  `<h1>Allow <span id="client">this app</span> to use Stockroom sales?</h1>
  <p>It will act as you in <strong id="company">your company</strong>, and it will be able to:</p>
  <ul id="scopes"></ul>
  <p class="muted">It can never do more than you can. The app chose the name shown above itself, and we haven't checked it. <span id="client-host"></span></p>
  <p class="muted">After you allow it, you'll be sent back to <code id="redirect-host">?</code>.</p>
  <p id="loopback" class="warn" hidden>This app runs on your own computer (it uses a localhost address). Only allow it if you started this connection yourself.</p>
  <button id="allow">Allow</button> <button id="deny">Deny</button>`,
  `
  const params = new URLSearchParams(location.search);
  // Say what each requested scope allows. A scope we have no words for is shown by its name.
  const text = ${JSON.stringify({ ...SCOPE_TEXT, ...SIGN_IN_SCOPE_TEXT })};
  for (const scope of (params.get("scope") || "").split(" ").filter(Boolean)) {
    const item = document.createElement("li");
    item.textContent = Object.hasOwn(text, scope) ? text[scope] : scope;
    document.getElementById("scopes").append(item);
  }
  // The MCP spec asks consent screens to show where the user will be sent back to.
  try {
    const host = new URL(params.get("redirect_uri") || "").hostname;
    document.getElementById("redirect-host").textContent = host;
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") document.getElementById("loopback").hidden = false;
  } catch {}
  api("/oauth2/public-client?client_id=" + encodeURIComponent(params.get("client_id") || ""))
    .then((c) => { if (c.client_name) document.getElementById("client").textContent = c.client_name; })
    .catch(() => {});
  // An app identified by a web address is described by that site, which a
  // look-alike can't use. One that registered itself has nothing we can show.
  const clientId = params.get("client_id") || "";
  document.getElementById("client-host").textContent = clientId.startsWith("https://")
    ? "Its description comes from " + new URL(clientId).hostname + "."
    : "It has no web address that shows who made it.";
  // The company is the one this browser session has chosen. Another tab can
  // change that, so ask again before allowing: what is approved must be what
  // the page shows.
  let shown;
  const chosen = async () => ((await api("/get-session")) || {}).session?.activeOrganizationId;
  Promise.all([chosen(), api("/organization/list")]).then(([id, companies]) => {
    const company = companies.find((c) => c.id === id);
    if (!company) throw new Error("No company is chosen. Go back to the app and connect again.");
    shown = id;
    document.getElementById("company").textContent = company.name;
  }).catch(showError);
  async function answer(accept) {
    try {
      if (accept && (!shown || (await chosen()) !== shown)) {
        throw new Error("The company changed in another tab. Go back to the app and connect again.");
      }
      follow(await api("/oauth2/consent", { accept, oauth_query: oauthQuery() })); }
    catch (err) { showError(err); }
  }
  document.getElementById("allow").addEventListener("click", () => answer(true));
  document.getElementById("deny").addEventListener("click", () => answer(false));`,
);

const ACCEPT_INVITATION_HTML = page(
  "Join a company",
  `<h1>Join a company on Stockroom sales</h1>
  <div id="signin" hidden>
    <p>Sign in with the email address the invitation was sent to.</p>
    <form id="form">
      <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
      <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" minlength="10" required>
      <button type="submit">Sign in</button>
    </form>
    <p class="muted">No account yet? <a href="/sign-in">Create one</a> with this same email, then open this link again.</p>
  </div>
  <div id="invite" hidden>
    <p>Signed in as <strong id="me"></strong>.</p>
    <p>You've been invited to join <strong id="company">a company</strong> as <strong id="role">member</strong>.</p>
    <button id="accept">Accept</button> <button id="reject">Decline</button>
  </div>
  <p id="done" hidden></p>`,
  `
  const id = new URLSearchParams(location.search).get("id") || "";
  const show = (el) => { for (const x of ["signin", "invite"]) document.getElementById(x).hidden = x !== el; };
  async function load() {
    if (!id) return showError("This link has no invitation in it. Ask your admin for the link again.");
    const session = await api("/get-session").catch(() => null);
    if (!session || !session.user) return show("signin");
    document.getElementById("me").textContent = session.user.email;
    show("invite");
    try {
      const inv = await api("/organization/get-invitation?id=" + encodeURIComponent(id));
      if (inv.organizationName) document.getElementById("company").textContent = inv.organizationName;
      if (inv.role) document.getElementById("role").textContent = inv.role;
    } catch (err) { showError(err); }
  }
  document.getElementById("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await api("/sign-in/email", { email: document.getElementById("email").value, password: document.getElementById("password").value });
      await load();
    } catch (err) { showError(err); }
  });
  async function answer(accept) {
    try {
      await api(accept ? "/organization/accept-invitation" : "/organization/reject-invitation", { invitationId: id });
      document.getElementById("invite").hidden = true;
      const done = document.getElementById("done");
      done.hidden = false;
      done.textContent = accept
        ? "Done: you're now a member. To work in this company from Claude or ChatGPT, reconnect the app and choose it on the company screen."
        : "You declined the invitation.";
    } catch (err) { showError(err); }
  }
  document.getElementById("accept").addEventListener("click", () => answer(true));
  document.getElementById("reject").addEventListener("click", () => answer(false));
  load();`,
);

const number = (n: number) => n.toLocaleString("en-US");
const PLAN_ROWS = Object.entries(PLANS)
  .map(
    ([id, p]) => `<section id="plan-${id}"><h2>${p.name}, $${p.usd} a month <span class="muted" hidden>(your plan)</span></h2>
    <p>${number(p.toolCalls)} tool calls, ${p.reportYears} report ${p.reportYears === 1 ? "year" : "years"} and ${number(p.importedRows)} imported rows a month.</p>
    ${id === "free" ? "" : `<button data-plan="${id}" hidden>Pay for ${p.name} on Stripe</button>`}</section>`,
  )
  .join("\n  ");

const PLANS_HTML = page(
  "Your company's plan",
  `<h1>Your company's plan</h1>
  <div id="signin" hidden>
    <p>Sign in with your Stockroom sales account.</p>
    <form id="form">
      <label for="email">Email</label><input id="email" type="email" autocomplete="email" required>
      <label for="password">Password</label><input id="password" type="password" autocomplete="current-password" minlength="10" required>
      <button type="submit">Sign in</button>
    </form>
  </div>
  <div id="plans" hidden>
    <label for="company">Company</label><select id="company"></select>
    <p id="now" role="status"></p>
  ${PLAN_ROWS}
    <button id="manage" hidden>Manage payment on Stripe</button>
    <p class="muted">One price for the whole company, with as many members as you like. You pay on Stripe's page, and this server never sees your card.</p>
  </div>`,
  `
  const $ = (id) => document.getElementById(id);
  const billing = (path, body) => api(path, body, "/api/billing");
  const paid = new URLSearchParams(location.search).has("paid");
  let shown;
  const day = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  async function load() {
    const session = await api("/get-session").catch(() => null);
    $("signin").hidden = !!(session && session.user);
    if (!session || !session.user) return;
    const companies = await api("/organization/list");
    const active = session.session.activeOrganizationId;
    const options = companies.map((c) => new Option(c.name, c.id, false, c.id === active));
    if (!companies.some((c) => c.id === active)) options.unshift(new Option("Choose a company", "", true, true));
    $("company").replaceChildren(...options);
    $("plans").hidden = false;
    if (companies.some((c) => c.id === active)) show(await billing("/plan"));
  }
  function show(p) {
    shown = p;
    const admin = p.role === "admin";
    for (const label of document.querySelectorAll("h2 span")) label.hidden = label.closest("section").id !== "plan-" + p.plan;
    for (const button of document.querySelectorAll("button[data-plan]")) button.hidden = !admin || p.plan !== "free";
    $("manage").hidden = !admin || !p.canManage;
    const lines = [];
    if (paid && p.plan === "free") lines.push("Waiting for Stripe to confirm the payment. This can take a minute.");
    if (p.status === "past_due") lines.push("The last payment failed. Stripe will try again. Check the card under Manage payment.");
    if (p.plan !== "free" && p.cancelsAt) lines.push("Cancelled. The plan ends on " + day(p.cancelsAt) + ".");
    else if (p.plan !== "free" && p.periodEnd) lines.push("Paid until " + day(p.periodEnd) + ", then it renews.");
    if (!admin) lines.push("Only an admin of your company can change the plan.");
    $("now").textContent = lines.join(" ");
  }
  async function go(path, body) {
    $("error").textContent = "";
    try {
      // What is paid for must be the company the page shows, and another tab can change that.
      if ((await billing("/plan")).companyId !== shown.companyId) throw new Error("The company changed in another tab. Load this page again.");
      follow(await billing(path, body));
    } catch (err) { showError(err); }
  }
  for (const button of document.querySelectorAll("button[data-plan]")) button.addEventListener("click", () => go("/checkout", { plan: button.dataset.plan }));
  $("manage").addEventListener("click", () => go("/portal", {}));
  $("company").addEventListener("change", async () => {
    try { await api("/organization/set-active", { organizationId: $("company").value }); location.assign("${PLANS_PAGE}"); }
    catch (err) { showError(err); }
  });
  $("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    try { await api("/sign-in/email", { email: $("email").value, password: $("password").value }); await load(); }
    catch (err) { showError(err); }
  });
  load().then(async () => {
    // Back from Stripe: look again for a minute. The webhook is what changes the plan.
    for (let i = 0; paid && shown && shown.plan === "free" && i < 20; i++) {
      await new Promise((r) => setTimeout(r, 3000));
      show(await billing("/plan"));
    }
  }).catch(showError);`,
);

const PAGES: Record<string, string> = {
  [LOGIN_PAGE]: LOGIN_HTML,
  [COMPANY_PAGE]: COMPANY_HTML,
  [CONSENT_PAGE]: CONSENT_HTML,
  [ACCEPT_INVITATION_PAGE]: ACCEPT_INVITATION_HTML,
  [PLANS_PAGE]: PLANS_HTML,
};

/** Serves one of the pages, or returns null if the path isn't one of them. */
export function servePage(request: Request): Response | null {
  const html = PAGES[new URL(request.url).pathname];
  if (!html || request.method !== "GET") return null;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      // Never cache, and never let another site frame these pages
      // (a framed consent button could be clicked without the user knowing).
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Referrer-Policy": "no-referrer",
    },
  });
}
