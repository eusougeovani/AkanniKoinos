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
        goals: [],
        budgets: [],
        vaults: [],          // cofres nomeados (sem meta/prazo obrigatórios)
        vaultMovements: [],  // histórico de depósitos/retiradas, por cofre
        selectedYear: new Date().getFullYear(),
        selectedMonth: new Date().getMonth(), // 0-indexed
    },
    _subscribers: [],
    _unsubs: [],

    subscribe(fn) {
        this._subscribers.push(fn);
        return () => { this._subscribers = this._subscribers.filter(f => f !== fn); };
    },

    notify() {
        this._subscribers.forEach(fn => fn(this.state));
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
                    theme: d.theme === 'light' ? 'light' : 'dark',
                    categories: d.categories && d.categories.length ? d.categories : DEFAULT_CATEGORIES,
                    // lista de nomes antiga (texto) das Configurações — só serve para a migração única para `accounts`
                    rawAccounts: Array.isArray(d.accounts) ? d.accounts : [],
                    accountsMigrated: !!d.accountsMigrated,
                };
                this.notify();
                this._maybeMigrateAccounts();
            }
        }));

        this._unsubs.push(
            userRef.collection('transactions').orderBy('date', 'desc')
                .onSnapshot((snap) => {
                    this.state.transactions = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('transactions listener error', err))
        );

        this._unsubs.push(
            userRef.collection('accounts').orderBy('createdAt', 'asc')
                .onSnapshot((snap) => {
                    this.state.accounts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
                    this.notify();
                }, (err) => console.error('accounts listener error', err))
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
        this.state.accounts.forEach(a => { bal[a.id] = Number(a.initialBalance) || 0; });
        let unassigned = 0;
        this.state.transactions.forEach(t => {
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
        return this.state.transactions.filter(t => this.accountIdOf(t) === id).length;
    },

    // ---- Transações -----------------------------------------------------------
    async addTransaction(tx) {
        const col = this.userRef().collection('transactions');

        if (tx.type === 'expense' && tx.installments && tx.installments.total > 1) {
            const batch = db.batch();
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
                    status: i === 0 ? tx.status : 'pending',
                    createdAt: this.ts(),
                });
            }
            await batch.commit();
        } else {
            await col.add({
                ...tx,
                installments: null,
                createdAt: this.ts(),
            });
        }
    },

    async updateTransaction(id, tx) {
        const existing = this.state.transactions.find(t => t.id === id);
        if (existing && existing.source) {
            throw new Error('Transação vinculada a meta/cofre: edite pela tela correspondente.');
        }
        await this.userRef().collection('transactions').doc(id).update(tx);
    },

    // Excluir uma transação vinculada também desfaz o efeito na meta/cofre (mantém tudo consistente)
    async deleteTransaction(id) {
        const tx = this.state.transactions.find(t => t.id === id);
        const batch = db.batch();
        batch.delete(this.userRef().collection('transactions').doc(id));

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
            }
        }
        await batch.commit();
    },

    // ---- Metas ------------------------------------------------------------
    async addGoal(goal) {
        const goalRef = this.userRef().collection('goals').doc();
        const batch = db.batch();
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
        const batch = db.batch();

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
            const batch = db.batch();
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
        const batch = db.batch();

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
        const batch = db.batch();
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
        const batch = db.batch();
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
            const batch = db.batch();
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
        const batch = db.batch();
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
            const batch = db.batch();
            ops.slice(i, i + 400).forEach(fn => fn(batch));
            await batch.commit();
        }
    },

    // ---- Importação em lote (CSV) -------------------------------------------
    async bulkImportTransactions(list) {
        const col = this.userRef().collection('transactions');
        const chunks = [];
        for (let i = 0; i < list.length; i += 400) chunks.push(list.slice(i, i + 400));
        for (const chunk of chunks) {
            const batch = db.batch();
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