/* ==========================================================================
   STORE — camada única de acesso ao Firestore + estado reativo em memória.
   Todos os módulos leem o estado daqui e escrevem através dos métodos CRUD.

   Vínculo Cofre/Metas ↔ Transações: cada depósito/retirada de um cofre e cada
   aporte/resgate de uma meta gera (e mantém sincronizada) uma transação
   correspondente em `transactions`, marcada com `source: {type, id}` — assim
   ela aparece na listagem geral de movimentações e no saldo do mês/ano.
   ========================================================================== */

const Store = {
    uid: null,
    state: {
        profile: { name: '', email: '', theme: 'dark', categories: [], rawAccounts: [], accountsMigrated: false },
        transactions: [],   // todas as transações do usuário (todas as datas)
        accounts: [],       // contas: bancos, carteiras, investimentos (saldo inicial + lançamentos)
        cards: [],          // cartões de crédito (fechamento, vencimento, limite)
        recurring: [],      // regras de recorrência (salário, aluguel, assinaturas…)
        // Histórico fechado: saldos de meses antigos resumidos (coleção `carry`) — ver "Janela de dados"
        carry: { ready: false, through: null, months: {}, counts: { acc: {}, card: {} } },
        goals: [],
        budgets: [],
        vaults: [],          // cofres nomeados (sem meta/prazo obrigatórios)
        vaultMovements: [],  // histórico de depósitos/retiradas, por cofre
        selectedYear: new Date().getFullYear(),
        selectedMonth: new Date().getMonth(), // 0-indexed
    },
    _subscribers: [],
    _unsubs: [],
    _loaded: {},
    _txParts: { live: [], pending: [], extra: {} },
    _ranges: {},
    _focusArgs: {},

    subscribe(fn) {
        this._subscribers.push(fn);
        return () => { this._subscribers = this._subscribers.filter(f => f !== fn); };
    },

    // Vários listeners disparam quase juntos: junta tudo numa única renderização
    notify() {
        if (this._notifyQueued) return;
        this._notifyQueued = true;
        Promise.resolve().then(() => {
            this._notifyQueued = false;
            this._subscribers.forEach(fn => fn(this.state));
        });
    },

    init(uid) {
        this.uid = uid;
        const userRef = db.collection('users').doc(uid);

        this._unsubs.push(userRef.onSnapshot((doc) => {
            if (doc.exists) {
                const d = doc.data();
                this.state.profile = {
                    name: d.name || '',
                    email: d.email || '',
                    // sem escolha salva (null): o app segue o tema do aparelho
                    theme: d.theme === 'light' ? 'light' : d.theme === 'dark' ? 'dark' : null,
                    categories: d.categories && d.categories.length ? d.categories : DEFAULT_CATEGORIES,
                    // lista de nomes antiga (texto) das Configurações — só serve para a migração única para `accounts`
                    rawAccounts: Array.isArray(d.accounts) ? d.accounts : [],
                    accountsMigrated: !!d.accountsMigrated,
                };
                this.notify();
                this._maybeMigrateAccounts();
                this._maybeMaintainCarry();
            }
        }));

        // Resumo dos meses fechados (pequeno: 1 doc por mês). Com includeMetadataChanges para saber
        // quando o servidor confirmou que NÃO existe resumo (usuário novo) antes de construí-lo.
        this._unsubs.push(
            userRef.collection('carry')
                .onSnapshot({ includeMetadataChanges: true }, (snap) => {
                    let meta = null, counts = {};
                    const months = {};
                    snap.docs.forEach(d => {
                        if (d.id === '_meta') meta = d.data();
                        else if (d.id === '_counts') counts = d.data();
                        else months[d.id] = d.data().byAccount || {};
                    });
                    this.state.carry = {
                        ready: !!(meta && meta.through),
                        through: meta && meta.through ? meta.through : null,
                        months,
                        counts: { acc: counts.acc || {}, card: counts.card || {} },
                    };
                    if (!snap.metadata.fromCache) this._carryServerSeen = true;
                    this._startTxListeners();
                    this.notify();
                    this._maybeMaintainCarry();
                }, (err) => console.error('carry listener error', err))
        );

        this._unsubs.push(
            userRef.collection('accounts').orderBy('createdAt', 'asc')
                .onSnapshot((snap) => {
                    this.state.accounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this._loaded.accounts = true;
                    this.notify();
                    this._maybeMaintainCarry();
                }, (err) => console.error('accounts listener error', err))
        );

        this._unsubs.push(
            userRef.collection('recurring').orderBy('createdAt', 'asc')
                .onSnapshot((snap) => {
                    this.state.recurring = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                    this._loaded.rec = true;
                    this._maybeGenerateRecurring();
                }, (err) => console.error('recurring listener error', err))
        );

        this._unsubs.push(
            userRef.collection('cards').orderBy('createdAt', 'asc')
                .onSnapshot((snap) => {
                    this.state.cards = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('cards listener error', err))
        );

        this._unsubs.push(
            userRef.collection('goals').orderBy('deadline', 'asc')
                .onSnapshot((snap) => {
                    this.state.goals = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('goals listener error', err))
        );

        this._unsubs.push(
            userRef.collection('budgets')
                .onSnapshot((snap) => {
                    this.state.budgets = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('budgets listener error', err))
        );

        this._unsubs.push(
            userRef.collection('vaults').orderBy('createdAt', 'asc')
                .onSnapshot((snap) => {
                    this.state.vaults = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('vaults listener error', err))
        );

        this._unsubs.push(
            userRef.collection('vaultMovements').orderBy('date', 'desc')
                .onSnapshot((snap) => {
                    this.state.vaultMovements = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('vaultMovements listener error', err))
        );
    },

    teardown() {
        this._unsubs.forEach(u => u());
        this._unsubs = [];
        if (this._liveUnsub) this._liveUnsub();
        if (this._pendingUnsub) this._pendingUnsub();
        Object.values(this._ranges).forEach(r => r.unsub && r.unsub());
        this._liveUnsub = this._pendingUnsub = null;
        this._ranges = {};
    },

    userRef() { return db.collection('users').doc(this.uid); },
    ts() { return firebase.firestore.FieldValue.serverTimestamp(); },

    // ---- Getters de período -------------------------------------------------
    transactionsForMonth(year, month) {
        const key = monthKey(year, month);
        return this.state.transactions.filter(t => t.date && t.date.startsWith(key));
    },
    transactionsForYear(year) {
        return this.state.transactions.filter(t => t.date && t.date.startsWith(String(year)));
    },
    // Transações vinculadas a metas/cofres (source) são movimentações internas,
    // não receita/despesa real: ficam fora de entradas, saídas, categorias e limites.
    operational(list) {
        return list.filter(t => !t.source);
    },
    // Movimentação de caixa (dinheiro que realmente entrou/saiu das contas): compras no cartão só
    // contam quando a fatura é paga (o pagamento é um lançamento próprio, source.type = 'invoice').
    // Pendente (a pagar / a receber) ainda não movimentou dinheiro: fica fora do saldo e entra na previsão.
    cash(list) {
        return list.filter(t => !t.cardId && t.status !== 'pending');
    },

    // =====================================================================================
    // Janela de dados (paginação por mês) + resumo do histórico fechado ("carry")
    //
    // O app não baixa mais todas as transações. Ele mantém ao vivo só os lançamentos com
    // data > `through` (31/12 de dois anos atrás = 12 a 24 meses) e os PENDENTES de qualquer data
    // (a pagar/receber e compras de cartão em aberto). O que é mais antigo vira um resumo por mês
    // (`carry/AAAA-MM`: saldo líquido realizado por conta) e contadores (`carry/_counts`).
    // Meses antigos são carregados sob demanda (focusPeriod / focusRange). Toda escrita em
    // transações passa por _batch(), que mantém o resumo coerente quando mexe em datas antigas.
    // =====================================================================================
    desiredThrough() {
        return `${Number(todayISO().slice(0, 4)) - 2}-12-31`;
    },
    activeThrough() {
        return this.state.carry.ready ? this.state.carry.through : this.desiredThrough();
    },
    liveTx() {
        const th = this.activeThrough();
        return this.state.transactions.filter(t => t.date && t.date > th);
    },
    carryNetFor(key) {
        let s = 0;
        Object.values(this.state.carry.months).forEach(m => { if (m[key]) s += m[key]; });
        return s;
    },
    carryNetTotal() {
        let s = 0;
        Object.values(this.state.carry.months).forEach(m => Object.values(m).forEach(v => { s += v; }));
        return s;
    },
    // Dinheiro realizado em todas as contas hoje (saldo inicial + histórico fechado + janela ao vivo)
    cashBalance() {
        const live = this.cash(this.liveTx()).reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
        return Math.round((this.initialTotal() + this.carryNetTotal() + live) * 100) / 100;
    },
    // Movimento líquido de caixa de um mês (AAAA-MM): do resumo se fechado, dos lançamentos se aberto
    cashNetForMonth(ym) {
        const th = this.activeThrough();
        if (ym <= th.slice(0, 7)) {
            const m = this.state.carry.months[ym] || {};
            return Object.values(m).reduce((s, v) => s + v, 0);
        }
        const [y, m0] = ym.split('-').map(Number);
        return this.cash(this.transactionsForMonth(y, m0 - 1)).reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
    },
    // Saldo de caixa no início do mês `ym`
    cashBalanceBefore(ym) {
        let s = this.initialTotal();
        Object.entries(this.state.carry.months).forEach(([k, m]) => {
            if (k < ym) Object.values(m).forEach(v => { s += v; });
        });
        const start = `${ym}-01`;
        this.cash(this.liveTx().filter(t => t.date < start)).forEach(t => { s += t.type === 'income' ? t.amount : -t.amount; });
        return s;
    },

    // --- listeners ao vivo -----------------------------------------------------------
    _rebuildTransactions() {
        const map = new Map();
        const p = this._txParts;
        // extras e pendentes primeiro; a janela ao vivo vence em caso de id repetido
        [].concat(p.pending, ...Object.values(p.extra), p.live).forEach(t => map.set(t.id, t));
        this.state.transactions = Array.from(map.values()).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        this.notify();
    },
    _startTxListeners() {
        const through = this.activeThrough();
        const col = this.userRef().collection('transactions');
        if (this._liveThrough !== through) {
            if (this._liveUnsub) this._liveUnsub();
            this._liveThrough = through;
            this._liveUnsub = col.where('date', '>', through).orderBy('date', 'desc')
                .onSnapshot((snap) => {
                    this._txParts.live = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this._loaded.tx = true;
                    this._rebuildTransactions();
                    this._maybeGenerateRecurring();
                }, (err) => console.error('transactions listener error', err));
            // o limite mudou (virada de ano): refaz os períodos antigos que estavam abertos
            Object.entries(this._focusArgs).forEach(([name, a]) => this.focusRange(name, a.start, a.end));
        }
        if (!this._pendingUnsub) {
            this._pendingUnsub = col.where('status', '==', 'pending')
                .onSnapshot((snap) => {
                    this._txParts.pending = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this._rebuildTransactions();
                }, (err) => console.error('pending listener error', err));
        }
    },

    // Carrega (ao vivo) um período mais antigo que a janela. name = 'period' | 'cards' …
    focusRange(name, start, end) {
        if (start) this._focusArgs[name] = { start, end }; else delete this._focusArgs[name];
        const through = this.activeThrough();
        const cur = this._ranges[name];
        if (!start || start > through) {
            if (cur) {
                cur.unsub();
                delete this._ranges[name];
                delete this._txParts.extra[name];
                this._rebuildTransactions();
            }
            return;
        }
        const e = end && end < through ? end : through;
        if (cur && cur.start === start && cur.end === e) return;
        if (cur) cur.unsub();
        const entry = { start, end: e, loading: true, unsub: () => { } };
        this._ranges[name] = entry;
        entry.unsub = this.userRef().collection('transactions')
            .where('date', '>=', start).where('date', '<=', e)
            .onSnapshot((snap) => {
                entry.loading = false;
                this._txParts.extra[name] = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                this._rebuildTransactions();
            }, (err) => { entry.loading = false; console.error('range listener error', err); });
    },
    // O período escolhido precisa de: ano anterior (comparativo) até o fim do ano selecionado
    focusPeriod(year) {
        this.focusRange('period', `${year - 1}-01-01`, `${year}-12-31`);
    },
    isLoadingRange() {
        return Object.values(this._ranges).some(r => r.loading);
    },
    // Lançamentos de um intervalo qualquer, buscando no servidor a parte fechada (relatórios, importação)
    async rangeTransactions(start, end) {
        const through = this.activeThrough();
        const live = this.state.transactions.filter(t => t.date > through && t.date >= start && t.date <= end);
        if (start > through) return live;
        const closedEnd = end < through ? end : through;
        const snap = await this.userRef().collection('transactions')
            .where('date', '>=', start).where('date', '<=', closedEnd).get();
        return live.concat(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    },

    // --- histórico fechado: deltas e manutenção ------------------------------------------
    _closedParts(t) {
        const parts = { net: null, accId: null, cardId: null };
        if (t.cardId) { parts.cardId = t.cardId; return parts; }
        const id = this.accountIdOf(t);
        parts.accId = id;
        if (t.status !== 'pending') parts.net = { key: id || '__none', value: t.type === 'income' ? t.amount : -t.amount };
        return parts;
    },
    _accumulateClosed(acc, t, sign, through) {
        if (!t || !t.date) return;
        if (t.date > (through || this.activeThrough())) return;
        const ym = t.date.slice(0, 7);
        const p = this._closedParts(t);
        if (p.net) {
            const m = acc.months[ym] || (acc.months[ym] = {});
            m[p.net.key] = (m[p.net.key] || 0) + sign * p.net.value;
        }
        if (p.accId) acc.acc[p.accId] = (acc.acc[p.accId] || 0) + sign;
        if (p.cardId) acc.card[p.cardId] = (acc.card[p.cardId] || 0) + sign;
    },
    _carryRef(id) { return this.userRef().collection('carry').doc(id); },
    _round(obj) {
        const o = {};
        Object.entries(obj).forEach(([k, v]) => { o[k] = Math.round(v * 100) / 100; });
        return o;
    },
    // Aplica os deltas acumulados (incrementos atômicos) em `target` (batch ou transação)
    _emitClosed(target, acc) {
        const inc = (v) => firebase.firestore.FieldValue.increment(v);
        Object.entries(acc.months).forEach(([ym, keys]) => {
            const by = {};
            Object.entries(keys).forEach(([k, v]) => { const r = Math.round(v * 100) / 100; if (Math.abs(r) > 0.001) by[k] = inc(r); });
            if (Object.keys(by).length) target.set(this._carryRef(ym), { byAccount: by }, { merge: true });
        });
        const counts = {};
        ['acc', 'card'].forEach(g => {
            const m = {};
            Object.entries(acc[g]).forEach(([k, v]) => { if (v) m[k] = inc(v); });
            if (Object.keys(m).length) counts[g] = m;
        });
        if (Object.keys(counts).length) target.set(this._carryRef('_counts'), counts, { merge: true });
    },
    _emitClosedFor(target, docs) {
        const acc = { months: {}, acc: {}, card: {} };
        docs.forEach(t => this._accumulateClosed(acc, t, +1));
        this._emitClosed(target, acc);
    },
    // Wrapper de batch: tudo que escreve em transactions/ passa por aqui. Para cada transação
    // tocada com data fechada (<= through), soma o delta (depois − antes) no resumo, no MESMO commit.
    _batch(opts = {}) {
        const store = this;
        const real = db.batch();
        const txOps = [];
        const isTx = (ref) => !opts.skipCarry && /\/transactions\/[^/]+$/.test(ref.path);
        const idOf = (ref) => ref.path.split('/').pop();
        return {
            set(ref, data, o) { if (isTx(ref)) txOps.push({ kind: 'set', id: idOf(ref), data }); real.set(ref, data, o); return this; },
            update(ref, patch) { if (isTx(ref)) txOps.push({ kind: 'update', id: idOf(ref), patch }); real.update(ref, patch); return this; },
            delete(ref) { if (isTx(ref)) txOps.push({ kind: 'delete', id: idOf(ref) }); real.delete(ref); return this; },
            async commit() {
                if (txOps.length) {
                    const byId = new Map(store.state.transactions.map(t => [t.id, t]));
                    const acc = { months: {}, acc: {}, card: {} };
                    txOps.forEach(op => {
                        const before = byId.get(op.id) || null;
                        let after = null;
                        if (op.kind === 'set') after = op.data;
                        else if (op.kind === 'update') {
                            if (!before) { console.warn('Resumo: atualização de lançamento não carregado', op.id); return; }
                            after = { ...before, ...op.patch };
                        }
                        store._accumulateClosed(acc, before, -1);
                        store._accumulateClosed(acc, after, +1);
                    });
                    store._emitClosed(real, acc);
                }
                await real.commit();
            },
        };
    },

    // Constrói/avança o resumo quando o servidor já confirmou o estado do `carry`
    _maybeMaintainCarry() {
        if (this._carryBusy || !this._carryServerSeen) return;
        if (!this.state.profile.accountsMigrated || !this._loaded.accounts) return;
        const c = this.state.carry;
        const want = this.desiredThrough();
        if (c.ready && c.through >= want) return;
        this._carryBusy = true;
        (c.ready ? this._advanceCarry(c.through, want) : this._buildCarry(want))
            .catch(err => console.warn('Resumo do histórico adiado:', err))
            .finally(() => { this._carryBusy = false; });
    },
    // Primeira vez: lê UMA vez todo o histórico antigo e grava o resumo (atômico, meta por último)
    async _buildCarry(through) {
        const snap = await this.userRef().collection('transactions').where('date', '<=', through).get({ source: 'server' });
        const acc = { months: {}, acc: {}, card: {} };
        snap.docs.forEach(d => this._accumulateClosed(acc, { id: d.id, ...d.data() }, +1, through));
        const writes = [];
        Object.keys(this.state.carry.months).forEach(ym => { if (!acc.months[ym]) writes.push((b) => b.delete(this._carryRef(ym))); });
        Object.entries(acc.months).forEach(([ym, keys]) => writes.push((b) => b.set(this._carryRef(ym), { byAccount: this._round(keys) })));
        writes.push((b) => b.set(this._carryRef('_counts'), { acc: acc.acc, card: acc.card }));
        for (let i = 0; i < writes.length; i += 400) {
            const batch = db.batch();
            writes.slice(i, i + 400).forEach(w => w(batch));
            await batch.commit();
        }
        const meta = db.batch();
        meta.set(this._carryRef('_meta'), { through, builtAt: this.ts() });
        await meta.commit();
    },
    // Virada de ano: dobra no resumo os meses que saíram da janela (leitura única, escrita atômica)
    async _advanceCarry(oldThrough, newThrough) {
        const snap = await this.userRef().collection('transactions')
            .where('date', '>', oldThrough).where('date', '<=', newThrough).get({ source: 'server' });
        const acc = { months: {}, acc: {}, card: {} };
        snap.docs.forEach(d => this._accumulateClosed(acc, { id: d.id, ...d.data() }, +1, newThrough));
        const cur = this.state.carry;
        const counts = { acc: { ...cur.counts.acc }, card: { ...cur.counts.card } };
        ['acc', 'card'].forEach(g => Object.entries(acc[g]).forEach(([k, v]) => { counts[g][k] = (counts[g][k] || 0) + v; }));
        const batch = db.batch();
        Object.entries(acc.months).forEach(([ym, keys]) => batch.set(this._carryRef(ym), { byAccount: this._round(keys) }));
        batch.set(this._carryRef('_counts'), counts);
        batch.set(this._carryRef('_meta'), { through: newThrough, builtAt: this.ts() });
        await batch.commit();
    },

    // ---- Contas: consulta -----------------------------------------------------
    // Chave de comparação: sem acentos/caixa/espaços extras ("Itaú" = "itau")
    accountKey(name) {
        return String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
    },

    accountIdByName(name) {
        const k = this.accountKey(name);
        if (!k) return null;
        const a = this.state.accounts.find(x => this.accountKey(x.name) === k);
        return a ? a.id : null;
    },
    // Conta de uma transação: por accountId; lançamentos antigos (só o nome em `account`) casam pelo nome
    accountIdOf(t) {
        if (t.accountId && this.state.accounts.some(a => a.id === t.accountId)) return t.accountId;
        return t.account ? this.accountIdByName(t.account) : null;
    },
    accountName(t) {
        if (t.cardId) {
            const c = this.cardById(t.cardId);
            return c ? `Cartão ${c.name}` : 'Cartão';
        }
        const id = this.accountIdOf(t);
        if (id) return this.state.accounts.find(a => a.id === id).name;
        return t.account || null;
    },
    // <option>s para selects de conta. Arquivadas só aparecem se já selecionadas (ou includeArchived).
    accountOptionsHtml(selectedId = '', emptyLabel = 'Sem conta específica', includeArchived = false) {
        const opts = this.state.accounts
            .filter(a => includeArchived || !a.archived || a.id === selectedId)
            .map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}${a.archived ? ' (arquivada)' : ''}</option>`)
            .join('');
        return (emptyLabel === null ? '' : `<option value="">${escapeHtml(emptyLabel)}</option>`) + opts;
    },
    initialTotal() {
        return this.state.accounts.reduce((s, a) => s + (Number(a.initialBalance) || 0), 0);
    },
    // Saldo de cada conta = saldo inicial + receitas − despesas (inclui transferências e aportes vinculados)
    accountBalances() {
        const bal = {};
        // saldo = inicial + resumo dos meses fechados + lançamentos da janela de dados
        this.state.accounts.forEach(a => { bal[a.id] = (Number(a.initialBalance) || 0) + this.carryNetFor(a.id); });
        let unassigned = this.carryNetFor('__none');
        this.liveTx().forEach(t => {
            if (t.cardId || t.status === 'pending') return; // cartão: só quando a fatura é paga; pendente: só quando for baixado
            const v = t.type === 'income' ? t.amount : -t.amount;
            const id = this.accountIdOf(t);
            if (id) bal[id] += v; else unassigned += v;
        });
        const r2 = (n) => Math.round(n * 100) / 100;
        return {
            list: this.state.accounts.map(a => ({ account: a, balance: r2(bal[a.id]) })),
            unassigned: r2(unassigned),
        };
    },
    accountTxCount(id) {
        return this.liveTx().filter(t => this.accountIdOf(t) === id).length + (this.state.carry.counts.acc[id] || 0);
    },

    // ---- Transações -----------------------------------------------------------
    async addTransaction(tx) {
        const col = this.userRef().collection('transactions');

        // Compra no cartão: define em qual fatura cai (parcela i → fatura + i meses)
        const card = tx.cardId ? this.cardById(tx.cardId) : null;
        if (tx.cardId && !card) throw new Error('Cartão não encontrado.');
        const firstInvoice = card ? this.invoiceMonthFor(card, tx.date) : null;

        if (tx.type === 'expense' && tx.installments && tx.installments.total > 1) {
            const batch = this._batch();
            const groupId = uid();
            // Divide em centavos: a diferença do arredondamento vai para a 1ª parcela (soma sempre fecha)
            const totalCents = Math.round(tx.amount * 100);
            const baseCents = Math.floor(totalCents / tx.installments.total);
            const firstCents = baseCents + (totalCents - baseCents * tx.installments.total);
            const [y, m, d] = tx.date.split('-').map(Number);
            for (let i = 0; i < tx.installments.total; i++) {
                // Dia 31 em mês com 30 dias (ou fevereiro) cai no último dia do mês, sem "pular" de mês
                const lastDay = new Date(y, (m - 1) + i + 1, 0).getDate();
                const dt = new Date(y, (m - 1) + i, Math.min(d, lastDay));
                const dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
                const docRef = col.doc();
                batch.set(docRef, {
                    ...tx,
                    amount: (i === 0 ? firstCents : baseCents) / 100,
                    date: dateStr,
                    installments: { current: i + 1, total: tx.installments.total, groupId },
                    status: card ? 'pending' : (i === 0 ? tx.status : 'pending'),
                    invoiceMonth: card ? this.addMonths(firstInvoice, i) : null,
                    createdAt: this.ts(),
                });
            }
            await batch.commit();
        } else {
            const single = this._batch();
            single.set(col.doc(), {
                ...tx,
                invoiceMonth: firstInvoice,
                installments: null,
                createdAt: this.ts(),
            });
            await single.commit();
        }
    },

    async updateTransaction(id, tx) {
        const existing = this.state.transactions.find(t => t.id === id);
        if (existing && existing.source) {
            throw new Error('Transação vinculada a meta/cofre: edite pela tela correspondente.');
        }
        const patch = { ...tx };
        if (patch.cardId) {
            const card = this.cardById(patch.cardId);
            if (!card) throw new Error('Cartão não encontrado.');
            // só recalcula a fatura se mudou o cartão ou a data (parcelas mantêm a fatura que já têm)
            if (!existing || existing.cardId !== patch.cardId || existing.date !== patch.date || !existing.invoiceMonth) {
                patch.invoiceMonth = this.invoiceMonthFor(card, patch.date);
            }
        } else {
            patch.cardId = null;
            patch.invoiceMonth = null;
        }
        const upd = this._batch();
        upd.update(this.userRef().collection('transactions').doc(id), patch);
        await upd.commit();
    },

    // Excluir uma transação vinculada também desfaz o efeito na meta/cofre (mantém tudo consistente)
    async deleteTransaction(id) {
        const tx = this.state.transactions.find(t => t.id === id);
        const batch = this._batch();
        batch.delete(this.userRef().collection('transactions').doc(id));

        // Ocorrência de uma recorrência: lembra do mês excluído para não recriá-la
        if (tx && tx.recurringId && this.state.recurring.some(r => r.id === tx.recurringId)) {
            batch.update(this.userRef().collection('recurring').doc(tx.recurringId), {
                skippedMonths: firebase.firestore.FieldValue.arrayUnion(this._occKey(tx)),
            });
        }

        if (tx && tx.source) {
            if (tx.source.type === 'goal') {
                const goal = this.state.goals.find(g => g.id === tx.source.id);
                if (goal) {
                    // aporte (expense) aumentou a meta; resgate (income) diminuiu — desfaz o inverso
                    const delta = tx.type === 'expense' ? -tx.amount : tx.amount;
                    batch.update(this.userRef().collection('goals').doc(goal.id), {
                        currentAmount: firebase.firestore.FieldValue.increment(delta),
                    });
                }
            } else if (tx.source.type === 'vault') {
                const mv = this.state.vaultMovements.find(m => m.txId === id);
                if (mv) batch.delete(this.userRef().collection('vaultMovements').doc(mv.id));
            } else if (tx.source.type === 'transfer') {
                // transferência = 2 lançamentos (saída + entrada): apagar um apaga o outro
                this.state.transactions
                    .filter(t => t.id !== id && t.source && t.source.type === 'transfer' && t.source.id === tx.source.id)
                    .forEach(t => batch.delete(this.userRef().collection('transactions').doc(t.id)));
            } else if (tx.source.type === 'invoice') {
                // desfazer pagamento: se o que sobrou pago não cobre a fatura, as compras voltam a "pendente"
                const { cardId, month } = tx.source;
                const charges = this.invoiceCharges(cardId, month);
                const total = charges.reduce((s, c) => s + c.amount, 0);
                const remaining = this.invoicePayments(cardId, month)
                    .filter(p => p.id !== id).reduce((s, p) => s + p.amount, 0);
                if (remaining + 0.005 < total) {
                    charges.filter(c => c.status === 'paid').forEach(c =>
                        batch.update(this.userRef().collection('transactions').doc(c.id), { status: 'pending' }));
                }
            }
        }
        await batch.commit();
    },

    // ---- Metas ------------------------------------------------------------
    async addGoal(goal) {
        const goalRef = this.userRef().collection('goals').doc();
        const batch = this._batch();
        batch.set(goalRef, {
            name: goal.name,
            targetAmount: goal.targetAmount,
            currentAmount: goal.currentAmount || 0,
            deadline: goal.deadline,
            createdAt: this.ts(),
        });

        // Aporte inicial (se houver) já entra como transação vinculada
        if (goal.currentAmount > 0) {
            const txRef = this.userRef().collection('transactions').doc();
            batch.set(txRef, {
                type: 'expense',
                description: `Aporte inicial — Meta: ${goal.name}`,
                amount: goal.currentAmount,
                date: todayISO(),
                category: 'Metas',
                expenseType: 'essential',
                paymentMethod: null,
                account: null,
                status: 'paid',
                installments: null,
                source: { type: 'goal', id: goalRef.id },
                createdAt: this.ts(),
            });
        }
        await batch.commit();
    },
    async updateGoal(id, goal) {
        // Apenas nome/valor alvo/prazo — o saldo muda só via contributeToGoal()
        await this.userRef().collection('goals').doc(id).update(goal);
    },
    async deleteGoal(id) {
        await this.userRef().collection('goals').doc(id).delete();
    },

    async contributeToGoal(goalId, { type, amount, date, note, accountId }) {
        const goal = this.state.goals.find(g => g.id === goalId);
        if (!goal) throw new Error('Meta não encontrada');

        const goalRef = this.userRef().collection('goals').doc(goalId);
        const txRef = this.userRef().collection('transactions').doc();
        const batch = this._batch();

        const delta = type === 'deposit' ? amount : -amount;
        batch.update(goalRef, { currentAmount: firebase.firestore.FieldValue.increment(delta) });
        batch.set(txRef, {
            type: type === 'deposit' ? 'expense' : 'income',
            description: note || (type === 'deposit' ? `Aporte — Meta: ${goal.name}` : `Resgate — Meta: ${goal.name}`),
            amount,
            date,
            category: 'Metas',
            expenseType: type === 'deposit' ? 'essential' : null,
            paymentMethod: null,
            account: null,
            accountId: accountId || null,
            status: type === 'deposit' ? 'paid' : null,
            installments: null,
            source: { type: 'goal', id: goalId },
            createdAt: this.ts(),
        });
        await batch.commit();
    },

    // ---- Orçamentos / Alertas ----------------------------------------------
    async addBudget(budget) {
        await this.userRef().collection('budgets').add({
            ...budget,
            createdAt: this.ts(),
        });
    },
    async updateBudget(id, budget) {
        await this.userRef().collection('budgets').doc(id).update(budget);
    },
    async deleteBudget(id) {
        await this.userRef().collection('budgets').doc(id).delete();
    },

    // ---- Perfil -------------------------------------------------------------
    async updateProfile(data) {
        await this.userRef().update(data);
    },

    // ---- Cofres (Vaults) — múltiplos, só com nome, sem meta/prazo -----------
    async addVault(name) {
        await this.userRef().collection('vaults').add({ name, createdAt: this.ts() });
    },
    async renameVault(id, name) {
        await this.userRef().collection('vaults').doc(id).update({ name });
    },
    async deleteVault(id) {
        const movs = this.state.vaultMovements.filter(mv => mv.vaultId === id);
        const refs = [];
        movs.forEach(mv => {
            refs.push(this.userRef().collection('vaultMovements').doc(mv.id));
            if (mv.txId) refs.push(this.userRef().collection('transactions').doc(mv.txId));
        });
        // Lotes de até 400 operações (limite do Firestore é 500); o cofre em si é apagado por último
        for (let i = 0; i < refs.length; i += 400) {
            const batch = this._batch();
            refs.slice(i, i + 400).forEach(r => batch.delete(r));
            await batch.commit();
        }
        await this.userRef().collection('vaults').doc(id).delete();
    },

    vaultBalance() {
        // Saldo agregado de todos os cofres — usado no card do dashboard
        return this.state.vaultMovements.reduce(
            (sum, mv) => sum + (mv.type === 'deposit' ? mv.amount : -mv.amount), 0
        );
    },
    vaultBalanceFor(vaultId) {
        return this.state.vaultMovements
            .filter(mv => mv.vaultId === vaultId)
            .reduce((sum, mv) => sum + (mv.type === 'deposit' ? mv.amount : -mv.amount), 0);
    },
    movementsForVault(vaultId) {
        return this.state.vaultMovements.filter(mv => mv.vaultId === vaultId);
    },

    async addVaultMovement(vaultId, mv) {
        const vault = this.state.vaults.find(v => v.id === vaultId);
        if (!vault) throw new Error('Cofre não encontrado');

        const movRef = this.userRef().collection('vaultMovements').doc();
        const txRef = this.userRef().collection('transactions').doc();
        const batch = this._batch();

        batch.set(txRef, {
            type: mv.type === 'deposit' ? 'expense' : 'income',
            description: mv.note || (mv.type === 'deposit' ? `Depósito — Cofre: ${vault.name}` : `Retirada — Cofre: ${vault.name}`),
            amount: mv.amount,
            date: mv.date,
            category: 'Cofre',
            expenseType: mv.type === 'deposit' ? 'essential' : null,
            paymentMethod: null,
            account: null,
            accountId: mv.accountId || null,
            status: mv.type === 'deposit' ? 'paid' : null,
            installments: null,
            source: { type: 'vault', id: vaultId },
            createdAt: this.ts(),
        });
        batch.set(movRef, {
            vaultId, type: mv.type, amount: mv.amount, date: mv.date, note: mv.note || '',
            accountId: mv.accountId || null,
            txId: txRef.id,
            createdAt: this.ts(),
        });
        await batch.commit();
    },

    async updateVaultMovement(id, mv) {
        const existing = this.state.vaultMovements.find(m => m.id === id);
        const vault = this.state.vaults.find(v => v.id === (existing && existing.vaultId));
        const batch = this._batch();
        const movRef = this.userRef().collection('vaultMovements').doc(id);
        batch.update(movRef, { type: mv.type, amount: mv.amount, date: mv.date, note: mv.note || '', accountId: mv.accountId || null });

        if (existing && existing.txId) {
            const txRef = this.userRef().collection('transactions').doc(existing.txId);
            batch.update(txRef, {
                type: mv.type === 'deposit' ? 'expense' : 'income',
                description: mv.note || (mv.type === 'deposit' ? `Depósito — Cofre: ${vault ? vault.name : ''}` : `Retirada — Cofre: ${vault ? vault.name : ''}`),
                amount: mv.amount,
                date: mv.date,
                accountId: mv.accountId || null,
                expenseType: mv.type === 'deposit' ? 'essential' : null,
                status: mv.type === 'deposit' ? 'paid' : null,
            });
        }
        await batch.commit();
    },

    async deleteVaultMovement(id) {
        const existing = this.state.vaultMovements.find(m => m.id === id);
        const batch = this._batch();
        batch.delete(this.userRef().collection('vaultMovements').doc(id));
        if (existing && existing.txId) {
            batch.delete(this.userRef().collection('transactions').doc(existing.txId));
        }
        await batch.commit();
    },

    // ---- Contas: criar / editar / excluir ----------------------------------------
    _assertAccountName(name, exceptId) {
        const k = this.accountKey(name);
        if (!k) throw new Error('Informe o nome da conta.');
        const dup = this.state.accounts.find(a => a.id !== exceptId && this.accountKey(a.name) === k);
        if (dup) throw new Error('Já existe uma conta com esse nome.');
    },
    async addAccount({ name, type, initialBalance }) {
        name = String(name || '').trim();
        this._assertAccountName(name);
        const ref = await this.userRef().collection('accounts').add({
            name,
            type: type || 'checking',
            initialBalance: Number(initialBalance) || 0,
            archived: false,
            createdAt: this.ts(),
        });
        return ref.id;
    },
    async updateAccount(id, data) {
        const patch = { ...data };
        if (patch.name != null) {
            patch.name = String(patch.name).trim();
            this._assertAccountName(patch.name, id);
        }
        await this.userRef().collection('accounts').doc(id).update(patch);
    },
    async deleteAccount(id) {
        if (this.accountTxCount(id) > 0) throw new Error('Esta conta tem lançamentos — arquive em vez de excluir.');
        await this.userRef().collection('accounts').doc(id).delete();
    },

    // Garante que cada nome exista como conta (usado na importação de CSV). Devolve { chave → id }.
    async ensureAccounts(names) {
        const map = {};
        const seen = new Set();
        const toCreate = [];
        names.forEach(n => {
            const name = String(n || '').trim();
            const k = this.accountKey(name);
            if (!k || seen.has(k)) return;
            seen.add(k);
            const id = this.accountIdByName(name);
            if (id) map[k] = id; else toCreate.push({ k, name });
        });
        if (toCreate.length) {
            const batch = this._batch();
            toCreate.forEach(({ k, name }) => {
                const ref = this.userRef().collection('accounts').doc();
                batch.set(ref, { name, type: 'checking', initialBalance: 0, archived: false, createdAt: this.ts() });
                map[k] = ref.id;
            });
            await batch.commit();
        }
        return map;
    },

    // ---- Transferência entre contas -------------------------------------------
    // Gera 2 lançamentos ligados por source {type:'transfer', id}: saída na origem e entrada no destino.
    // Como têm `source`, ficam fora de receitas/despesas/categorias/limites; o saldo global não muda.
    async addTransfer({ fromId, toId, amount, date, note }) {
        const from = this.state.accounts.find(a => a.id === fromId);
        const to = this.state.accounts.find(a => a.id === toId);
        if (!from || !to) throw new Error('Selecione a conta de origem e a de destino.');
        if (fromId === toId) throw new Error('Origem e destino precisam ser contas diferentes.');
        const cents = Math.round(Number(amount) * 100);
        if (!(cents > 0)) throw new Error('Informe um valor maior que zero.');
        if (!date) throw new Error('Informe a data.');

        const col = this.userRef().collection('transactions');
        const outRef = col.doc();
        const inRef = col.doc();
        const tid = uid();
        const extra = note ? ` — ${note}` : '';
        const base = {
            amount: cents / 100,
            date,
            category: 'Transferência',
            paymentMethod: null,
            expenseType: null,
            status: 'paid',
            installments: null,
            account: null,
            createdAt: this.ts(),
        };
        const batch = this._batch();
        batch.set(outRef, { ...base, type: 'expense', description: `Transferência para ${to.name}${extra}`, accountId: fromId, source: { type: 'transfer', id: tid, role: 'out' } });
        batch.set(inRef, { ...base, type: 'income', description: `Transferência de ${from.name}${extra}`, accountId: toId, source: { type: 'transfer', id: tid, role: 'in' } });
        await batch.commit();
    },

    // ---- Migração única: contas (texto) → coleção `accounts` -------------------
    // Cria uma conta para cada nome usado em `account` (e na lista antiga das Configurações)
    // e liga as transações antigas por accountId. Idempotente (ids determinísticos, flag no perfil)
    // e lê do servidor, para nunca migrar com o cache parcial de um dispositivo novo.
    _maybeMigrateAccounts() {
        if (this._migrationTried) return;
        this._migrationTried = true;
        if (this.state.profile.accountsMigrated) return;
        this.migrateAccounts().catch(err => console.warn('Migração de contas adiada:', err));
    },

    async migrateAccounts() {
        const userRef = this.userRef();
        const [userSnap, accSnap, txSnap] = await Promise.all([
            userRef.get({ source: 'server' }),
            userRef.collection('accounts').get({ source: 'server' }),
            userRef.collection('transactions').get({ source: 'server' }),
        ]);
        const udata = userSnap.exists ? userSnap.data() : {};
        if (udata.accountsMigrated) return;

        const idByKey = {};
        const usedIds = new Set();
        accSnap.docs.forEach(d => { idByKey[this.accountKey(d.data().name)] = d.id; usedIds.add(d.id); });

        const wanted = new Map();
        const want = (n) => {
            const name = String(n || '').trim();
            const k = this.accountKey(name);
            if (k && !wanted.has(k)) wanted.set(k, name);
        };
        (Array.isArray(udata.accounts) ? udata.accounts : []).forEach(want);
        txSnap.docs.forEach(d => want(d.data().account));

        const slug = (k) => 'acc-' + (k.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'conta');

        const ops = [];
        wanted.forEach((name, k) => {
            if (idByKey[k]) return;
            let id = slug(k), n = 2;
            while (usedIds.has(id)) id = `${slug(k)}-${n++}`;
            usedIds.add(id);
            idByKey[k] = id;
            ops.push((b) => b.set(userRef.collection('accounts').doc(id), {
                name, type: 'checking', initialBalance: 0, archived: false, createdAt: this.ts(),
            }));
        });
        txSnap.docs.forEach(d => {
            const t = d.data();
            if (t.accountId || !t.account) return;
            const id = idByKey[this.accountKey(t.account)];
            if (id) ops.push((b) => b.update(d.ref, { accountId: id, account: null }));
        });
        ops.push((b) => b.update(userRef, { accountsMigrated: true }));

        for (let i = 0; i < ops.length; i += 400) {
            const batch = this._batch({ skipCarry: true });   // o resumo só é construído depois da migração
            ops.slice(i, i + 400).forEach(fn => fn(batch));
            await batch.commit();
        }
    },

    // ---- Cartões de crédito e faturas ----------------------------------------------
    // Compra no cartão = despesa com cardId + invoiceMonth (mês de FECHAMENTO da fatura). Entra nas
    // estatísticas na data da compra, mas só mexe no saldo quando a fatura é paga (lançamento
    // source {type:'invoice'}, que fica fora das estatísticas para não contar duas vezes).
    cardById(id) { return this.state.cards.find(c => c.id === id) || null; },

    _lastDay(y, m0) { return new Date(y, m0 + 1, 0).getDate(); },
    _ymFmt(y, m0) { const d = new Date(y, m0, 1); return monthKey(d.getFullYear(), d.getMonth()); },
    addMonths(ym, n) {
        const [y, m] = ym.split('-').map(Number);
        return this._ymFmt(y, (m - 1) + n);
    },

    // Fatura em que cai uma compra: até o dia de fechamento (inclusive) → fatura que fecha neste mês; depois → próxima
    invoiceMonthFor(card, dateISO) {
        const [y, m, d] = dateISO.split('-').map(Number);
        const closing = Math.min(card.closingDay, this._lastDay(y, m - 1));
        return d <= closing ? this._ymFmt(y, m - 1) : this._ymFmt(y, m);
    },
    invoiceDates(card, ym) {
        const [y, m] = ym.split('-').map(Number);
        const cd = Math.min(card.closingDay, this._lastDay(y, m - 1));
        const closingDate = `${ym}-${String(cd).padStart(2, '0')}`;
        // vencimento: se o dia de vencimento é maior que o de fechamento, é no mesmo mês; senão, no seguinte
        const due = new Date(y, (m - 1) + (card.dueDay > card.closingDay ? 0 : 1), 1);
        const dd = Math.min(card.dueDay, this._lastDay(due.getFullYear(), due.getMonth()));
        const dueDate = `${monthKey(due.getFullYear(), due.getMonth())}-${String(dd).padStart(2, '0')}`;
        return { closingDate, dueDate };
    },

    invoiceCharges(cardId, ym) {
        return this.state.transactions.filter(t => t.cardId === cardId && t.invoiceMonth === ym);
    },
    invoicePayments(cardId, ym) {
        return this.state.transactions.filter(t => t.source && t.source.type === 'invoice' && t.source.id === `${cardId}_${ym}`);
    },
    invoiceSummary(card, ym) {
        const r2 = (n) => Math.round(n * 100) / 100;
        const charges = this.invoiceCharges(card.id, ym).sort((a, b) => a.date.localeCompare(b.date));
        const payments = this.invoicePayments(card.id, ym);
        const total = r2(charges.reduce((s, t) => s + t.amount, 0));
        const paid = r2(payments.reduce((s, t) => s + t.amount, 0));
        const due = r2(Math.max(0, total - paid));
        const { closingDate, dueDate } = this.invoiceDates(card, ym);
        let status;
        if (total === 0 && paid === 0) status = 'empty';
        else if (due <= 0.004) status = 'paid';
        else if (todayISO() > closingDate) status = 'closed';
        else status = 'open';
        return { ym, charges, payments, total, paid, due, closingDate, dueDate, status };
    },
    // Fatura "atual" do cartão: a que recebe compras de hoje (ou a seguinte, se esta já foi paga)
    currentInvoiceMonth(card) {
        const cur = this.invoiceMonthFor(card, todayISO());
        return this.invoiceSummary(card, cur).status === 'paid' ? this.addMonths(cur, 1) : cur;
    },
    // Limite comprometido = compras ainda não pagas (inclui parcelas futuras)
    cardUsed(cardId) {
        return Math.round(this.state.transactions
            .filter(t => t.cardId === cardId && t.status !== 'paid')
            .reduce((s, t) => s + t.amount, 0) * 100) / 100;
    },
    cardsOpenTotal() {
        return Math.round(this.state.cards.reduce((s, c) => s + this.cardUsed(c.id), 0) * 100) / 100;
    },
    cardTxCount(cardId) {
        return this.liveTx().filter(t => t.cardId === cardId).length + (this.state.carry.counts.card[cardId] || 0);
    },
    cardOptionsHtml(selectedId = '', emptyLabel = 'Selecione o cartão') {
        const opts = this.state.cards
            .filter(c => !c.archived || c.id === selectedId)
            .map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}${c.archived ? ' (arquivado)' : ''}</option>`)
            .join('');
        return (emptyLabel === null ? '' : `<option value="">${escapeHtml(emptyLabel)}</option>`) + opts;
    },

    _validateCard(d, exceptId) {
        const k = this.accountKey(d.name);
        if (!k) throw new Error('Informe o nome do cartão.');
        if (this.state.cards.some(c => c.id !== exceptId && this.accountKey(c.name) === k)) throw new Error('Já existe um cartão com esse nome.');
        const okDay = (n) => Number.isInteger(n) && n >= 1 && n <= 31;
        if (!okDay(d.closingDay)) throw new Error('Dia de fechamento deve estar entre 1 e 31.');
        if (!okDay(d.dueDay)) throw new Error('Dia de vencimento deve estar entre 1 e 31.');
        if (!(d.limit >= 0)) throw new Error('Limite inválido.');
    },
    async addCard({ name, limit, closingDay, dueDay, payAccountId }) {
        const data = { name: String(name || '').trim(), limit: Number(limit) || 0, closingDay: Number(closingDay), dueDay: Number(dueDay) };
        this._validateCard(data);
        const ref = await this.userRef().collection('cards').add({
            ...data, payAccountId: payAccountId || null, archived: false, createdAt: this.ts(),
        });
        return ref.id;
    },
    async updateCard(id, data) {
        const current = this.cardById(id);
        const merged = { ...current, ...data };
        if (data.name != null) merged.name = String(data.name).trim();
        this._validateCard(merged, id);
        const patch = { ...data };
        if (patch.name != null) patch.name = merged.name;
        await this.userRef().collection('cards').doc(id).update(patch);
    },
    async deleteCard(id) {
        if (this.cardTxCount(id) > 0) throw new Error('Este cartão tem compras — arquive em vez de excluir.');
        await this.userRef().collection('cards').doc(id).delete();
    },

    // Paga o que falta da fatura: uma saída na conta escolhida + compras da fatura viram "pagas"
    async payInvoice({ cardId, ym, accountId, date }) {
        const card = this.cardById(cardId);
        if (!card) throw new Error('Cartão não encontrado.');
        const acc = this.state.accounts.find(a => a.id === accountId);
        if (!acc) throw new Error('Selecione a conta que vai pagar a fatura.');
        if (!date) throw new Error('Informe a data do pagamento.');
        const s = this.invoiceSummary(card, ym);
        if (s.due <= 0.004) throw new Error('Esta fatura não tem valor a pagar.');

        const col = this.userRef().collection('transactions');
        const batch = this._batch();
        batch.set(col.doc(), {
            type: 'expense',
            description: `Fatura ${card.name} — ${ym.slice(5)}/${ym.slice(0, 4)}`,
            amount: s.due,
            date,
            category: 'Fatura',
            expenseType: null,
            paymentMethod: null,
            account: null,
            accountId,
            status: 'paid',
            installments: null,
            source: { type: 'invoice', id: `${cardId}_${ym}`, cardId, month: ym },
            createdAt: this.ts(),
        });
        s.charges.filter(c => c.status !== 'paid').forEach(c => batch.update(col.doc(c.id), { status: 'paid' }));
        await batch.commit();
    },

    // ---- Recorrências + baixa + previsão -----------------------------------------------
    // Uma regra mensal gera, por mês, um lançamento comum (id fixo `rec_<regra>_<AAAA-MM>`, marcado com
    // recurringId/recurringMonth). Meses já passados nascem como realizados; o mês atual e os próximos,
    // como PENDENTES (a pagar / a receber) até você dar baixa. Excluir uma ocorrência a "pula" para sempre.
    RECURRING_AHEAD: 2,            // meses futuros já lançados (como pendentes)
    RECURRING_BACKFILL: 60,        // limite de meses para trás (mensal/anual) ao criar uma regra com início antigo
    RECURRING_BACKFILL_WEEKLY: 6,  // semanal gera muito mais lançamentos: volta no máximo 6 meses
    FREQUENCIES: ['monthly', 'weekly', 'yearly'],

    _recurringLastDay(y, m0) { return new Date(y, m0 + 1, 0).getDate(); },
    _freq(rule) { return rule.frequency || 'monthly'; },
    // Chave única da ocorrência dentro da regra: mensal AAAA-MM · semanal AAAA-MM-DD · anual AAAA
    _occKey(t) { return t.recurringKey || t.recurringMonth; },

    _iso(ms) { return new Date(ms).toISOString().slice(0, 10); },
    _utc(iso) { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); },

    // Data real da ocorrência `key` da regra (dia 31 em mês curto cai no último dia; 29/02 vira 28/02)
    _dateOf(rule, key) {
        const f = this._freq(rule);
        if (f === 'weekly') return key;
        const clampDay = (y, m0) => String(Math.min(rule.dayOfMonth, this._recurringLastDay(y, m0))).padStart(2, '0');
        if (f === 'yearly') {
            const y = Number(key);
            const m0 = (rule.yearMonth || 1) - 1;
            return `${key}-${String(m0 + 1).padStart(2, '0')}-${clampDay(y, m0)}`;
        }
        const [y, m] = key.split('-').map(Number);
        return `${key}-${clampDay(y, m - 1)}`;
    },

    // Ocorrências da regra com data entre `from` e `to` (inclusive)
    _ruleOccurrences(rule, from, to) {
        const f = this._freq(rule);
        const out = [];
        if (f === 'weekly') {
            let ms = this._utc(from);
            const shift = (rule.weekday - new Date(ms).getUTCDay() + 7) % 7;
            ms += shift * 86400000;
            for (; this._iso(ms) <= to; ms += 7 * 86400000) out.push({ key: this._iso(ms), date: this._iso(ms) });
        } else if (f === 'yearly') {
            for (let y = Number(from.slice(0, 4)); y <= Number(to.slice(0, 4)); y++) {
                const date = this._dateOf(rule, String(y));
                if (date >= from && date <= to) out.push({ key: String(y), date });
            }
        } else {
            for (let ym = from.slice(0, 7); ym <= to.slice(0, 7); ym = this.addMonths(ym, 1)) {
                const date = this._dateOf(rule, ym);
                if (date >= from && date <= to) out.push({ key: ym, date });
            }
        }
        return out;
    },

    _normalizeRecurring(d) {
        const expense = d.type === 'expense';
        const f = this.FREQUENCIES.includes(d.frequency) ? d.frequency : 'monthly';
        return {
            type: d.type,
            description: String(d.description || '').trim(),
            amount: Math.round(Number(d.amount) * 100) / 100,
            category: d.category,
            frequency: f,
            dayOfMonth: f === 'weekly' ? null : Number(d.dayOfMonth),
            weekday: f === 'weekly' ? Number(d.weekday) : null,
            yearMonth: f === 'yearly' ? Number(d.yearMonth) : null,
            startMonth: d.startMonth,
            endMonth: d.endMonth || null,
            cardId: expense && d.cardId ? d.cardId : null,
            accountId: expense && d.cardId ? null : (d.accountId || null),
            expenseType: expense ? (d.expenseType || 'recurring') : null,
            paymentMethod: expense ? (d.cardId ? 'Crédito' : (d.paymentMethod || 'Débito')) : null,
            active: d.active !== false,
        };
    },
    _validateRecurring(d) {
        if (!['income', 'expense'].includes(d.type)) throw new Error('Escolha receita ou despesa.');
        if (!d.description) throw new Error('Informe a descrição.');
        if (!(d.amount > 0)) throw new Error('Informe um valor maior que zero.');
        if (d.frequency === 'weekly') {
            if (!Number.isInteger(d.weekday) || d.weekday < 0 || d.weekday > 6) throw new Error('Escolha o dia da semana.');
        } else {
            if (!Number.isInteger(d.dayOfMonth) || d.dayOfMonth < 1 || d.dayOfMonth > 31) throw new Error('O dia do mês deve estar entre 1 e 31.');
            if (d.frequency === 'yearly' && (!Number.isInteger(d.yearMonth) || d.yearMonth < 1 || d.yearMonth > 12)) throw new Error('Escolha o mês do ano.');
        }
        if (!d.category) throw new Error('Escolha a categoria.');
        if (!/^\d{4}-\d{2}$/.test(d.startMonth || '')) throw new Error('Informe o mês de início.');
        if (d.endMonth && (!/^\d{4}-\d{2}$/.test(d.endMonth) || d.endMonth < d.startMonth)) throw new Error('O mês final deve ser igual ou posterior ao inicial.');
        if (d.cardId && !this.cardById(d.cardId)) throw new Error('Cartão não encontrado.');
    },

    _buildOccurrence(rule, occ, todayYm) {
        const card = rule.cardId ? this.cardById(rule.cardId) : null;
        return {
            ref: this.userRef().collection('transactions').doc(`rec_${rule.id}_${occ.key}`),
            data: {
                type: rule.type,
                description: rule.description,
                amount: rule.amount,
                date: occ.date,
                category: rule.category,
                expenseType: rule.expenseType || null,
                paymentMethod: rule.paymentMethod || null,
                account: null,
                accountId: card ? null : (rule.accountId || null),
                cardId: card ? card.id : null,
                invoiceMonth: card ? this.invoiceMonthFor(card, occ.date) : null,
                // cartão: sempre pendente (vira pago quando a fatura é paga); demais: passado = realizado
                status: card ? 'pending' : (occ.date.slice(0, 7) < todayYm ? 'paid' : 'pending'),
                installments: null,
                recurringId: rule.id,
                recurringKey: occ.key,
                recurringMonth: occ.date.slice(0, 7),
                createdAt: this.ts(),
            },
        };
    },

    _maybeGenerateRecurring() {
        if (this._genStarted || !this._loaded.tx || !this._loaded.rec) return;
        this._genStarted = true;
        this.generateRecurring();
    },

    // Cria as ocorrências que faltam. Idempotente: id fixo + checagem dentro de uma transação do Firestore,
    // então abrir o app em dois aparelhos ao mesmo tempo nunca duplica nem sobrescreve nada.
    async generateRecurring() {
        if (this._genRunning) return 0;
        this._genRunning = true;
        let created = 0;
        try {
            const todayYm = todayISO().slice(0, 7);
            const lastYm = this.addMonths(todayYm, this.RECURRING_AHEAD);
            const [ly, lm] = lastYm.split('-').map(Number);
            const horizon = `${lastYm}-${String(this._recurringLastDay(ly, lm - 1)).padStart(2, '0')}`;
            const existing = new Set(this.state.transactions.filter(t => t.recurringId).map(t => `${t.recurringId}|${this._occKey(t)}`));
            const jobs = [];
            this.state.recurring.forEach(rule => {
                if (!rule.active) return;
                if (rule.cardId && !this.cardById(rule.cardId)) return;
                const skipped = new Set(rule.skippedMonths || []);
                const back = this._freq(rule) === 'weekly' ? this.RECURRING_BACKFILL_WEEKLY : this.RECURRING_BACKFILL;
                let from = `${rule.startMonth}-01`;
                const earliest = `${this.addMonths(todayYm, -back)}-01`;
                if (from < earliest) from = earliest;
                // cartão: sem retroativo (compra antiga no cartão exigiria fatura já fechada)
                if (rule.cardId && from < `${todayYm}-01`) from = `${todayYm}-01`;
                let to = horizon;
                if (rule.endMonth) {
                    const [ey, em] = rule.endMonth.split('-').map(Number);
                    const endDay = `${rule.endMonth}-${String(this._recurringLastDay(ey, em - 1)).padStart(2, '0')}`;
                    if (endDay < to) to = endDay;
                }
                this._ruleOccurrences(rule, from, to).forEach(occ => {
                    if (skipped.has(occ.key) || existing.has(`${rule.id}|${occ.key}`)) return;
                    jobs.push(this._buildOccurrence(rule, occ, todayYm));
                });
            });
            const run = async (job) => {
                let made = false;
                await db.runTransaction(async (tr) => {
                    made = false;
                    const snap = await tr.get(job.ref);
                    if (!snap.exists) {
                        tr.set(job.ref, job.data);
                        this._emitClosedFor(tr, [job.data]);   // ocorrência em mês já fechado: atualiza o resumo
                        made = true;
                    }
                });
                if (made) created++;
            };
            for (let i = 0; i < jobs.length; i += 8) await Promise.all(jobs.slice(i, i + 8).map(run));
        } catch (err) {
            console.warn('Recorrências: geração adiada', err);
        } finally {
            this._genRunning = false;
        }
        return created;
    },

    async addRecurring(input) {
        const data = this._normalizeRecurring(input);
        this._validateRecurring(data);
        const ref = await this.userRef().collection('recurring').add({ ...data, skippedMonths: [], createdAt: this.ts() });
        // o listener pode já ter trazido a regra (escrita local) — só inclui se ainda não estiver, para gerar já
        if (!this.state.recurring.some(r => r.id === ref.id)) {
            this.state.recurring = [...this.state.recurring, { id: ref.id, ...data, skippedMonths: [] }];
        }
        await this.generateRecurring();
        return ref.id;
    },

    // Editar a regra atualiza só as ocorrências AINDA PENDENTES, e só os campos que mudaram
    // (o que você ajustou à mão em outros campos é preservado). Realizadas não são tocadas.
    // Trocar a frequência ou o dia da semana muda as datas-chave: as pendentes são recriadas.
    async updateRecurring(id, changes) {
        const old = this.state.recurring.find(r => r.id === id);
        if (!old) throw new Error('Recorrência não encontrada.');
        const data = this._normalizeRecurring({ ...old, ...changes });
        this._validateRecurring(data);

        const col = this.userRef().collection('transactions');
        const batch = this._batch();
        batch.update(this.userRef().collection('recurring').doc(id), data);

        const val = (o, k) => (o[k] == null ? null : o[k]);
        const oldFreq = this._freq(old);
        const changed = (k) => (k === 'frequency' ? oldFreq !== data.frequency : val(old, k) !== val(data, k));
        const restructure = changed('frequency') || changed('weekday');
        const card = data.cardId ? this.cardById(data.cardId) : null;

        this.state.transactions.filter(t => t.recurringId === id && t.status === 'pending').forEach(t => {
            const ref = col.doc(t.id);
            if (restructure || (data.endMonth && t.recurringMonth > data.endMonth)) { batch.delete(ref); return; }
            const patch = {};
            ['description', 'amount', 'category', 'expenseType'].forEach(k => { if (changed(k)) patch[k] = data[k]; });
            if (changed('accountId') || changed('cardId') || changed('paymentMethod')) {
                patch.cardId = data.cardId;
                patch.accountId = card ? null : data.accountId;
                patch.paymentMethod = data.paymentMethod;
            }
            let date = t.date;
            if (data.frequency !== 'weekly' && (changed('dayOfMonth') || changed('yearMonth'))) {
                date = this._dateOf(data, this._occKey(t));
                patch.date = date;
            }
            if (card && (patch.date || changed('cardId'))) patch.invoiceMonth = this.invoiceMonthFor(card, date);
            if (!card && changed('cardId')) patch.invoiceMonth = null;
            if (Object.keys(patch).length) batch.update(ref, patch);
        });
        await batch.commit();
        // regras com datas-chave novas: as antigas pendentes saíram do estado; recria o que faltar
        if (restructure) {
            this.state.transactions = this.state.transactions.filter(t => !(t.recurringId === id && t.status === 'pending'));
        }
        this.state.recurring = this.state.recurring.map(r => r.id === id ? { ...r, ...data } : r);
        await this.generateRecurring();
    },

    // Exclui a regra e as ocorrências pendentes do mês atual em diante; o histórico realizado fica.
    async deleteRecurring(id) {
        const todayYm = todayISO().slice(0, 7);
        const batch = this._batch();
        batch.delete(this.userRef().collection('recurring').doc(id));
        this.state.transactions
            .filter(t => t.recurringId === id && t.status === 'pending' && t.recurringMonth >= todayYm)
            .forEach(t => batch.delete(this.userRef().collection('transactions').doc(t.id)));
        await batch.commit();
    },

    // Baixa: marca uma conta a pagar / a receber como realizada (passa a valer no saldo)
    // Pede a data REAL do pagamento/recebimento (e a conta). A data prevista original fica em `dueDate`.
    async settleTransaction(id, opts = {}) {
        const t = this.state.transactions.find(x => x.id === id);
        if (!t) throw new Error('Lançamento não encontrado.');
        if (t.cardId || t.source) throw new Error('Compras no cartão são baixadas pagando a fatura.');
        // sem a opção `date` usa a data prevista; se ela veio vazia, é erro (o usuário precisa informar)
        const date = 'date' in opts ? opts.date : t.date;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
            throw new Error(t.type === 'income' ? 'Informe a data em que recebeu.' : 'Informe a data em que pagou.');
        }
        const patch = { status: 'paid', date };
        if (date !== t.date && !t.dueDate) patch.dueDate = t.date;
        if (opts.accountId !== undefined) {
            if (opts.accountId && !this.state.accounts.some(a => a.id === opts.accountId)) throw new Error('Conta não encontrada.');
            patch.accountId = opts.accountId || null;
            patch.account = null;
        }
        const batch = this._batch();
        batch.update(this.userRef().collection('transactions').doc(id), patch);
        await batch.commit();
    },
    async settleUntil(dateISO) {
        const list = this.state.transactions.filter(t => t.status === 'pending' && !t.cardId && !t.source && t.date <= dateISO);
        for (let i = 0; i < list.length; i += 400) {
            const batch = this._batch();
            list.slice(i, i + 400).forEach(t => batch.update(this.userRef().collection('transactions').doc(t.id), { status: 'paid' }));
            await batch.commit();
        }
        return list.length;
    },

    // Previsão do saldo até o fim do mês: saldo realizado + a receber − a pagar − faturas que vencem no período
    forecast(year, month0) {
        const r2 = (n) => Math.round(n * 100) / 100;
        const endDate = `${monthKey(year, month0)}-${String(this._recurringLastDay(year, month0)).padStart(2, '0')}`;
        const all = this.state.transactions;
        const realized = r2(this.cashBalance());

        const pending = all.filter(t => t.status === 'pending' && !t.cardId && !t.source && t.date <= endDate)
            .sort((a, b) => a.date.localeCompare(b.date));
        const toReceive = r2(pending.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0));
        const toPay = r2(pending.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0));

        const invoices = [];
        this.state.cards.forEach(card => {
            const months = new Set(all.filter(t => t.cardId === card.id && t.status === 'pending' && t.invoiceMonth).map(t => t.invoiceMonth));
            months.forEach(ym => {
                const s = this.invoiceSummary(card, ym);
                if (s.due > 0.004 && s.dueDate <= endDate) invoices.push({ card, ym, due: s.due, dueDate: s.dueDate });
            });
        });
        invoices.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
        const invoicesTotal = r2(invoices.reduce((s, i) => s + i.due, 0));

        return { endDate, realized, toReceive, toPay, invoicesTotal, projected: r2(realized + toReceive - toPay - invoicesTotal), pending, invoices };
    },

    // ---- Importação: categoria sugerida e vínculo com o número da conta do banco ----------
    _descKey(s) {
        return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .replace(/\d+/g, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
    },
    // Sugere a categoria pela descrição, aprendendo com os lançamentos que você já categorizou
    guessCategory(desc) {
        const key = this._descKey(desc);
        if (key.length < 3) return null;
        if (this._guessSrc !== this.state.transactions) {
            const skip = new Set(['Outros', 'Metas', 'Cofre', 'Fatura', 'Transferência']);
            const map = {};
            // lista já vem do mais recente para o mais antigo: vale a categoria mais recente
            this.state.transactions.forEach(t => {
                if (t.source || !t.category || skip.has(t.category)) return;
                const k = this._descKey(t.description);
                if (k.length >= 3 && !map[k]) map[k] = t.category;
            });
            this._guessMap = map;
            this._guessSrc = this.state.transactions;
        }
        if (this._guessMap[key]) return this._guessMap[key];
        if (key.length >= 6) {
            for (const [k, c] of Object.entries(this._guessMap)) {
                if (k.length >= 6 && (key.includes(k) || k.includes(key))) return c;
            }
        }
        return null;
    },
    async rememberOfxId(collection, id, key) {
        const list = collection === 'accounts' ? this.state.accounts : this.state.cards;
        const item = list.find(x => x.id === id);
        if (!item || (item.ofxIds || []).includes(key)) return;
        await this.userRef().collection(collection).doc(id).update({ ofxIds: firebase.firestore.FieldValue.arrayUnion(key) });
    },

    // ---- Importação em lote (CSV/OFX) ---------------------------------------
    async bulkImportTransactions(list) {
        const col = this.userRef().collection('transactions');
        const chunks = [];
        for (let i = 0; i < list.length; i += 400) chunks.push(list.slice(i, i + 400));
        for (const chunk of chunks) {
            const batch = this._batch();
            chunk.forEach(tx => {
                batch.set(col.doc(), {
                    ...tx,
                    installments: null,
                    createdAt: this.ts(),
                });
            });
            await batch.commit();
        }
    },
};