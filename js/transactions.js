/* ==========================================================================
   TRANSACTIONS — listagem, filtros, busca e modal de criação/edição
   ========================================================================== */

const Transactions = {
    filters: { search: '', type: 'all', category: '', method: '', status: '', account: '' },
    editingId: null,
    PAGE_SIZE: 100,
    pageLimit: 100,

    init() {
        $('#txMoreBtn').addEventListener('click', () => { this.pageLimit += this.PAGE_SIZE; this.render(); });
        $('#settleModalClose').addEventListener('click', () => this.closeSettle());
        $('#settleCancelBtn').addEventListener('click', () => this.closeSettle());
        $('#settleModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'settleModalOverlay') this.closeSettle(); });
        $('#settleSaveBtn').addEventListener('click', () => this.saveSettle());
        $('#newTxBtn').addEventListener('click', () => this.openModal());
        $('#txModalClose').addEventListener('click', () => this.closeModal());
        $('#txCancelBtn').addEventListener('click', () => this.closeModal());
        $('#txModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'txModalOverlay') this.closeModal(); });

        $$('#txModalOverlay [data-type]').forEach(btn => {
            btn.addEventListener('click', () => this.setType(btn.dataset.type));
        });
        $$('.method-opt').forEach(btn => {
            btn.addEventListener('click', () => {
                $$('.method-opt').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                this.applyMethodUI();
            });
        });
        $('#txHasInstallments').addEventListener('change', (e) => {
            $('#txInstallmentCount').disabled = !e.target.checked;
        });
        $('#txSaveBtn').addEventListener('click', () => this.save());
        $('#txDeleteBtn').addEventListener('click', () => this.remove());

        $('#txSearch').addEventListener('input', debounce((e) => {
            this.filters.search = e.target.value.trim().toLowerCase();
            this.render();
        }, 200));

        $('#txTypeToggle').addEventListener('click', (e) => {
            const btn = e.target.closest('button');
            if (!btn) return;
            $$('#txTypeToggle button').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            this.filters.type = btn.dataset.val;
            this.render();
        });
        $('#txCategoryFilter').addEventListener('change', (e) => { this.filters.category = e.target.value; this.render(); });
        $('#txMethodFilter').addEventListener('change', (e) => { this.filters.method = e.target.value; this.render(); });
        $('#txStatusFilter').addEventListener('change', (e) => { this.filters.status = e.target.value; this.render(); });
        $('#txAccountFilter').addEventListener('change', (e) => { this.filters.account = e.target.value; this.render(); });

        $('#txTableBody').addEventListener('click', (e) => {
            const settleBtn = e.target.closest('[data-settle]');
            if (settleBtn) { this.settle(settleBtn.dataset.settle); return; }
            const editBtn = e.target.closest('[data-edit]');
            if (editBtn) this.openModal(editBtn.dataset.edit);
        });
    },

    populateCategorySelects() {
        const cats = Store.state.profile.categories || DEFAULT_CATEGORIES;
        const filterSel = $('#txCategoryFilter');
        const modalSel = $('#txCategory');
        const budgetSel = $('#budgetCategory');
        const currentFilter = filterSel.value;
        const currentModal = modalSel.value;
        const currentBudget = budgetSel ? budgetSel.value : '';

        filterSel.innerHTML = '<option value="">Categoria</option>' + cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        filterSel.value = currentFilter;
        modalSel.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        if (budgetSel) budgetSel.innerHTML = cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        // Um snapshot do Firestore re-renderiza a lista; não pode apagar o que o usuário já escolheu no modal aberto
        if (currentModal && cats.includes(currentModal)) modalSel.value = currentModal;
        if (budgetSel && currentBudget && cats.includes(currentBudget)) budgetSel.value = currentBudget;
    },

    populateAccountSelects(selectedId = null, cardId = null) {
        const filterSel = $('#txAccountFilter');
        const modalSel = $('#txAccount');
        const cardSel = $('#txCard');
        const currentFilter = filterSel.value;
        // render() chama isto a cada snapshot: preserva o que o usuário já escolheu no modal aberto
        const currentModal = selectedId !== null ? selectedId : modalSel.value;
        const currentCard = cardId !== null ? cardId : cardSel.value;

        filterSel.innerHTML = '<option value="">Conta</option><option value="__none">Sem conta</option>'
            + Store.accountOptionsHtml('', null, true)
            + Store.state.cards.map(c => `<option value="card:${escapeHtml(c.id)}">Cartão ${escapeHtml(c.name)}</option>`).join('');
        filterSel.value = currentFilter;
        modalSel.innerHTML = Store.accountOptionsHtml(currentModal, 'Sem conta específica');
        modalSel.value = currentModal;
        cardSel.innerHTML = Store.cardOptionsHtml(currentCard);
        cardSel.value = currentCard;
    },

    // Transação vinculada a meta/cofre: modal só para consulta/exclusão (a exclusão desfaz o efeito no saldo)
    setLinkedMode(linked, tx) {
        $('#txSaveBtn').classList.toggle('hidden-block', linked);
        $$('#txModalOverlay input, #txModalOverlay select').forEach(el => { el.disabled = linked; });
        if (linked && tx) {
            $('#txModalTitle').textContent = {
                vault: 'Vinculada ao Cofre — edite pelo Cofre',
                goal: 'Vinculada a uma Meta — só exclusão',
                transfer: 'Transferência — só exclusão (remove os 2 lados)',
                invoice: 'Pagamento de fatura — só exclusão (desfaz o pagamento)',
            }[tx.source.type] || 'Transação vinculada — só exclusão';
        }
    },

    setType(type) {
        $$('#txModalOverlay [data-type]').forEach(b => b.classList.toggle('active', b.dataset.type === type));
        const isExpense = type === 'expense';
        $('#txExpenseTypeGroup').classList.toggle('hidden-block', !isExpense);
        $('#txMethodGroup').classList.toggle('hidden-block', !isExpense);
        $('#txInstallmentGroup').classList.toggle('hidden-block', !isExpense);
        $('#txStatusGroup').classList.toggle('hidden-block', !isExpense);
        this.applyMethodUI();
    },

    // Dar baixa: pergunta a data REAL do pagamento/recebimento (e a conta) antes de efetivar
    settle(id) {
        const t = Store.state.transactions.find(x => x.id === id);
        if (!t) return;
        this.settleId = id;
        const income = t.type === 'income';
        $('#settleTitle').textContent = income ? 'Marcar como recebido' : 'Marcar como pago';
        $('#settleDateLabel').textContent = income ? 'Data em que recebeu' : 'Data em que pagou';
        $('#settleInfo').textContent = `${t.description} · ${formatBRL(t.amount)} · previsto para ${formatDateBR(t.date)}`;
        const acc = Store.accountIdOf(t) || '';
        $('#settleAccount').innerHTML = Store.accountOptionsHtml(acc, 'Sem conta específica');
        $('#settleAccount').value = acc;
        $('#settleDate').value = todayISO();
        $('#settleModalOverlay').classList.add('show');
    },
    closeSettle() {
        $('#settleModalOverlay').classList.remove('show');
        this.settleId = null;
    },
    async saveSettle() {
        if (!this.settleId) return;
        const btn = $('#settleSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            await Store.settleTransaction(this.settleId, {
                date: $('#settleDate').value,
                accountId: $('#settleAccount').value || null,
            });
            toast('Baixa registrada — o saldo foi atualizado.');
            this.closeSettle();
        } catch (err) {
            console.error(err);
            toast(err && !err.code && err.message ? err.message : 'Erro ao dar baixa.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    // Crédito: a compra vai para a fatura de um cartão — não sai de nenhuma conta agora
    isCreditSelected() {
        const typeBtn = $('#txModalOverlay .type-toggle button.active');
        const method = $('.method-opt.active');
        return !!(typeBtn && typeBtn.dataset.type === 'expense' && method && method.dataset.method === 'Crédito');
    },
    applyMethodUI() {
        const credit = this.isCreditSelected();
        const typeBtn = $('#txModalOverlay .type-toggle button.active');
        const isExpense = !!typeBtn && typeBtn.dataset.type === 'expense';
        $('#txCardGroup').classList.toggle('hidden-block', !credit);
        $('#txAccount').closest('.form-group').classList.toggle('hidden-block', credit);
        // o status das compras no cartão é automático: vira "pago" quando a fatura é paga
        // status vale para receita (Recebido / A receber) e despesa (Pago / Pendente); no cartão é automático
        $('#txStatusGroup').classList.toggle('hidden-block', credit);
        const st = $('#txStatus');
        st.options[0].textContent = isExpense ? 'Pago' : 'Recebido';
        st.options[1].textContent = isExpense ? 'Pendente' : 'A receber';
    },

    openModal(id = null, preset = null) {
        this.editingId = id;
        this.setLinkedMode(false);
        this.populateCategorySelects();
        const editingTx = id ? Store.state.transactions.find(t => t.id === id) : null;
        this.populateAccountSelects(
            editingTx ? (Store.accountIdOf(editingTx) || '') : '',
            editingTx ? (editingTx.cardId || '') : ((preset && preset.cardId) || '')
        );
        $('#txId').value = id || '';
        $('#txDeleteBtn').classList.toggle('hidden-block', !id);

        if (id) {
            const tx = Store.state.transactions.find(t => t.id === id);
            if (!tx) return;
            $('#txModalTitle').textContent = 'Editar transação';
            this.setType(tx.type);
            $('#txDesc').value = tx.description || '';
            $('#txAmount').value = tx.amount || '';
            $('#txDate').value = tx.date || todayISO();
            $('#txCategory').value = tx.category || '';
            $('#txAccount').value = Store.accountIdOf(tx) || '';
            $('#txExpenseType').value = tx.expenseType || 'essential';
            $('#txStatus').value = tx.status || 'paid';
            $$('.method-opt').forEach(b => b.classList.toggle('active', b.dataset.method === tx.paymentMethod));
            $('#txHasInstallments').checked = false;
            // Parcelamento só se define na criação (editar uma parcela não pode recriar/zerar o grupo)
            $('#txInstallmentGroup').classList.add('hidden-block');
            $('#txInstallmentCount').disabled = true;
            if (tx.source) this.setLinkedMode(true, tx);
        } else {
            $('#txModalTitle').textContent = 'Nova transação';
            this.setType('income');
            $('#txDesc').value = '';
            $('#txAmount').value = '';
            $('#txDate').value = todayISO();
            $('#txAccount').value = '';
            $('#txExpenseType').value = 'essential';
            $('#txStatus').value = 'paid';
            $('#txHasInstallments').checked = false;
            $('#txInstallmentCount').value = 2;
            $('#txInstallmentCount').disabled = true;
            // (visibilidade do bloco de parcelas é controlada por setType: só aparece em despesa)
            const presetCard = !!(preset && preset.cardId);
            $$('.method-opt').forEach((b, i) => b.classList.toggle('active', presetCard ? b.dataset.method === 'Crédito' : i === 0));
            if (presetCard) this.setType('expense');
        }
        this.applyMethodUI();
        $('#txModalOverlay').classList.add('show');
    },

    closeModal() {
        $('#txModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    async save() {
        const type = $('#txModalOverlay .type-toggle button.active').dataset.type;
        const description = $('#txDesc').value.trim();
        const amount = parseFloat($('#txAmount').value);
        const date = $('#txDate').value;
        const category = $('#txCategory').value;
        const accountId = $('#txAccount').value || null;

        if (!description || !amount || amount <= 0 || !date || !category) {
            toast('Preencha descrição, valor, data e categoria.', 'error');
            return;
        }

        // accountId é a ligação oficial; `account` (nome em texto) fica nulo para não divergir após renomear contas
        const payload = { type, description, amount, date, category, accountId, account: null, cardId: null };

        if (type === 'expense') {
            payload.expenseType = $('#txExpenseType').value;
            payload.paymentMethod = ($('.method-opt.active') || {}).dataset ? $('.method-opt.active').dataset.method : 'PIX';
            payload.status = $('#txStatus').value;
            if (payload.paymentMethod === 'Crédito') {
                if (!$('#txCard').value) { toast('Escolha o cartão da compra.', 'error'); return; }
                payload.cardId = $('#txCard').value;
                payload.accountId = null;
                // novo: pendente até pagar a fatura; edição: mantém o status que já tinha
                if (this.editingId) delete payload.status; else payload.status = 'pending';
            }
            // Só na criação: ao editar, o campo `installments` não é enviado e a parcela mantém seu "2/5"
            if (!this.editingId) {
                const hasInstallments = $('#txHasInstallments').checked;
                payload.installments = hasInstallments ? { total: parseInt($('#txInstallmentCount').value, 10) || 2 } : null;
            }
        } else {
            payload.expenseType = null;
            payload.paymentMethod = null;
            payload.status = $('#txStatus').value;
        }

        const btn = $('#txSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateTransaction(this.editingId, payload);
                toast('Transação atualizada.');
            } else {
                await Store.addTransaction(payload);
                toast('Transação adicionada.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao salvar transação.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async remove() {
        if (!this.editingId) return;
        const target = Store.state.transactions.find(t => t.id === this.editingId);
        let msg = target && target.recurringId
            ? 'Excluir esta transação? Esta ocorrência da recorrência não será recriada.'
            : 'Excluir esta transação?';
        if (target && target.source) {
            msg = {
                transfer: 'Excluir esta transferência? Os dois lançamentos (saída e entrada) serão removidos.',
                invoice: 'Desfazer o pagamento desta fatura? O valor volta para a conta e as compras ficam pendentes.',
            }[target.source.type] || 'Excluir esta transação? O saldo da meta/cofre vinculado será ajustado.';
        }
        if (!confirm(msg)) return;
        try {
            await Store.deleteTransaction(this.editingId);
            toast('Transação excluída.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao excluir.', 'error');
        }
    },

    filteredList() {
        const { search, type, category, method, status, account } = this.filters;
        const y = Store.state.selectedYear, m = Store.state.selectedMonth;
        return Store.transactionsForMonth(y, m).filter(t => {
            if (type !== 'all' && t.type !== type) return false;
            if (category && t.category !== category) return false;
            if (method && t.paymentMethod !== method) return false;
            if (status && t.status !== status) return false;
            if (account) {
                const accId = Store.accountIdOf(t);
                if (account.startsWith('card:')) { if (t.cardId !== account.slice(5)) return false; }
                else if (account === '__none' ? (accId || t.cardId) : accId !== account) return false;
            }
            if (search) {
                const hay = `${t.description} ${t.category}`.toLowerCase();
                if (!hay.includes(search)) return false;
            }
            return true;
        });
    },

    render() {
        this.populateCategorySelects();
        this.populateAccountSelects();
        // Paginação: o mês já vem do servidor por demanda; aqui mostramos 100 por vez
        const full = this.filteredList();
        const pageKey = JSON.stringify([this.filters, Store.state.selectedYear, Store.state.selectedMonth]);
        if (pageKey !== this._pageKey) { this._pageKey = pageKey; this.pageLimit = this.PAGE_SIZE; }
        const list = full.slice(0, this.pageLimit);
        const tbody = $('#txTableBody');

        if (list.length === 0) {
            const msg = Store.isLoadingRange() ? 'Carregando este período…' : 'Nenhuma transação encontrada para este período/filtro.';
            tbody.innerHTML = `<tr><td colspan="8" style="text-align:center; padding:40px; color:var(--text-tertiary)">${msg}</td></tr>`;
        } else {
            tbody.innerHTML = list.map(t => {
                const installTag = t.installments && t.installments.total > 1
                    ? ` · ${t.installments.current}/${t.installments.total}`
                    : '';
                const sourceLabel = { vault: 'Cofre vinculado', goal: 'Meta vinculada', transfer: 'Transferência', invoice: 'Pagamento de fatura' };
                const cardTag = t.cardId && t.invoiceMonth ? ` · fatura ${t.invoiceMonth.slice(5)}/${t.invoiceMonth.slice(0, 4)}` : '';
                const sourceTag = t.source ? ` · <span style="color:var(--mint)">${sourceLabel[t.source.type] || 'Vinculada'}</span>` : '';
                return `
        <tr>
          <td>
            <div class="tx-desc">
              <span class="tx-bar ${t.type}"></span>
              <div class="tx-main">
                <strong>${escapeHtml(t.description)}</strong>
                <span>${t.type === 'expense' ? (EXPENSE_TYPE_LABELS[t.expenseType] || '') : 'Receita'}${installTag}${t.recurringId ? ' · recorrente' : ''}${cardTag}${sourceTag}</span>
              </div>
            </div>
          </td>
          <td>${escapeHtml(t.category)}</td>
          <td>${Store.accountName(t) ? escapeHtml(Store.accountName(t)) : '—'}</td>
          <td>${t.paymentMethod ? escapeHtml(t.paymentMethod) : '—'}</td>
          <td>${formatDateBR(t.date)}</td>
          <td>${t.status === 'pending' ? `<span class="pill pending">${t.type === 'income' ? 'A receber' : 'Pendente'}</span>` : `<span class="pill paid">${t.type === 'income' ? 'Recebido' : 'Pago'}</span>`}</td>
          <td class="amount-cell num ${t.type}">${t.type === 'income' ? '+' : '-'} ${formatBRL(t.amount)}</td>
          <td>
            <div class="row-actions">
              ${t.status === 'pending' && !t.cardId && !t.source ? `<button data-settle="${t.id}" title="${t.type === 'income' ? 'Marcar como recebido' : 'Marcar como pago'}"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></button>` : ''}
              <button data-edit="${t.id}" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
            </div>
          </td>
        </tr>`;
            }).join('');
        }

        $('#txCount').textContent = list.length < full.length
            ? `Mostrando ${list.length} de ${full.length} transações`
            : `${full.length} transaç${full.length === 1 ? 'ão' : 'ões'}`;
        $('#txMoreBtn').classList.toggle('hidden-block', list.length >= full.length);
    },
};