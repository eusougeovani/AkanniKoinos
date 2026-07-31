/* ==========================================================================
   STORE — camada única de acesso ao Firestore + estado reativo em memória.
   Todos os módulos leem o estado daqui e escrevem através dos métodos CRUD.
   ========================================================================== */

const Store = {
    uid: null,
    state: {
        profile: { name: '', email: '', categories: [], vaultBalance: 0 },
        transactions: [],   // todas as transações do usuário (todas as datas)
        goals: [],
        budgets: [],
        vaultMovements: [], // histórico de depósitos/retiradas do Cofre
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
                    categories: d.categories && d.categories.length ? d.categories : DEFAULT_CATEGORIES,
                    vaultBalance: d.vaultBalance || 0,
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

    // ---- Getters de período -------------------------------------------------
    transactionsForMonth(year, month) {
        const key = monthKey(year, month);
        return this.state.transactions.filter(t => t.date && t.date.startsWith(key));
    },
    transactionsForYear(year) {
        return this.state.transactions.filter(t => t.date && t.date.startsWith(String(year)));
    },

    // ---- Transações -----------------------------------------------------------
    async addTransaction(tx) {
        const col = this.userRef().collection('transactions');

        if (tx.type === 'expense' && tx.installments && tx.installments.total > 1) {
            const batch = db.batch();
            const groupId = uid();
            const perAmount = Math.round((tx.amount / tx.installments.total) * 100) / 100;
            const [y, m, d] = tx.date.split('-').map(Number);
            for (let i = 0; i < tx.installments.total; i++) {
                const dt = new Date(y, (m - 1) + i, d);
                const dateStr = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
                const docRef = col.doc();
                batch.set(docRef, {
                    ...tx,
                    amount: perAmount,
                    date: dateStr,
                    installments: { current: i + 1, total: tx.installments.total, groupId },
                    status: i === 0 ? tx.status : 'pending',
                    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                });
            }
            await batch.commit();
        } else {
            await col.add({
                ...tx,
                installments: null,
                createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            });
        }
    },

    async updateTransaction(id, tx) {
        await this.userRef().collection('transactions').doc(id).update(tx);
    },

    async deleteTransaction(id) {
        await this.userRef().collection('transactions').doc(id).delete();
    },

    // ---- Metas ------------------------------------------------------------
    async addGoal(goal) {
        await this.userRef().collection('goals').add({
            ...goal,
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
    },
    async updateGoal(id, goal) {
        await this.userRef().collection('goals').doc(id).update(goal);
    },
    async deleteGoal(id) {
        await this.userRef().collection('goals').doc(id).delete();
    },

    // ---- Orçamentos / Alertas ----------------------------------------------
    async addBudget(budget) {
        await this.userRef().collection('budgets').add({
            ...budget,
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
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

    // ---- Cofre (Vault) — histórico de movimentações -------------------------
    vaultBalance() {
        return this.state.vaultMovements.reduce(
            (sum, mv) => sum + (mv.type === 'deposit' ? mv.amount : -mv.amount), 0
        );
    },
    async addVaultMovement(mv) {
        await this.userRef().collection('vaultMovements').add({
            ...mv,
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
    },
    async updateVaultMovement(id, mv) {
        await this.userRef().collection('vaultMovements').doc(id).update(mv);
    },
    async deleteVaultMovement(id) {
        await this.userRef().collection('vaultMovements').doc(id).delete();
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
                    createdAt: firebase.firestore.FieldValue.serverTimestamp(),
                });
            });
            await batch.commit();
        }
    },
};