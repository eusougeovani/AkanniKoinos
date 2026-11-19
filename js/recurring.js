/* ==========================================================================
   RECURRING — receitas e despesas recorrentes (salário, aluguel, assinaturas…),
   previsão do saldo até o fim do mês e lista de contas a pagar / a receber.

   As regras geram um lançamento por mês (ver Store.generateRecurring). Os do mês
   atual em diante nascem PENDENTES: só entram no saldo quando você dá baixa (✓).
   ========================================================================== */

const Recurring = {
    editingId: null,

    init() {
        $('#newRecBtn').addEventListener('click', () => this.openModal());
        $('#recTableBody').addEventListener('click', (e) => {
            const b = e.target.closest('[data-rec-edit]');
            if (b) this.openModal(b.dataset.recEdit);
        });
        $('#recPendingBody').addEventListener('click', (e) => {
            const settle = e.target.closest('[data-rec-settle]');
            if (settle) { Transactions.settle(settle.dataset.recSettle); return; }
            const edit = e.target.closest('[data-rec-tx]');
            if (edit) { Transactions.openModal(edit.dataset.recTx); return; }
            const inv = e.target.closest('[data-rec-invoice]');
            if (inv) this.openInvoice(inv.dataset.recInvoice, inv.dataset.ym);
        });
        $('#recSettleBtn').addEventListener('click', () => this.settleAll());

        $('#recModalClose').addEventListener('click', () => this.closeModal());
        $('#recCancelBtn').addEventListener('click', () => this.closeModal());
        $('#recModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'recModalOverlay') this.closeModal(); });
        $('#recSaveBtn').addEventListener('click', () => this.save());
        $('#recToggleBtn').addEventListener('click', () => this.toggleActive());
        $('#recDeleteBtn').addEventListener('click', () => this.remove());
        $('#recType').addEventListener('change', () => this.applyTypeUI());
        $('#recFreq').addEventListener('change', () => this.applyFreqUI());
        $('#recCard').addEventListener('change', () => this.applyTypeUI());
    },

    _errMsg(err, fallback) {
        return err && !err.code && err.message ? err.message : fallback;
    },
    ymLabel(ym) {
        return ym ? `${ym.slice(5)}/${ym.slice(0, 4)}` : '';
    },

    // Mês exibido na previsão: o selecionado no topo, mas nunca antes do mês atual
    targetMonth() {
        const nowYm = todayISO().slice(0, 7);
        const sel = monthKey(Store.state.selectedYear, Store.state.selectedMonth);
        const ym = sel >= nowYm ? sel : nowYm;
        const [y, m] = ym.split('-').map(Number);
        return { y, m0: m - 1, ym };
    },

    openInvoice(cardId, ym) {
        $('.nav-item[data-view="cards"]').click();
        Cards.openCard(cardId);
        Cards.selectedMonth = ym;
        Cards.renderDetail();
    },

    async settleAll() {
        const n = Store.state.transactions.filter(t => t.status === 'pending' && !t.cardId && !t.source && t.date <= todayISO()).length;
        if (n === 0) { toast('Nada pendente com data até hoje.'); return; }
        if (!confirm(`Dar baixa em ${n} lançamento${n === 1 ? '' : 's'} pendente${n === 1 ? '' : 's'} com data até hoje, usando a data prevista de cada um? Eles passam a valer no saldo das contas. (Para informar a data real de um lançamento, use o ✓ dele.)`)) return;
        try {
            const done = await Store.settleUntil(todayISO());
            toast(`${done} baixa${done === 1 ? '' : 's'} registrada${done === 1 ? '' : 's'}.`);
        } catch (err) {
            console.error(err);
            toast('Erro ao dar baixa.', 'error');
        }
    },

    // ---- Criar / editar regra ---------------------------------------------------
    applyFreqUI() {
        const f = $('#recFreq').value;
        $('#recWeekdayGroup').classList.toggle('hidden-block', f !== 'weekly');
        $('#recYearMonthGroup').classList.toggle('hidden-block', f !== 'yearly');
        $('#recDayGroup').classList.toggle('hidden-block', f === 'weekly');
    },

    WEEKDAYS: ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'],
    MONTHS: ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'],
    // "Todo dia 5" · "Toda segunda" · "Todo ano em 15 de março"
    whenText(r) {
        const f = r.frequency || 'monthly';
        if (f === 'weekly') return `Toda ${this.WEEKDAYS[r.weekday]}`;
        if (f === 'yearly') return `Todo ano em ${r.dayOfMonth} de ${this.MONTHS[(r.yearMonth || 1) - 1]}`;
        return `Todo dia ${r.dayOfMonth}`;
    },
    // Valor equivalente por mês (para os totais): semanal ≈ 52/12 vezes; anual ÷ 12
    monthlyEquivalent(r) {
        const f = r.frequency || 'monthly';
        return f === 'weekly' ? r.amount * 52 / 12 : f === 'yearly' ? r.amount / 12 : r.amount;
    },

    applyTypeUI() {
        const expense = $('#recType').value === 'expense';
        const card = expense && !!$('#recCard').value;
        $('#recCardGroup').classList.toggle('hidden-block', !expense);
        $('#recExpenseTypeGroup').classList.toggle('hidden-block', !expense);
        $('#recMethodGroup').classList.toggle('hidden-block', !expense || card);
        $('#recAccountGroup').classList.toggle('hidden-block', card);
    },

    openModal(id = null) {
        const r = id ? Store.state.recurring.find(x => x.id === id) : null;
        if (id && !r) return;
        this.editingId = id;

        const cats = Store.state.profile.categories || DEFAULT_CATEGORIES;
        const catList = r && r.category && !cats.includes(r.category) ? [...cats, r.category] : cats;

        $('#recModalTitle').textContent = r ? 'Editar recorrência' : 'Nova recorrência';
        $('#recType').value = r ? r.type : 'expense';
        $('#recDesc').value = r ? r.description : '';
        $('#recAmount').value = r ? r.amount : '';
        $('#recFreq').value = r ? (r.frequency || 'monthly') : 'monthly';
        $('#recWeekday').value = r && r.weekday != null ? r.weekday : '1';
        $('#recYearMonth').value = r && r.yearMonth ? r.yearMonth : String(new Date().getMonth() + 1);
        $('#recDay').value = r && r.dayOfMonth ? r.dayOfMonth : '';
        $('#recCategory').innerHTML = catList.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
        if (r) $('#recCategory').value = r.category;
        $('#recAccount').innerHTML = Store.accountOptionsHtml(r ? (r.accountId || '') : '', 'Sem conta específica');
        $('#recAccount').value = r ? (r.accountId || '') : '';
        $('#recCard').innerHTML = Store.cardOptionsHtml(r ? (r.cardId || '') : '', 'Não é no cartão');
        $('#recCard').value = r ? (r.cardId || '') : '';
        $('#recMethod').value = r && r.paymentMethod && r.paymentMethod !== 'Crédito' ? r.paymentMethod : 'Débito';
        $('#recExpenseType').value = r && r.expenseType ? r.expenseType : 'recurring';
        $('#recStart').value = r ? r.startMonth : todayISO().slice(0, 7);
        $('#recEnd').value = r && r.endMonth ? r.endMonth : '';

        $('#recToggleBtn').classList.toggle('hidden-block', !r);
        $('#recToggleBtn').textContent = r && r.active === false ? 'Retomar' : 'Pausar';
        $('#recDeleteBtn').classList.toggle('hidden-block', !r);
        this.applyTypeUI();
        this.applyFreqUI();
        $('#recModalOverlay').classList.add('show');
    },
    closeModal() {
        $('#recModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    readForm() {
        return {
            type: $('#recType').value,
            description: $('#recDesc').value,
            amount: parseFloat($('#recAmount').value),
            frequency: $('#recFreq').value,
            dayOfMonth: parseInt($('#recDay').value, 10),
            weekday: parseInt($('#recWeekday').value, 10),
            yearMonth: parseInt($('#recYearMonth').value, 10),
            category: $('#recCategory').value,
            accountId: $('#recAccount').value || null,
            cardId: $('#recCard').value || null,
            paymentMethod: $('#recMethod').value,
            expenseType: $('#recExpenseType').value,
            startMonth: $('#recStart').value,
            endMonth: $('#recEnd').value || null,
        };
    },

    async save() {
        const btn = $('#recSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            const form = this.readForm();
            if (this.editingId) {
                await Store.updateRecurring(this.editingId, form);
                toast('Recorrência atualizada — lançamentos pendentes ajustados.');
            } else {
                await Store.addRecurring(form);
                toast('Recorrência criada — lançamentos gerados.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao salvar recorrência.'), 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async toggleActive() {
        const r = Store.state.recurring.find(x => x.id === this.editingId);
        if (!r) return;
        try {
            await Store.updateRecurring(r.id, { active: r.active === false });
            toast(r.active === false ? 'Recorrência retomada.' : 'Recorrência pausada — novos meses não serão lançados.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast(this._errMsg(err, 'Erro ao atualizar recorrência.'), 'error');
        }
    },

    async remove() {
        if (!this.editingId) return;
        if (!confirm('Excluir esta recorrência? Os lançamentos pendentes do mês atual em diante serão removidos; o que já foi realizado fica no histórico.')) return;
        try {
            await Store.deleteRecurring(this.editingId);
            toast('Recorrência excluída.');
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao excluir recorrência.', 'error');
        }
    },

    // ---- Render -----------------------------------------------------------------
    render() {
        if (!$('#recTableBody')) return;
        const nowYm = todayISO().slice(0, 7);
        const rules = Store.state.recurring;
        const isLive = (r) => r.active !== false && (!r.endMonth || r.endMonth >= nowYm);

        // Totais mensais das regras ativas
        const income = rules.filter(r => isLive(r) && r.type === 'income').reduce((s, r) => s + this.monthlyEquivalent(r), 0);
        const expense = rules.filter(r => isLive(r) && r.type === 'expense').reduce((s, r) => s + this.monthlyEquivalent(r), 0);
        const net = income - expense;
        $('#recIncomeTotal').textContent = formatBRL(income);
        $('#recExpenseTotal').textContent = formatBRL(expense);
        $('#recNetTotal').textContent = formatBRL(net);
        $('#recNetTotal').className = 'value num' + (net >= 0 ? ' positive' : ' negative');

        this.renderForecast();
        this.renderRules(rules, isLive);
    },

    renderForecast() {
        const { y, m0, ym } = this.targetMonth();
        const fc = Store.forecast(y, m0);
        const monthName = new Date(y, m0, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

        $('#fcMonthTag').textContent = `até o fim de ${monthName}`;
        $('#fcRealized').textContent = formatBRL(fc.realized);
        $('#fcReceive').textContent = '+ ' + formatBRL(fc.toReceive);
        $('#fcPay').textContent = '− ' + formatBRL(fc.toPay);
        $('#fcInvoices').textContent = '− ' + formatBRL(fc.invoicesTotal);
        $('#fcProjected').textContent = formatBRL(fc.projected);
        $('#fcProjected').className = 'num ' + (fc.projected >= 0 ? 'fc-pos' : 'fc-neg');

        // Lista de contas a pagar / a receber + faturas que vencem no período
        const today = todayISO();
        const rows = [];
        fc.pending.forEach(t => {
            const late = t.date < today;
            rows.push(`
        <tr>
          <td>${formatDateBR(t.date)}${late ? ' <span style="color:var(--coral)">· atrasado</span>' : ''}</td>
          <td><strong>${escapeHtml(t.description)}</strong>${t.recurringId ? ' <span style="color:var(--text-tertiary)">· recorrente</span>' : ''}</td>
          <td><span class="pill pending">${t.type === 'income' ? 'A receber' : 'A pagar'}</span></td>
          <td>${Store.accountName(t) ? escapeHtml(Store.accountName(t)) : '—'}</td>
          <td class="amount-cell num ${t.type}">${t.type === 'income' ? '+' : '-'} ${formatBRL(t.amount)}</td>
          <td>
            <div class="row-actions">
              <button data-rec-settle="${escapeHtml(t.id)}" title="${t.type === 'income' ? 'Marcar como recebido' : 'Marcar como pago'}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>
              </button>
              <button data-rec-tx="${escapeHtml(t.id)}" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
            </div>
          </td>
        </tr>`);
        });
        fc.invoices.forEach(i => {
            rows.push(`
        <tr>
          <td>${formatDateBR(i.dueDate)}${i.dueDate < today ? ' <span style="color:var(--coral)">· vencida</span>' : ''}</td>
          <td><strong>Fatura ${escapeHtml(i.card.name)}</strong> <span style="color:var(--text-tertiary)">· ${this.ymLabel(i.ym)}</span></td>
          <td><span class="pill pending">Fatura</span></td>
          <td>Cartão ${escapeHtml(i.card.name)}</td>
          <td class="amount-cell num expense">- ${formatBRL(i.due)}</td>
          <td><div class="row-actions"><button data-rec-invoice="${escapeHtml(i.card.id)}" data-ym="${i.ym}" title="Ver fatura">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
          </button></div></td>
        </tr>`);
        });
        $('#recPendingBody').innerHTML = rows.length
            ? rows.join('')
            : `<tr><td colspan="6" style="text-align:center; padding:32px; color:var(--text-tertiary)">Nada a pagar ou a receber até o fim deste mês.</td></tr>`;
        $('#recPendingCount').textContent = `${rows.length} item${rows.length === 1 ? '' : 's'}`;
    },

    renderRules(rules, isLive) {
        const nowYm = todayISO().slice(0, 7);
        const body = $('#recTableBody');
        if (rules.length === 0) {
            body.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:40px; color:var(--text-tertiary)">Nenhuma recorrência ainda. Cadastre salário, aluguel, assinaturas… e eles são lançados sozinhos todo mês.</td></tr>`;
            return;
        }
        body.innerHTML = rules.map(r => {
            const dest = r.cardId
                ? 'Cartão ' + ((Store.cardById(r.cardId) || {}).name || '—')
                : ((Store.state.accounts.find(a => a.id === r.accountId) || {}).name || '—');
            let status = ['Ativa', 'paid'];
            if (r.active === false) status = ['Pausada', 'pending'];
            else if (r.endMonth && r.endMonth < nowYm) status = ['Encerrada', 'pending'];
            const period = `desde ${this.ymLabel(r.startMonth)}` + (r.endMonth ? ` até ${this.ymLabel(r.endMonth)}` : '');
            return `
        <tr style="${isLive(r) ? '' : 'opacity:.6;'}">
          <td><strong>${escapeHtml(r.description)}</strong><div style="font-size:12px; color:var(--text-tertiary)">${escapeHtml(r.category)} · ${period}</div></td>
          <td>${r.type === 'income' ? 'Receita' : 'Despesa'}</td>
          <td>${this.whenText(r)}</td>
          <td>${escapeHtml(dest)}</td>
          <td class="amount-cell num ${r.type}">${r.type === 'income' ? '+' : '-'} ${formatBRL(r.amount)}</td>
          <td><span class="pill ${status[1]}">${status[0]}</span></td>
          <td>
            <div class="row-actions">
              <button data-rec-edit="${escapeHtml(r.id)}" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
            </div>
          </td>
        </tr>`;
        }).join('');
    },
};