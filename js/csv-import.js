/* ==========================================================================
   IMPORT — extratos em CSV ou OFX.

   CSV  (colunas livres, separador , ou ;):
     data | date            → AAAA-MM-DD, DD/MM/AAAA ou DD-MM-AAAA
     descricao | description
     categoria | category    (opcional — cai em "Outros"; se não houver, sugere pelo histórico)
     conta | account | instituicao | banco  (opcional — usa/cria a conta com esse nome)
     valor | amount           ("1.234,56" ou "1234.56"; negativo = despesa)
     tipo | type              (opcional — "receita/entrada" ou "despesa/saida")

   OFX  (extrato de banco ou fatura de cartão — veja ofx.js):
     escolha o destino (conta ou cartão); o app lembra o vínculo da próxima vez.
     Em cartão, vira compra na fatura certa; créditos/pagamentos são ignorados
     (a fatura é paga pela aba Cartões). Se os sinais vierem invertidos, use "Inverter sinais".

   Robustez:
   - CSV: campos entre aspas, aspas escapadas, quebras de linha dentro de aspas.
   - Encoding: tenta UTF-8; se inválido, lê como Windows-1252 (comum em extratos de banco).
   - Duplicadas: o intervalo de datas do arquivo é conferido no banco (inclusive meses antigos),
     pelo ID da transação (OFX) ou por data + valor + tipo + descrição. Linhas repetidas dentro do
     próprio arquivo continuam valendo (dois cafés iguais no mesmo dia).
   ========================================================================== */

const CsvImport = {
    mode: null,          // 'csv' | 'ofx'
    parsedRows: [],
    ofx: null,           // { statement, known, existing, org }

    init() {
        const dz = $('#dropzone');
        const input = $('#csvFileInput');

        $('#browseBtn').addEventListener('click', () => input.click());
        dz.addEventListener('click', (e) => { if (e.target.id !== 'browseBtn') input.click(); });
        dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
        input.addEventListener('change', (e) => { if (e.target.files[0]) this.handleFile(e.target.files[0]); });

        ['dragover', 'dragenter'].forEach(evt => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
        ['dragleave', 'drop'].forEach(evt => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
        dz.addEventListener('drop', (e) => { if (e.dataTransfer.files[0]) this.handleFile(e.dataTransfer.files[0]); });

        $('#importTarget').addEventListener('change', () => this.rebuildOfx());
        $('#importInvert').addEventListener('change', () => this.rebuildOfx());
        $('#cancelImportBtn').addEventListener('click', () => this.reset());
        $('#confirmImportBtn').addEventListener('click', () => this.confirm());
    },

    handleFile(file) {
        const name = file.name.toLowerCase();
        const kind = name.endsWith('.csv') ? 'csv' : (name.endsWith('.ofx') || name.endsWith('.qfx')) ? 'ofx' : null;
        if (!kind) { toast('Envie um arquivo .csv ou .ofx', 'error'); return; }
        const reader = new FileReader();
        reader.onload = (e) => {
            const text = this.decodeBuffer(e.target.result);
            (kind === 'ofx' ? this.parseOfx(text) : this.parse(text))
                .catch(err => { console.error(err); toast('Não foi possível ler o arquivo.', 'error'); });
        };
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

    // ---- utilidades compartilhadas ------------------------------------------------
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

    // Quantas vezes cada transação já existe + IDs de importação já usados (busca o intervalo no banco)
    async loadKnown(dates) {
        const list = dates.filter(Boolean).sort();
        const known = list.length ? await Store.rangeTransactions(list[0], list[list.length - 1]) : [];
        const counts = {}, importIds = new Set();
        known.forEach(t => {
            if (!t.date) return;
            const k = this.dupKey(t.date, t.amount, t.type, t.description || '');
            counts[k] = (counts[k] || 0) + 1;
            if (t.importId) importIds.add(t.importId);
        });
        return { counts, importIds };
    },

    // ---- CSV ----------------------------------------------------------------------
    async parse(text) {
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

        const { counts: existing } = await this.loadKnown(table.slice(1).map(r => this.parseDate(r[idx.date])));
        const seen = {};
        const rows = [];
        let okCount = 0, errCount = 0, dupCount = 0;

        for (let i = 1; i < table.length; i++) {
            const cols = table[i];
            const dateISO = this.parseDate(cols[idx.date]);
            const description = (cols[idx.desc] || '').trim();
            const amountRaw = this.parseAmount(cols[idx.amount]);
            const catGiven = idx.cat > -1 && cols[idx.cat] && cols[idx.cat].trim() ? cols[idx.cat].trim() : null;
            const category = catGiven || Store.guessCategory(description) || 'Outros';
            const account = idx.account > -1 && cols[idx.account] && cols[idx.account].trim() ? cols[idx.account].trim() : null;
            let type = idx.type > -1 && cols[idx.type] ? cols[idx.type].trim().toLowerCase() : null;

            if (!type) type = amountRaw < 0 ? 'expense' : 'income';
            else if (/receita|entrada|income/.test(type)) type = 'income';
            else type = 'expense';

            const valid = !!(dateISO && description && !isNaN(amountRaw) && amountRaw !== 0);
            let dup = false;
            if (valid) {
                const k = this.dupKey(dateISO, amountRaw, type, description);
                seen[k] = (seen[k] || 0) + 1;
                dup = seen[k] <= (existing[k] || 0);
            }
            if (!valid) errCount++; else if (dup) dupCount++; else okCount++;

            rows.push({
                valid, dup, date: dateISO, description, category, account,
                amount: Math.abs(amountRaw), type,
                expenseType: type === 'expense' ? 'essential' : null,
                paymentMethod: type === 'expense' ? 'Outro' : null,
                status: type === 'expense' ? 'paid' : null,
            });
        }

        this.mode = 'csv';
        this.ofx = null;
        this.parsedRows = rows;
        $('#importOfxBox').classList.add('hidden-block');
        this.renderPreview(rows, okCount, errCount);
        if (dupCount > 0) {
            toast(`${dupCount} linha${dupCount === 1 ? '' : 's'} já existente${dupCount === 1 ? '' : 's'} será${dupCount === 1 ? '' : 'ão'} ignorada${dupCount === 1 ? '' : 's'}.`);
        }
    },

    // ---- OFX ----------------------------------------------------------------------
    async parseOfx(text) {
        const res = Ofx.parse(text);
        if (!res.ok || !res.statements.length || !res.statements.some(s => s.transactions.length)) {
            toast('Não encontrei lançamentos nesse arquivo OFX.', 'error');
            return;
        }
        const stmt = res.statements.find(s => s.transactions.length) || res.statements[0];
        if (res.statements.filter(s => s.transactions.length).length > 1) {
            toast('O arquivo tem mais de uma conta; importando a primeira. Envie o arquivo de cada conta separadamente.');
        }

        const known = await this.loadKnown(stmt.transactions.map(t => t.date));
        this.ofx = { statement: stmt, org: res.org, known };
        this.mode = 'ofx';

        // destino: conta/cartão já vinculado a este número de conta; senão o usuário escolhe
        const accounts = Store.state.accounts.filter(a => !a.archived);
        const cards = Store.state.cards.filter(c => !c.archived);
        const opt = (v, label) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`;
        $('#importTarget').innerHTML = opt('', 'Escolha o destino…')
            + accounts.map(a => opt('acc:' + a.id, a.name)).join('')
            + cards.map(c => opt('card:' + c.id, 'Cartão ' + c.name)).join('')
            + opt('none', 'Sem conta específica');
        const linkedAcc = accounts.find(a => (a.ofxIds || []).includes(stmt.key));
        const linkedCard = cards.find(c => (c.ofxIds || []).includes(stmt.key));
        $('#importTarget').value = linkedAcc ? 'acc:' + linkedAcc.id : linkedCard ? 'card:' + linkedCard.id : '';

        // Extrato de cartão: a maioria dos bancos exporta compras como valor negativo; alguns invertem
        const pos = stmt.transactions.filter(t => t.amount > 0).length;
        const neg = stmt.transactions.filter(t => t.amount < 0).length;
        $('#importInvert').checked = stmt.kind === 'card' && pos > neg;

        $('#importOfxInfo').textContent = `${res.org ? res.org + ' · ' : ''}${stmt.kind === 'card' ? 'Cartão' : 'Conta'} ${stmt.acctId ? '…' + stmt.acctId.slice(-4) : ''} · ${stmt.transactions.length} lançamentos`;
        $('#importOfxBox').classList.remove('hidden-block');
        this.rebuildOfx();
    },

    // Reaplica destino e sinais sobre os lançamentos lidos
    rebuildOfx() {
        if (this.mode !== 'ofx' || !this.ofx) return;
        const { statement: stmt, known } = this.ofx;
        const target = $('#importTarget').value;
        const toCard = target.startsWith('card:');
        const invert = $('#importInvert').checked;
        const targetName = this.targetName(target);

        const seen = {};
        const rows = [];
        let okCount = 0, errCount = 0, dupCount = 0, skipCount = 0;

        stmt.transactions.forEach(t => {
            const signed = invert ? -t.amount : t.amount;
            const valid = !!(t.date && t.description && !isNaN(signed) && signed !== 0);
            const type = signed < 0 ? 'expense' : 'income';
            const importId = t.fitId ? `ofx:${stmt.key}:${t.fitId}` : null;
            let skip = false, dup = false;
            if (valid) {
                if (toCard && signed > 0) skip = true; // pagamento de fatura / estorno: fora da fatura
                if (!skip) {
                    const k = this.dupKey(t.date, signed, type, t.description);
                    seen[k] = (seen[k] || 0) + 1;
                    dup = (importId && known.importIds.has(importId)) || seen[k] <= (known.counts[k] || 0);
                }
            }
            if (!valid) errCount++; else if (skip) skipCount++; else if (dup) dupCount++; else okCount++;

            rows.push({
                valid, dup, skip, date: t.date, description: t.description,
                category: Store.guessCategory(t.description) || 'Outros',
                account: targetName, amount: Math.abs(signed), type, importId,
            });
        });

        this.parsedRows = rows;
        const notes = [];
        if (skipCount) notes.push(`${skipCount} crédito${skipCount === 1 ? '' : 's'}/pagamento${skipCount === 1 ? '' : 's'} ignorado${skipCount === 1 ? '' : 's'}`);
        if (dupCount) notes.push(`${dupCount} já existente${dupCount === 1 ? '' : 's'}`);
        $('#importOfxNotes').textContent = notes.join(' · ');
        this.renderPreview(rows, okCount, errCount);
    },

    targetName(target) {
        if (target.startsWith('acc:')) { const a = Store.state.accounts.find(x => x.id === target.slice(4)); return a ? a.name : ''; }
        if (target.startsWith('card:')) { const c = Store.cardById(target.slice(5)); return c ? 'Cartão ' + c.name : ''; }
        return '';
    },

    // ---- Prévia / confirmação --------------------------------------------------------
    renderPreview(rows, okCount, errCount) {
        $('#impRows').textContent = rows.length;
        $('#impOk').textContent = okCount;
        $('#impErr').textContent = errCount;

        const tag = (txt, color) => ` <span style="color:var(--${color})">· ${txt}</span>`;
        $('#importTableBody').innerHTML = rows.slice(0, 50).map(r => {
            const faded = !r.valid || r.dup || r.skip;
            let acct = '—';
            if (r.account) {
                acct = escapeHtml(r.account) + (this.mode === 'csv' && !Store.accountIdByName(r.account) ? tag('nova', 'amber') : '');
            }
            return `
      <tr style="${faded ? 'opacity:.55;' : ''}">
        <td>${r.date ? formatDateBR(r.date) : '<span style="color:var(--coral)">inválida</span>'}</td>
        <td>${escapeHtml(r.description) || '<span style="color:var(--coral)">vazia</span>'}${r.dup ? tag('já existe', 'amber') : ''}${r.skip ? tag('ignorada (crédito)', 'amber') : ''}</td>
        <td>${escapeHtml(r.category)}</td>
        <td>${acct}</td>
        <td>${r.type === 'income' ? 'Receita' : 'Despesa'}</td>
        <td style="text-align:right" class="num">${formatBRL(r.amount)}</td>
      </tr>`;
        }).join('') + (rows.length > 50 ? `<tr><td colspan="6" style="text-align:center;color:var(--text-tertiary)">+ ${rows.length - 50} linhas não exibidas na prévia</td></tr>` : '');

        $('#importPreview').classList.remove('hidden-block');
    },

    reset() {
        this.parsedRows = [];
        this.ofx = null;
        this.mode = null;
        $('#importPreview').classList.add('hidden-block');
        $('#importOfxBox').classList.add('hidden-block');
        $('#csvFileInput').value = '';
    },

    async confirm() {
        const importable = this.parsedRows.filter(r => r.valid && !r.dup && !r.skip);
        if (importable.length === 0) { toast('Nenhuma linha nova para importar.', 'error'); return; }

        let target = '';
        if (this.mode === 'ofx') {
            target = $('#importTarget').value;
            if (!target) { toast('Escolha a conta ou o cartão de destino.', 'error'); $('#importTarget').focus(); return; }
        }

        const btn = $('#confirmImportBtn');
        setButtonLoading(btn, true, 'Importando…');
        try {
            let rows, newAccounts = 0;
            if (this.mode === 'ofx') {
                rows = this.buildOfxRows(importable, target);
                await this.rememberLink(target);
            } else {
                // Contas citadas no CSV: usa as existentes (por nome) e cria as que ainda não existem
                const names = importable.map(r => r.account).filter(Boolean);
                newAccounts = new Set(names.filter(n => !Store.accountIdByName(n)).map(n => Store.accountKey(n))).size;
                const idMap = await Store.ensureAccounts(names);
                rows = importable.map(r => {
                    const { valid, dup, skip, ...rest } = r;
                    return { ...rest, accountId: r.account ? (idMap[Store.accountKey(r.account)] || null) : null, account: null };
                });
            }
            await Store.bulkImportTransactions(rows);
            toast(`${rows.length} transações importadas`
                + (newAccounts ? ` · ${newAccounts} conta${newAccounts === 1 ? '' : 's'} nova${newAccounts === 1 ? '' : 's'} criada${newAccounts === 1 ? '' : 's'}.` : '.'));
            this.reset();
        } catch (err) {
            console.error(err);
            toast('Erro ao importar o arquivo.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    // Linhas OFX → transações: conta (pago) ou cartão (compra pendente na fatura certa)
    buildOfxRows(rows, target) {
        const card = target.startsWith('card:') ? Store.cardById(target.slice(5)) : null;
        const accountId = target.startsWith('acc:') ? target.slice(4) : null;
        return rows.map(r => {
            const base = {
                type: r.type, description: r.description, amount: r.amount, date: r.date,
                category: r.category, account: null, importId: r.importId || null,
            };
            if (card) {
                return {
                    ...base, accountId: null, cardId: card.id, paymentMethod: 'Crédito',
                    expenseType: 'essential', status: 'pending',
                    invoiceMonth: Store.invoiceMonthFor(card, r.date),
                };
            }
            return {
                ...base, accountId, cardId: null,
                paymentMethod: r.type === 'expense' ? 'Outro' : null,
                expenseType: r.type === 'expense' ? 'essential' : null,
                status: 'paid',
            };
        });
    },

    // Guarda o número da conta do banco no destino escolhido (próxima importação já vem selecionada)
    async rememberLink(target) {
        const key = this.ofx && this.ofx.statement.key;
        if (!key || key === ':') return;
        if (target.startsWith('acc:')) await Store.rememberOfxId('accounts', target.slice(4), key);
        else if (target.startsWith('card:')) await Store.rememberOfxId('cards', target.slice(5), key);
    },
};