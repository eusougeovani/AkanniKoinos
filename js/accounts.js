/* ==========================================================================
   ACCOUNTS — contas (bancos, carteiras, investimentos), saldo de cada uma e
   transferências entre elas.

   Saldo da conta = saldo inicial + receitas − despesas lançadas nela.
   Transferência = 2 lançamentos ligados (saída na origem, entrada no destino);
   não contam como receita/despesa nas estatísticas (ver Store.addTransfer).
   ========================================================================== */

const ACCOUNT_TYPE_LABELS = {
    checking: 'Conta corrente',
    savings: 'Poupança',
    wallet: 'Carteira / dinheiro',
    investment: 'Investimentos',
};

const Accounts = {
    editingId: null,

    init() {
        // Sugestões de nome (bancos mais comuns) no cadastro
        $('#accNameSuggestions').innerHTML = (typeof DEFAULT_ACCOUNTS !== 'undefined' ? DEFAULT_ACCOUNTS : [])
            .map(n => `<option value="${escapeHtml(n)}">`).join('');

        $('#newAccountBtn').addEventListener('click', () => this.openModal());
        $('#newTransferBtn').addEventListener('click', () => this.openTransfer());

        // Modal de conta
        $('#accModalClose').addEventListener('click', () => this.closeModal());
        $('#accCancelBtn').addEventListener('click', () => this.closeModal());
        $('#accModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'accModalOverlay') this.closeModal(); });
        $('#accSaveBtn').addEventListener('click', () => this.save());
        $('#accArchiveBtn').addEventListener('click', () => this.toggleArchive());
        $('#accDeleteBtn').addEventListener('click', () => this.remove());

        // Modal de transferência
        $('#transferModalClose').addEventListener('click', () => this.closeTransfer());
        $('#transferCancelBtn').addEventListener('click', () => this.closeTransfer());
        $('#transferModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'transferModalOverlay') this.closeTransfer(); });
        $('#transferSaveBtn').addEventListener('click', () => this.saveTransfer());

        // Cards (delegação: o grid é redesenhado a cada atualização)
        $('#accountGrid').addEventListener('click', (e) => {
            if (e.target.closest('[data-acc-new]')) { this.openModal(); return; }
            const open = e.target.closest('[data-acc-open]');
            if (open) { this.showStatement(open.dataset.accOpen); return; }
            const tr = e.target.closest('[data-acc-transfer]');
            if (tr) { this.openTransfer(tr.dataset.accTransfer); return; }
            const edit = e.target.closest('[data-acc-edit]');
            if (edit) this.openModal(edit.dataset.accEdit);
        });
    },

    // ---- Extrato: abre Transações já filtrada pela conta -----------------------
    showStatement(accountId) {
        Transactions.filters.account = accountId;
        Transactions.populateAccountSelects();
        $('#txAccountFilter').value = accountId;
        Transactions.render();
        $('.nav-item[data-view="transactions"]').click();
    },

    // ---- Criar / editar conta -----------------------------------------------------
    openModal(id = null) {
        const acc = id ? Store.state.accounts.find(a => a.id === id) : null;
        if (id && !acc) return;
        this.editingId = id;

        $('#accModalTitle').textContent = acc ? 'Editar conta' : 'Nova conta';
        $('#accName').value = acc ? acc.name : '';
        $('#accType').value = acc ? acc.type : 'checking';
        $('#accInitial').value = acc ? (acc.initialBalance || 0) : '';

        const used = acc ? Store.accountTxCount(acc.id) : 0;
        $('#accArchiveBtn').classList.toggle('hidden-block', !acc);
        $('#accArchiveBtn').textContent = acc && acc.archived ? 'Reativar' : 'Arquivar';
        // Só dá para excluir conta sem lançamentos; as demais podem ser arquivadas
        $('#accDeleteBtn').classList.toggle('hidden-block', !acc || used > 0);
        $('#accModalOverlay').classList.add('show');
    },

    closeModal() {
        $('#accModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    _errMsg(err, fallback) {
        // Erros do Firestore trazem `code`; os da validação do Store já vêm em português
        return err && !err.code && err.message ? err.message : fallback;
    },

    async save() {
        const name = $('#accName').value.trim();
        const type = $('#accType').value;
        const initialBalance = parseFloat($('#accInitial').value) || 0;
        if (!name) { toast('Dê um nome à conta.', 'error'); return; }

        const btn = $('#accSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateAccount(this.editingId, { name, type, initialBalance });
                toast('Conta atualizada.');
            } else {
                await Store.addAccount({ name, type, initialBalance });
                toast('Conta criada.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao salvar conta.'), 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async toggleArchive() {
        const acc = Store.state.accounts.find(a => a.id === this.editingId);
        if (!acc) return;
        try {
            await Store.updateAccount(acc.id, { archived: !acc.archived });
            toast(acc.archived ? 'Conta reativada.' : 'Conta arquivada — o histórico continua nos relatórios.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao atualizar conta.', 'error');
        }
    },

    async remove() {
        if (!this.editingId) return;
        if (!confirm('Excluir esta conta? Ela não tem nenhum lançamento.')) return;
        try {
            await Store.deleteAccount(this.editingId);
            toast('Conta excluída.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao excluir conta.'), 'error');
        }
    },

    // ---- Transferência ------------------------------------------------------------
    openTransfer(fromId = '') {
        const active = Store.state.accounts.filter(a => !a.archived);
        if (active.length < 2) {
            toast('Cadastre pelo menos duas contas para fazer transferências.', 'error');
            return;
        }
        const from = active.some(a => a.id === fromId) ? fromId : active[0].id;
        const to = (active.find(a => a.id !== from) || active[1]).id;

        $('#transferFrom').innerHTML = Store.accountOptionsHtml(from, null);
        $('#transferTo').innerHTML = Store.accountOptionsHtml(to, null);
        $('#transferFrom').value = from;
        $('#transferTo').value = to;
        $('#transferAmount').value = '';
        $('#transferDate').value = todayISO();
        $('#transferNote').value = '';
        $('#transferModalOverlay').classList.add('show');
    },

    closeTransfer() {
        $('#transferModalOverlay').classList.remove('show');
    },

    async saveTransfer() {
        const btn = $('#transferSaveBtn');
        setButtonLoading(btn, true, 'Transferindo…');
        try {
            await Store.addTransfer({
                fromId: $('#transferFrom').value,
                toId: $('#transferTo').value,
                amount: parseFloat($('#transferAmount').value),
                date: $('#transferDate').value,
                note: $('#transferNote').value.trim(),
            });
            toast('Transferência registrada.');
            this.closeTransfer();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao registrar transferência.'), 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    // ---- Render -------------------------------------------------------------------
    render() {
        const grid = $('#accountGrid');
        if (!grid) return;
        const { list, unassigned } = Store.accountBalances();

        const total = list.reduce((s, x) => s + x.balance, 0) + unassigned;
        $('#accountsTotal').textContent = formatBRL(total);
        $('#accountsTotal').className = 'value num' + (total >= 0 ? ' positive' : ' negative');
        const activeCount = list.filter(x => !x.account.archived).length;
        const owed = Store.cardsOpenTotal();
        $('#accountsTotalHint').textContent = `${activeCount} conta${activeCount === 1 ? '' : 's'} ativa${activeCount === 1 ? '' : 's'}`
            + (owed > 0 ? ` · ${formatBRL(owed)} a pagar nos cartões` : '');

        const card = ({ account: a, balance }) => `
      <div class="goal-card${a.archived ? ' archived' : ''}">
        <div class="gh" data-acc-edit="${escapeHtml(a.id)}" style="cursor:pointer;">
          <div>
            <h4>${escapeHtml(a.name)}</h4>
            <div class="deadline">${ACCOUNT_TYPE_LABELS[a.type] || 'Conta'}${a.archived ? ' · Arquivada' : ''}</div>
          </div>
        </div>
        <div class="acc-balance num ${balance >= 0 ? 'positive' : 'negative'}">${formatBRL(balance)}</div>
        <div class="deadline" style="margin-top:-6px;">Saldo inicial ${formatBRL(a.initialBalance || 0)}</div>
        <div class="goal-actions">
          <button class="goal-mini-btn" data-acc-open="${escapeHtml(a.id)}">Extrato</button>
          ${a.archived ? '' : `<button class="goal-mini-btn deposit" data-acc-transfer="${escapeHtml(a.id)}">Transferir</button>`}
        </div>
      </div>`;

        const active = list.filter(x => !x.account.archived).map(card).join('');
        const archived = list.filter(x => x.account.archived).map(card).join('');

        // Lançamentos sem conta (antigos, de metas/cofres sem conta escolhida, etc.)
        const hasUnlinked = Store.state.transactions.some(t => !Store.accountIdOf(t));
        const unlinked = hasUnlinked ? `
      <div class="goal-card">
        <div class="gh">
          <div>
            <h4>Sem conta vinculada</h4>
            <div class="deadline">Lançamentos sem conta (movimentação líquida)</div>
          </div>
        </div>
        <div class="acc-balance num ${unassigned >= 0 ? 'positive' : 'negative'}">${formatBRL(unassigned)}</div>
        <div class="goal-actions">
          <button class="goal-mini-btn" data-acc-open="__none">Ver lançamentos</button>
        </div>
      </div>` : '';

        grid.innerHTML = active + `
      <button class="add-goal-card" data-acc-new="1">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        ${list.length === 0 ? 'Criar sua primeira conta' : 'Nova conta'}
      </button>` + unlinked + archived;
    },
};
