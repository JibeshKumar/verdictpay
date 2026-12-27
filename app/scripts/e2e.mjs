// End-to-end run against a live GenLayer network (default: hosted Studio).
//
//   node scripts/e2e.mjs                 # deploy + accept case + reject case
//   CONTRACT=0x... node scripts/e2e.mjs  # reuse a deployed contract
//
// Uses two throwaway test accounts kept in scripts/.e2e-keys.json (git-ignored).
// Studio balances are simulated; never put a real key here.
import { createAccount, createClient, generatePrivateKey, isSuccessful } from "genlayer-js";
import * as chains from "genlayer-js/chains";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const NETWORK = process.env.NETWORK || "studionet";
const chain = chains[NETWORK];
const GEN = 10n ** 18n;
const keysFile = new URL("./.e2e-keys.json", import.meta.url);

const keys = existsSync(keysFile)
  ? JSON.parse(readFileSync(keysFile, "utf8"))
  : { client: generatePrivateKey(), freelancer: generatePrivateKey() };
writeFileSync(keysFile, JSON.stringify(keys, null, 2));

const clientAcct = createAccount(keys.client);
const freelancerAcct = createAccount(keys.freelancer);
const asClient = createClient({ chain, account: clientAcct });
const asFreelancer = createClient({ chain, account: freelancerAcct });

const plain = (v) =>
  v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]))
  : Array.isArray(v) ? v.map(plain)
  : typeof v === "bigint" ? Number(v) : v;

const step = (m) => console.log(`\n== ${m}`);

async function fund(addr) {
  if (NETWORK !== "studionet" && NETWORK !== "localnet") return;
  try {
    await asClient.request({ method: "sim_fundAccount", params: [addr, 100e18] });
  } catch (e) {
    console.log(`  (faucet not available: ${e.shortMessage || e.message})`);
  }
}

async function send(client, args) {
  let fees;
  try {
    const est = await client.estimateTransactionFeesForWrite(args);
    fees = { distribution: est.distribution, feeValue: est.feeValue };
    if (est.messageAllocations) fees.messageAllocations = est.messageAllocations;
  } catch (e) {
    console.log(`  (fee estimate failed: ${e.shortMessage || e.message})`);
    fees = undefined;
  }
  const hash = await client.writeContract(fees ? { ...args, fees } : args);
  console.log(`  tx ${args.functionName}: ${hash}`);
  const tx = await client.waitForTransactionReceipt({ hash, waitUntil: "decided", interval: 5000, retries: 120 });
  console.log(`  -> ${tx.statusName ?? tx.status} / ${tx.txExecutionResultName ?? ""}`);
  if (!isSuccessful(tx)) throw new Error(`${args.functionName} failed`);
  return tx;
}

const read = async (address, functionName, args = []) =>
  plain(await asClient.readContract({ address, functionName, args }));

step(`network ${NETWORK}; client ${clientAcct.address}; freelancer ${freelancerAcct.address}`);
await fund(clientAcct.address);
await fund(freelancerAcct.address);

let address = process.env.CONTRACT;
if (!address) {
  step("deploy VerdictPay");
  const code = readFileSync(new URL("../../contracts/verdict_pay.py", import.meta.url), "utf8");
  const est = await asClient.estimateTransactionFees();
  const hash = await asClient.deployContract({
    code, args: [], fees: { distribution: est.distribution, feeValue: est.feeValue },
  });
  console.log(`  deploy tx: ${hash}`);
  const tx = await asClient.waitForTransactionReceipt({ hash, waitUntil: "decided", interval: 5000, retries: 120 });
  address = tx.data?.contract_address || tx.recipient || tx.txDataDecoded?.contractAddress;
  console.log(`  -> ${tx.statusName ?? tx.status}; contract ${address}`);
  if (!address) {
    console.log(JSON.stringify(tx, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2).slice(0, 3000));
    throw new Error("could not find contract address in receipt");
  }
}

// A commit-pinned public file, so the evidence can never change under the test.
const EVIDENCE =
  "https://raw.githubusercontent.com/genlayerlabs/genlayer-project-boilerplate/" +
  "e685f1f12c4c357787d48390692a654baf576f03/README.md";

async function runCase(label, criteria, expected) {
  step(`${label}: create job`);
  const before = await read(address, "get_job_count");
  await send(asClient, {
    address,
    functionName: "create_job",
    args: [freelancerAcct.address, `E2E ${label}`, criteria, 86400],
    value: 1n * GEN,
  });
  const id = before;
  step(`${label}: freelancer submits ${EVIDENCE}`);
  await send(asFreelancer, { address, functionName: "submit", args: [id, EVIDENCE] });
  step(`${label}: request verdict (validators read the page and judge it)`);
  await send(asClient, { address, functionName: "evaluate", args: [id] });
  const job = await read(address, "get_job", [id]);
  console.log(JSON.stringify({ status: job.status, verdict: job.verdict }, null, 2));
  if (job.status !== expected) throw new Error(`${label}: expected ${expected}, got ${job.status}`);
}

await runCase(
  "accept",
  [
    "Describes boilerplate code for a GenLayer use case, specifically a football bets game",
    "Lists Python 3.12 or newer as a requirement",
  ],
  "PAID",
);
await runCase(
  "reject",
  [
    "Describes boilerplate code for a GenLayer use case, specifically a football bets game",
    "Includes a pricing table with at least three paid plans",
  ],
  "REJECTED",
);

step(`all good - contract ${address}`);
writeFileSync(new URL("./.e2e-contract.txt", import.meta.url), address + "\n");
