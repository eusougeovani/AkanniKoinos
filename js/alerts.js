/* ==========================================================================
   ALERTS — limites de gasto por categoria (80% / 100%) + painel de notificações
   ========================================================================== */

const Alerts = {
    editingId: null,

    init() {
        $('#newBudgetBtn').addEventListener('click', () => this.openModal());
        $('#budgetModalClose').addEventListener('click', () => this.closeModal());
        $('#budgetCancelBtn').addEventListener('click', () => this.closeModal());
        $('#budgetModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'budgetModalOverlay') this.closeModal(); });
        $('#budgetSaveBtn').addEventListener('click', () => this.save());
        $('#budgetDeleteBtn').addEventListener('click', () => this.remove());
        $('#budgetList').addEventListener('click', (e) => {
            const row = e.target.closest('[data-budget-edit]');
            if (row) this.openModal(row.dataset.budgetEdit);
        });

        $('#notifBtn').addEventListener('click', (e) => {
            e.stopPropagation();
            $('#notifPanel').classList.toggle('show');
        });
        document.addEventListener('click', (e) => {
            if (!e.target.closest('#notifPanel') && !e.target.closest('#notifBtn')) {
                $('#notifPanel').classList.remove('show');
            }
        });
    },

    openModal(id = null) {
        this.editingId = id;
        Transactions.populateCategorySelects();
        $('#budgetId').value = id || '';
        $('#budgetDeleteBtn').classList.toggle('hidden-block', !id);
        if (id) {
            const b = Store.state.budgets.find(x => x.id === id);
            if (!b) return;
            $('#budgetCategory').value = b.category;
            $('#budgetLimit').value = b.limit;
        } else {
            $('#budgetLimit').value = '';
        }
        $('#budgetModalOverlay').classList.add('show');
    },
    closeModal() {
        $('#budgetModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    async save() {
        const category = $('#budgetCategory').value;
        const limit = parseFloat($('#budgetLimit').value);
        if (!category || !limit || limit <= 0) {
            toast('Selecione a categoria e informe o limite.', 'error');
            return;
        }
        const btn = $('#budgetSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateBudget(this.editingId, { category, limit });
                toast('Limite atualizado.');
            } else {
                const exists = Store.state.budgets.find(b => b.category === category);
                if (exists) { toast('Já existe um limite para esta categoria.', 'error'); setButtonLoading(btn, false); return; }
                await Store.addBudget({ category, limit });
                toast('Limite criado.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao salvar limite.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async remove() {
        if (!this.editingId) return;
        if (!confirm('Excluir este limite?')) return;
        await Store.deleteBudget(this.editingId);
        toast('Limite excluído.');
        this.closeModal();
    },

    spentByCategory() {
        const y = Store.state.selectedYear, m = Store.state.selectedMonth;
        const monthTx = Store.transactionsForMonth(y, m).filter(t => t.type === 'expense');
        const map = {};
        monthTx.forEach(t => { map[t.category] = (map[t.category] || 0) + t.amount; });
        return map;
    },

    render() {
        const spent = this.spentByCategory();
        const budgets = Store.state.budgets;
        const list = $('#budgetList');

        if (budgets.length === 0) {
            list.innerHTML = `<div class="empty-state"><p>Nenhum limite definido ainda. Crie um para ser avisado quando estiver perto de estourar o orçamento de uma categoria.</p></div>`;
        } else {
            list.innerHTML = budgets.map(b => {
                const usedAmount = spent[b.category] || 0;
                const pct = Math.min(999, Math.round((usedAmount / b.limit) * 100));
                const cls = pct >= 100 ? 'over' : pct >= 80 ? 'warn' : 'ok';
                return `
        <div class="budget-row" data-budget-edit="${b.id}" style="cursor:pointer;">
          <div class="budget-cat">${escapeHtml(b.category)}</div>
          <div class="budget-track"><div class="budget-fill ${cls}" style="width:${Math.min(100, pct)}%"></div></div>
          <div class="budget-vals"><strong class="num">${formatBRL(usedAmount)}</strong> / ${formatBRL(b.limit)} · ${pct}%</div>
        </div>`;
            }).join('');
        }

        this.renderNotifications(spent, budgets);
    },

    renderNotifications(spent, budgets) {
        const alerts = [];
        budgets.forEach(b => {
            const usedAmount = spent[b.category] || 0;
            const pct = (usedAmount / b.limit) * 100;
            if (pct >= 100) {
                alerts.push({ level: 'danger', title: `Limite estourado: ${b.category}`, text: `${formatBRL(usedAmount)} de ${formatBRL(b.limit)} (${Math.round(pct)}%)` });
            } else if (pct >= 80) {
                alerts.push({ level: 'warn', title: `Perto do limite: ${b.category}`, text: `${formatBRL(usedAmount)} de ${formatBRL(b.limit)} (${Math.round(pct)}%)` });
            }
        });

        $('#notifDot').classList.toggle('show', alerts.length > 0);
        const listEl = $('#notifList');
        if (alerts.length === 0) {
            listEl.innerHTML = `<div class="notif-empty">Tudo sob controle por aqui.</div>`;
        } else {
            listEl.innerHTML = alerts.map(a => `
        <div class="notif-item ${a.level}">
          <div class="ic">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>
          </div>
          <div class="txt"><strong>${a.title}</strong><span>${a.text}</span></div>
        </div>
      `).join('');
        }
    },
};