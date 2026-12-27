import { createAccount, createClient, generatePrivateKey, isSuccessful } from "genlayer-js";
import * as chains from "genlayer-js/chains";

const $ = (s) => document.querySelector(s);
const store = {
  get: (k, d = "") => localStorage.getItem("verdictpay." + k) ?? d,
  set: (k, v) => localStorage.setItem("verdictpay." + k, v),
};

const state = {
  network: store.get("network", "studionet"),
  contract: store.get("contract", import.meta.env.VITE_CONTRACT_ADDRESS || ""),
  mode: null,          // "burner" | "wallet"
  address: null,
  client: null,
};

// ------------------------------------------------------------------ helpers

const GEN = 10n ** 18n;

function toWei(gen) {
  const [whole, frac = ""] = String(gen).trim().split(".");
  return BigInt(whole || "0") * GEN + BigInt((frac + "0".repeat(18)).slice(0, 18));
}

function fromWei(wei) {
  const v = BigInt(wei);
  const whole = v / GEN;
  const frac = (v % GEN).toString().padStart(18, "0").slice(0, 4).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

// GenLayer calldata decodes dicts as Map; make everything plain JSON-ish.
function plain(v) {
  if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]));
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === "bigint") return Number(v) <= Number.MAX_SAFE_INTEGER ? Number(v) : v;
  return v;
}

function short(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

function log(msg, kind = "") {
  const li = document.createElement("li");
  li.className = kind;
  li.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  $("#log").prepend(li);
}

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "on") Object.entries(v).forEach(([e, f]) => n.addEventListener(e, f));
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const k of kids) n.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return n;
}

// ---------------------------------------------------------------- accounts

function chain() {
  return chains[state.network];
}

function connectBurner() {
  let pk = store.get("burnerKey");
  if (!pk) {
    pk = generatePrivateKey();
    store.set("burnerKey", pk);
  }
  const account = createAccount(pk);
  state.mode = "burner";
  state.address = account.address;
  state.client = createClient({ chain: chain(), account });
  onConnected();
}

async function connectWallet() {
  if (!window.ethereum) {
    log("No browser wallet found. Use the demo account instead.", "err");
    return;
  }
  const [addr] = await window.ethereum.request({ method: "eth_requestAccounts" });
  state.mode = "wallet";
  state.address = addr;
  state.client = createClient({ chain: chain(), account: addr, provider: window.ethereum });
  try {
    await state.client.connect(state.network);
  } catch (e) {
    log(`Wallet network switch failed: ${e.message || e}`, "err");
  }
  onConnected();
}

async function showBalance() {
  try {
    const wei = await state.client.getBalance({ address: state.address });
    $("#me").textContent = `${state.mode === "burner" ? "demo" : "wallet"} ${short(state.address)} · ${fromWei(wei)} GEN`;
  } catch {
    /* balance is cosmetic */
  }
}

async function faucet() {
  await state.client.request({ method: "sim_fundAccount", params: [state.address, 10e18] }); // amount is in wei
  log("Funded 10 test GEN (Studio balances are simulated)", "ok");
  await showBalance();
}

function onConnected() {
  $("#faucet").hidden = !["studionet", "localnet"].includes(state.network);
  $("#me").textContent = `${state.mode === "burner" ? "demo" : "wallet"} ${short(state.address)}`;
  $("#me").title = state.address;
  log(`Connected ${state.address} on ${state.network}`);
  showBalance();
  refresh();
}

// ---------------------------------------------------------------- contract

function needReady() {
  if (!state.client) throw new Error("connect an account first");
  if (!/^0x[0-9a-fA-F]{40}$/.test(state.contract)) throw new Error("set the VerdictPay contract address");
}

async function read(fn, args = []) {
  needReady();
  return plain(await state.client.readContract({ address: state.contract, functionName: fn, args }));
}

async function write(fn, args = [], value = 0n) {
  needReady();
  const call = { address: state.contract, functionName: fn, args, value };
  let fees;
  try {
    const est = await state.client.estimateTransactionFeesForWrite(call);
    fees = { distribution: est.distribution, feeValue: est.feeValue };
    if (est.messageAllocations) fees.messageAllocations = est.messageAllocations;
  } catch {
    fees = undefined; // networks without fee estimation (local Studio)
  }
  log(`Sending ${fn}…`);
  const hash = await state.client.writeContract(fees ? { ...call, fees } : call);
  log(`${fn} submitted: ${short(hash)} - waiting for consensus`);
  const tx = await state.client.waitForTransactionReceipt({ hash, waitUntil: "decided", retries: 120, interval: 5000 });
  if (!isSuccessful(tx)) {
    throw new Error(`${fn} failed: ${tx.statusName || ""} ${tx.txExecutionResultName || ""}`.trim());
  }
  log(`${fn} accepted`, "ok");
  return tx;
}

async function guarded(fn) {
  try {
    await fn();
  } catch (e) {
    log(e?.shortMessage || e?.message || String(e), "err");
  }
}

// --------------------------------------------------------------------- UI

async function refresh() {
  const box = $("#jobs");
  if (!state.client || !state.contract) return;
  await guarded(async () => {
    const ids = await read("get_jobs_for", [state.address]);
    if (!ids.length) {
      box.replaceChildren(el("p", { class: "muted" }, "No jobs yet for this account."));
      return;
    }
    const jobs = await Promise.all(ids.slice().reverse().map((id) => read("get_job", [id])));
    box.replaceChildren(...jobs.map(renderJob));
  });
}

function renderJob(job) {
  const node = $("#jobTpl").content.firstElementChild.cloneNode(true);
  const me = state.address.toLowerCase();
  const isClient = job.client.toLowerCase() === me;
  const isFreelancer = job.freelancer.toLowerCase() === me;
  node.querySelector(".title").textContent = `#${job.id} ${job.title}`;
  const badge = node.querySelector(".badge");
  badge.textContent = job.status;
  badge.dataset.status = job.status;
  const deadline = new Date(job.deadline * 1000);
  node.querySelector(".meta").textContent =
    `${fromWei(job.amount)} GEN · ${isClient ? "you are the client" : "client " + short(job.client)} · ` +
    `${isFreelancer ? "you are the freelancer" : "freelancer " + short(job.freelancer)} · ` +
    `deadline ${deadline.toLocaleString()} · ${job.attempts_left} attempt(s) left`;

  const met = job.verdict?.criteria_met || [];
  const reasons = job.verdict?.reasons || [];
  const ul = node.querySelector(".criteria");
  job.criteria.forEach((c, i) => {
    const mark = met.length ? (met[i] ? "✔" : "✘") : "•";
    const li = el("li", { class: met.length ? (met[i] ? "met" : "unmet") : "" },
      el("span", { class: "mark" }, mark), el("span", {}, c));
    if (reasons[i]) li.append(el("small", {}, reasons[i]));
    ul.append(li);
  });
  node.querySelector(".summary").textContent = job.verdict?.summary ? `Verdict: ${job.verdict.summary}` : "";

  const actions = node.querySelector(".actions");
  if (job.evidence_url) {
    actions.append(el("a", { href: job.evidence_url, target: "_blank", rel: "noopener noreferrer" }, "View submission"));
  }
  const canSubmit = isFreelancer && ["OPEN", "REJECTED"].includes(job.status) && job.attempts_left > 0;
  if (canSubmit) {
    const input = el("input", { placeholder: "https://… public link to the deliverable", spellcheck: "false" });
    actions.append(input, el("button", { class: "primary", on: { click: () => guarded(async () => {
      await write("submit", [job.id, input.value.trim()]);
      await refresh();
    }) } }, "Submit work"));
  }
  if ((isClient || isFreelancer) && job.status === "SUBMITTED") {
    actions.append(el("button", { class: "primary", on: { click: () => guarded(async () => {
      log("Validators are reading the deliverable - this can take a minute.");
      await write("evaluate", [job.id]);
      await refresh();
    }) } }, "Request verdict"));
  }
  if (isClient && job.status === "OPEN" && job.attempts_left === 3) {
    actions.append(el("button", { class: "ghost", on: { click: () => guarded(async () => {
      await write("cancel", [job.id]);
      await refresh();
    }) } }, "Cancel & refund"));
  }
  const expired = Date.now() / 1000 > job.deadline;
  const exhausted = job.status === "REJECTED" && job.attempts_left === 0;
  if (isClient && ["OPEN", "SUBMITTED", "REJECTED"].includes(job.status) && (expired || exhausted)) {
    actions.append(el("button", { class: "ghost", on: { click: () => guarded(async () => {
      await write("refund", [job.id]);
      await refresh();
    }) } }, "Refund"));
  }
  return node;
}

// ------------------------------------------------------------------- wire

$("#network").value = state.network;
$("#contract").value = state.contract;

$("#network").addEventListener("change", (e) => {
  state.network = e.target.value;
  store.set("network", state.network);
  if (state.mode === "burner") connectBurner();
  else if (state.mode === "wallet") connectWallet();
});
$("#contract").addEventListener("change", (e) => {
  state.contract = e.target.value.trim();
  store.set("contract", state.contract);
  refresh();
});
$("#useBurner").addEventListener("click", connectBurner);
$("#useWallet").addEventListener("click", () => guarded(connectWallet));
$("#refresh").addEventListener("click", () => { refresh(); showBalance(); });
$("#faucet").addEventListener("click", () => guarded(faucet));

$("#createForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const criteria = String(f.get("criteria")).split("\n").map((s) => s.trim()).filter(Boolean);
  guarded(async () => {
    await write(
      "create_job",
      [String(f.get("freelancer")).trim(), String(f.get("title")).trim(), criteria, Number(f.get("days")) * 86400],
      toWei(f.get("amount")),
    );
    e.target.reset();
    await refresh();
    await showBalance();
  });
});

if (store.get("burnerKey")) connectBurner();
