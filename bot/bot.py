#!/usr/bin/env python3
"""
  python bot/bot.py --rpc http://127.0.0.1:8545 --deployment deployment.json --db subscriptions_db.json --follow --maintenance
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, Optional

from web3 import Web3
from web3.contract import Contract


# -------------------- config  --------------------

EVENT_CHUNK = 2000          # blocchi per batch eventi
POLL_SECONDS = 1.0          # sleep tra i loop
MAINT_EVERY_SECONDS = 2.0   # frequenza scan maintenance
RETRY_AFTER_SECONDS = 10    # backoff per singolo utente se il maintenance fallisce
GAS_FALLBACK = 250_000      # gas limit se estimate fallisce
ENV_OWNER_KEY = "SUBSCRIPTION_OWNER_KEY"


# -------------------- caricamento .env per la prk --------------------

def load_dotenv(path: str = ".env") -> None:
    """Loader .env senza dipendenze: KEY=VALUE per riga."""
    p = Path(path)
    if not p.exists():
        return
    for raw in p.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        os.environ.setdefault(k, v)

#Funzione di normalizzazione
def norm_addr(addr: str) -> str:
    return (addr or "").lower()

#Serve per verificare la connessione con RPC, nel nostro caso localhost
def w3_connected(w3: Web3) -> bool:
    return w3.is_connected() if hasattr(w3, "is_connected") else w3.isConnected()

#Caricare i json e converte in oggetto. Può caricare sia il DB che il deployment.json
#Se fallisce o non esiste torna default.
def load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default

#Salva l'oggetto py come json. Scrive su .tmp e poi sostituisce il file finale.
#Serve per evitare corruzzione nel file già esistente.
#Scrivo tutto su .tmp e poi tutto sul file finale.
def save_json_atomic(path: Path, obj: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)

#Garantisce che sul db passato ci siano le chiavi meta e subscriptions, se mancano le crea.
def ensure_db(db: Dict[str, Any]) -> Dict[str, Any]:
    db.setdefault("meta", {})
    db.setdefault("subscriptions", {})
    return db

#Crea o recupera la scheda utente dentro il db passato.
def upsert_user(db: Dict[str, Any], user: str) -> Dict[str, Any]:
    u = norm_addr(user) #Normalizza la chiave
    rec = db["subscriptions"].setdefault(u, {})
    rec.setdefault("user", u)
    rec.setdefault("maintenance", {})
    return rec

#Converte l'input in intero, torna ' se l'input non è valido.
def as_int(x: Any) -> int:
    if x is None:
        return 0
    if isinstance(x, bool):
        return int(x)
    if isinstance(x, int):
        return x
    if isinstance(x, str):
        s = x.strip()
        if not s:
            return 0
        return int(s, 16) if s.startswith("0x") else int(s)
    try:
        return int(x)
    except Exception:
        return 0

#Ritorna il timestamp di un blocco.
def block_ts(w3: Web3, cache: Dict[int, int], block_number: int) -> int:
    #Se ho già calcolato il blocco, non lo ricalcolo, lo prendo dalla cache
    if block_number in cache:
        return cache[block_number]
    #Altrimenti chiamo con w3 il blocco e prendo il campo timestamp
    #espresso in secondi unix. Da 1.1.1970
    ts = int(w3.eth.get_block(block_number)["timestamp"])
    cache[block_number] = ts
    return ts


#-------------------- events -> DB --------------------
#Scrittura degli eventi rilevanti nel DB.

EVENTS = ("Subscribed", "Renewed", "Unsubscribed", "AutoRenewUpdated")

#Funzione per scaricare i log dei vari eventi.
def fetch_events(contract: Contract, from_block: int, to_block: int):
    out = []
    for name in EVENTS:
        evt = getattr(contract.events, name, None)
        if evt is None:
            continue
        logs = evt().get_logs(from_block=from_block, to_block=to_block)
        out.extend(logs)
    out.sort(key=lambda e: (e["blockNumber"], e["transactionIndex"], e["logIndex"]))
    return out

#Applica un singolo evento al db locale. Aggiorna lo stato dell'utente.
def apply_event(db: Dict[str, Any], ev: Any, ts: int) -> None:
    name = ev.get("event")
    a = dict(ev.get("args", {}))
    txh = ev.get("transactionHash")
    if isinstance(txh, (bytes, bytearray)):
        txh = txh.hex()
    txh = str(txh or "")

    now = int(ts)

    if name == "Subscribed":
        user = a.get("user")
        rec = upsert_user(db, user)
        rec.update(
            active=True,
            expirationTimestamp=as_int(a.get("expirationTimestamp")),
            autoRenewEnabled=bool(a.get("autoRenewEnabled")),
            lastEvent="Subscribed",
            lastTx=txh,
            lastBlock=int(ev.get("blockNumber", 0)),
            updatedAt=now,
        )

    elif name == "Renewed":
        user = a.get("user")
        rec = upsert_user(db, user)
        rec.update(
            active=True,
            expirationTimestamp=as_int(a.get("newExpirationTimestamp")),
            lastPriceCharged=as_int(a.get("priceCharged")),
            lastEvent="Renewed",
            lastTx=txh,
            lastBlock=int(ev.get("blockNumber", 0)),
            updatedAt=now,
        )

    elif name == "Unsubscribed":
        user = a.get("user")
        rec = upsert_user(db, user)
        rec.update(
            active=False,
            expirationTimestamp=as_int(a.get("previousExpirationTimestamp")),
            autoRenewEnabled=False,
            unsubscribeReason=as_int(a.get("reason")),
            lastEvent="Unsubscribed",
            lastTx=txh,
            lastBlock=int(ev.get("blockNumber", 0)),
            updatedAt=now,
        )

    elif name == "AutoRenewUpdated":
        user = a.get("user")
        rec = upsert_user(db, user)
        rec.update(
            autoRenewEnabled=bool(a.get("enabled")),
            lastEvent="AutoRenewUpdated",
            lastTx=txh,
            lastBlock=int(ev.get("blockNumber", 0)),
            updatedAt=now,
        )


#-------------------- TX HELPERS --------------------
#Alcune funzioni utili all'autorenew

#Legge il nonce dell'account in modalità pending (invia più transazioni in seq. senza collisioni)
def pending_nonce(w3: Web3, addr: str) -> int:
    try:
        return int(w3.eth.get_transaction_count(addr, "pending"))
    except TypeError:
        return int(w3.eth.get_transaction_count(addr))

#Costruisce i campi fee per la transazione.
def fee_fields(w3: Web3) -> Dict[str, int]:
    latest = w3.eth.get_block("latest")
    base = latest.get("baseFeePerGas")
    if base is None:
        try:
            return {"gasPrice": int(w3.eth.gas_price)} #Chain legacy
        except Exception:
            return {"gasPrice": int(Web3.to_wei(1, "gwei"))} #EIP-1559

    try:
        prio = int(getattr(w3.eth, "max_priority_fee", Web3.to_wei(1, "gwei")))
    except Exception:
        prio = int(Web3.to_wei(1, "gwei"))

    return {
        "maxPriorityFeePerGas": prio,
        "maxFeePerGas": int(int(base) * 2 + prio),
    }

#Prova a prendere il ritorno della transazionem se ancora non esiste None
def try_receipt(w3: Web3, tx_hash: str) -> Optional[Dict[str, Any]]:
    try:
        return dict(w3.eth.get_transaction_receipt(tx_hash))
    except Exception:
        return None

#Riduce il messaggio di errore a un limite di 1500 caratteri, per non avere messaggi troppo lunghi in log
def short_err(e: Exception) -> str:
    return str(e)[:1500]



#-------------------- Autorinnovo --------------------

#Prende il timestamp dell'ultimo blocco minato, serve per fare i confronti con i timestamp in DB e capire quando rinnovare.
def chain_now(w3: Web3) -> int:
    """Timestamp (seconds) dell'ultimo blocco minato."""
    return int(w3.eth.get_block("latest")["timestamp"])

#Corpo dell'autorinnovo
#- Trova gli utenti scaduti con autoRenew a true
#- Gestisce le transazioni pending (aspetta receipt e aggiorna lo stato)
#- Applica timer per riprovare rinnovi falliti
#- Simula la transazione per evitare revert inutili detto "preflight"
#- Costruisce la trasazione
#- Fa una stima del gas, se fallisce usa il gas della variabile GASS_FALLBACK
#- Aggiorna DB con stato pending
#- Alla fine salva tutto e fa return
def maintenance_once(
    *,
    w3: Web3,
    contract: Contract,
    db: Dict[str, Any],
    db_path: Path,
    account,
) -> int:
    """
    Per ogni utente scaduto localmente con autoRenewEnabled=true:
      - preflight eth_call (evita revert inutili)
      - invio renewSubscriptionFor(user)
    """
    now = chain_now(w3)  # <-- chain time, non il time locale della macchina
    actions = 0

    db.setdefault("meta", {}).setdefault("maintenance", {})
    db["meta"]["maintenance"].update(
        lastRunAt=now,
        ownerSigner=norm_addr(getattr(account, "address", "")),
    )

    #nonce/fee una sola volta per ciclo
    nonce = pending_nonce(w3, account.address)
    fee = fee_fields(w3)

    for user_l, rec in list(db.get("subscriptions", {}).items()):
        exp = int(as_int(rec.get("expirationTimestamp")))
        auto = bool(rec.get("autoRenewEnabled", False))
        if not auto or not exp:
            continue

        #scaduto localmente => accesso locale off
        if now < exp:
            continue
        rec["active"] = False
        rec["updatedAt"] = now

        m = rec.setdefault("maintenance", {})

        # pending?
        pending = m.get("pendingTx")
        if isinstance(pending, str) and pending.startswith("0x"):
            r = try_receipt(w3, pending)
            if r is None:
                continue
            m["lastReceiptStatus"] = int(r.get("status", 0))

            # opzionale ma consigliato: timestamp del blocco che ha minato la tx
            try:
                mined_block = int(r.get("blockNumber", 0))
                if mined_block:
                    m["lastMinedAt"] = int(w3.eth.get_block(mined_block)["timestamp"])
                else:
                    m["lastMinedAt"] = now
            except Exception:
                m["lastMinedAt"] = now

            m.pop("pendingTx", None)
            m.pop("pendingAt", None)
            continue

        # backoff (ora anch'esso basato su chain time)
        next_at = int(as_int(m.get("nextAttemptAt")))
        if next_at and now < next_at:
            continue

        user_checksum = Web3.to_checksum_address(user_l)
        fn = contract.functions.renewSubscriptionFor(user_checksum)

        # preflight call per evitare revert
        try:
            fn.call({"from": account.address})
        except Exception as e:
            m["lastPreflightError"] = short_err(e)
            m["lastPreflightErrorAt"] = now
            m["nextAttemptAt"] = now + RETRY_AFTER_SECONDS
            continue

        # build tx
        try:
            tx = fn.build_transaction(
                {
                    "from": account.address,
                    "nonce": nonce,
                    "chainId": int(w3.eth.chain_id),
                }
            )

            # estimate gas (fallback sicuro)
            try:
                est = int(w3.eth.estimate_gas(tx))
                tx["gas"] = max(21_000, int(est * 1.25))
                m["lastGasEstimate"] = int(tx["gas"])
            except Exception as ge:
                tx["gas"] = GAS_FALLBACK
                m["lastGasEstimateError"] = short_err(ge)
                m["lastGasEstimate"] = int(tx["gas"])

            tx.update(fee)

            signed = account.sign_transaction(tx)
            raw = getattr(signed, "rawTransaction", None) or getattr(signed, "raw_transaction", None)
            txh = w3.eth.send_raw_transaction(raw)
            txh = txh.hex() if isinstance(txh, (bytes, bytearray)) else str(txh)

            m["pendingTx"] = txh
            m["pendingAt"] = now
            m["lastTx"] = txh
            m["lastAttemptAt"] = now
            m["lastAttemptExp"] = exp
            actions += 1
            nonce += 1

            save_json_atomic(db_path, db)

        except Exception as e:
            m["lastSendError"] = short_err(e)
            m["lastSendErrorAt"] = now
            m["nextAttemptAt"] = now + RETRY_AFTER_SECONDS

    save_json_atomic(db_path, db)
    return actions



#-------------------- MAIN --------------------

def main() -> None:
    load_dotenv(".env")

    ap = argparse.ArgumentParser(description="SubscriptionManager event indexer + owner auto-renew (minimal)")
    ap.add_argument("--rpc", required=True)
    ap.add_argument("--deployment", required=True)
    ap.add_argument("--db", required=True)

    # accettati solo per compatibilità con il tuo comando (non servono a nulla qui)
    ap.add_argument("--follow", action="store_true")
    ap.add_argument("--maintenance", action="store_true")

    args = ap.parse_args()

    dep_path = Path(args.deployment)
    db_path = Path(args.db)

    dep = load_json(dep_path, None)
    if not dep or "abi" not in dep or "address" not in dep:
        raise SystemExit("deployment.json non valido: servono almeno abi e address")

    w3 = Web3(Web3.HTTPProvider(args.rpc, request_kwargs={"timeout": 30}))
    if not w3_connected(w3):
        raise SystemExit("RPC non raggiungibile")

    contract_addr = Web3.to_checksum_address(dep["address"])
    contract = w3.eth.contract(address=contract_addr, abi=dep["abi"])

    # owner key
    pk = os.getenv(ENV_OWNER_KEY, "")
    if not pk:
        raise SystemExit(f"Manca la private key: setta {ENV_OWNER_KEY} in .env o env.")
    if not pk.startswith("0x"):
        pk = "0x" + pk
    account = w3.eth.account.from_key(pk)

    # check owner() (onlyOwner)
    owner_onchain = contract.functions.owner().call()
    if norm_addr(owner_onchain) != norm_addr(account.address):
        raise SystemExit(
            f"Signer {account.address} NON è l'owner del contratto {owner_onchain}. "
            f"renewSubscriptionFor è onlyOwner: la tx revertirebbe sempre."
        )

    # DB init
    #db = ensure_db(load_json(db_path, {}))
    db = ensure_db({}) #Meglio così almeno ogni volta resetto il DB
    db["meta"]["contract"] = contract_addr
    db["meta"].setdefault("lastProcessedBlock", -1)

    start_block = int(db["meta"].get("lastProcessedBlock", -1)) + 1
    print(f"[INFO] contract={contract_addr} owner={account.address} start_block={start_block}")

    ts_cache: Dict[int, int] = {}
    last_maint_at = 0.0

    while True:
        # --- 1) events
        try:
            latest = int(w3.eth.block_number)
            if start_block <= latest:
                to_block = min(start_block + EVENT_CHUNK - 1, latest)
                evs = fetch_events(contract, start_block, to_block)
                if evs:
                    print(f"[INFO] events={len(evs)} blocks {start_block}-{to_block}")
                for ev in evs:
                    ts = block_ts(w3, ts_cache, int(ev["blockNumber"]))
                    apply_event(db, ev, ts)
                db["meta"]["lastProcessedBlock"] = to_block
                db["meta"]["updatedAt"] = int(time.time())
                save_json_atomic(db_path, db)
                start_block = to_block + 1
        except Exception as e:
            print(f"[ERR] events: {e}")

        # --- 2) maintenance
        now = time.time()
        if (now - last_maint_at) >= MAINT_EVERY_SECONDS:
            try:
                db = ensure_db(load_json(db_path, db))
                n = maintenance_once(w3=w3, contract=contract, db=db, db_path=db_path, account=account)
                if n:
                    print(f"[INFO] maintenance tx sent: {n}")
            except Exception as e:
                print(f"[ERR] maintenance: {e}")
            last_maint_at = now

        if not args.follow:
            break
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
