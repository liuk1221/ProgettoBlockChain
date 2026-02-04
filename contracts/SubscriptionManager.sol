// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable2Step.sol"; //Per la onlyOwner, si poteva usare anche ownable, questa offre funzioni in più anche se non utilizzate qui.
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol"; //Lo uso per evitare reentrancy, dato che uso call.

contract SubscriptionManager is Ownable2Step, ReentrancyGuard {
    // ---- SEZIONE DI GESTIONE DEGLI ERRORI -----
    error InvalidParams();
    error PlanSuspended();
    error InsufficientBalance(address user, uint256 needed, uint256 available);
    error SubscriptionAlreadyActive(address user, uint256 expirationTimestamp);
    error SubscriptionNotFound(address user);
    error AutoRenewDisabled(address user);
    error NotYetRenewable(address user, uint256 expirationTimestamp);
    error WithdrawFailed();
    error RevenueTooLow(uint256 requested, uint256 available);

    // ---- SEZIONE DI GESTIONE DEGLI EVENTI ----
    event Deposited(address indexed user, uint256 amount, uint256 newBalance);
    event Withdrawn(address indexed user, uint256 amount, uint256 newBalance);
    event SubscriptionTypeUpdated(uint256 durationSeconds, uint256 priceWei, bool suspended); //Non ho tipi multipli di abbonamento
    
    event Subscribed(
        address indexed user,
        uint256 indexed subscriptionId,
        uint256 expirationTimestamp,
        bool autoRenewEnabled
    );
    event Renewed(
        address indexed user,
        uint256 indexed subscriptionId,
        uint256 newExpirationTimestamp,
        uint256 priceCharged
    );

    // PER LA CANCELLAZIONE DEGLI ABBONAMENTI
    enum UnsubscribeReason {
        USER_CANCELLED,
        OWNER_CANCELLED,
        INSUFFICIENT_BALANCE,
        PLAN_SUSPENDED
    }

    event Unsubscribed(
        address indexed user,
        uint256 indexed subscriptionId,
        uint256 previousExpirationTimestamp,
        UnsubscribeReason reason
    );

    event AutoRenewUpdated(address indexed user, bool enabled);

    // --- Storage del contratto ---
    //Posso lasciare public sulle variabili, sono comunque modificabili solo dal contratto.
    //Con publi in compilazione mi si generano automaticamente i getter.
    uint256 public constant SUBSCRIPTION_ID = 1;        //In questa versione c'è solo 1 abbonamento, quindi imposto solo ad 1 l'ID.
    uint256 public durationSeconds; //es 30 giorni, come da costruttore
    uint256 public priceWei;        //es. 0.01 ETH, come da costruttore
    bool public suspended;          //Serve a specificare se l'abbonamento è sottoscrivibile o meno

    //Saldo interno degli utenti, ogni utente ha il proprio bilancio
    mapping(address => uint256) public balances;
    uint256 public totalUserBalancesWei;

    //Guadagni dell'owner dagli abbonamenti
    uint256 public ownerRevenueWei;

    //Ogni abbonamento ha più campi
    struct Subscription {
        bool active;
        uint64 expirationTimestamp; // secondi
        bool autoRenewEnabled;
    }

    mapping(address => Subscription) private _subs; //Ogni address ha la propria struttura abbonamento

    // - - - COSTRUTTORE - - -
    //Imposta l'ownership
    constructor() Ownable(msg.sender) {
        // valori di default dell'abbonamento. Sono poi modificabili.
        durationSeconds = 30 days;
        priceWei = 0.01 ether;
        suspended = false;

        //Imposta i parametri dell'abbonamento a quelli sopra
        emit SubscriptionTypeUpdated(durationSeconds, priceWei, suspended);
    }

    // - - -  Owner controls - - - 

    // Funzione di aggiornamento dell'abbonamento
    function setSubscriptionType(uint256 newDurationSeconds, uint256 newPriceWei) external onlyOwner {
        if (newDurationSeconds < 30) revert InvalidParams();                         //La durata deve essere più di 30 secondi. Non si accettano abbonamenti più corti.
        durationSeconds = newDurationSeconds;                                        //In caso positivo assegno i nuovi valori.
        priceWei = newPriceWei;                                                      //Non faccio il controllo del saldo. Posso anche fare abbonamenti gratuiti se voglio.
        emit SubscriptionTypeUpdated(durationSeconds, priceWei, suspended);          //Il suspend viene gestito dal metodo sotto.
    }

    //Serve per sospendere un abbonamento. Non modifica gli altri parametri, solo il suspend.
    function setSuspended(bool isSuspended) external onlyOwner {
        suspended = isSuspended;
        emit SubscriptionTypeUpdated(durationSeconds, priceWei, suspended);
    }

    //Preleva guadagni dell'owner in ETH (non tocca i fondi che appartengono agli utenti, prende solo dai ricavi degli abbonamenti).
    function ownerWithdrawRevenue(uint256 amountWei, address payable to) external onlyOwner nonReentrant {
        if (amountWei == 0) revert InvalidParams();
        if (amountWei > ownerRevenueWei) revert RevenueTooLow(amountWei, ownerRevenueWei);

        ownerRevenueWei -= amountWei;                   //Aggiorno prima della call. E in più ho messo nonReentrant
                                                        //Uso call perché mi sono protetto bene da reentrancy e non voglio limiti di gas
        (bool ok, ) = to.call{value: amountWei}("");    //Prendo il ritorno in ok, ignoro i dati di ritorno
        if (!ok) revert WithdrawFailed();               //Se ok è false allora fai il revert, vuol dire che la transazione non è andata a buon fine.
    }

    //Owner può cancellare la subscription di un utente (non rimborsa automaticamente)
    function ownerCancel(address user) external onlyOwner {
        Subscription storage s = _subs[user];                       //Seleziono la struttura abbonamento dell'user specificato.
        if (!s.active) revert SubscriptionNotFound(user);           //Se non è attivo non posso cancellarlo, quindi revert.

        uint256 prev = uint256(s.expirationTimestamp);              //Setto prev a quella che sarebbe stata la scadenza.

        s.active = false;                                           //Imposto l'abbonamento come inattivo
        s.autoRenewEnabled = false;                                 //Imposto l'autorinnovo come inattivo

        emit Unsubscribed(user, SUBSCRIPTION_ID, prev, UnsubscribeReason.OWNER_CANCELLED);  //Faccio emit di disiscrizione
    }

    // - - - - GESTIONE LATO UTENTE - - - - 

    //External è chiamabile da fuori, payable perché può ricevere ETH
    function deposit() external payable {
        _deposit(msg.sender, msg.value);        //Chiamo la funzione di deposito interna al contratto
    }

    //Funzione di ritiro del saldo. 
    function withdraw(uint256 amountWei) external nonReentrant {
        uint256 bal = balances[msg.sender];
        if (amountWei == 0 || amountWei > bal) revert InsufficientBalance(msg.sender, amountWei, bal); //Se la richiesta è 0 o è maggiore di quanto possiedo. Revert.

        balances[msg.sender] = bal - amountWei;         //Sottraggo il valore dal totale dell'utente.
        totalUserBalancesWei -= amountWei;              //Sottraggo il valore dal totale di TUTTI gli utenti.

        (bool ok, ) = payable(msg.sender).call{value: amountWei}("");   //Prendo l'esito della call e provo la transazione al msg.sender
        if (!ok) revert WithdrawFailed();                               //Controllo l'esito della call

        emit Withdrawn(msg.sender, amountWei, balances[msg.sender]);
    }

    // - - - - GESTIONE LATO UTENTE - ABBONAMENTO - - - -
    ///Sottoscrive pagando 1 periodo dal proprio saldo interno.
    function subscribe(bool enableAutoRenew) external {
        if (suspended) revert PlanSuspended();                              //Se il piano è sospeso, fai subito revert, non deve essere possibile pagarlo.

        Subscription storage s = _subs[msg.sender];                         //Vado a prendere la struttura abbonamento di quell'utente

        //Se è ancora attiva (non scaduta), non è permessa un'altra sottoscrizione
        if (s.active && uint256(s.expirationTimestamp) > block.timestamp) {
            revert SubscriptionAlreadyActive(msg.sender, uint256(s.expirationTimestamp));
        }

        _charge(msg.sender, priceWei);                                      //Chiamo la internal _charge, per scalare il saldo. Questa ha il proprio revert in caso di fondi non sufficienti.

        uint256 exp = block.timestamp + durationSeconds;                    //Setto la variabile exp alla scadenza

        s.active = true;                                                    //Imposto l'abbonamento come attivo
        s.expirationTimestamp = uint64(exp);                                //La scadenza del timestamp la imposto a exp
        s.autoRenewEnabled = enableAutoRenew;                               //Imposto l'autorinnovo come gli è stato passato (true o false)

        emit Subscribed(msg.sender, SUBSCRIPTION_ID, exp, enableAutoRenew); //Emetto la sottoscrizione.
    }

    ///Disdice (stop immediato + stop autorenew). Non rimborsa periodi già pagati.
    function unsubscribe() external {
        Subscription storage s = _subs[msg.sender];                         //Prendo la struttura abbonamento
        if (!s.active) revert SubscriptionNotFound(msg.sender);             //Se non è attivo non ho nulla da disdire: revert.

        uint256 prev = uint256(s.expirationTimestamp);                      //Prendo il timestamp di scadenza per passarlo nell'emit.

        s.active = false;                                                   //Disattivo l'abbonamento
        s.autoRenewEnabled = false;                                         //Disattivo autorinnovo

        emit Unsubscribed(msg.sender, SUBSCRIPTION_ID, prev, UnsubscribeReason.USER_CANCELLED); //Emetto la disiscrizione
    }

    //Funzione che serve a modificare la propria variabile di autorinnovo su un contratto attivo.
    function setAutoRenewEnabled(bool enabled) external {
        Subscription storage s = _subs[msg.sender];
        if (!s.active) revert SubscriptionNotFound(msg.sender);

        s.autoRenewEnabled = enabled;
        emit AutoRenewUpdated(msg.sender, enabled);
    }

    //Rinnovo manuale per sé: estende da max(expiration, now) + duration.
    //In pratica serve per ESTENDERE l'abbonamento. L'estensione parte dalla scadenza dell'abbonamento.
    function renew() external {
        if (suspended) revert PlanSuspended();                          //Se il piano è sospeso, non devo permettere di estenderlo.

        Subscription storage s = _subs[msg.sender];                     //Prendo la struttura di sottoscrizione dell'utente
        if (!s.active) revert SubscriptionNotFound(msg.sender);         //Se l'abbonamento non è attivo: revert.

        _charge(msg.sender, priceWei);                                  //Pagamento con saldo interno con funzione internal dedicata.

        uint256 base = uint256(s.expirationTimestamp);                  //Imposto la base per il timestamp da cui estendere.
        if (base < block.timestamp) base = block.timestamp;             //Se la base è passata rispetto al tempo attuale, allora imposto come base il TS del blocco.

        uint256 exp = base + durationSeconds;                           //Sommo la base alla durata dell'abbonamento
        s.expirationTimestamp = uint64(exp);                            //Setto la scadenza con quella nuova

        emit Renewed(msg.sender, SUBSCRIPTION_ID, exp, priceWei);       //emit di rinnovo.
    }

    // - - - - BOT DI AUTORINNOVO - - - - 
    //Rinnovo BOT: consentito solo se autoRenewEnabled e la subscription è scaduta (o scade ora).
    //Il bot lavora con la chiave privata dell'owner, solo l'owner ha i diritti di rinnovare altri utenti.
    function renewSubscriptionFor(address user) external onlyOwner{
        if (suspended) revert PlanSuspended();

        Subscription storage s = _subs[user];
        if (!s.active) revert SubscriptionNotFound(user);                               //Se non è attivo: revert.
        if (!s.autoRenewEnabled) revert AutoRenewDisabled(user);                        //Se autorinnovo non attivo: revert.

        uint256 prev = uint256(s.expirationTimestamp);
        if (prev > block.timestamp) revert NotYetRenewable(user, prev);                 //Non è rinnovabile se la scadenza è maggiore del tempo attuale.

        //Se non ha saldo sufficiente cancella (SUSPENDED reason INSUFFICIENT_BALANCE)
        uint256 bal = balances[user];                                                   
        if (bal < priceWei) {
            s.active = false;
            s.autoRenewEnabled = false;
            emit Unsubscribed(user, SUBSCRIPTION_ID, prev, UnsubscribeReason.INSUFFICIENT_BALANCE);
            return;
        }

        _charge(user, priceWei);                                //Se sono arrivato fino a qui vuol dire che l'utente ha fondi, quindi charge

        uint256 exp = block.timestamp + durationSeconds;        //Imposto il nuovo timestamp di scadenza
        s.expirationTimestamp = uint64(exp);                    //Lo faccio sul timestamp del blocco e non sulla scadenza precedente.

        emit Renewed(user, SUBSCRIPTION_ID, exp, priceWei);     //Emetto il rinnovo.
    }

    // - - - - VIEWS utili - - - -
    //Ritorna la struttura abbonaento di un utente
    function getUserSubscription(address user)
        external
        view
        returns (bool active, uint256 expirationTimestamp, bool autoRenewEnabled)
    {
        Subscription storage s = _subs[user];
        return (s.active, uint256(s.expirationTimestamp), s.autoRenewEnabled);
    }
    
    //Ritorna il block.timestamp su richiesta.
    function getBlockTime()
        external
        view
        returns (uint256 blockTime)
    {
        return (uint256(block.timestamp));
    }

    //Ritorna la scadenza dell'abbonamento di uno specifico utente
    function getExpirationTimestamp(address user) 
        external 
        view 
        returns (uint256) 
    {
        return uint256(_subs[user].expirationTimestamp);
    }
    //Ritorna se l'utente ha accesso ai servizzi dell'abbonamento oppure no
    function hasAccess(address user) 
        external 
        view 
        returns (bool) 
    {
        Subscription storage s = _subs[user];
        return s.active && uint256(s.expirationTimestamp) > block.timestamp;
    }

    // - - - - FUNZIONI INTENRE - - - - 
    //Deposit serve a depositare nuovi fondi
    function _deposit(address user, uint256 amountWei) internal {
        if (amountWei == 0) revert InvalidParams();
        balances[user] += amountWei;
        totalUserBalancesWei += amountWei;
        emit Deposited(user, amountWei, balances[user]);
    }
    //Charge serve a pagare dai fondi sul contratto.
    function _charge(address user, uint256 amountWei) internal {
        uint256 bal = balances[user];
        if (amountWei > bal) revert InsufficientBalance(user, amountWei, bal);

        balances[user] = bal - amountWei;
        totalUserBalancesWei -= amountWei;

        ownerRevenueWei += amountWei;
    }
}
