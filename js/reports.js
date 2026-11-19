/* ==========================================================================
   REPORTS — geração de extratos em PDF (mês atual / ano completo)
   ========================================================================== */

const Reports = {
    init() {
        $('#exportMonthBtn').addEventListener('click', () => this.safely(() => this.exportMonth()));
        $('#exportYearBtn').addEventListener('click', () => this.safely(() => this.exportYear()));
    },

    monthName(m) {
        return new Date(2000, m, 1).toLocaleDateString('pt-BR', { month: 'long' });
    },

    addHeader(doc, title, subtitle) {
        doc.setFillColor(10, 14, 19);
        doc.rect(0, 0, doc.internal.pageSize.getWidth(), 34, 'F');
        doc.setTextColor(47, 230, 160);
        doc.setFontSize(16);
        doc.text('Akanni Koinos', 14, 15);
        doc.setTextColor(230, 235, 240);
        doc.setFontSize(11);
        doc.text(title, 14, 24);
        doc.setTextColor(150, 160, 170);
        doc.setFontSize(9);
        doc.text(subtitle, 14, 30);
        doc.setTextColor(0, 0, 0);
    },

    async safely(fn) {
        try { await fn(); } catch (err) { console.error(err); toast('Não foi possível gerar o PDF.', 'error'); }
    },

    async exportMonth() {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();
        const y = Store.state.selectedYear, m = Store.state.selectedMonth;
        const key = monthKey(y, m);
        const last = new Date(y, m + 1, 0).getDate();
        const tx = (await Store.rangeTransactions(`${key}-01`, `${key}-${String(last).padStart(2, '0')}`)).sort((a, b) => a.date.localeCompare(b.date));

        this.addHeader(doc, `Extrato — ${this.monthName(m)} de ${y}`, `Gerado em ${new Date().toLocaleDateString('pt-BR')}`);

        // Entradas/saídas reais: aportes e resgates de metas/cofres aparecem à parte
        const op = Store.operational(tx);
        const income = op.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
        const expense = op.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
        const saved = tx.filter(t => t.source && (t.source.type === 'goal' || t.source.type === 'vault')).reduce((s, t) => s + (t.type === 'expense' ? t.amount : -t.amount), 0);

        doc.setFontSize(10);
        doc.text(`Entradas: ${formatBRL(income)}`, 14, 44);
        doc.text(`Saídas: ${formatBRL(expense)}`, 14, 50);
        doc.text(`Saldo do mês: ${formatBRL(income - expense)}`, 14, 56);
        doc.text(`Guardado em metas/cofres (líquido): ${formatBRL(saved)}`, 14, 62);

        doc.autoTable({
            startY: 70,
            head: [['Data', 'Descrição', 'Categoria', 'Conta', 'Método', 'Status', 'Valor']],
            body: tx.map(t => [
                formatDateBR(t.date),
                t.description,
                t.category,
                Store.accountName(t) || '—',
                t.paymentMethod || '—',
                t.type === 'expense' ? (t.status === 'paid' ? 'Pago' : 'Pendente') : 'Recebido',
                `${t.type === 'income' ? '+' : '-'} ${formatBRL(t.amount)}`,
            ]),
            styles: { fontSize: 8 },
            headStyles: { fillColor: [23, 29, 37], textColor: [230, 235, 240] },
            alternateRowStyles: { fillColor: [246, 248, 250] },
        });

        if (tx.length === 0) {
            doc.setFontSize(10);
            doc.text('Nenhuma transação neste período.', 14, 76);
        }

        doc.save(`akanni-koinos_extrato_${y}-${String(m + 1).padStart(2, '0')}.pdf`);
        toast('PDF do mês gerado.');
    },

    async exportYear() {
        const { jsPDF } = window.jspdf;
        const doc = new jsPDF();
        const y = Store.state.selectedYear;
        const tx = await Store.rangeTransactions(`${y}-01-01`, `${y}-12-31`);

        this.addHeader(doc, `Extrato anual — ${y}`, `Gerado em ${new Date().toLocaleDateString('pt-BR')}`);

        const monthlyRows = Array.from({ length: 12 }, (_, m) => {
            const mtx = Store.operational(tx).filter(t => Number(t.date.slice(5, 7)) - 1 === m);
            const income = mtx.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
            const expense = mtx.filter(t => t.type === 'expense').reduce((s, t) => s + t.amount, 0);
            return [this.monthName(m), formatBRL(income), formatBRL(expense), formatBRL(income - expense)];
        });

        doc.autoTable({
            startY: 44,
            head: [['Mês', 'Entradas', 'Saídas', 'Saldo']],
            body: monthlyRows,
            styles: { fontSize: 8.5 },
            headStyles: { fillColor: [23, 29, 37], textColor: [230, 235, 240] },
            alternateRowStyles: { fillColor: [246, 248, 250] },
        });

        const byCat = {};
        Store.operational(tx).filter(t => t.type === 'expense').forEach(t => { byCat[t.category] = (byCat[t.category] || 0) + t.amount; });
        const catRows = Object.entries(byCat).sort((a, b) => b[1] - a[1]).map(([c, v]) => [c, formatBRL(v)]);

        doc.autoTable({
            startY: doc.lastAutoTable.finalY + 10,
            head: [['Categoria (despesas do ano)', 'Total']],
            body: catRows.length ? catRows : [['Sem despesas registradas', '—']],
            styles: { fontSize: 8.5 },
            headStyles: { fillColor: [23, 29, 37], textColor: [230, 235, 240] },
            alternateRowStyles: { fillColor: [246, 248, 250] },
        });

        const byAccount = {};
        tx.forEach(t => {
            const acc = Store.accountName(t) || 'Sem conta';
            byAccount[acc] = (byAccount[acc] || 0) + (t.type === 'income' ? t.amount : -t.amount);
        });
        const accRows = Object.entries(byAccount).sort((a, b) => b[1] - a[1]).map(([a, v]) => [a, formatBRL(v)]);

        doc.autoTable({
            startY: doc.lastAutoTable.finalY + 10,
            head: [['Conta / instituição (movimentação do ano)', 'Saldo']],
            body: accRows.length ? accRows : [['Sem contas informadas', '—']],
            styles: { fontSize: 8.5 },
            headStyles: { fillColor: [23, 29, 37], textColor: [230, 235, 240] },
            alternateRowStyles: { fillColor: [246, 248, 250] },
        });

        doc.save(`akanni-koinos_extrato_anual_${y}.pdf`);
        toast('PDF anual gerado.');
    },
};