/* ==========================================================================
   CARDS — cartões de crédito: limite, fechamento/vencimento, fatura de cada mês,
   pagamento da fatura (sai de uma conta) e desfazer pagamento.

   Modelo (ver Store): compra no cartão = despesa com cardId + invoiceMonth.
   Ela entra nas estatísticas na data da compra, mas só reduz o saldo de uma
   conta quando a fatura é paga. Parcelas caem em faturas consecutivas.
   ========================================================================== */

const INVOICE_STATUS = {
    open: ['Aberta', 'pending'],
    closed: ['Fechada — a pagar', 'pending'],
    paid: ['Paga', 'paid'],
    empty: ['Sem compras', 'pending'],
};

const Cards = {
    selectedCardId: null,
    selectedMonth: null,
    editingId: null,

    init() {
        $('#newCardBtn').addEventListener('click', () => this.openModal());

        // Nível 1: grade de cartões (delegação — o grid é redesenhado a cada atualização)
        $('#cardGrid').addEventListener('click', (e) => {
            if (e.target.closest('[data-card-new]')) { this.openModal(); return; }
            const buy = e.target.closest('[data-card-buy]');
            if (buy) { Transactions.openModal(null, { cardId: buy.dataset.cardBuy }); return; }
            const open = e.target.closest('[data-card-open]');
            if (open) { this.openCard(open.dataset.cardOpen); return; }
            const edit = e.target.closest('[data-card-edit]');
            if (edit) this.openModal(edit.dataset.cardEdit);
        });

        // Nível 2: fatura do cartão selecionado
        $('#cardBackBtn').addEventListener('click', () => this.backToList());
        $('#cardEditBtn').addEventListener('click', () => this.openModal(this.selectedCardId));
        $('#cardBuyBtn').addEventListener('click', () => Transactions.openModal(null, { cardId: this.selectedCardId }));
        $('#invPrevBtn').addEventListener('click', () => this.moveMonth(-1));
        $('#invNextBtn').addEventListener('click', () => this.moveMonth(1));
        $('#invPayBtn').addEventListener('click', () => this.openPay());
        $('#invTableBody').addEventListener('click', (e) => {
            const row = e.target.closest('[data-inv-edit]');
            if (row) Transactions.openModal(row.dataset.invEdit);
        });
        $('#invPayments').addEventListener('click', (e) => {
            const undo = e.target.closest('[data-inv-undo]');
            if (undo) this.undoPayment(undo.dataset.invUndo);
        });

        // Modal do cartão
        $('#cardModalClose').addEventListener('click', () => this.closeModal());
        $('#cardCancelBtn').addEventListener('click', () => this.closeModal());
        $('#cardModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'cardModalOverlay') this.closeModal(); });
        $('#cardSaveBtn').addEventListener('click', () => this.save());
        $('#cardArchiveBtn').addEventListener('click', () => this.toggleArchive());
        $('#cardDeleteBtn').addEventListener('click', () => this.remove());

        // Modal de pagamento da fatura
        $('#payModalClose').addEventListener('click', () => this.closePay());
        $('#payCancelBtn').addEventListener('click', () => this.closePay());
        $('#payModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'payModalOverlay') this.closePay(); });
        $('#paySaveBtn').addEventListener('click', () => this.savePay());
    },

    _errMsg(err, fallback) {
        return err && !err.code && err.message ? err.message : fallback;
    },
    monthLabel(ym) {
        const [y, m] = ym.split('-').map(Number);
        const s = new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        return s.charAt(0).toUpperCase() + s.slice(1);
    },
    shortDate(iso) {
        return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '';
    },

    // ---- Navegação ------------------------------------------------------------
    openCard(id) {
        const card = Store.cardById(id);
        if (!card) return;
        this.selectedCardId = id;
        this.selectedMonth = Store.currentInvoiceMonth(card);
        this.focusInvoice();
        $('#cardListLevel').classList.add('hidden-block');
        $('#cardDetailLevel').classList.remove('hidden-block');
        this.renderDetail();
    },
    // Fatura antiga: carrega as compras (mês anterior e do mês) e os pagamentos (até 2 meses depois)
    focusInvoice() {
        const ym = this.selectedMonth;
        const first = Store.addMonths(ym, -1) + '-01';
        const lastYm = Store.addMonths(ym, 2);
        const [y, m] = lastYm.split('-').map(Number);
        Store.focusRange('cards', first, `${lastYm}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`);
    },
    backToList() {
        Store.focusRange('cards', null);
        this.selectedCardId = null;
        $('#cardDetailLevel').classList.add('hidden-block');
        $('#cardListLevel').classList.remove('hidden-block');
    },
    moveMonth(delta) {
        this.selectedMonth = Store.addMonths(this.selectedMonth, delta);
        this.focusInvoice();
        this.renderDetail();
    },

    // ---- Criar / editar cartão --------------------------------------------------
    openModal(id = null) {
        const card = id ? Store.cardById(id) : null;
        if (id && !card) return;
        this.editingId = id;

        $('#cardModalTitle').textContent = card ? 'Editar cartão' : 'Novo cartão';
        $('#cardName').value = card ? card.name : '';
        $('#cardLimit').value = card ? card.limit : '';
        $('#cardClosing').value = card ? card.closingDay : '';
        $('#cardDue').value = card ? card.dueDay : '';
        $('#cardPayAccount').innerHTML = Store.accountOptionsHtml(card ? (card.payAccountId || '') : '', 'Escolher na hora de pagar');
        $('#cardPayAccount').value = card ? (card.payAccountId || '') : '';

        $('#cardArchiveBtn').classList.toggle('hidden-block', !card);
        $('#cardArchiveBtn').textContent = card && card.archived ? 'Reativar' : 'Arquivar';
        $('#cardDeleteBtn').classList.toggle('hidden-block', !card || Store.cardTxCount(card.id) > 0);
        $('#cardModalOverlay').classList.add('show');
    },
    closeModal() {
        $('#cardModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    async save() {
        const data = {
            name: $('#cardName').value.trim(),
            limit: parseFloat($('#cardLimit').value) || 0,
            closingDay: parseInt($('#cardClosing').value, 10),
            dueDay: parseInt($('#cardDue').value, 10),
            payAccountId: $('#cardPayAccount').value || null,
        };
        const btn = $('#cardSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateCard(this.editingId, data);
                toast('Cartão atualizado.');
            } else {
                await Store.addCard(data);
                toast('Cartão criado.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao salvar cartão.'), 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async toggleArchive() {
        const card = Store.cardById(this.editingId);
        if (!card) return;
        try {
            await Store.updateCard(card.id, { archived: !card.archived });
            toast(card.archived ? 'Cartão reativado.' : 'Cartão arquivado — o histórico das faturas continua.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao atualizar cartão.', 'error');
        }
    },

    async remove() {
        if (!this.editingId) return;
        if (!confirm('Excluir este cartão? Ele não tem nenhuma compra.')) return;
        try {
            await Store.deleteCard(this.editingId);
            toast('Cartão excluído.');
            this.closeModal();
            this.backToList();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao excluir cartão.'), 'error');
        }
    },

    // ---- Pagar fatura -----------------------------------------------------------
    openPay() {
        const card = Store.cardById(this.selectedCardId);
        if (!card) return;
        if (!Store.state.accounts.some(a => !a.archived)) {
            toast('Cadastre uma conta na aba Contas para pagar a fatura.', 'error');
            return;
        }
        const s = Store.invoiceSummary(card, this.selectedMonth);
        $('#payInvoiceTitle').textContent = `Pagar fatura — ${card.name} · ${this.monthLabel(this.selectedMonth)}`;
        $('#payAccount').innerHTML = Store.accountOptionsHtml(card.payAccountId || '', null);
        if (card.payAccountId) $('#payAccount').value = card.payAccountId;
        $('#payAmount').value = s.due.toFixed(2);
        $('#payDate').value = todayISO();
        $('#payModalOverlay').classList.add('show');
    },
    closePay() {
        $('#payModalOverlay').classList.remove('show');
    },
    async savePay() {
        const btn = $('#paySaveBtn');
        setButtonLoading(btn, true, 'Pagando…');
        try {
            await Store.payInvoice({
                cardId: this.selectedCardId,
                ym: this.selectedMonth,
                accountId: $('#payAccount').value,
                date: $('#payDate').value,
            });
            toast('Fatura paga.');
            this.closePay();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao pagar fatura.'), 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },
    async undoPayment(txId) {
        if (!confirm('Desfazer este pagamento? O valor volta para a conta e as compras ficam pendentes.')) return;
        try {
            await Store.deleteTransaction(txId);
            toast('Pagamento desfeito.');
        } catch (err) {
            console.error(err);
            toast('Erro ao desfazer pagamento.', 'error');
        }
    },

    // ---- Render -----------------------------------------------------------------
    render() {
        if (!$('#cardGrid')) return;
        this.renderGrid();
        if (this.selectedCardId) {
            if (!Store.cardById(this.selectedCardId)) { this.backToList(); return; }
            this.renderDetail();
        }
    },

    renderGrid() {
        const cards = Store.state.cards;
        const tile = (c) => {
            const used = Store.cardUsed(c.id);
            const hasLimit = c.limit > 0;
            const pct = hasLimit ? Math.min(100, Math.round((used / c.limit) * 100)) : 0;
            const ym = Store.currentInvoiceMonth(c);
            const s = Store.invoiceSummary(c, ym);
            const [stLabel] = INVOICE_STATUS[s.status];
            const hot = pct >= 90 ? 'background:var(--coral);' : '';
            return `
      <div class="goal-card${c.archived ? ' archived' : ''}">
        <div class="gh" data-card-edit="${escapeHtml(c.id)}" style="cursor:pointer;">
          <div>
            <h4>${escapeHtml(c.name)}</h4>
            <div class="deadline">Fecha dia ${c.closingDay} · vence dia ${c.dueDay}${c.archived ? ' · Arquivado' : ''}</div>
          </div>
          ${hasLimit ? `<div class="goal-pct">${pct}%</div>` : ''}
        </div>
        ${hasLimit ? `<div class="progress-track"><div class="progress-fill" style="width:${pct}%;${hot}"></div></div>` : ''}
        <div class="goal-nums">
          <span class="cur num">${formatBRL(used)}</span>
          <span class="tgt num">${hasLimit ? `de ${formatBRL(c.limit)} · livre ${formatBRL(Math.max(0, c.limit - used))}` : 'em aberto · sem limite informado'}</span>
        </div>
        <div class="deadline">Fatura ${this.monthLabel(ym)}: <strong class="num">${formatBRL(s.total)}</strong> · vence ${this.shortDate(s.dueDate)} · ${stLabel}</div>
        <div class="goal-actions">
          <button class="goal-mini-btn" data-card-open="${escapeHtml(c.id)}">Ver fatura</button>
          ${c.archived ? '' : `<button class="goal-mini-btn deposit" data-card-buy="${escapeHtml(c.id)}">+ Compra</button>`}
        </div>
      </div>`;
        };

        const active = cards.filter(c => !c.archived).map(tile).join('');
        const archived = cards.filter(c => c.archived).map(tile).join('');
        $('#cardGrid').innerHTML = active + `
      <button class="add-goal-card" data-card-new="1">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        ${cards.length === 0 ? 'Cadastrar seu primeiro cartão' : 'Novo cartão'}
      </button>` + archived;
    },

    renderDetail() {
        const card = Store.cardById(this.selectedCardId);
        if (!card) return;
        const s = Store.invoiceSummary(card, this.selectedMonth);
        const used = Store.cardUsed(card.id);

        $('#cardDetailName').textContent = card.name;
        $('#cardDetailSub').textContent = `Fecha dia ${card.closingDay} · vence dia ${card.dueDay}`
            + (card.limit > 0 ? ` · limite ${formatBRL(card.limit)} · livre ${formatBRL(Math.max(0, card.limit - used))}` : '');
        $('#cardBuyBtn').classList.toggle('hidden-block', !!card.archived);

        $('#invMonthLabel').textContent = this.monthLabel(this.selectedMonth);
        $('#invTotal').textContent = formatBRL(s.total);
        const [label, cls] = INVOICE_STATUS[s.status];
        $('#invStatus').innerHTML = `<span class="pill ${cls}">${label}</span>`;
        $('#invDates').textContent = `Fecha ${formatDateBR(s.closingDate)} · vence ${formatDateBR(s.dueDate)}`;
        $('#invPaidInfo').textContent = s.paid > 0
            ? `Pago ${formatBRL(s.paid)}` + (s.due > 0 ? ` · falta ${formatBRL(s.due)}` : '')
            : '';

        const payBtn = $('#invPayBtn');
        payBtn.classList.toggle('hidden-block', s.due <= 0.004);
        payBtn.textContent = `Pagar fatura · ${formatBRL(s.due)}`;

        // Compras da fatura
        const tbody = $('#invTableBody');
        if (s.charges.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:40px; color:var(--text-tertiary)">Nenhuma compra nesta fatura.</td></tr>`;
        } else {
            tbody.innerHTML = s.charges.map(t => {
                const inst = t.installments && t.installments.total > 1 ? ` · ${t.installments.current}/${t.installments.total}` : '';
                return `
        <tr>
          <td>${formatDateBR(t.date)}</td>
          <td><div class="tx-desc"><span class="tx-bar expense"></span><div class="tx-main"><strong>${escapeHtml(t.description)}</strong><span>${t.status === 'paid' ? 'Paga' : 'Pendente'}${inst}</span></div></div></td>
          <td>${escapeHtml(t.category)}</td>
          <td class="amount-cell num expense">- ${formatBRL(t.amount)}</td>
          <td>
            <div class="row-actions">
              <button data-inv-edit="${escapeHtml(t.id)}" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
            </div>
          </td>
        </tr>`;
            }).join('');
        }
        $('#invCount').textContent = `${s.charges.length} compra${s.charges.length === 1 ? '' : 's'}`;

        // Pagamentos já feitos desta fatura
        const pays = $('#invPayments');
        if (s.payments.length === 0) {
            pays.innerHTML = '';
        } else {
            pays.innerHTML = s.payments.map(p => `
        <div class="inv-payment">
          <span>Pago em ${formatDateBR(p.date)} · ${escapeHtml(Store.accountName(p) || 'sem conta')} · <strong class="num">${formatBRL(p.amount)}</strong></span>
          <button class="goal-mini-btn withdraw" data-inv-undo="${escapeHtml(p.id)}">Desfazer</button>
        </div>`).join('');
        }
    },
};