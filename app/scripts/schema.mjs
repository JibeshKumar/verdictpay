import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { readFileSync } from "node:fs";
const client = createClient({ chain: studionet });
const code = readFileSync(new URL("../../contracts/verdict_pay.py", import.meta.url), "utf8");
const schema = await client.getContractSchemaForCode(code);
console.log(JSON.stringify(schema, (k, v) => (v instanceof Map ? Object.fromEntries(v) : v), 2).slice(0, 2500));
