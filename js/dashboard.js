/* ==========================================================================
   DASHBOARD — cards de estatística e gráficos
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

    render() {
        const { transactions } = Store.state;
        const y = Store.state.selectedYear, m = Store.state.selectedMonth;
        const monthTx = Store.transactionsForMonth(y, m);

        this.renderStats(transactions, monthTx);
        this.renderEvolutionChart(transactions);
        this.renderExpenseTypeChart(monthTx);
        this.renderCategoryChart(monthTx);
        this.renderYearCompareChart(transactions, y);
        this.renderAccountBalances();
    },

    renderStats(allTx, monthTx) {
        const globalBalance = allTx.reduce((sum, t) => sum + (t.type === 'income' ? t.amount : -t.amount), 0);
        const income = monthTx.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
        const expense = monthTx.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
        const monthBalance = income - expense;
        const vault = Store.vaultBalance();

        $('#statGlobalBalance').textContent = formatBRL(globalBalance);
        $('#statGlobalBalance').className = 'value num' + (globalBalance >= 0 ? ' positive' : ' negative');

        $('#statMonthBalance').textContent = formatBRL(monthBalance);
        $('#statMonthBalance').className = 'value num' + (monthBalance >= 0 ? ' positive' : ' negative');

        $('#statIncome').textContent = formatBRL(income);
        $('#statExpense').textContent = formatBRL(expense);
        $('#statVault').textContent = formatBRL(vault);

        // Delta vs mês anterior
        const prevDate = new Date(Store.state.selectedYear, Store.state.selectedMonth - 1, 1);
        const prevTx = Store.transactionsForMonth(prevDate.getFullYear(), prevDate.getMonth());
        const prevBalance = prevTx.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
        const diff = monthBalance - prevBalance;
        const deltaEl = $('#statMonthDelta');
        if (prevTx.length === 0) {
            deltaEl.textContent = 'Sem dados do mês anterior';
        } else {
            const arrow = diff >= 0 ? '↑' : '↓';
            deltaEl.textContent = `${arrow} ${formatBRL(Math.abs(diff))} vs. mês anterior`;
            deltaEl.style.color = diff >= 0 ? 'var(--mint)' : 'var(--coral)';
        }

        // Sparkline do saldo global — últimos 12 meses acumulados
        const points = [];
        const base = new Date(Store.state.selectedYear, Store.state.selectedMonth, 1);
        let running = 0;
        const olderTx = allTx.filter(t => new Date(t.date) < new Date(base.getFullYear(), base.getMonth() - 11, 1));
        running = olderTx.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
        for (let i = 11; i >= 0; i--) {
            const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
            const mtx = Store.transactionsForMonth(d.getFullYear(), d.getMonth());
            running += mtx.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
            points.push(running);
        }
        drawSparkline('sparkGlobal', points, globalBalance >= 0 ? ChartTheme.mint : ChartTheme.coral);
    },

    renderEvolutionChart(allTx) {
        const base = new Date(Store.state.selectedYear, Store.state.selectedMonth, 1);
        const labels = [], balances = [];
        let running = allTx
            .filter(t => new Date(t.date) < new Date(base.getFullYear(), base.getMonth() - 11, 1))
            .reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);

        for (let i = 11; i >= 0; i--) {
            const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
            const mtx = Store.transactionsForMonth(d.getFullYear(), d.getMonth());
            running += mtx.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0);
            labels.push(d.toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''));
            balances.push(Math.round(running * 100) / 100);
        }

        buildLine('chartEvolution', labels, [{
            label: 'Saldo acumulado',
            data: balances,
            borderColor: ChartTheme.mint,
            backgroundColor: 'rgba(47,230,160,.12)',
            fill: true,
        }]);
    },

    renderExpenseTypeChart(monthTx) {
        const expenses = monthTx.filter(t => t.type === 'expense');
        const groups = { essential: 0, 'non-essential': 0, recurring: 0 };
        expenses.forEach(t => { groups[t.expenseType || 'essential'] += t.amount; });

        const labels = Object.keys(groups).map(k => EXPENSE_TYPE_LABELS[k]);
        const data = Object.values(groups);
        const colors = Object.keys(groups).map(k => EXPENSE_TYPE_COLORS[k]);

        const total = data.reduce((a, b) => a + b, 0);
        const wrap = $('#chartExpenseType').closest('.chart-wrap');
        const legend = $('#legendExpenseType');

        if (total === 0) {
            wrap.innerHTML = emptyStateHtml('Nenhuma despesa neste mês.');
            legend.innerHTML = '';
            return;
        }
        if (!$('#chartExpenseType')) { wrap.innerHTML = '<canvas id="chartExpenseType"></canvas>'; }
        buildDoughnut('chartExpenseType', labels, data, colors);

        legend.innerHTML = Object.keys(groups).map((k, i) => `
      <div class="legend-row">
        <span class="lk"><span class="dot" style="background:${colors[i]}"></span>${labels[i]}</span>
        <span class="lv">${formatBRL(groups[k])}</span>
      </div>
    `).join('');
    },

    renderCategoryChart(monthTx) {
        const expenses = monthTx.filter(t => t.type === 'expense');
        const wrap = $('#chartCategory').closest('.chart-wrap');
        if (expenses.length === 0) {
            wrap.innerHTML = emptyStateHtml('Nenhuma despesa por categoria neste mês.');
            return;
        }
        if (!$('#chartCategory')) { wrap.innerHTML = '<canvas id="chartCategory"></canvas>'; }

        const byCat = {};
        expenses.forEach(t => { byCat[t.category] = (byCat[t.category] || 0) + t.amount; });
        const sorted = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
        const labels = sorted.map(s => s[0]);
        const data = sorted.map(s => s[1]);
        const colors = labels.map((_, i) => ChartTheme.categoryPalette[i % ChartTheme.categoryPalette.length]);

        buildDoughnut('chartCategory', labels, data, colors);
    },

    renderYearCompareChart(allTx, currentYear) {
        const years = [currentYear - 1, currentYear];
        $('#yearCompareTag').textContent = `${years[0]} vs ${years[1]}`;
        const months = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''));

        const datasets = years.map((yr, idx) => {
            const data = Array.from({ length: 12 }, (_, m) => {
                const tx = Store.transactionsForYear(yr).filter(t => Number(t.date.slice(5, 7)) - 1 === m);
                return Math.round(tx.reduce((s, t) => s + (t.type === 'income' ? t.amount : -t.amount), 0) * 100) / 100;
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
        const map = Store.balanceByAccount();
        const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
        const list = $('#accountBalanceList');

        if (entries.length === 0) {
            list.innerHTML = emptyStateHtml('Nenhuma transação com conta/instituição informada ainda.');
            return;
        }

        const maxAbs = Math.max(...entries.map(([, v]) => Math.abs(v)), 1);
        list.innerHTML = entries.map(([acc, val]) => {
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