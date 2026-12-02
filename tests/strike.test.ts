import { test, before } from "node:test";
import assert from "node:assert/strict";
import { LiteSVM, FailedTransactionMetadata, Clock } from "litesvm";
import { ComputeBudgetProgram, Keypair, PublicKey, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  ACCOUNT_SIZE,
  AccountLayout,
  MINT_SIZE,
  MintLayout,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  FEEDS,
  PM_AMM_ID,
  PROTOCOL_DAO,
  PYTH_RECEIVER_ID,
  STRIKE_ID,
  TOKEN_METADATA_ID,
  claimFeesIx,
  claimWinningsIx,
  createMarketIx,
  decodePmMarket,
  decodeStrike,
  depositLiquidityIx,
  feeVaultAddress,
  swapIx,
  claimLpResidualsIx,
  yesPrice,
  yesMintPda,
  noMintPda,
} from "../client/strike.ts";

const SOL = FEEDS["SOL/USD"];
const EXPO = -8;
const usd = (n: number) => BigInt(Math.round(n * 1e8));
const usdc = (n: number) => BigInt(n * 1_000_000);
const START = 1_800_000_000n;

let svm: LiteSVM;
const mint = Keypair.generate().publicKey;
const creator = Keypair.generate();
const alice = Keypair.generate();
const bob = Keypair.generate();
const settler = Keypair.generate();
let nextId = 1n;

function setTime(unix: bigint) {
  const c = svm.getClock();
  svm.setClock(new Clock(c.slot + 1n, c.epochStartTimestamp, c.epoch, c.leaderScheduleEpoch, unix));
}

function send(ixs: TransactionInstruction[], signers: Keypair[]) {
  svm.expireBlockhash();
  const tx = new Transaction();
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = signers[0].publicKey;
  tx.add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
  tx.sign(...signers);
  return svm.sendTransaction(tx);
}

function ok(ixs: TransactionInstruction[], signers: Keypair[]) {
  const res = send(ixs, signers);
  if (res instanceof FailedTransactionMetadata) {
    assert.fail(`${res.err()}\n${res.meta().logs().join("\n")}`);
  }
  return res;
}

function fails(ixs: TransactionInstruction[], signers: Keypair[], needle: string) {
  const res = send(ixs, signers);
  assert.ok(res instanceof FailedTransactionMetadata, "expected failure");
  const logs = res.meta().logs().join("\n");
  assert.ok(logs.includes(needle), `expected "${needle}" in logs:\n${logs}`);
}

function setMint(address: PublicKey) {
  const data = Buffer.alloc(MINT_SIZE);
  MintLayout.encode(
    { mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 10n ** 15n, decimals: 6, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default },
    data,
  );
  svm.setAccount(address, { lamports: LAMPORTS_PER_SOL, data, owner: TOKEN_PROGRAM_ID, executable: false });
}

function setTokenAccount(owner: PublicKey, amount: bigint) {
  const address = getAssociatedTokenAddressSync(mint, owner, true);
  const data = Buffer.alloc(ACCOUNT_SIZE);
  AccountLayout.encode(
    { mint, owner, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default },
    data,
  );
  svm.setAccount(address, { lamports: LAMPORTS_PER_SOL / 100, data, owner: TOKEN_PROGRAM_ID, executable: false });
  return address;
}

function tokenBalance(address: PublicKey) {
  const acc = svm.getAccount(address);
  if (!acc) return 0n;
  return AccountLayout.decode(Buffer.from(acc.data)).amount;
}

function setPrice(address: PublicKey, opts: { price: bigint; publishTime: bigint; feed?: string; full?: boolean; owner?: PublicKey; expo?: number }) {
  const parts: Buffer[] = [
    Buffer.from([34, 241, 35, 99, 157, 126, 244, 205]),
    Buffer.alloc(32),
    opts.full === false ? Buffer.from([0, 5]) : Buffer.from([1]),
    Buffer.from(opts.feed ?? SOL, "hex"),
  ];
  const m = Buffer.alloc(8 + 8 + 4 + 8 + 8 + 8 + 8 + 8);
  m.writeBigInt64LE(opts.price, 0);
  m.writeBigUInt64LE(300_000n, 8);
  m.writeInt32LE(opts.expo ?? EXPO, 16);
  m.writeBigInt64LE(opts.publishTime, 20);
  m.writeBigInt64LE(opts.publishTime - 1n, 28);
  parts.push(m);
  const data = Buffer.concat(parts);
  svm.setAccount(address, { lamports: LAMPORTS_PER_SOL / 100, data, owner: opts.owner ?? PYTH_RECEIVER_ID, executable: false });
  return address;
}

function newMarket(strikeUsd: number, endTs: bigint, window = 120) {
  const marketId = nextId++;
  const { ix, market, strike } = createMarketIx({
    creator: creator.publicKey,
    collateralMint: mint,
    marketId,
    feedIdHex: SOL,
    strikePrice: usd(strikeUsd),
    expo: EXPO,
    endTs: Number(endTs),
    settleWindow: window,
    initialPriceBps: 5000,
    name: `SOL above $${strikeUsd}`,
  });
  ok([ix], [creator]);
  ok([depositLiquidityIx(creator.publicKey, market, mint, usdc(100))], [creator]);
  return { market, strike };
}

function buy(user: Keypair, market: PublicKey, side: "yes" | "no", amount: bigint) {
  const pre = [yesMintPda(market), noMintPda(market)].map((m) =>
    createAssociatedTokenAccountIdempotentInstruction(user.publicKey, getAssociatedTokenAddressSync(m, user.publicKey), user.publicKey, m),
  );
  ok([...pre, swapIx(user.publicKey, market, mint, side === "yes" ? "usdcToYes" : "usdcToNo", amount)], [user]);
}

const strikeOf = (k: PublicKey) => decodeStrike(Buffer.from(svm.getAccount(k)!.data));
const pmOf = (k: PublicKey) => decodePmMarket(Buffer.from(svm.getAccount(k)!.data));

before(() => {
  svm = new LiteSVM();
  svm.addProgramFromFile(PM_AMM_ID, "fixtures/pm_amm.so");
  svm.addProgramFromFile(TOKEN_METADATA_ID, "fixtures/mpl_token_metadata.so");
  svm.addProgramFromFile(STRIKE_ID, "target/deploy/strike.so");
  setTime(START);
  setMint(mint);
  for (const k of [creator, alice, bob, settler]) {
    svm.airdrop(k.publicKey, 10n * BigInt(LAMPORTS_PER_SOL));
    setTokenAccount(k.publicKey, usdc(1000));
  }
  setTokenAccount(PROTOCOL_DAO, 0n);
});

test("create market hands pm-AMM authority to the strike PDA", () => {
  const before = svm.getBalance(creator.publicKey)!;
  const { market, strike } = newMarket(70, START + 3600n);
  const pm = pmOf(market);
  const s = strikeOf(strike);
  assert.equal(pm.authority.toBase58(), PublicKey.findProgramAddressSync([Buffer.from("auth"), market.toBuffer()], STRIKE_ID)[0].toBase58());
  assert.equal(pm.endTs, Number(START + 3600n));
  assert.equal(s.strikePrice, usd(70));
  assert.equal(s.feedIdHex, SOL);
  assert.equal(s.settled, false);
  const spent = Number(before - svm.getBalance(creator.publicKey)!) / LAMPORTS_PER_SOL;
  assert.ok(spent < 0.06, `creator spent ${spent} SOL, float should be refunded`);
});

test("rejects a bad settle window", () => {
  const { ix } = createMarketIx({
    creator: creator.publicKey, collateralMint: mint, marketId: 999n, feedIdHex: SOL, strikePrice: usd(70),
    expo: EXPO, endTs: Number(START + 3600n), settleWindow: 5, initialPriceBps: 5000, name: "bad",
  });
  fails([ix], [creator], "BadWindow");
});

test("full lifecycle: trade, oracle checks, settle YES, claim", () => {
  const end = START + 7200n;
  setTime(START);
  const { market, strike } = newMarket(72, end);
  assert.ok(Math.abs(yesPrice(Buffer.from(svm.getAccount(market)!.data)) - 0.5) < 0.01);
  buy(alice, market, "yes", usdc(20));
  const pAfter = yesPrice(Buffer.from(svm.getAccount(market)!.data));
  assert.ok(pAfter > 0.5 && pAfter < 0.9, `YES price moved up to ${pAfter}`);
  buy(bob, market, "no", usdc(20));

  const feed = Keypair.generate().publicKey;
  setTime(end + 10n);

  setPrice(feed, { price: usd(75), publishTime: end - 1n });
  fails([settleIxFor(market, feed)], [settler], "PriceTooEarly");

  setPrice(feed, { price: usd(75), publishTime: end + 121n });
  fails([settleIxFor(market, feed)], [settler], "PriceTooLate");

  setPrice(feed, { price: usd(75), publishTime: end + 5n, feed: FEEDS["BTC/USD"] });
  fails([settleIxFor(market, feed)], [settler], "WrongFeed");

  setPrice(feed, { price: usd(75), publishTime: end + 5n, full: false });
  fails([settleIxFor(market, feed)], [settler], "NotFullyVerified");

  setPrice(feed, { price: usd(75), publishTime: end + 5n, owner: Keypair.generate().publicKey });
  fails([settleIxFor(market, feed)], [settler], "BadOracleAccount");

  setPrice(feed, { price: usd(75), publishTime: end + 5n, expo: -6 });
  fails([settleIxFor(market, feed)], [settler], "WrongExpo");

  setPrice(feed, { price: usd(75.5), publishTime: end + 5n });
  ok([settleIxFor(market, feed)], [settler]);

  const s = strikeOf(strike);
  assert.equal(s.settled, true);
  assert.equal(s.outcomeYes, true);
  assert.equal(s.settlePrice, usd(75.5));
  assert.equal(s.settledBy.toBase58(), settler.publicKey.toBase58());
  const pm = pmOf(market);
  assert.equal(pm.resolved, true);
  assert.equal(pm.winningSide, 1);

  fails([settleIxFor(market, feed)], [settler], "AlreadySettled");

  const aliceUsdc = getAssociatedTokenAddressSync(mint, alice.publicKey);
  const aliceYes = tokenBalance(getAssociatedTokenAddressSync(yesMintPda(market), alice.publicKey));
  assert.ok(aliceYes > usdc(20), "YES bought near 50c should be more than the stake");
  const pre = tokenBalance(aliceUsdc);
  ok([claimWinningsIx(alice.publicKey, market, mint, aliceYes)], [alice]);
  assert.equal(tokenBalance(aliceUsdc) - pre, aliceYes);

  const bobNo = tokenBalance(getAssociatedTokenAddressSync(noMintPda(market), bob.publicKey));
  const bobUsdc = getAssociatedTokenAddressSync(mint, bob.publicKey);
  const bobPre = tokenBalance(bobUsdc);
  ok([claimWinningsIx(bob.publicKey, market, mint, bobNo)], [bob]);
  assert.equal(tokenBalance(bobUsdc), bobPre);

  const creatorUsdc = getAssociatedTokenAddressSync(mint, creator.publicKey);
  const cPre = tokenBalance(creatorUsdc);
  const atas = [yesMintPda(market), noMintPda(market)].map((m) =>
    createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, getAssociatedTokenAddressSync(m, creator.publicKey), creator.publicKey, m),
  );
  ok([...atas, claimLpResidualsIx(creator.publicKey, market), claimWinningsIx(creator.publicKey, market, mint, 0n)], [creator]);
  assert.ok(tokenBalance(creatorUsdc) > cPre, "LP gets its residual value back");
});

test("creator fees go to the PDA vault and only the creator can claim them", () => {
  setTime(START);
  const { market, strike } = newMarket(80, START + 3600n);
  buy(alice, market, "yes", usdc(50));
  const vault = feeVaultAddress(market, mint);
  const fees = tokenBalance(vault);
  assert.equal(fees, usdc(50) / 100n);

  const aliceUsdc = getAssociatedTokenAddressSync(mint, alice.publicKey);
  const ixBad = claimFeesIx(alice.publicKey, market, mint, aliceUsdc);
  fails([ixBad], [alice], "ConstraintHasOne");

  const creatorUsdc = getAssociatedTokenAddressSync(mint, creator.publicKey);
  const pre = tokenBalance(creatorUsdc);
  ok([claimFeesIx(creator.publicKey, market, mint, creatorUsdc)], [creator]);
  assert.equal(tokenBalance(creatorUsdc) - pre, fees);
  assert.equal(tokenBalance(vault), 0n);
  assert.ok(strikeOf(strike));
});

test("price exactly at the strike resolves NO", () => {
  setTime(START);
  const end = START + 3600n;
  const { market, strike } = newMarket(70, end);
  setTime(end + 1n);
  const feed = setPrice(Keypair.generate().publicKey, { price: usd(70), publishTime: end + 1n });
  ok([settleIxFor(market, feed)], [settler]);
  assert.equal(strikeOf(strike).outcomeYes, false);
  assert.equal(pmOf(market).winningSide, 2);
});

test("cannot settle a market another strike account does not own", () => {
  setTime(START);
  const end = START + 3600n;
  const a = newMarket(70, end);
  const b = newMarket(70, end);
  setTime(end + 1n);
  const feed = setPrice(Keypair.generate().publicKey, { price: usd(71), publishTime: end + 1n });
  const ix = settleIxFor(a.market, feed);
  ix.keys[3].pubkey = b.market;
  fails([ix], [settler], "ConstraintHasOne");
});

import { settleIx } from "../client/strike.ts";
function settleIxFor(market: PublicKey, feed: PublicKey) {
  return settleIx(settler.publicKey, market, feed);
}

test("settles against a real devnet Pyth SOL/USD account snapshot", async () => {
  const { readFileSync } = await import("node:fs");
  const { decodePriceUpdate, pushFeedAddress } = await import("../client/strike.ts");
  const snap = JSON.parse(readFileSync("fixtures/pyth_sol_usd.json", "utf8"));
  const address = new PublicKey(snap.pubkey);
  assert.equal(address.toBase58(), pushFeedAddress(SOL).toBase58());
  const data = Buffer.from(snap.account.data[0], "base64");
  svm.setAccount(address, { lamports: snap.account.lamports, data, owner: new PublicKey(snap.account.owner), executable: false });
  const p = decodePriceUpdate(data);
  assert.equal(p.feedIdHex, SOL);
  const end = BigInt(p.publishTime) - 30n;
  setTime(end - 3600n);
  const strikeUsd = Math.floor(Number(p.price) / 1e8);
  const { market, strike } = newMarket(strikeUsd, end);
  setTime(BigInt(p.publishTime) + 2n);
  ok([settleIxFor(market, address)], [settler]);
  const s = strikeOf(strike);
  assert.equal(s.settlePrice, p.price);
  assert.equal(s.outcomeYes, true);
});
