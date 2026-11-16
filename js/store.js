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
        profile: { name: '', email: '', theme: 'dark', categories: [], accounts: [] },
        transactions: [],   // todas as transações do usuário (todas as datas)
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
                    accounts: d.accounts && d.accounts.length ? d.accounts : DEFAULT_ACCOUNTS,
                };
                this.notify();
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

    async contributeToGoal(goalId, { type, amount, date, note }) {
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
            status: mv.type === 'deposit' ? 'paid' : null,
            installments: null,
            source: { type: 'vault', id: vaultId },
            createdAt: this.ts(),
        });
        batch.set(movRef, {
            vaultId, type: mv.type, amount: mv.amount, date: mv.date, note: mv.note || '',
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
        batch.update(movRef, { type: mv.type, amount: mv.amount, date: mv.date, note: mv.note || '' });

        if (existing && existing.txId) {
            const txRef = this.userRef().collection('transactions').doc(existing.txId);
            batch.update(txRef, {
                type: mv.type === 'deposit' ? 'expense' : 'income',
                description: mv.note || (mv.type === 'deposit' ? `Depósito — Cofre: ${vault ? vault.name : ''}` : `Retirada — Cofre: ${vault ? vault.name : ''}`),
                amount: mv.amount,
                date: mv.date,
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

    // ---- Saldo por conta/instituição financeira ------------------------------
    balanceByAccount() {
        const map = {};
        this.state.transactions.forEach(t => {
            const acc = t.account || 'Sem conta';
            map[acc] = (map[acc] || 0) + (t.type === 'income' ? t.amount : -t.amount);
        });
        return map;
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