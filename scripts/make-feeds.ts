import { Connection } from "@solana/web3.js";
import { writeFileSync, mkdirSync } from "node:fs";
import { FEEDS, pushFeedAddress } from "../client/strike.ts";

const [outDir, solPublishAt] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const conn = new Connection("https://api.devnet.solana.com", "confirmed");
const now = Math.floor(Date.now() / 1000);

for (const [name, id] of Object.entries(FEEDS)) {
  const address = pushFeedAddress(id);
  const info = await conn.getAccountInfo(address);
  if (!info) throw new Error(`missing ${name} feed on devnet`);
  const data = Buffer.from(info.data);
  const at = name === "SOL/USD" && solPublishAt ? Number(solPublishAt) : now;
  data.writeBigInt64LE(BigInt(at), 41 + 52);
  data.writeBigInt64LE(BigInt(at - 1), 41 + 60);
  writeFileSync(
    `${outDir}/${name.replace("/", "_")}.json`,
    JSON.stringify({
      pubkey: address.toBase58(),
      account: { lamports: info.lamports, data: [data.toString("base64"), "base64"], owner: info.owner.toBase58(), executable: false, rentEpoch: 0, space: data.length },
    }),
  );
  console.log(name, address.toBase58(), "price", Number(data.readBigInt64LE(41 + 32)) / 1e8, "publish", at);
}
