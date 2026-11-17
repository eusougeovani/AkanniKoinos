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
                    this._loaded.tx = true;
                    this._maybeGenerateRecurring();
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
        this.state.accounts.forEach(a => { bal[a.id] = Number(a.initialBalance) || 0; });
        let unassigned = 0;
        this.state.transactions.forEach(t => {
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
        return this.state.transactions.filter(t => this.accountIdOf(t) === id).length;
    },

    // ---- Transações -----------------------------------------------------------
    async addTransaction(tx) {
        const col = this.userRef().collection('transactions');

        // Compra no cartão: define em qual fatura cai (parcela i → fatura + i meses)
        const card = tx.cardId ? this.cardById(tx.cardId) : null;
        if (tx.cardId && !card) throw new Error('Cartão não encontrado.');
        const firstInvoice = card ? this.invoiceMonthFor(card, tx.date) : null;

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
                    status: card ? 'pending' : (i === 0 ? tx.status : 'pending'),
                    invoiceMonth: card ? this.addMonths(firstInvoice, i) : null,
                    createdAt: this.ts(),
                });
            }
            await batch.commit();
        } else {
            await col.add({
                ...tx,
                invoiceMonth: firstInvoice,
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
        await this.userRef().collection('transactions').doc(id).update(patch);
    },

    // Excluir uma transação vinculada também desfaz o efeito na meta/cofre (mantém tudo consistente)
    async deleteTransaction(id) {
        const tx = this.state.transactions.find(t => t.id === id);
        const batch = db.batch();
        batch.delete(this.userRef().collection('transactions').doc(id));

        // Ocorrência de uma recorrência: lembra do mês excluído para não recriá-la
        if (tx && tx.recurringId && this.state.recurring.some(r => r.id === tx.recurringId)) {
            batch.update(this.userRef().collection('recurring').doc(tx.recurringId), {
                skippedMonths: firebase.firestore.FieldValue.arrayUnion(tx.recurringMonth),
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
        return this.state.transactions.filter(t => t.cardId === cardId).length;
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
        const batch = db.batch();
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
    RECURRING_AHEAD: 2,      // meses futuros já lançados
    RECURRING_BACKFILL: 60,  // limite de meses para trás ao criar uma regra com início antigo

    _recurringLastDay(y, m0) { return new Date(y, m0 + 1, 0).getDate(); },

    _normalizeRecurring(d) {
        const expense = d.type === 'expense';
        return {
            type: d.type,
            description: String(d.description || '').trim(),
            amount: Math.round(Number(d.amount) * 100) / 100,
            category: d.category,
            dayOfMonth: Number(d.dayOfMonth),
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
        if (!Number.isInteger(d.dayOfMonth) || d.dayOfMonth < 1 || d.dayOfMonth > 31) throw new Error('O dia do mês deve estar entre 1 e 31.');
        if (!d.category) throw new Error('Escolha a categoria.');
        if (!/^\d{4}-\d{2}$/.test(d.startMonth || '')) throw new Error('Informe o mês de início.');
        if (d.endMonth && (!/^\d{4}-\d{2}$/.test(d.endMonth) || d.endMonth < d.startMonth)) throw new Error('O mês final deve ser igual ou posterior ao inicial.');
        if (d.cardId && !this.cardById(d.cardId)) throw new Error('Cartão não encontrado.');
    },

    _buildOccurrence(rule, ym, todayYm) {
        const [y, m] = ym.split('-').map(Number);
        const day = Math.min(rule.dayOfMonth, this._recurringLastDay(y, m - 1));
        const date = `${ym}-${String(day).padStart(2, '0')}`;
        const card = rule.cardId ? this.cardById(rule.cardId) : null;
        return {
            ref: this.userRef().collection('transactions').doc(`rec_${rule.id}_${ym}`),
            data: {
                type: rule.type,
                description: rule.description,
                amount: rule.amount,
                date,
                category: rule.category,
                expenseType: rule.expenseType || null,
                paymentMethod: rule.paymentMethod || null,
                account: null,
                accountId: card ? null : (rule.accountId || null),
                cardId: card ? card.id : null,
                invoiceMonth: card ? this.invoiceMonthFor(card, date) : null,
                // cartão: sempre pendente (vira pago quando a fatura é paga); demais: passado = realizado
                status: card ? 'pending' : (ym < todayYm ? 'paid' : 'pending'),
                installments: null,
                recurringId: rule.id,
                recurringMonth: ym,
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
            const last = this.addMonths(todayYm, this.RECURRING_AHEAD);
            const earliest = this.addMonths(todayYm, -this.RECURRING_BACKFILL);
            const existing = new Set(this.state.transactions.filter(t => t.recurringId).map(t => `${t.recurringId}|${t.recurringMonth}`));
            const jobs = [];
            this.state.recurring.forEach(rule => {
                if (!rule.active) return;
                if (rule.cardId && !this.cardById(rule.cardId)) return;
                const skipped = new Set(rule.skippedMonths || []);
                // cartão: sem retroativo (compra antiga no cartão exigiria fatura já fechada)
                let from = rule.cardId && rule.startMonth < todayYm ? todayYm : rule.startMonth;
                if (from < earliest) from = earliest;
                const to = rule.endMonth && rule.endMonth < last ? rule.endMonth : last;
                for (let ym = from; ym <= to; ym = this.addMonths(ym, 1)) {
                    if (skipped.has(ym) || existing.has(`${rule.id}|${ym}`)) continue;
                    jobs.push(this._buildOccurrence(rule, ym, todayYm));
                }
            });
            for (const job of jobs) {
                await db.runTransaction(async (tr) => {
                    const snap = await tr.get(job.ref);
                    if (!snap.exists) { tr.set(job.ref, job.data); created++; }
                });
            }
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
        // a regra ainda não está em state.recurring; inclui para gerar já
        this.state.recurring = [...this.state.recurring, { id: ref.id, ...data, skippedMonths: [] }];
        await this.generateRecurring();
        return ref.id;
    },

    // Editar a regra atualiza só as ocorrências AINDA PENDENTES, e só os campos que mudaram
    // (o que você ajustou à mão em outros campos é preservado). Realizadas não são tocadas.
    async updateRecurring(id, changes) {
        const old = this.state.recurring.find(r => r.id === id);
        if (!old) throw new Error('Recorrência não encontrada.');
        const data = this._normalizeRecurring({ ...old, ...changes });
        this._validateRecurring(data);

        const col = this.userRef().collection('transactions');
        const batch = db.batch();
        batch.update(this.userRef().collection('recurring').doc(id), data);

        const val = (o, k) => (o[k] == null ? null : o[k]);
        const changed = (k) => val(old, k) !== val(data, k);
        const card = data.cardId ? this.cardById(data.cardId) : null;

        this.state.transactions.filter(t => t.recurringId === id && t.status === 'pending').forEach(t => {
            const ref = col.doc(t.id);
            if (data.endMonth && t.recurringMonth > data.endMonth) { batch.delete(ref); return; }
            const patch = {};
            ['description', 'amount', 'category', 'expenseType'].forEach(k => { if (changed(k)) patch[k] = data[k]; });
            if (changed('accountId') || changed('cardId') || changed('paymentMethod')) {
                patch.cardId = data.cardId;
                patch.accountId = card ? null : data.accountId;
                patch.paymentMethod = data.paymentMethod;
            }
            let date = t.date;
            if (changed('dayOfMonth')) {
                const [y, m] = t.recurringMonth.split('-').map(Number);
                date = `${t.recurringMonth}-${String(Math.min(data.dayOfMonth, this._recurringLastDay(y, m - 1))).padStart(2, '0')}`;
                patch.date = date;
            }
            if (card && (patch.date || changed('cardId'))) patch.invoiceMonth = this.invoiceMonthFor(card, date);
            if (!card && changed('cardId')) patch.invoiceMonth = null;
            if (Object.keys(patch).length) batch.update(ref, patch);
        });
        await batch.commit();
        this.state.recurring = this.state.recurring.map(r => r.id === id ? { ...r, ...data } : r);
        await this.generateRecurring();
    },

    // Exclui a regra e as ocorrências pendentes do mês atual em diante; o histórico realizado fica.
    async deleteRecurring(id) {
        const todayYm = todayISO().slice(0, 7);
        const batch = db.batch();
        batch.delete(this.userRef().collection('recurring').doc(id));
        this.state.transactions
            .filter(t => t.recurringId === id && t.status === 'pending' && t.recurringMonth >= todayYm)
            .forEach(t => batch.delete(this.userRef().collection('transactions').doc(t.id)));
        await batch.commit();
    },

    // Baixa: marca uma conta a pagar / a receber como realizada (passa a valer no saldo)
    async settleTransaction(id) {
        const t = this.state.transactions.find(x => x.id === id);
        if (!t) throw new Error('Lançamento não encontrado.');
        if (t.cardId || t.source) throw new Error('Compras no cartão são baixadas pagando a fatura.');
        await this.userRef().collection('transactions').doc(id).update({ status: 'paid' });
    },
    async settleUntil(dateISO) {
        const list = this.state.transactions.filter(t => t.status === 'pending' && !t.cardId && !t.source && t.date <= dateISO);
        for (let i = 0; i < list.length; i += 400) {
            const batch = db.batch();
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
        const realized = r2(this.initialTotal() + this.cash(all).reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0));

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