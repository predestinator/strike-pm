import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import bs58 from "bs58";
import { readFileSync, writeFileSync } from "node:fs";
import { DEVNET_MUSDC, FEEDS, PROTOCOL_DAO, createMarketIx, decodePriceUpdate, depositLiquidityIx, pushFeedAddress, toHuman } from "../client/strike.ts";

const rpc = process.env.RPC ?? "http://127.0.0.1:8899";
const local = rpc.includes("127.0.0.1") || rpc.includes("localhost");
const conn = new Connection(rpc, "confirmed");
const creator = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.CREATOR ?? "keys/deployer.json", "utf8"))));
const burner = Keypair.generate();

async function send(ixs: TransactionInstruction[], signer = creator) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  return sendAndConfirmTransaction(conn, tx, [signer], { commitment: "confirmed" });
}

let mint = DEVNET_MUSDC;
if (local) {
  for (const k of [creator.publicKey, burner.publicKey]) {
    await conn.confirmTransaction(await conn.requestAirdrop(k, 20 * LAMPORTS_PER_SOL), "confirmed");
  }
  mint = await createMint(conn, creator, creator.publicKey, null, 6);
  for (const owner of [creator.publicKey, burner.publicKey, PROTOCOL_DAO]) {
    const ata = await getOrCreateAssociatedTokenAccount(conn, creator, mint, owner, true);
    if (!owner.equals(PROTOCOL_DAO)) await mintTo(conn, creator, mint, ata.address, creator, 5_000_000_000n);
  }
}

const slot = await conn.getSlot();
const now = (await conn.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000);
const t0 = local ? Number(readFileSync("/tmp/strike-t0", "utf8")) : now;
const solAt = Number(process.env.SOL_AT ?? 360);

async function livePrice(feed: string) {
  const info = await conn.getAccountInfo(pushFeedAddress(feed));
  return decodePriceUpdate(Buffer.from(info!.data));
}

const plan = [
  { feed: "SOL/USD", offset: -0.4, endTs: local ? t0 + solAt - 20 : now + 360, liquidity: 200 },
  { feed: "BTC/USD", offset: 0.002, endTs: now + 6 * 3600, liquidity: 300 },
  { feed: "ETH/USD", offset: -0.001, endTs: now + 24 * 3600, liquidity: 150 },
];

const created = [];
for (const [i, m] of plan.entries()) {
  const id = FEEDS[m.feed];
  const p = await livePrice(id);
  const spot = toHuman(p.price, p.expo);
  const strikeUsd = m.feed === "SOL/USD" ? Math.round((spot + m.offset) * 100) / 100 : Math.round(spot * (1 + m.offset));
  const asset = m.feed.split("/")[0];
  const name = `${asset} > $${strikeUsd} @ ${new Date(m.endTs * 1000).toISOString().slice(0, 16)}Z`;
  const marketId = BigInt(Date.now()) * 1000n + BigInt(i);
  const { ix, market } = createMarketIx({
    creator: creator.publicKey,
    collateralMint: mint,
    marketId,
    feedIdHex: id,
    strikePrice: BigInt(Math.round(strikeUsd / 10 ** p.expo)),
    expo: p.expo,
    endTs: m.endTs,
    settleWindow: 120,
    initialPriceBps: 5000,
    name,
  });
  const sig = await send([ix, depositLiquidityIx(creator.publicKey, market, mint, BigInt(m.liquidity * 1e6))]);
  console.log("created", name, market.toBase58(), sig);
  created.push({ name, market: market.toBase58(), sig });
}

const out = { rpc, mint: mint.toBase58(), burner: local ? bs58.encode(burner.secretKey) : null, creator: creator.publicKey.toBase58(), markets: created };
writeFileSync(local ? "/tmp/strike-demo.json" : "deploy/devnet-markets.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
