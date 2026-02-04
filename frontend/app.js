/* global ethers */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const ui = {
    btnConnect: $('btnConnect'),
    btnSwitch: $('btnSwitch'),
    btnRefresh: $('btnRefresh'),

    netPill: $('uiNetPill'),
    account: $('uiAccount'),
    owner: $('uiOwner'),
    walletEth: $('uiWalletEth'),
    internalBal: $('uiInternalBal'),
    contractEth: $('uiContractEth'),
    contractAddr: $('uiContractAddr'),
    warn: $('uiWarn'),

    inTopUp: $('inTopUp'),
    btnTopUp: $('btnTopUp'),
    inWithdraw: $('inWithdraw'),
    btnWithdraw: $('btnWithdraw'),

    selAutoRenew: $('selAutoRenew'),
    btnSubscribe: $('btnSubscribe'),
    btnUnsubscribe: $('btnUnsubscribe'),
    btnSetAutoRenew: $('btnSetAutoRenew'),
    btnRenewMe: $('btnRenewMe'),

    subStatus: $('uiSubStatus'),
    subEnd: $('uiSubEnd'),
    subAuto: $('uiSubAuto'),
    subAccess: $('uiSubAccess'),
    blockTime: $('uiBlockTime'),


    planPrice: $('uiPlanPrice'),
    planDuration: $('uiPlanDuration'),
    planSuspended: $('uiPlanSuspended'),

    inOwnerPrice: $('inOwnerPrice'),
    inOwnerDuration: $('inOwnerDuration'),
    btnOwnerUpdate: $('btnOwnerUpdate'),
    btnOwnerSuspend: $('btnOwnerSuspend'),
    btnOwnerResume: $('btnOwnerResume'),

    ownerRevenue: $('uiOwnerRevenue'),
    inOwnerRevenueTo: $('inOwnerRevenueTo'),
    inOwnerRevenueAmt: $('inOwnerRevenueAmt'),
    btnOwnerRevenueWd: $('btnOwnerRevenueWd'),

    inOwnerCancelUser: $('inOwnerCancelUser'),
    btnOwnerCancelUser: $('btnOwnerCancelUser'),

    log: $('uiLog'),
    btnClearLog: $('btnClearLog'),
  };

  /** @type {{chainId:number,address:string,abi:any[]}|null} */
  let deployment = null;

  /** @type {ethers.BrowserProvider|null} */
  let browserProvider = null;
  /** @type {ethers.Signer|null} */
  let signer = null;
  /** @type {ethers.Provider|null} */
  let provider = null;
  /** @type {ethers.Contract|null} */
  let contract = null;

  let cachedOwner = null;

  // ---------- utils ----------
  function logLine(msg) {
    const ts = new Date().toLocaleTimeString();
    ui.log.textContent = `[${ts}] ${msg}\n` + (ui.log.textContent || '');
  }

  function setWarn(html, on) {
    ui.warn.innerHTML = html || '';
    ui.warn.classList.toggle('hidden', !on);
  }

  function shortAddr(a) {
    if (!a) return '—';
    return a.slice(0, 6) + '…' + a.slice(-4);
  }

  function fmtEth(wei) {
    try {
      return `${Number(ethers.formatEther(wei)).toFixed(6)} ETH`;
    } catch {
      return '—';
    }
  }

  function fmtEthCompact(wei) {
    try {
      const v = Number(ethers.formatEther(wei));
      if (!isFinite(v)) return '—';
      if (v === 0) return '0 ETH';
      if (v < 0.0001) return `${v.toExponential(2)} ETH`;
      return `${v.toFixed(6)} ETH`;
    } catch {
      return '—';
    }
  }

  function fmtTs(ts) {
    const n = Number(ts || 0);
    if (!n) return '—';
    const d = new Date(n * 1000);
    return `${d.toLocaleString()} (${n})`;
  }

  function fmtDuration(sec) {
    const s = Number(sec || 0);
    if (!s) return '—';
    const days = Math.floor(s / 86400);
    const hours = Math.floor((s % 86400) / 3600);
    const mins = Math.floor((s % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    if (mins > 0) return `${mins}m ${s % 60}s`;
    return `${s}s`;
  }

  function asBool(v) {
    return String(v) === 'true';
  }

  function asEthInput(v) {
    const x = (v || '').trim();
    if (!x) return 0n;
    return ethers.parseEther(x);
  }

  function asInt(v) {
    const x = (v || '').trim();
    if (!x) return 0;
    const n = Number(x);
    if (!Number.isFinite(n)) return 0;
    return Math.trunc(n);
  }

  async function loadDeployment() {
    const res = await fetch('../deployment.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Impossibile caricare deployment.json (${res.status})`);
    const json = await res.json();
    if (!json || !json.address || !json.abi || !json.chainId) {
      throw new Error('deployment.json non ha i campi attesi: chainId, address, abi');
    }
    deployment = json;
    ui.contractAddr.textContent = deployment.address;
    logLine(`deployment.json caricato (chainId=${deployment.chainId}, address=${deployment.address})`);
  }

  function buildContract() {
    if (!deployment || !provider) return;
    const conn = signer ?? provider;
    contract = new ethers.Contract(deployment.address, deployment.abi, conn);
  }

  function setConnectedPill(ok, text) {
    ui.netPill.textContent = text;
    ui.netPill.style.borderColor = ok ? 'rgba(52,211,153,.35)' : 'rgba(251,191,36,.35)';
    ui.netPill.style.background = ok ? 'rgba(52,211,153,.10)' : 'rgba(251,191,36,.10)';
  }

  async function refreshNetworkMismatch() {
    if (!browserProvider || !deployment) return false;
    const net = await browserProvider.getNetwork();
    const wanted = BigInt(deployment.chainId);
    const ok = net.chainId === wanted;

    if (!ok) {
      setWarn(
        `⚠️ Sei su chainId <b>${Number(net.chainId)}</b> ma il deployment è su <b>${deployment.chainId}</b>.<br/>
         Premi <b>Switch rete</b> oppure cambia manualmente rete nel wallet.`,
        true
      );
      ui.btnSwitch.disabled = false;
      setConnectedPill(false, `Rete errata (${Number(net.chainId)})`);
      return true;
    }

    setWarn('', false);
    ui.btnSwitch.disabled = true;
    setConnectedPill(true, `Connesso • chainId ${Number(net.chainId)}`);
    return false;
  }

  async function connectWallet() {
    if (!window.ethereum) {
      setWarn('MetaMask non rilevato. Installa/abilita MetaMask.', true);
      return;
    }
    browserProvider = new ethers.BrowserProvider(window.ethereum);
    provider = browserProvider;

    await window.ethereum.request({ method: 'eth_requestAccounts' });
    signer = await browserProvider.getSigner();
    buildContract();

    const addr = await signer.getAddress();
    ui.account.textContent = addr;

    ui.btnRefresh.disabled = false;
    enableActions(true);

    logLine(`Wallet connesso: ${addr}`);
    await refreshAll();
  }

  async function switchNetwork() {
    if (!window.ethereum || !deployment) return;
    const hexChainId = '0x' + Number(deployment.chainId).toString(16);
    try {
      await window.ethereum.request({
        method: 'wallet_switchEthereumChain',
        params: [{ chainId: hexChainId }]
      });
      logLine(`Switch rete -> ${hexChainId}`);
      await refreshAll();
    } catch (err) {
      if (err?.code === 4902) {
        try {
          await window.ethereum.request({
            method: 'wallet_addEthereumChain',
            params: [{
              chainId: hexChainId,
              chainName: 'Hardhat Local',
              nativeCurrency: { name: 'ETH', symbol: 'ETH', decimals: 18 },
              rpcUrls: ['http://127.0.0.1:8545']
            }]
          });
          logLine('Rete aggiunta al wallet');
          await refreshAll();
        } catch (e2) {
          setWarn(`Non riesco ad aggiungere la rete: ${e2?.message || e2}`, true);
        }
      } else {
        setWarn(`Switch rete fallito: ${err?.message || err}`, true);
      }
    }
  }

  function enableActions(connected) {
    const en = !!connected;
    ui.btnTopUp.disabled = !en;
    ui.btnWithdraw.disabled = !en;
    ui.btnSubscribe.disabled = !en;
    ui.btnUnsubscribe.disabled = !en;
    ui.btnSetAutoRenew.disabled = !en;
    ui.btnRenewMe.disabled = !en;

    // owner actions are enabled after refresh (owner check)
    ui.btnOwnerUpdate.disabled = true;
    ui.btnOwnerSuspend.disabled = true;
    ui.btnOwnerResume.disabled = true;
    ui.btnOwnerRevenueWd.disabled = true;
    ui.btnOwnerCancelUser.disabled = true;
  }

  async function callOptional(name, args = [], fallback = null) {
    if (!contract) return fallback;
    const fn = contract[name];
    if (typeof fn !== 'function') return fallback;
    try {
      return await fn(...args);
    } catch {
      return fallback;
    }
  }

  async function refreshAll() {
    if (!deployment) return;
    if (!provider) return;

    try {
      if (browserProvider) {
        await refreshNetworkMismatch();
      } else {
        setConnectedPill(true, 'Provider connesso');
      }

      buildContract();

      // Read owner
      cachedOwner = await callOptional('owner', [], null);
      ui.owner.textContent = cachedOwner ? cachedOwner : '—';

      // wallet ETH + internal bal
      if (signer) {
        const addr = await signer.getAddress();
        ui.account.textContent = addr;

        const [walletBal, internalBal] = await Promise.all([
          provider.getBalance(addr),
          callOptional('balances', [addr], 0n),
        ]);
        ui.walletEth.textContent = fmtEthCompact(walletBal);
        ui.internalBal.textContent = fmtEthCompact(internalBal);

        // owner prefill to
        if (!ui.inOwnerRevenueTo.value.trim()) ui.inOwnerRevenueTo.value = addr;
      } else {
        ui.walletEth.textContent = '—';
        ui.internalBal.textContent = '—';
      }

      // contract ETH
      const cBal = await provider.getBalance(deployment.address);
      ui.contractEth.textContent = fmtEthCompact(cBal);

      // plan info
      const [priceWei, durationSec, isSusp] = await Promise.all([
        callOptional('priceWei', [], 0n),
        callOptional('durationSeconds', [], 0n),
        callOptional('suspended', [], false),
      ]);
      ui.planPrice.textContent = fmtEthCompact(priceWei);
      ui.planDuration.textContent = `${fmtDuration(durationSec)} (${durationSec.toString()}s)`;
      ui.planSuspended.textContent = isSusp ? 'SUSPENDED' : 'ACTIVE';
      ui.planSuspended.style.color = isSusp ? 'rgba(251,191,36,.95)' : 'rgba(52,211,153,.95)';

      // user subscription
      if (signer) {
        const addr = await signer.getAddress();
        const sub = await callOptional('getUserSubscription', [addr], null);

        // getBlockTime()
        const now = await callOptional('getBlockTime', [], 0n);

        if (sub) {
          const active = !!sub[0];
          const exp = sub[1];      
          const auto = !!sub[2];

          const accessNow = active && (exp > now);

          ui.subStatus.textContent = active ? (accessNow ? 'ACTIVE' : 'EXPIRED') : 'NONE';
          ui.subStatus.style.color = active
            ? (accessNow ? 'rgba(52,211,153,.95)' : 'rgba(211, 52, 52, 0.95)')
            : 'rgba(207, 207, 207, 0.95)';

          ui.subEnd.textContent = fmtTs(Number(exp));
          ui.subAuto.textContent = auto ? 'ON' : 'OFF';
          ui.subAccess.textContent = accessNow ? 'Sì' : 'No';
          ui.subAccess.style.color = active
            ? (accessNow ? 'rgba(52,211,153,.95)' : 'rgba(211, 52, 52, 0.95)')
            : 'rgba(207, 207, 207, 0.95)';

          ui.selAutoRenew.value = auto ? 'true' : 'false';
          ui.blockTime.textContent = fmtTs(Number(now));
        } else {
          ui.subStatus.textContent = '—';
          ui.subEnd.textContent = '—';
          ui.subAuto.textContent = '—';
          ui.subAccess.textContent = '—';
          ui.blockTime.textContent = fmtTs(Number(now));
        }
      }


      // owner revenue
      const rev = await callOptional('ownerRevenueWei', [], 0n);
      ui.ownerRevenue.textContent = fmtEthCompact(rev);

      // Owner gating
      if (signer && cachedOwner) {
        const addr = await signer.getAddress();
        const isOwner = addr.toLowerCase() === String(cachedOwner).toLowerCase();
        ui.btnOwnerUpdate.disabled = !isOwner;
        ui.btnOwnerSuspend.disabled = !isOwner;
        ui.btnOwnerResume.disabled = !isOwner;
        ui.btnOwnerRevenueWd.disabled = !isOwner;
        ui.btnOwnerCancelUser.disabled = !isOwner;

        if (!ui.inOwnerPrice.value.trim() && priceWei != null) {
          ui.inOwnerPrice.value = ethers.formatEther(priceWei);
        }
        if (!ui.inOwnerDuration.value.trim() && durationSec != null) {
          ui.inOwnerDuration.value = durationSec.toString();
        }
      }

      logLine('Refresh OK');
    } catch (e) {
      setWarn(`Errore refresh: ${e?.shortMessage || e?.message || e}`, true);
      logLine(`Refresh FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function sendTx(fnName, args = [], overrides = null) {
    if (!contract || !signer) throw new Error('Connetti MetaMask prima di inviare transazioni.');
    const fn = contract[fnName];
    if (typeof fn !== 'function') throw new Error(`Funzione non trovata: ${fnName}`);

    logLine(`TX → ${fnName}(${args.map(String).join(', ')})`);
    const tx = overrides ? await fn(...args, overrides) : await fn(...args);
    logLine(`TX sent: ${tx.hash}`);
    setConnectedPill(true, `Tx inviata • ${shortAddr(tx.hash)}`);
    const rc = await tx.wait();
    logLine(`TX mined: block ${rc.blockNumber} gasUsed ${rc.gasUsed?.toString?.() ?? rc.gasUsed}`);
    setConnectedPill(true, `Confermata • block ${rc.blockNumber}`);
  }

  // ---------- actions ----------
  async function onDeposit() {
    try {
      const v = asEthInput(ui.inTopUp.value);
      if (v <= 0n) throw new Error('Inserisci un importo > 0');
      await sendTx('deposit', [], { value: v });
      ui.inTopUp.value = '';
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`Deposit FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onWithdraw() {
    try {
      const v = asEthInput(ui.inWithdraw.value);
      if (v <= 0n) throw new Error('Inserisci un importo > 0');
      await sendTx('withdraw', [v]);
      ui.inWithdraw.value = '';
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`Withdraw FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onSubscribe() {
    try {
      const auto = asBool(ui.selAutoRenew.value);
      await sendTx('subscribe', [auto]);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`Subscribe FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onUnsubscribe() {
    try {
      await sendTx('unsubscribe', []);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`Unsubscribe FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onSetAutoRenew() {
    try {
      const auto = asBool(ui.selAutoRenew.value);
      await sendTx('setAutoRenewEnabled', [auto]);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`setAutoRenewEnabled FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onRenewMe() {
    try {
      await sendTx('renew', []);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`renew FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onOwnerUpdate() {
    try {
      const dur = asInt(ui.inOwnerDuration.value);
      const price = asEthInput(ui.inOwnerPrice.value);
      if (dur <= 0) throw new Error('Durata deve essere > 0');
      await sendTx('setSubscriptionType', [BigInt(dur), price]);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`setSubscriptionType FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onOwnerSuspend(flag) {
    try {
      await sendTx('setSuspended', [flag]);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`setSuspended FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onOwnerWithdrawRevenue() {
    try {
      const to = ui.inOwnerRevenueTo.value.trim();
      const amt = asEthInput(ui.inOwnerRevenueAmt.value);
      if (!to) throw new Error('Inserisci to address');
      if (amt <= 0n) throw new Error('Amount deve essere > 0');
      await sendTx('ownerWithdrawRevenue', [amt, to]);
      ui.inOwnerRevenueAmt.value = '';
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`ownerWithdrawRevenue FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  async function onOwnerCancelUser() {
    try {
      const u = ui.inOwnerCancelUser.value.trim();
      if (!u) throw new Error('Inserisci address utente');
      await sendTx('ownerCancel', [u]);
      await refreshAll();
    } catch (e) {
      setWarn(e?.shortMessage || e?.message || String(e), true);
      logLine(`ownerCancel FAIL: ${e?.shortMessage || e?.message || e}`);
    }
  }

  // ---------- init ----------
  async function init() {
    ui.btnClearLog.addEventListener('click', () => (ui.log.textContent = ''));
    ui.btnConnect.addEventListener('click', connectWallet);
    ui.btnSwitch.addEventListener('click', switchNetwork);
    ui.btnRefresh.addEventListener('click', refreshAll);

    ui.btnTopUp.addEventListener('click', onDeposit);
    ui.btnWithdraw.addEventListener('click', onWithdraw);

    ui.btnSubscribe.addEventListener('click', onSubscribe);
    ui.btnUnsubscribe.addEventListener('click', onUnsubscribe);
    ui.btnSetAutoRenew.addEventListener('click', onSetAutoRenew);
    ui.btnRenewMe.addEventListener('click', onRenewMe);

    ui.btnOwnerUpdate.addEventListener('click', onOwnerUpdate);
    ui.btnOwnerSuspend.addEventListener('click', () => onOwnerSuspend(true));
    ui.btnOwnerResume.addEventListener('click', () => onOwnerSuspend(false));
    ui.btnOwnerRevenueWd.addEventListener('click', onOwnerWithdrawRevenue);
    ui.btnOwnerCancelUser.addEventListener('click', onOwnerCancelUser);

    try {
      await loadDeployment();
      setConnectedPill(false, 'Non connesso');
      enableActions(false);
      ui.contractAddr.textContent = deployment.address;
      ui.btnRefresh.disabled = true;
      logLine('Pronto. Connetti MetaMask.');
    } catch (e) {
      setWarn(e?.message || e, true);
      logLine(`Init FAIL: ${e?.message || e}`);
    }

    if (window.ethereum?.on) {
      window.ethereum.on('accountsChanged', async () => {
        logLine('accountsChanged');
        try {
          if (browserProvider) {
            signer = await browserProvider.getSigner();
            buildContract();
            await refreshAll();
          }
        } catch (e) {
          logLine(`accountsChanged error: ${e?.message || e}`);
        }
      });

      window.ethereum.on('chainChanged', async () => {
        logLine('chainChanged');
        try {
          await refreshAll();
        } catch (e) {
          logLine(`chainChanged error: ${e?.message || e}`);
        }
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
