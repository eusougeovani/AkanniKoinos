/* ==========================================================================
   CSV IMPORT — parser + categorizador simples para históricos externos.
   Colunas aceitas (nome flexível, ordem livre, separador , ou ;):
     data | date            → aceita AAAA-MM-DD, DD/MM/AAAA ou DD-MM-AAAA
     descricao | description
     categoria | category    (opcional — cai em "Outros" se ausente)
     conta | account | instituicao  (opcional — fica sem conta se ausente)
     valor | amount           (aceita "1.234,56" ou "1234.56"; negativo = despesa)
     tipo | type              (opcional — "receita/entrada" ou "despesa/saida")
   ========================================================================== */

const CsvImport = {
    parsedRows: [],

    init() {
        const dz = $('#dropzone');
        const input = $('#csvFileInput');

        $('#browseBtn').addEventListener('click', () => input.click());
        dz.addEventListener('click', (e) => { if (e.target.id !== 'browseBtn') input.click(); });
        input.addEventListener('change', (e) => { if (e.target.files[0]) this.handleFile(e.target.files[0]); });

        ['dragover', 'dragenter'].forEach(evt => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
        ['dragleave', 'drop'].forEach(evt => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
        dz.addEventListener('drop', (e) => { if (e.dataTransfer.files[0]) this.handleFile(e.dataTransfer.files[0]); });

        $('#cancelImportBtn').addEventListener('click', () => this.reset());
        $('#confirmImportBtn').addEventListener('click', () => this.confirm());
    },

    handleFile(file) {
        if (!file.name.toLowerCase().endsWith('.csv')) {
            toast('Envie um arquivo .csv', 'error');
            return;
        }
        const reader = new FileReader();
        reader.onload = (e) => this.parse(e.target.result);
        reader.readAsText(file, 'UTF-8');
    },

    detectDelimiter(line) {
        return (line.match(/;/g) || []).length > (line.match(/,/g) || []).length ? ';' : ',';
    },

    parseAmount(raw) {
        if (raw == null) return NaN;
        let s = String(raw).trim().replace(/R\$\s?/i, '');
        const negative = /^-/.test(s) || /^\(.*\)$/.test(s);
        s = s.replace(/[()]/g, '').replace(/^-/, '');
        // Formato BR: 1.234,56 → remove milhar, troca vírgula por ponto
        if (/,\d{1,2}$/.test(s)) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else {
            s = s.replace(/,/g, '');
        }
        const n = parseFloat(s);
        return negative ? -Math.abs(n) : n;
    },

    parseDate(raw) {
        if (!raw) return null;
        const s = raw.trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
        let m = s.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
        if (m) return `${m[3]}-${m[2]}-${m[1]}`;
        m = s.match(/^(\d{4})[\/\-](\d{2})[\/\-](\d{2})$/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        return null;
    },

    parse(text) {
        const lines = text.split(/\r?\n/).filter(l => l.trim().length);
        if (lines.length < 2) { toast('Arquivo CSV vazio ou inválido.', 'error'); return; }

        const delim = this.detectDelimiter(lines[0]);
        const header = lines[0].split(delim).map(h => h.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

        const idx = {
            date: header.findIndex(h => ['data', 'date'].includes(h)),
            desc: header.findIndex(h => ['descricao', 'description', 'desc'].includes(h)),
            cat: header.findIndex(h => ['categoria', 'category'].includes(h)),
            account: header.findIndex(h => ['conta', 'account', 'instituicao', 'banco'].includes(h)),
            amount: header.findIndex(h => ['valor', 'amount'].includes(h)),
            type: header.findIndex(h => ['tipo', 'type'].includes(h)),
        };

        if (idx.date === -1 || idx.desc === -1 || idx.amount === -1) {
            toast('CSV precisa ter ao menos: data, descrição e valor.', 'error');
            return;
        }

        const rows = [];
        let okCount = 0, errCount = 0;

        for (let i = 1; i < lines.length; i++) {
            const cols = lines[i].split(delim);
            const dateISO = this.parseDate(cols[idx.date]);
            const description = (cols[idx.desc] || '').trim();
            const amountRaw = this.parseAmount(cols[idx.amount]);
            const category = idx.cat > -1 && cols[idx.cat] ? cols[idx.cat].trim() : 'Outros';
            const account = idx.account > -1 && cols[idx.account] ? cols[idx.account].trim() : null;
            let type = idx.type > -1 && cols[idx.type] ? cols[idx.type].trim().toLowerCase() : null;

            if (!type) {
                type = amountRaw < 0 ? 'expense' : 'income';
            } else if (/receita|entrada|income/.test(type)) {
                type = 'income';
            } else {
                type = 'expense';
            }

            const valid = dateISO && description && !isNaN(amountRaw) && amountRaw !== 0;
            if (valid) okCount++; else errCount++;

            rows.push({
                valid, date: dateISO, description, category, account,
                amount: Math.abs(amountRaw), type,
                expenseType: type === 'expense' ? 'essential' : null,
                paymentMethod: type === 'expense' ? 'Outro' : null,
                status: type === 'expense' ? 'paid' : null,
            });
        }

        this.parsedRows = rows;
        this.renderPreview(rows, okCount, errCount);
    },

    renderPreview(rows, okCount, errCount) {
        $('#impRows').textContent = rows.length;
        $('#impOk').textContent = okCount;
        $('#impErr').textContent = errCount;

        $('#importTableBody').innerHTML = rows.slice(0, 50).map(r => `
      <tr style="${r.valid ? '' : 'opacity:.45;'}">
        <td>${r.date ? formatDateBR(r.date) : '<span style="color:var(--coral)">inválida</span>'}</td>
        <td>${escapeHtml(r.description) || '<span style="color:var(--coral)">vazia</span>'}</td>
        <td>${escapeHtml(r.category)}</td>
        <td>${r.account ? escapeHtml(r.account) : '—'}</td>
        <td>${r.type === 'income' ? 'Receita' : 'Despesa'}</td>
        <td style="text-align:right" class="num">${formatBRL(r.amount)}</td>
      </tr>
    `).join('') + (rows.length > 50 ? `<tr><td colspan="6" style="text-align:center;color:var(--text-tertiary)">+ ${rows.length - 50} linhas não exibidas na prévia</td></tr>` : '');

        $('#importPreview').classList.remove('hidden-block');
    },

    reset() {
        this.parsedRows = [];
        $('#importPreview').classList.add('hidden-block');
        $('#csvFileInput').value = '';
    },

    async confirm() {
        const valid = this.parsedRows.filter(r => r.valid).map(r => {
            const { valid, ...rest } = r;
            return rest;
        });
        if (valid.length === 0) { toast('Nenhuma linha válida para importar.', 'error'); return; }

        const btn = $('#confirmImportBtn');
        setButtonLoading(btn, true, 'Importando…');
        try {
            await Store.bulkImportTransactions(valid);
            toast(`${valid.length} transações importadas.`);
            this.reset();
        } catch (err) {
            console.error(err);
            toast('Erro ao importar CSV.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },
};