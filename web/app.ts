import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { AccountLayout, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import bs58 from "bs58";
import {
  DEVNET_MUSDC,
  FEEDS,
  STRIKE_DISCRIMINATOR,
  STRIKE_ID,
  claimFeesIx,
  claimLpResidualsIx,
  claimWinningsIx,
  createMarketIx,
  decodePriceUpdate,
  decodeStrike,
  depositLiquidityIx,
  feeVaultAddress,
  lpPositionPda,
  noMintPda,
  pushFeedAddress,
  settleIx,
  swapIx,
  toHuman,
  yesMintPda,
  yesPrice,
  type PythPrice,
  type StrikeAccount,
} from "../client/strike.ts";

const params = new URLSearchParams(location.search);
const RPC = params.get("rpc") ?? "https://api.devnet.solana.com";
const MINT = new PublicKey(params.get("mint") ?? DEVNET_MUSDC.toBase58());
const IS_DEVNET = !params.get("rpc");
const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const BURNER_KEY = "strike-burner";

const conn = new Connection(RPC, "confirmed");
const $ = (id: string) => document.getElementById(id)!;
const feedName = Object.fromEntries(Object.entries(FEEDS).map(([k, v]) => [v, k]));

function loadBurner() {
  const fromUrl = params.get("burner");
  if (fromUrl) localStorage.setItem(BURNER_KEY, fromUrl);
  const saved = localStorage.getItem(BURNER_KEY);
  if (saved) return Keypair.fromSecretKey(bs58.decode(saved));
  const kp = Keypair.generate();
  localStorage.setItem(BURNER_KEY, bs58.encode(kp.secretKey));
  return kp;
}
const me = loadBurner();

interface Row {
  key: PublicKey;
  s: StrikeAccount;
  pmData: Buffer | null;
  fees: bigint;
  yes: bigint;
  no: bigint;
  isLp: boolean;
}

const state = {
  sol: 0,
  usdc: 0n,
  prices: {} as Record<string, PythPrice>,
  rows: [] as Row[],
  now: Math.floor(Date.now() / 1000),
  busy: false,
};

const explorer = (kind: "address" | "tx", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=${IS_DEVNET ? "devnet" : `custom&customUrl=${encodeURIComponent(RPC)}`}`;
const short = (k: string) => `${k.slice(0, 4)}…${k.slice(-4)}`;
const money = (n: number, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const usdcFmt = (raw: bigint) => money(Number(raw) / 1e6);
const clock = (ts: number) => new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function countdown(sec: number) {
  if (sec <= 0) return "closed";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}h ${m}m` : `${m}m ${String(s).padStart(2, "0")}s`;
}

function toast(msg: string, err = false) {
  const el = document.createElement("div");
  el.className = `toast${err ? " err" : ""}`;
  el.innerHTML = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), err ? 9000 : 6000);
}

async function send(ixs: TransactionInstruction[], label: string) {
  state.busy = true;
  render();
  try {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs);
    tx.feePayer = me.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    tx.sign(me);
    const sig = await conn.sendRawTransaction(tx.serialize());
    await conn.confirmTransaction(sig, "confirmed");
    toast(`${label} · <a href="${explorer("tx", sig)}" target="_blank">view tx</a>`);
  } catch (e: any) {
    const logs: string[] = e?.logs ?? e?.transactionLogs ?? [];
    const anchorMsg = logs.find((l) => l.includes("Error Message"))?.split("Error Message: ")[1];
    toast(`${label} failed: ${anchorMsg ?? e?.message ?? e}`, true);
    console.error(e, logs);
  } finally {
    state.busy = false;
    await refresh();
  }
}

const ensureAtas = (market: PublicKey) =>
  [yesMintPda(market), noMintPda(market)].map((m) =>
    createAssociatedTokenAccountIdempotentInstruction(me.publicKey, getAssociatedTokenAddressSync(m, me.publicKey), me.publicKey, m),
  );

const amountOf = (info: { data: Buffer } | null) => (info ? AccountLayout.decode(info.data).amount : 0n);

async function refresh() {
  const feedKeys = Object.values(FEEDS).map((f) => pushFeedAddress(f));
  const [solBal, usdcInfo, feedInfos, raw, slot] = await Promise.all([
    conn.getBalance(me.publicKey),
    conn.getAccountInfo(getAssociatedTokenAddressSync(MINT, me.publicKey)),
    conn.getMultipleAccountsInfo(feedKeys),
    conn.getProgramAccounts(STRIKE_ID, { filters: [{ memcmp: { offset: 0, bytes: bs58.encode(STRIKE_DISCRIMINATOR) } }] }),
    conn.getSlot(),
  ]);
  const chainTime = await conn.getBlockTime(slot).catch(() => null);
  state.now = chainTime ?? Math.floor(Date.now() / 1000);
  state.sol = solBal / LAMPORTS_PER_SOL;
  state.usdc = amountOf(usdcInfo as any);
  feedInfos.forEach((info) => {
    if (!info) return;
    const p = decodePriceUpdate(Buffer.from(info.data));
    state.prices[p.feedIdHex] = p;
  });

  const strikes = raw.map((r) => ({ key: r.pubkey, s: decodeStrike(Buffer.from(r.account.data)) }));
  const extra = strikes.flatMap(({ s }) => [
    s.market,
    feeVaultAddress(s.market, s.collateralMint),
    getAssociatedTokenAddressSync(yesMintPda(s.market), me.publicKey),
    getAssociatedTokenAddressSync(noMintPda(s.market), me.publicKey),
    lpPositionPda(s.market, me.publicKey),
  ]);
  const infos: any[] = [];
  for (let i = 0; i < extra.length; i += 100) infos.push(...(await conn.getMultipleAccountsInfo(extra.slice(i, i + 100))));
  state.rows = strikes
    .filter(({ s }) => s.collateralMint.equals(MINT))
    .map(({ key, s }) => {
      const i = strikes.findIndex((x) => x.key.equals(key)) * 5;
      return {
        key,
        s,
        pmData: infos[i] ? Buffer.from(infos[i].data) : null,
        fees: amountOf(infos[i + 1]),
        yes: amountOf(infos[i + 2]),
        no: amountOf(infos[i + 3]),
        isLp: !!infos[i + 4],
      };
    });
  render();
}

function phase(r: Row) {
  if (r.s.settled) return 2;
  return state.now < r.s.endTs ? 0 : 1;
}

function renderWallet() {
  const addr = me.publicKey.toBase58();
  $("wallet").innerHTML = `
    <span>Burner <a href="${explorer("address", addr)}" target="_blank">${short(addr)}</a></span>
    <span><b>${money(state.sol, 3)}</b> SOL</span>
    <span><b>${usdcFmt(state.usdc)}</b> USDC</span>
    ${IS_DEVNET ? `<button class="ghost" id="fund">Get test funds</button>` : ""}
    <button class="ghost" id="copykey">Copy key</button>`;
  $("copykey").onclick = () => {
    navigator.clipboard.writeText(localStorage.getItem(BURNER_KEY) ?? "");
    toast("Burner secret key copied. Devnet only.");
  };
  const fund = document.getElementById("fund");
  if (fund)
    fund.onclick = async () => {
      const res = await fetch(FAUCET, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: addr }) });
      const j = await res.json().catch(() => ({}));
      toast(res.ok ? `Faucet sent ${j.amount ?? ""} mUSDC${j.sol ? ` and ${j.sol} SOL` : ""}` : `Faucet: ${j.error ?? res.status}`, !res.ok);
      setTimeout(refresh, 2500);
    };
}

function renderTicker() {
  $("ticker").innerHTML = Object.entries(FEEDS)
    .map(([name, id]) => {
      const p = state.prices[id];
      if (!p) return `<div><span>${name}</span>…</div>`;
      return `<div><span>${name}</span>$${money(toHuman(p.price, p.expo))}<small>${Math.max(0, state.now - p.publishTime)}s ago</small></div>`;
    })
    .join("");
}

function marketCard(r: Row) {
  const { s } = r;
  const asset = feedName[s.feedIdHex] ?? "Feed";
  const strike = toHuman(s.strikePrice, s.expo);
  const p = r.pmData ? yesPrice(r.pmData) : 0.5;
  const live = state.prices[s.feedIdHex];
  const ph = phase(r);
  const mine = s.creator.equals(me.publicKey);
  const k = r.key.toBase58();
  const meta = [
    `closes ${clock(s.endTs)}`,
    ph === 0 ? `<b data-end="${s.endTs}">${countdown(s.endTs - state.now)}</b> left` : "",
    live && ph < 2 ? `now $${money(toHuman(live.price, live.expo))} (${live.price > s.strikePrice ? "above" : "below"})` : "",
    `<a href="${explorer("address", s.market.toBase58())}" target="_blank">pm-AMM market</a>`,
  ].filter(Boolean);

  let body = "";
  if (ph === 0) {
    body = `
      <div class="row">
        <input id="amt-${k}" type="number" min="1" value="10" />
        <button class="yes" data-buy="yes" data-k="${k}" ${state.busy ? "disabled" : ""}>Buy YES</button>
        <button class="no" data-buy="no" data-k="${k}" ${state.busy ? "disabled" : ""}>Buy NO</button>
      </div>`;
  } else if (ph === 1) {
    const deadline = s.endTs + s.settleWindow;
    const ready = live && live.publishTime >= s.endTs && live.publishTime <= deadline;
    const missed = state.now > deadline && !ready;
    body = `
      <div class="row">
        <button data-settle="${k}" ${state.busy || !ready ? "disabled" : ""}>Settle with Pyth</button>
        <span class="pos">${
          missed
            ? "Settle window passed without a fresh push update. A posted Pyth update for this window still works."
            : ready
              ? `Pyth price at ${clock(live!.publishTime)} is inside the window. Anyone can settle.`
              : "Waiting for the first Pyth update after close…"
        }</span>
      </div>`;
  } else {
    const yesWon = s.outcomeYes;
    body = `
      <div class="result ${yesWon ? "yes" : "no"}">
        Settled <b>${yesWon ? "YES" : "NO"}</b> at $${money(toHuman(s.settlePrice, s.expo))} ± ${money(toHuman(BigInt(s.settleConf), s.expo), 3)}
        (Pyth, ${clock(s.settlePublishTime)}) by <a href="${explorer("address", s.settledBy.toBase58())}" target="_blank">${short(s.settledBy.toBase58())}</a>
      </div>
      ${r.yes + r.no > 0n || r.isLp ? `<div class="row"><button data-claim="${k}" ${state.busy ? "disabled" : ""}>Claim payout</button></div>` : ""}`;
  }
  const pos = r.yes + r.no > 0n ? `<span class="pos">You hold ${usdcFmt(r.yes)} YES · ${usdcFmt(r.no)} NO</span>` : "";
  const fees =
    mine && r.fees > 0n
      ? `<button class="ghost" data-fees="${k}" ${state.busy ? "disabled" : ""}>Claim ${usdcFmt(r.fees)} USDC fees</button>`
      : "";
  return `
    <article class="card market">
      <div class="q">Will ${asset} be above $${money(strike)} at ${clock(s.endTs)}?</div>
      <div class="meta">${meta.map((m) => `<span>${m}</span>`).join("")}</div>
      <div class="bar"><div style="width:${(p * 100).toFixed(1)}%"></div></div>
      <div class="odds"><span class="y">YES ${(p * 100).toFixed(1)}¢</span><span class="n">NO ${((1 - p) * 100).toFixed(1)}¢</span></div>
      ${body}
      <div class="row">${pos}${fees}</div>
    </article>`;
}

function render() {
  renderWallet();
  renderTicker();
  const rows = [...state.rows].sort((a, b) => phase(a) - phase(b) || (phase(a) === 2 ? b.s.endTs - a.s.endTs : a.s.endTs - b.s.endTs));
  $("markets").innerHTML = rows.length ? rows.map(marketCard).join("") : `<div class="empty">No markets yet. Create the first one.</div>`;
  $("status").textContent = `${rows.filter((r) => phase(r) === 0).length} open · ${rows.length} total · ${RPC.replace(/^https?:\/\//, "")}`;
  const byKey = (k: string) => state.rows.find((r) => r.key.toBase58() === k)!;
  document.querySelectorAll<HTMLButtonElement>("[data-buy]").forEach((b) => {
    b.onclick = () => {
      const r = byKey(b.dataset.k!);
      const amt = Number((document.getElementById(`amt-${b.dataset.k}`) as HTMLInputElement).value);
      const side = b.dataset.buy as "yes" | "no";
      send(
        [...ensureAtas(r.s.market), swapIx(me.publicKey, r.s.market, MINT, side === "yes" ? "usdcToYes" : "usdcToNo", BigInt(Math.round(amt * 1e6)))],
        `Bought ${side.toUpperCase()} for ${amt} USDC`,
      );
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-settle]").forEach((b) => {
    b.onclick = () => {
      const r = byKey(b.dataset.settle!);
      send([settleIx(me.publicKey, r.s.market, pushFeedAddress(r.s.feedIdHex))], "Settled from Pyth");
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-claim]").forEach((b) => {
    b.onclick = () => {
      const r = byKey(b.dataset.claim!);
      const ixs = [...ensureAtas(r.s.market)];
      if (r.isLp) ixs.push(claimLpResidualsIx(me.publicKey, r.s.market));
      ixs.push(claimWinningsIx(me.publicKey, r.s.market, MINT, 0n));
      send(ixs, "Payout claimed");
    };
  });
  document.querySelectorAll<HTMLButtonElement>("[data-fees]").forEach((b) => {
    b.onclick = () => {
      const r = byKey(b.dataset.fees!);
      send([claimFeesIx(me.publicKey, r.s.market, MINT, getAssociatedTokenAddressSync(MINT, me.publicKey))], "Fees claimed");
    };
  });
}

function setupForm() {
  const form = $("create") as HTMLFormElement;
  const sel = form.elements.namedItem("feed") as HTMLSelectElement;
  sel.innerHTML = Object.entries(FEEDS).map(([n, id]) => `<option value="${id}">${n}</option>`).join("");
  const strikeInput = form.elements.namedItem("strike") as HTMLInputElement;
  const suggest = () => {
    const p = state.prices[sel.value];
    if (p) strikeInput.value = toHuman(p.price, p.expo).toFixed(2);
  };
  sel.onchange = suggest;
  form.onsubmit = (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const feed = String(fd.get("feed"));
    const p = state.prices[feed];
    const expo = p?.expo ?? -8;
    const strikeUsd = Number(fd.get("strike"));
    const endTs = state.now + Number(fd.get("minutes")) * 60;
    const liquidity = BigInt(Math.round(Number(fd.get("liquidity")) * 1e6));
    const marketId = BigInt.asUintN(64, BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)));
    const asset = feedName[feed].split("/")[0];
    const name = `${asset} > $${strikeUsd} @ ${new Date(endTs * 1000).toISOString().slice(0, 16)}Z`;
    const { ix, market } = createMarketIx({
      creator: me.publicKey,
      collateralMint: MINT,
      marketId,
      feedIdHex: feed,
      strikePrice: BigInt(Math.round(strikeUsd / 10 ** expo)),
      expo,
      endTs,
      settleWindow: 120,
      initialPriceBps: 5000,
      name,
    });
    send([ix, depositLiquidityIx(me.publicKey, market, MINT, liquidity)], `Created "${name}"`);
  };
  return suggest;
}

const suggest = setupForm();
$("footer").innerHTML = `Strike program <a href="${explorer("address", STRIKE_ID.toBase58())}" target="_blank">${short(STRIKE_ID.toBase58())}</a> · trades on the <a href="https://predict-pm-amm.dev" target="_blank">pm-AMM</a> · prices from Pyth push feeds · devnet test money only`;
refresh().then(suggest).catch((e) => toast(`RPC error: ${e.message}`, true));
setInterval(() => refresh().catch(() => {}), 15000);
setInterval(() => {
  state.now += 1;
  if (state.busy) return;
  renderTicker();
  let expired = false;
  document.querySelectorAll<HTMLElement>("[data-end]").forEach((el) => {
    const left = Number(el.dataset.end) - state.now;
    if (left <= 0) expired = true;
    el.textContent = countdown(left);
  });
  if (expired) render();
}, 1000);
