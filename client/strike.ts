import { BN, BorshCoder, type Idl } from "@anchor-lang/core";
import {
  PublicKey,
  SystemProgram,
  SYSVAR_RENT_PUBKEY,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import strikeIdl from "./idl/strike.json" with { type: "json" };
import pmIdl from "./idl/pm_amm.json" with { type: "json" };

export const STRIKE_ID = new PublicKey(strikeIdl.address);
export const PM_AMM_ID = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
export const TOKEN_METADATA_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
export const PYTH_RECEIVER_ID = new PublicKey("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
export const PYTH_PUSH_ORACLE_ID = new PublicKey("pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT");
export const PROTOCOL_DAO = new PublicKey("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
export const DEVNET_MUSDC = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");

export const FEEDS: Record<string, string> = {
  "SOL/USD": "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "BTC/USD": "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  "ETH/USD": "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};

const strikeCoder = new BorshCoder(strikeIdl as Idl);
const pmCoder = new BorshCoder(pmIdl as Idl);

const u64le = (n: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(n);
  return b;
};

export const pmMarketPda = (marketId: bigint) =>
  PublicKey.findProgramAddressSync([Buffer.from("market"), u64le(marketId)], PM_AMM_ID)[0];
export const yesMintPda = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("yes_mint"), market.toBuffer()], PM_AMM_ID)[0];
export const noMintPda = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("no_mint"), market.toBuffer()], PM_AMM_ID)[0];
export const pmVaultPda = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("vault"), market.toBuffer()], PM_AMM_ID)[0];
export const lpPositionPda = (market: PublicKey, owner: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("lp"), market.toBuffer(), owner.toBuffer()], PM_AMM_ID)[0];
export const metadataPda = (mint: PublicKey) =>
  PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), TOKEN_METADATA_ID.toBuffer(), mint.toBuffer()],
    TOKEN_METADATA_ID,
  )[0];
export const strikePda = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("strike"), market.toBuffer()], STRIKE_ID)[0];
export const authorityPda = (market: PublicKey) =>
  PublicKey.findProgramAddressSync([Buffer.from("auth"), market.toBuffer()], STRIKE_ID)[0];
export const feeVaultAddress = (market: PublicKey, mint: PublicKey) =>
  getAssociatedTokenAddressSync(mint, authorityPda(market), true);

export function pushFeedAddress(feedIdHex: string, shard = 0) {
  const shardBuf = Buffer.alloc(2);
  shardBuf.writeUInt16LE(shard);
  return PublicKey.findProgramAddressSync([shardBuf, Buffer.from(feedIdHex, "hex")], PYTH_PUSH_ORACLE_ID)[0];
}

export interface CreateMarketParams {
  creator: PublicKey;
  collateralMint: PublicKey;
  marketId: bigint;
  feedIdHex: string;
  strikePrice: bigint;
  expo: number;
  endTs: number;
  settleWindow: number;
  initialPriceBps: number;
  name: string;
}

export function createMarketIx(p: CreateMarketParams) {
  const market = pmMarketPda(p.marketId);
  const yes = yesMintPda(market);
  const no = noMintPda(market);
  const data = strikeCoder.instruction.encode("create_market", {
    args: {
      market_id: new BN(p.marketId.toString()),
      feed_id: Array.from(Buffer.from(p.feedIdHex, "hex")),
      strike_price: new BN(p.strikePrice.toString()),
      expo: p.expo,
      end_ts: new BN(p.endTs),
      settle_window: p.settleWindow,
      initial_price_bps: p.initialPriceBps,
      name: p.name,
    },
  });
  const w = (pubkey: PublicKey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
  const r = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const ix = new TransactionInstruction({
    programId: STRIKE_ID,
    data,
    keys: [
      w(p.creator, true),
      w(strikePda(market)),
      w(authorityPda(market)),
      w(feeVaultAddress(market, p.collateralMint)),
      w(market),
      r(p.collateralMint),
      w(yes),
      w(no),
      w(pmVaultPda(market)),
      w(metadataPda(yes)),
      w(metadataPda(no)),
      r(TOKEN_METADATA_ID),
      r(PM_AMM_ID),
      r(SystemProgram.programId),
      r(TOKEN_PROGRAM_ID),
      r(ASSOCIATED_TOKEN_PROGRAM_ID),
      r(SYSVAR_RENT_PUBKEY),
    ],
  });
  return { ix, market, strike: strikePda(market) };
}

export function settleIx(settler: PublicKey, market: PublicKey, priceUpdate: PublicKey) {
  return new TransactionInstruction({
    programId: STRIKE_ID,
    data: strikeCoder.instruction.encode("settle", {}),
    keys: [
      { pubkey: settler, isSigner: true, isWritable: false },
      { pubkey: strikePda(market), isSigner: false, isWritable: true },
      { pubkey: authorityPda(market), isSigner: false, isWritable: false },
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: priceUpdate, isSigner: false, isWritable: false },
      { pubkey: PM_AMM_ID, isSigner: false, isWritable: false },
    ],
  });
}

export function claimFeesIx(creator: PublicKey, market: PublicKey, mint: PublicKey, creatorToken: PublicKey) {
  return new TransactionInstruction({
    programId: STRIKE_ID,
    data: strikeCoder.instruction.encode("claim_fees", {}),
    keys: [
      { pubkey: creator, isSigner: true, isWritable: false },
      { pubkey: strikePda(market), isSigner: false, isWritable: false },
      { pubkey: authorityPda(market), isSigner: false, isWritable: false },
      { pubkey: feeVaultAddress(market, mint), isSigner: false, isWritable: true },
      { pubkey: creatorToken, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
  });
}

export function depositLiquidityIx(signer: PublicKey, market: PublicKey, mint: PublicKey, amount: bigint) {
  return new TransactionInstruction({
    programId: PM_AMM_ID,
    data: pmCoder.instruction.encode("deposit_liquidity", { amount: new BN(amount.toString()) }),
    keys: [
      { pubkey: signer, isSigner: true, isWritable: true },
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: pmVaultPda(market), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(mint, signer), isSigner: false, isWritable: true },
      { pubkey: lpPositionPda(market, signer), isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
  });
}

export type Direction = "usdcToYes" | "usdcToNo" | "yesToUsdc" | "noToUsdc";
const DIRECTIONS: Direction[] = ["usdcToYes", "usdcToNo", "yesToUsdc", "noToUsdc"];

export function swapIx(signer: PublicKey, market: PublicKey, mint: PublicKey, direction: Direction, amountIn: bigint, minOut = 0n) {
  const variant = ["UsdcToYes", "UsdcToNo", "YesToUsdc", "NoToUsdc"][DIRECTIONS.indexOf(direction)];
  const yes = yesMintPda(market);
  const no = noMintPda(market);
  return new TransactionInstruction({
    programId: PM_AMM_ID,
    data: pmCoder.instruction.encode("swap", {
      direction: { [variant]: {} },
      amount_in: new BN(amountIn.toString()),
      min_output: new BN(minOut.toString()),
    }),
    keys: [
      { pubkey: signer, isSigner: true, isWritable: true },
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: yes, isSigner: false, isWritable: true },
      { pubkey: no, isSigner: false, isWritable: true },
      { pubkey: pmVaultPda(market), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(mint, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(yes, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(no, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(mint, PROTOCOL_DAO, true), isSigner: false, isWritable: true },
      { pubkey: feeVaultAddress(market, mint), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
  });
}

export function claimWinningsIx(signer: PublicKey, market: PublicKey, mint: PublicKey, amount: bigint) {
  const yes = yesMintPda(market);
  const no = noMintPda(market);
  return new TransactionInstruction({
    programId: PM_AMM_ID,
    data: pmCoder.instruction.encode("claim_winnings", { amount: new BN(amount.toString()) }),
    keys: [
      { pubkey: signer, isSigner: true, isWritable: true },
      { pubkey: market, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: yes, isSigner: false, isWritable: true },
      { pubkey: no, isSigner: false, isWritable: true },
      { pubkey: pmVaultPda(market), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(yes, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(no, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(mint, signer), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
  });
}

export interface StrikeAccount {
  market: PublicKey;
  creator: PublicKey;
  collateralMint: PublicKey;
  feedIdHex: string;
  strikePrice: bigint;
  expo: number;
  endTs: number;
  settleWindow: number;
  settled: boolean;
  outcomeYes: boolean;
  settlePrice: bigint;
  settleConf: bigint;
  settlePublishTime: number;
  settledBy: PublicKey;
}

export function decodeStrike(data: Buffer): StrikeAccount {
  const a = strikeCoder.accounts.decode("StrikeMarket", data);
  return {
    market: a.market,
    creator: a.creator,
    collateralMint: a.collateral_mint,
    feedIdHex: Buffer.from(a.feed_id).toString("hex"),
    strikePrice: BigInt(a.strike_price.toString()),
    expo: a.expo,
    endTs: a.end_ts.toNumber(),
    settleWindow: a.settle_window,
    settled: a.settled,
    outcomeYes: a.outcome_yes,
    settlePrice: BigInt(a.settle_price.toString()),
    settleConf: BigInt(a.settle_conf.toString()),
    settlePublishTime: a.settle_publish_time.toNumber(),
    settledBy: a.settled_by,
  };
}

export const STRIKE_DISCRIMINATOR = Buffer.from(
  strikeIdl.accounts.find((x) => x.name === "StrikeMarket")!.discriminator,
);

export interface PmMarket {
  authority: PublicKey;
  endTs: number;
  reserveYes: number;
  reserveNo: number;
  lZero: number;
  resolved: boolean;
  winningSide: number;
  name: string;
}

const fixed = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o + 8) * 2n ** 64n + b.readBigUInt64LE(o)) / 2 ** 48;

export function decodePmMarket(d: Buffer): PmMarket {
  return {
    authority: new PublicKey(d.subarray(8, 40)),
    endTs: Number(d.readBigInt64LE(184)),
    lZero: fixed(d, 192),
    reserveYes: fixed(d, 208),
    reserveNo: fixed(d, 224),
    resolved: d[312] === 1,
    winningSide: d[313],
    name: d.subarray(315, 379).toString("utf8").replace(/\0+$/, ""),
  };
}

export interface PythPrice {
  feedIdHex: string;
  price: bigint;
  conf: bigint;
  expo: number;
  publishTime: number;
  fullyVerified: boolean;
}

export function decodePriceUpdate(d: Buffer): PythPrice {
  const full = d[40] === 1;
  const o = full ? 41 : 42;
  return {
    feedIdHex: d.subarray(o, o + 32).toString("hex"),
    price: d.readBigInt64LE(o + 32),
    conf: d.readBigUInt64LE(o + 40),
    expo: d.readInt32LE(o + 48),
    publishTime: Number(d.readBigInt64LE(o + 52)),
    fullyVerified: full,
  };
}

export const toHuman = (v: bigint, expo: number) => Number(v) * 10 ** expo;

export function claimLpResidualsIx(signer: PublicKey, market: PublicKey) {
  const yes = yesMintPda(market);
  const no = noMintPda(market);
  return new TransactionInstruction({
    programId: PM_AMM_ID,
    data: pmCoder.instruction.encode("claim_lp_residuals", {}),
    keys: [
      { pubkey: signer, isSigner: true, isWritable: false },
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: yes, isSigner: false, isWritable: true },
      { pubkey: no, isSigner: false, isWritable: true },
      { pubkey: lpPositionPda(market, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(yes, signer), isSigner: false, isWritable: true },
      { pubkey: getAssociatedTokenAddressSync(no, signer), isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
  });
}

const erf = (x: number) => {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
};
const normCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));

export function yesPrice(d: Buffer) {
  const m = decodePmMarket(d);
  const lastAccrual = Number(d.readBigInt64LE(240));
  if (m.resolved) return m.winningSide === 1 ? 1 : 0;
  const remaining = m.endTs - lastAccrual;
  if (m.lZero === 0 || remaining <= 0) return 0.5;
  return normCdf((m.reserveNo - m.reserveYes) / (m.lZero * Math.sqrt(remaining)));
}
