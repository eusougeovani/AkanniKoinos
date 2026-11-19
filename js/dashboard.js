/* ==========================================================================
   DASHBOARD — cards de estatística e gráficos

   Convenções:
   - "Saldo global" e "Evolução" = dinheiro disponível (inclui aportes/resgates de metas e cofres).
   - Entradas, Saídas, "Saldo do mês" (resultado), categorias, tipos e comparativo anual
     usam só transações operacionais (sem `source`), pois aportes em metas/cofres são
     movimentações internas, não receita/despesa.
   ========================================================================== */

const EXPENSE_TYPE_LABELS = {
    essential: 'Essencial',
    'non-essential': 'Não essencial',
    recurring: 'Recorrente',
};
const EXPENSE_TYPE_COLORS = {
    essential: ChartTheme.mint,
    'non-essential': ChartTheme.coral,
    recurring: ChartTheme.amber,
};

const Dashboard = {
    _wraps: {},

    render() {
        const { transactions } = Store.state;
        const y = Store.state.selectedYear, m = Store.state.selectedMonth;
        const monthTx = Store.transactionsForMonth(y, m);
        const opMonthTx = Store.operational(monthTx);

        this.renderStats(transactions, opMonthTx);
        this.renderEvolutionChart(transactions);
        this.renderExpenseTypeChart(opMonthTx);
        this.renderCategoryChart(opMonthTx);
        this.renderYearCompareChart(y);
        this.renderAccountBalances();
    },

    // ---- Helpers -----------------------------------------------------------
    net(list) {
        return list.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
    },

    // Série de saldo acumulado dos últimos 12 meses até o mês selecionado.
    // Compara datas como string ISO (YYYY-MM-DD): evita o deslocamento de fuso do `new Date('YYYY-MM-DD')`.
    cashSeries(allTx) {
        const base = new Date(Store.state.selectedYear, Store.state.selectedMonth, 1);
        const start = new Date(base.getFullYear(), base.getMonth() - 11, 1);
        const startKey = `${monthKey(start.getFullYear(), start.getMonth())}-01`;

        // saldo no início da janela de 12 meses (saldo inicial + resumo dos meses fechados + janela ao vivo),
        // depois soma o movimento de cada mês (do resumo, se fechado; dos lançamentos, se aberto)
        const startYm = startKey.slice(0, 7);
        let running = Store.cashBalanceBefore(startYm);
        const labels = [], values = [];
        for (let i = 11; i >= 0; i--) {
            const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
            running += Store.cashNetForMonth(monthKey(d.getFullYear(), d.getMonth()));
            labels.push(d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''));
            values.push(Math.round(running * 100) / 100);
        }
        return { labels, values };
    },

    // O .chart-wrap é guardado na 1ª vez: depois que o canvas é trocado pelo estado vazio
    // ele não existe mais no DOM e não dá para achá-lo a partir do canvas.
    getWrap(canvasId) {
        if (!this._wraps[canvasId]) {
            const c = document.getElementById(canvasId);
            if (c) this._wraps[canvasId] = c.closest('.chart-wrap');
        }
        return this._wraps[canvasId] || null;
    },

    showEmpty(canvasId, msg) {
        const wrap = this.getWrap(canvasId);
        if (!wrap) return;
        if (ChartRegistry[canvasId]) {
            ChartRegistry[canvasId].destroy();
            delete ChartRegistry[canvasId];
        }
        wrap.innerHTML = emptyStateHtml(msg);
    },

    showCanvas(canvasId) {
        const wrap = this.getWrap(canvasId);
        if (wrap && !document.getElementById(canvasId)) {
            wrap.innerHTML = `<canvas id="${canvasId}"></canvas>`;
        }
    },

    // ---- Cards --------------------------------------------------------------
    renderStats(allTx, opMonthTx) {
        // saldo = dinheiro nas contas: compras no cartão só entram quando a fatura é paga
        const globalBalance = Store.cashBalance();
        const income = opMonthTx.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
        const expense = opMonthTx.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
        const monthBalance = income - expense;
        const vault = Store.vaultBalance();

        $('#statGlobalBalance').textContent = formatBRL(globalBalance);
        $('#statGlobalBalance').className = 'value num' + (globalBalance >= 0 ? ' positive' : ' negative');

        // Previsão até o fim do mês (a receber − a pagar − faturas a vencer); só faz sentido do mês atual em diante
        const fcEl = $('#statGlobalForecast');
        if (monthKey(Store.state.selectedYear, Store.state.selectedMonth) >= todayISO().slice(0, 7)) {
            const fc = Store.forecast(Store.state.selectedYear, Store.state.selectedMonth);
            const mes = new Date(Store.state.selectedYear, Store.state.selectedMonth, 1).toLocaleDateString('pt-BR', { month: 'long' });
            fcEl.textContent = `Previsto no fim de ${mes}: ${formatBRL(fc.projected)}`;
            fcEl.style.color = fc.projected >= 0 ? '' : 'var(--coral)';
        } else {
            fcEl.textContent = '';
        }

        $('#statMonthBalance').textContent = formatBRL(monthBalance);
        $('#statMonthBalance').className = 'value num' + (monthBalance >= 0 ? ' positive' : ' negative');

        $('#statIncome').textContent = formatBRL(income);
        $('#statExpense').textContent = formatBRL(expense);
        $('#statVault').textContent = formatBRL(vault);

        // Delta vs mês anterior (mesma base: só operacionais)
        const prevDate = new Date(Store.state.selectedYear, Store.state.selectedMonth - 1, 1);
        const prevTx = Store.operational(Store.transactionsForMonth(prevDate.getFullYear(), prevDate.getMonth()));
        const diff = monthBalance - this.net(prevTx);
        const deltaEl = $('#statMonthDelta');
        if (prevTx.length === 0) {
            deltaEl.textContent = 'Sem dados do mês anterior';
            deltaEl.style.color = '';
        } else {
            const arrow = diff >= 0 ? '↑' : '↓';
            deltaEl.textContent = `${arrow} ${formatBRL(Math.abs(diff))} vs. mês anterior`;
            deltaEl.style.color = diff >= 0 ? 'var(--mint)' : 'var(--coral)';
        }

        // Sparkline do saldo global — últimos 12 meses acumulados
        drawSparkline('sparkGlobal', this.cashSeries(allTx).values, globalBalance >= 0 ? ChartTheme.mint : ChartTheme.coral);
    },

    // ---- Gráficos -----------------------------------------------------------
    renderEvolutionChart(allTx) {
        const { labels, values } = this.cashSeries(allTx);
        buildLine('chartEvolution', labels, [{
            label: 'Saldo acumulado',
            data: values,
            borderColor: ChartTheme.mint,
            backgroundColor: 'rgba(47,230,160,.12)',
            fill: true,
        }]);
    },

    renderExpenseTypeChart(opMonthTx) {
        const expenses = opMonthTx.filter(t => t.type === 'expense');
        const groups = { essential: 0, 'non-essential': 0, recurring: 0 };
        expenses.forEach(t => { groups[t.expenseType || 'essential'] += t.amount; });

        const keys = Object.keys(groups);
        const labels = keys.map(k => EXPENSE_TYPE_LABELS[k]);
        const data = keys.map(k => groups[k]);
        const colors = keys.map(k => EXPENSE_TYPE_COLORS[k]);
        const legend = $('#legendExpenseType');

        if (data.reduce((a, b) => a + b, 0) === 0) {
            this.showEmpty('chartExpenseType', 'Nenhuma despesa neste mês.');
            legend.innerHTML = '';
            return;
        }
        this.showCanvas('chartExpenseType');
        buildDoughnut('chartExpenseType', labels, data, colors);

        legend.innerHTML = keys.map((k, i) => `
      <div class="legend-row">
        <span class="lk"><span class="dot" style="background:${colors[i]}"></span>${labels[i]}</span>
        <span class="lv">${formatBRL(groups[k])}</span>
      </div>
    `).join('');
    },

    renderCategoryChart(opMonthTx) {
        const expenses = opMonthTx.filter(t => t.type === 'expense');
        if (expenses.length === 0) {
            this.showEmpty('chartCategory', 'Nenhuma despesa por categoria neste mês.');
            return;
        }
        this.showCanvas('chartCategory');

        const byCat = {};
        expenses.forEach(t => { byCat[t.category] = (byCat[t.category] || 0) + t.amount; });
        const sorted = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
        const labels = sorted.map(s => s[0]);
        const data = sorted.map(s => s[1]);
        const colors = labels.map((_, i) => ChartTheme.categoryPalette[i % ChartTheme.categoryPalette.length]);

        buildDoughnut('chartCategory', labels, data, colors);
    },

    renderYearCompareChart(currentYear) {
        const years = [currentYear - 1, currentYear];
        $('#yearCompareTag').textContent = `${years[0]} vs ${years[1]}`;
        const months = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''));

        const datasets = years.map((yr, idx) => {
            const yearTx = Store.operational(Store.transactionsForYear(yr));
            const data = Array.from({ length: 12 }, (_, m) => {
                const tx = yearTx.filter(t => Number(t.date.slice(5, 7)) - 1 === m);
                return Math.round(this.net(tx) * 100) / 100;
            });
            return {
                label: String(yr),
                data,
                borderColor: idx === 0 ? ChartTheme.blue : ChartTheme.mint,
                backgroundColor: idx === 0 ? 'rgba(91,158,255,.10)' : 'rgba(47,230,160,.10)',
                fill: false,
            };
        });

        buildLine('chartYearCompare', months, datasets);
    },

    renderAccountBalances() {
        const { list, unassigned } = Store.accountBalances();
        const entries = list
            .filter(x => !x.account.archived || x.balance !== 0)
            .map(x => [x.account.name, x.balance]);
        if (unassigned !== 0) entries.push(['Sem conta vinculada', unassigned]);
        entries.sort((a, b) => b[1] - a[1]);
        const el = $('#accountBalanceList');

        if (entries.length === 0) {
            el.innerHTML = emptyStateHtml('Cadastre suas contas na aba Contas para ver o saldo de cada uma.');
            return;
        }

        const maxAbs = Math.max(...entries.map(([, v]) => Math.abs(v)), 1);
        el.innerHTML = entries.map(([acc, val]) => {
            const pct = Math.max(4, Math.round((Math.abs(val) / maxAbs) * 100));
            const cls = val >= 0 ? 'ok' : 'over';
            return `
      <div class="budget-row">
        <div class="budget-cat">${escapeHtml(acc)}</div>
        <div class="budget-track"><div class="budget-fill ${cls}" style="width:${pct}%"></div></div>
        <div class="budget-vals"><strong class="num">${formatBRL(val)}</strong></div>
      </div>`;
        }).join('');
    },
};

function emptyStateHtml(msg) {
    return `<div class="empty-state">
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="9"/><path d="M9 10h.01M15 10h.01M8 15c1.2 1 2.6 1.5 4 1.5s2.8-.5 4-1.5"/></svg>
    <p>${msg}</p>
  </div>`;
}