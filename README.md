# Decentralized Subscription Manager

Questo repo è progetto universitario per l'esame di "BLOCKCHAIN & SMARTCONTRACTS".
Il progetto consiste nella creazione di un sistema di abbonamenti **su Ethereum/EVM**:  
una parte è **on-chain** (lo smart contract), il resto è **off-chain** (web UI + un bot/servizio che automatizza i rinnovi).

L’idea è la seguente: invece di pagare l’abbonamento ogni volta con una transazione “complessa”, l’utente fa un *top up* (deposito) in ETH nel contratto e poi il contratto scala il costo dell’abbonamento dal **saldo interno**.

---

## Cosa trovi qui dentro

### 1) Smart contract: `SubscriptionManager.sol`
Contratto on-chain: gestisce un singolo piano di abbonamento e tiene traccia dello stato di ogni utente.

Funzionalità principali:

- **Piano globale** (gestito dall’owner)
  - prezzo (`priceWei`)
  - durata (`durationSeconds`)
  - modalità sospesa/attiva (`suspended`)
- **Portafoglio interno** per ogni utente
  - `deposit()` per caricare ETH nel contratto (saldo interno)
  - `withdraw()` per riprendersi ETH dal saldo interno verso il wallet
- **Abbonamento utente**
  - `subscribe(enableAutoRenew)` → paga 1 periodo dal saldo interno e attiva l’abbonamento
  - `renew()` → rinnovo manuale (estende la scadenza)
  - `unsubscribe()` → disdetta immediata (non rimborsa periodi già pagati)
  - `setAutoRenewEnabled()` → accende/spegne l’auto-renew
- **Ricavi separati dai fondi utenti**
  - i pagamenti vanno in `ownerRevenueWei`
  - l’owner può prelevare solo i ricavi con `ownerWithdrawRevenue()`, senza “toccare” i saldi degli utenti
- **Auto-renew “assistito” dall’owner**
  - `renewSubscriptionFor(user)` è **onlyOwner**: è pensato per essere chiamato da un bot/servizio
  - se l’utente è scaduto e ha `autoRenewEnabled=true`, il contratto prova a rinnovare
  - se non ha abbastanza saldo interno, l’abbonamento viene cancellato (con motivo `INSUFFICIENT_BALANCE`)

Il contratto usa OpenZeppelin (`Ownable2Step`, `ReentrancyGuard`) e pubblica eventi come `Subscribed`, `Renewed`, `Unsubscribed`, `Deposited`, `Withdrawn`, `AutoRenewUpdated`.

---

### 2) Frontend statico: `index.html` + `style.css` + `app.js`
Una pagina “senza framework” (solo HTML/CSS/JS) che parla col contratto via **ethers.js** (caricato da CDN).

L'interfaccia offre le seguenti funzionalità:

- Connettere MetaMask e verificare **chainId** (con bottone “Switch rete” se non sei sulla rete giusta)
- Vedere:
  - address wallet e owner del contratto
  - ETH del wallet, saldo interno nel contratto, ETH del contratto
  - prezzo/durata/stato del piano
  - stato abbonamento personale (attivo/scaduto/assente)
- Azioni utente:
  - `Deposit` (top up)
  - `Withdraw`
  - `Subscribe`, `Cancel`
  - `Set AutoRenew`, `Renew (me)`
- Azioni owner (si abilitano solo se il wallet connesso è l’owner):
  - aggiornare prezzo e durata
  - sospendere/ripristinare il piano
  - prelevare i ricavi
  - cancellare l’abbonamento di un utente

> Nota: `app.js` legge i dati del contratto da un file `deployment.json` (vedi sotto).

---

### 3) Bot / traccia della blockchain + auto-renew: `bot.py`
Questo script Python fa due cose:

1. **Indicizza gli eventi** del contratto (`Subscribed`, `Renewed`, `Unsubscribed`, `AutoRenewUpdated`) e mantiene un DB locale JSON con lo stato degli utenti.
2. In un intervallo di secondi arbitrario fa **maintenance**: cerca utenti scaduti con `autoRenewEnabled=true` e prova a inviare `renewSubscriptionFor(user)` (firma con la chiave dell’owner). IMPORTANTE: Per verificare i timestamp scaduti utilizza il timestamp onchain.

Dettagli pratici:

- si collega a un RPC (`--rpc`)
- legge `deployment.json` (ABI + address), generato con il deploy.
- salva su un file DB (`--db`, es. `subscriptions_db.json`)
- la private key dell’owner deve stare in `SUBSCRIPTION_OWNER_KEY` (in `.env`). Viene utilizzata per operare sul contratto.
- lo script fa un “preflight” (`eth_call`) prima di inviare una tx, per evitare revert inutili

> Nota: nello stato attuale, il DB viene resettato ad ogni avvio, quindi si riparte sempre da zero. Questo perché tanto il bot viene avviato allo stesso momento della rete locale con 
```bash
npx hardhat node
```

---

### 4) Tooling: Hardhat + TypeScript
- `hardhat.config.ts`: configurazione Hardhat v3, rete locale “simulata” con mining a intervallo (≈3s).
- `package.json` / `package-lock.json`: dipendenze JS (Hardhat, ethers, OpenZeppelin…)
- `tsconfig.json`: configurazione TypeScript per l’ambiente node.

---

## Avvio rapido (locale)

1) Installa dipendenze Node:
```bash
npm install
```

2) Compila il contratto:
```bash
npx hardhat compile
```

3) Avvia una rete locale (RPC su `http://127.0.0.1:8545`):
```bash
npx hardhat node
```

4) Deploy del contratto e creazione automatica di `deployment.json`  
In questo repo c’è uno script di deploy pronto in scripts/deploy.js.

5) Avvia il frontend con un server statico (serve perché `fetch()` non funziona bene in `file://`):
```bash
python3 -m http.server 8080
```
Poi apri `http://127.0.0.1:8080` e connetti MetaMask.

In alternativa (più comodo) si può aprire il liveserver di VSC.

---

## Avvio del bot (auto-renew)

1) Crea un `.env` con la chiave dell’owner:
```bash
SUBSCRIPTION_OWNER_KEY=0x...
```

2) Installa dipendenze Python (minimo: `web3`):
```bash
pip install web3
```

3) Esegui:
```bash
python3 bot.py --rpc http://127.0.0.1:8545 --deployment deployment.json --db subscriptions_db.json --follow --maintenance
```
