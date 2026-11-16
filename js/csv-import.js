/* ==========================================================================
   CSV IMPORT — parser + categorizador simples para históricos externos.
   Colunas aceitas (nome flexível, ordem livre, separador , ou ;):
     data | date            → aceita AAAA-MM-DD, DD/MM/AAAA ou DD-MM-AAAA
     descricao | description
     categoria | category    (opcional — cai em "Outros" se ausente)
     conta | account | instituicao  (opcional — fica sem conta se ausente)
     valor | amount           (aceita "1.234,56" ou "1234.56"; negativo = despesa)
     tipo | type              (opcional — "receita/entrada" ou "despesa/saida")

   Robustez:
   - Campos entre aspas (inclusive com vírgula/ponto e vírgula dentro) e aspas escapadas ("").
   - Encoding: tenta UTF-8; se o arquivo não for válido, lê como Windows-1252
     (padrão de muitos extratos de banco).
   - Duplicadas: linhas idênticas (data + valor + tipo + descrição) a transações que
     já existem são marcadas e NÃO são importadas — reimportar o mesmo extrato não duplica.
     Linhas repetidas dentro do próprio arquivo continuam valendo (dois cafés iguais no mesmo dia).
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
        reader.onload = (e) => this.parse(this.decodeBuffer(e.target.result));
        reader.readAsArrayBuffer(file);
    },

    decodeBuffer(buf) {
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        } catch (e) {
            text = new TextDecoder('windows-1252').decode(buf);
        }
        return text.replace(/^\uFEFF/, ''); // remove BOM
    },

    detectDelimiter(line) {
        return (line.match(/;/g) || []).length > (line.match(/,/g) || []).length ? ';' : ',';
    },

    // Parser CSV (RFC 4180 simplificado): respeita aspas, delimitador e quebras de linha dentro de aspas
    parseCsv(text, delim) {
        const rows = [];
        let row = [], field = '', inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { field += '"'; i++; }
                    else inQuotes = false;
                } else {
                    field += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === delim) {
                row.push(field); field = '';
            } else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                row.push(field); field = '';
                rows.push(row); row = [];
            } else {
                field += ch;
            }
        }
        if (field.length || row.length) { row.push(field); rows.push(row); }
        return rows.filter(r => r.some(c => c.trim().length));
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

    dupKey(date, amount, type, description) {
        const cents = Math.round(Math.abs(amount) * 100);
        const desc = String(description).toLowerCase().replace(/\s+/g, ' ').trim();
        return `${date}|${cents}|${type}|${desc}`;
    },

    parse(text) {
        const firstLine = text.split(/\r?\n/, 1)[0] || '';
        const delim = this.detectDelimiter(firstLine);
        const table = this.parseCsv(text, delim);
        if (table.length < 2) { toast('Arquivo CSV vazio ou inválido.', 'error'); return; }

        const header = table[0].map(h => h.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));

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

        // Quantas vezes cada transação já existe no banco (para detectar reimportação)
        const existing = {};
        Store.state.transactions.forEach(t => {
            if (!t.date) return;
            const k = this.dupKey(t.date, t.amount, t.type, t.description || '');
            existing[k] = (existing[k] || 0) + 1;
        });
        const seen = {};

        const rows = [];
        let okCount = 0, errCount = 0, dupCount = 0;

        for (let i = 1; i < table.length; i++) {
            const cols = table[i];
            const dateISO = this.parseDate(cols[idx.date]);
            const description = (cols[idx.desc] || '').trim();
            const amountRaw = this.parseAmount(cols[idx.amount]);
            const category = idx.cat > -1 && cols[idx.cat] && cols[idx.cat].trim() ? cols[idx.cat].trim() : 'Outros';
            const account = idx.account > -1 && cols[idx.account] && cols[idx.account].trim() ? cols[idx.account].trim() : null;
            let type = idx.type > -1 && cols[idx.type] ? cols[idx.type].trim().toLowerCase() : null;

            if (!type) {
                type = amountRaw < 0 ? 'expense' : 'income';
            } else if (/receita|entrada|income/.test(type)) {
                type = 'income';
            } else {
                type = 'expense';
            }

            const valid = !!(dateISO && description && !isNaN(amountRaw) && amountRaw !== 0);
            let dup = false;
            if (valid) {
                const k = this.dupKey(dateISO, amountRaw, type, description);
                seen[k] = (seen[k] || 0) + 1;
                dup = seen[k] <= (existing[k] || 0);
            }

            if (!valid) errCount++;
            else if (dup) dupCount++;
            else okCount++;

            rows.push({
                valid, dup, date: dateISO, description, category, account,
                amount: Math.abs(amountRaw), type,
                expenseType: type === 'expense' ? 'essential' : null,
                paymentMethod: type === 'expense' ? 'Outro' : null,
                status: type === 'expense' ? 'paid' : null,
            });
        }

        this.parsedRows = rows;
        this.renderPreview(rows, okCount, errCount);
        if (dupCount > 0) {
            toast(`${dupCount} linha${dupCount === 1 ? '' : 's'} já existente${dupCount === 1 ? '' : 's'} será${dupCount === 1 ? '' : 'ão'} ignorada${dupCount === 1 ? '' : 's'}.`);
        }
    },

    renderPreview(rows, okCount, errCount) {
        $('#impRows').textContent = rows.length;
        $('#impOk').textContent = okCount;
        $('#impErr').textContent = errCount;

        $('#importTableBody').innerHTML = rows.slice(0, 50).map(r => `
      <tr style="${r.valid && !r.dup ? '' : 'opacity:.45;'}">
        <td>${r.date ? formatDateBR(r.date) : '<span style="color:var(--coral)">inválida</span>'}</td>
        <td>${escapeHtml(r.description) || '<span style="color:var(--coral)">vazia</span>'}${r.dup ? ' <span style="color:var(--amber)">· já existe</span>' : ''}</td>
        <td>${escapeHtml(r.category)}</td>
        <td>${r.account ? escapeHtml(r.account) + (Store.accountIdByName(r.account) ? '' : ' <span style="color:var(--amber)">· nova</span>') : '—'}</td>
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
        const importable = this.parsedRows.filter(r => r.valid && !r.dup).map(r => {
            const { valid, dup, ...rest } = r;
            return rest;
        });
        if (importable.length === 0) { toast('Nenhuma linha nova para importar.', 'error'); return; }

        const btn = $('#confirmImportBtn');
        setButtonLoading(btn, true, 'Importando…');
        try {
            // Contas citadas no CSV: usa as existentes (por nome) e cria as que ainda não existem
            const names = importable.map(r => r.account).filter(Boolean);
            const newKeys = new Set(names.filter(n => !Store.accountIdByName(n)).map(n => Store.accountKey(n)));
            const idMap = await Store.ensureAccounts(names);
            importable.forEach(r => {
                r.accountId = r.account ? (idMap[Store.accountKey(r.account)] || null) : null;
                r.account = null;
            });
            await Store.bulkImportTransactions(importable);
            toast(`${importable.length} transações importadas` + (newKeys.size ? ` · ${newKeys.size} conta${newKeys.size === 1 ? '' : 's'} nova${newKeys.size === 1 ? '' : 's'} criada${newKeys.size === 1 ? '' : 's'}.` : '.'));
            this.reset();
        } catch (err) {
            console.error(err);
            toast('Erro ao importar CSV.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },
};
