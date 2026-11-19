/* ==========================================================================
   ANALYTICS — padrões de gasto: taxa de poupança, gasto médio por dia, fixo × variável,
   categorias (vs. período anterior e vs. média dos últimos 3 meses), dia da semana,
   forma de pagamento, maiores gastos, tendência de 12 meses e destaques em texto.

   Usa só lançamentos operacionais (fora transferências, aportes e pagamentos de fatura),
   pela data do lançamento — compras no cartão contam na data da compra.
   `compute` é uma função pura (testável); `Analytics.render` desenha a tela.
   ========================================================================== */

const WEEKDAYS_PT = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const MONTHS_PT = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const Analytics = {
    range: 'month',

    // ---- datas (UTC, sem surpresas de fuso) -----------------------------------------
    _ymAdd(ym, n) {
        const [y, m] = ym.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1 + n, 1));
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    },
    _lastDay(ym) {
        const [y, m] = ym.split('-').map(Number);
        return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    },
    _days(a, b) {
        const ms = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
        return Math.round((ms(b) - ms(a)) / 86400000);
    },

    // Intervalos do período escolhido e do anterior (mesmo tamanho)
    periods(year, month0, range) {
        const ym = `${year}-${String(month0 + 1).padStart(2, '0')}`;
        if (range === 'year') {
            return {
                cur: { start: `${year}-01-01`, end: `${year}-12-31`, label: `${year}` },
                prev: { start: `${year - 1}-01-01`, end: `${year - 1}-12-31`, label: `${year - 1}` },
            };
        }
        const n = range === '3m' ? 3 : 1;
        const first = this._ymAdd(ym, -(n - 1));
        const pFirst = this._ymAdd(first, -n);
        const lab = (a, b) => (a === b
            ? `${MONTHS_PT[Number(a.slice(5)) - 1]} de ${a.slice(0, 4)}`
            : `${MONTHS_PT[Number(a.slice(5)) - 1]} a ${MONTHS_PT[Number(b.slice(5)) - 1]} de ${b.slice(0, 4)}`);
        return {
            cur: { start: `${first}-01`, end: this._lastDay(ym), label: lab(first, ym) },
            prev: { start: `${pFirst}-01`, end: this._lastDay(this._ymAdd(first, -1)), label: lab(pFirst, this._ymAdd(first, -1)) },
        };
    },

    // ---- cálculo -----------------------------------------------------------------------
    compute(transactions, { year, month0, range = 'month', today }) {
        const ops = transactions.filter(t => !t.source && t.date);
        const inRange = (t, p) => t.date >= p.start && t.date <= p.end;
        const { cur, prev } = this.periods(year, month0, range);
        const sum = (list) => list.reduce((s, t) => s + t.amount, 0);
        const r2 = (n) => Math.round(n * 100) / 100;

        const curTx = ops.filter(t => inRange(t, cur));
        const prevTx = ops.filter(t => inRange(t, prev));
        const exp = curTx.filter(t => t.type === 'expense');
        const inc = curTx.filter(t => t.type === 'income');
        const expense = r2(sum(exp)), income = r2(sum(inc));
        const prevExpense = r2(sum(prevTx.filter(t => t.type === 'expense')));
        const prevIncome = r2(sum(prevTx.filter(t => t.type === 'income')));

        // dias decorridos (período em andamento usa até hoje; futuro não tem média)
        let days = this._days(cur.start, cur.end) + 1;
        if (today && today < cur.start) days = 0;
        else if (today && today >= cur.start && today < cur.end) days = this._days(cur.start, today) + 1;

        // fixo (recorrente) × variável
        const isFixed = (t) => t.expenseType === 'recurring' || !!t.recurringId;
        const fixed = r2(sum(exp.filter(isFixed)));
        const variable = r2(expense - fixed);

        // essencial × não essencial × recorrente
        const byType = { essential: 0, 'non-essential': 0, recurring: 0 };
        exp.forEach(t => { byType[t.expenseType || 'essential'] = (byType[t.expenseType || 'essential'] || 0) + t.amount; });

        // categorias: período, anterior e média mensal dos 3 meses antes (só no modo mês)
        const catSum = (list) => { const m = {}; list.forEach(t => { m[t.category] = (m[t.category] || 0) + t.amount; }); return m; };
        const curCat = catSum(exp);
        const prevCat = catSum(prevTx.filter(t => t.type === 'expense'));
        let avg3 = null;
        if (range === 'month') {
            const ym = cur.start.slice(0, 7);
            const from = `${this._ymAdd(ym, -3)}-01`, to = this._lastDay(this._ymAdd(ym, -1));
            const m3 = catSum(ops.filter(t => t.type === 'expense' && t.date >= from && t.date <= to));
            avg3 = {};
            Object.keys(m3).forEach(k => { avg3[k] = m3[k] / 3; });
        }
        const byCategory = Object.keys(curCat).map(category => {
            const total = r2(curCat[category]);
            const p = r2(prevCat[category] || 0);
            return {
                category, total,
                pct: expense > 0 ? total / expense : 0,
                prevTotal: p,
                delta: p > 0 ? (total - p) / p : null,
                avg3: avg3 && avg3[category] ? r2(avg3[category]) : null,
            };
        }).sort((a, b) => b.total - a.total);

        // dia da semana e forma de pagamento
        const byWeekday = Array(7).fill(0);
        const weekdayCount = Array(7).fill(0);
        exp.forEach(t => {
            const wd = new Date(t.date + 'T00:00:00Z').getUTCDay();
            byWeekday[wd] += t.amount; weekdayCount[wd]++;
        });
        const methods = {};
        exp.forEach(t => { const k = t.cardId ? 'Crédito' : (t.paymentMethod || 'Outro'); methods[k] = (methods[k] || 0) + t.amount; });
        const byMethod = Object.entries(methods).map(([method, total]) => ({ method, total: r2(total) })).sort((a, b) => b.total - a.total);

        const topExpenses = exp.slice().sort((a, b) => b.amount - a.amount).slice(0, 10);

        // tendência: 12 meses até o mês selecionado
        const endYm = cur.end.slice(0, 7);
        const trend = [];
        for (let i = 11; i >= 0; i--) {
            const ym = this._ymAdd(endYm, -i);
            const mt = ops.filter(t => t.date.startsWith(ym));
            const i1 = sum(mt.filter(t => t.type === 'income')), e1 = sum(mt.filter(t => t.type === 'expense'));
            trend.push({ ym, income: r2(i1), expense: r2(e1), net: r2(i1 - e1) });
        }

        const res = {
            period: cur, prevPeriod: prev, days,
            income, expense, net: r2(income - expense), prevIncome, prevExpense,
            savingsRate: income > 0 ? (income - expense) / income : null,
            avgDaily: days > 0 ? r2(expense / days) : null,
            fixed, variable, byType, byCategory, byWeekday, weekdayCount, byMethod, topExpenses, trend,
            txCount: curTx.length,
        };
        res.insights = this.insights(res, { range });
        return res;
    },

    // ---- destaques em texto ---------------------------------------------------------------
    insights(r, { range }) {
        const out = [];
        const brl = (v) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        const pct = (v) => `${Math.round(Math.abs(v) * 100)}%`;
        if (r.txCount === 0) return out;

        if (r.income > 0) {
            if (r.net >= 0) out.push({ tone: 'good', text: `Você guardou ${pct(r.savingsRate)} da renda (${brl(r.net)}).` });
            else out.push({ tone: 'bad', text: `Você gastou ${brl(-r.net)} a mais do que ganhou neste período.` });
        } else if (r.expense > 0) {
            out.push({ tone: 'info', text: `Não há receitas registradas neste período; as despesas somam ${brl(r.expense)}.` });
        }

        // categoria que mais subiu em relação ao período anterior
        const rises = r.byCategory.filter(c => c.delta !== null && c.total - c.prevTotal >= 50 && c.delta >= 0.2)
            .sort((a, b) => (b.total - b.prevTotal) - (a.total - a.prevTotal));
        if (rises[0]) {
            const c = rises[0];
            out.push({ tone: 'warn', text: `${c.category} subiu ${pct(c.delta)} (+${brl(c.total - c.prevTotal)}) em relação ao período anterior.` });
        }
        const falls = r.byCategory.filter(c => c.delta !== null && c.prevTotal - c.total >= 50 && c.delta <= -0.2)
            .sort((a, b) => (a.total - a.prevTotal) - (b.total - b.prevTotal));
        if (falls[0]) {
            const c = falls[0];
            out.push({ tone: 'good', text: `${c.category} caiu ${pct(c.delta)} (−${brl(c.prevTotal - c.total)}) em relação ao período anterior.` });
        }

        // acima da média dos últimos 3 meses (só no modo mês)
        if (range === 'month') {
            const above = r.byCategory.filter(c => c.avg3 && c.total >= c.avg3 * 1.25 && c.total - c.avg3 >= 50)
                .sort((a, b) => (b.total - b.avg3) - (a.total - a.avg3));
            if (above[0]) {
                const c = above[0];
                out.push({ tone: 'warn', text: `${c.category} está ${pct(c.total / c.avg3 - 1)} acima da sua média dos últimos 3 meses (${brl(c.avg3)}).` });
            }
        }

        // dia da semana de maior gasto
        if (r.expense > 0 && r.txCount >= 5) {
            const max = Math.max(...r.byWeekday);
            const wd = r.byWeekday.indexOf(max);
            if (max / r.expense >= 0.25) out.push({ tone: 'info', text: `${WEEKDAYS_PT[wd][0].toUpperCase() + WEEKDAYS_PT[wd].slice(1)} concentra ${pct(max / r.expense)} dos seus gastos.` });
        }

        // não essenciais
        if (r.expense > 0) {
            const ne = r.byType['non-essential'] || 0;
            if (ne / r.expense >= 0.3) out.push({ tone: 'warn', text: `Gastos não essenciais somam ${pct(ne / r.expense)} das despesas (${brl(ne)}).` });
        }

        // maior gasto
        if (r.topExpenses[0] && r.expense > 0 && r.topExpenses[0].amount / r.expense >= 0.15) {
            const t = r.topExpenses[0];
            out.push({ tone: 'info', text: `Maior gasto: ${t.description} (${brl(t.amount)}), ${pct(t.amount / r.expense)} do total.` });
        }
        return out.slice(0, 5);
    },

    // ---- tela ---------------------------------------------------------------------------------
    init() {
        $$('#anRange button').forEach(btn => btn.addEventListener('click', () => {
            this.range = btn.dataset.range;
            this.render();
        }));
    },

    render() {
        if (!$('#view-analytics')) return;
        $$('#anRange button').forEach(b => b.setAttribute('aria-pressed', b.dataset.range === this.range ? 'true' : 'false'));
        const { selectedYear: year, selectedMonth: month0 } = Store.state;
        const r = this.compute(Store.state.transactions, { year, month0, range: this.range, today: todayISO() });
        const brl = formatBRL;

        $('#anSubtitle').textContent = `Período: ${r.period.label} · comparado a ${r.prevPeriod.label}`;
        $('#anSavings').textContent = r.savingsRate === null ? '—' : `${Math.round(r.savingsRate * 100)}%`;
        $('#anSavings').className = 'value num' + (r.savingsRate === null ? '' : r.savingsRate >= 0 ? ' positive' : ' negative');
        $('#anSavingsHint').textContent = r.income > 0 ? `${brl(r.net)} de ${brl(r.income)}` : 'Sem receitas no período';
        $('#anAvgDaily').textContent = r.avgDaily === null ? '—' : brl(r.avgDaily);
        $('#anAvgDailyHint').textContent = r.days > 0 ? `em ${r.days} dia${r.days === 1 ? '' : 's'}` : 'Período futuro';
        const top = r.topExpenses[0];
        $('#anTop').textContent = top ? brl(top.amount) : '—';
        $('#anTopHint').textContent = top ? top.description : 'Sem despesas';
        $('#anFixed').textContent = r.expense > 0 ? `${Math.round(r.fixed / r.expense * 100)}% fixo` : '—';
        $('#anFixedHint').textContent = r.expense > 0 ? `${brl(r.fixed)} fixo · ${brl(r.variable)} variável` : 'Sem despesas';

        // destaques
        const icon = { good: '▲', bad: '▼', warn: '●', info: '◆' };
        const label = { good: 'Positivo', bad: 'Atenção', warn: 'Atenção', info: 'Informação' };
        $('#anInsights').innerHTML = r.insights.length
            ? r.insights.map(i => `<li class="insight ${i.tone}"><span class="ic" aria-hidden="true">${icon[i.tone]}</span><span class="sr-only">${label[i.tone]}: </span>${escapeHtml(i.text)}</li>`).join('')
            : '<li class="insight info"><span class="ic" aria-hidden="true">◆</span>Sem movimentação suficiente neste período para gerar destaques.</li>';

        this.renderCategories(r);
        this.renderMethods(r);
        this.renderTop(r);
        this.renderCharts(r);
    },

    renderCategories(r) {
        const el = $('#anCategories');
        if (!r.byCategory.length) { el.innerHTML = emptyStateHtml('Nenhuma despesa neste período.'); return; }
        const max = r.byCategory[0].total || 1;
        el.innerHTML = r.byCategory.map(c => {
            let delta = '<span class="delta-chip neutral">novo</span>';
            if (c.delta !== null) {
                const up = c.delta > 0.005, down = c.delta < -0.005;
                delta = `<span class="delta-chip ${up ? 'up' : down ? 'down' : 'neutral'}" title="Período anterior: ${formatBRL(c.prevTotal)}">${up ? '▲' : down ? '▼' : '='} ${Math.abs(Math.round(c.delta * 100))}%<span class="sr-only"> em relação ao período anterior</span></span>`;
            } else if (c.prevTotal === 0 && r.prevExpense === 0) delta = '<span class="delta-chip neutral">—</span>';
            return `
      <li class="cat-row">
        <div class="cat-top"><strong>${escapeHtml(c.category)}</strong>${delta}<span class="num">${formatBRL(c.total)}</span></div>
        <div class="cat-bar" role="presentation"><i style="width:${Math.max(2, Math.round(c.total / max * 100))}%"></i></div>
        <div class="cat-sub">${Math.round(c.pct * 100)}% das despesas${c.avg3 ? ` · média 3 meses ${formatBRL(c.avg3)}` : ''}</div>
      </li>`;
        }).join('');
    },

    renderMethods(r) {
        const el = $('#anMethods');
        if (!r.byMethod.length) { el.innerHTML = emptyStateHtml('Sem despesas neste período.'); return; }
        el.innerHTML = r.byMethod.map(m => `
      <div class="legend-row"><span class="lk">${escapeHtml(m.method)}</span><span class="lv">${formatBRL(m.total)} · ${Math.round(m.total / (r.expense || 1) * 100)}%</span></div>`).join('');
    },

    renderTop(r) {
        const body = $('#anTopBody');
        body.innerHTML = r.topExpenses.length ? r.topExpenses.map(t => `
      <tr>
        <td>${formatDateBR(t.date)}</td>
        <td><strong>${escapeHtml(t.description)}</strong></td>
        <td>${escapeHtml(t.category)}</td>
        <td class="amount-cell num expense">- ${formatBRL(t.amount)}</td>
      </tr>`).join('') : `<tr><td colspan="4" style="text-align:center; padding:28px; color:var(--text-tertiary)">Nenhuma despesa neste período.</td></tr>`;
    },

    renderCharts(r) {
        if (typeof Chart === 'undefined' || !$('#chartAnTrend')) return;
        const labels = r.trend.map(t => new Date(Number(t.ym.slice(0, 4)), Number(t.ym.slice(5)) - 1, 1).toLocaleDateString('pt-BR', { month: 'short' }).replace('.', ''));
        buildBar('chartAnTrend', labels, [
            { label: 'Receitas', data: r.trend.map(t => t.income), backgroundColor: ChartTheme.mint, borderRadius: 4 },
            { label: 'Despesas', data: r.trend.map(t => t.expense), backgroundColor: ChartTheme.coral, borderRadius: 4 },
        ]);
        buildBar('chartAnWeekday', WEEKDAYS_SHORT, [
            { label: 'Despesas', data: r.byWeekday.map(v => Math.round(v * 100) / 100), backgroundColor: ChartTheme.blue, borderRadius: 4 },
        ]);
        // alternativa em texto para leitores de tela
        const bestM = r.trend.slice().sort((a, b) => b.expense - a.expense)[0];
        $('#anTrendText').textContent = `Gráfico de barras: receitas e despesas dos últimos 12 meses. Mês de maior despesa: ${bestM ? bestM.ym + ', ' + formatBRL(bestM.expense) : 'sem dados'}.`;
        const maxWd = Math.max(...r.byWeekday);
        $('#anWeekdayText').textContent = maxWd > 0
            ? `Gráfico de barras: despesas por dia da semana. Maior gasto na ${WEEKDAYS_PT[r.byWeekday.indexOf(maxWd)]}, ${formatBRL(maxWd)}.`
            : 'Gráfico de barras: sem despesas no período.';
    },
};