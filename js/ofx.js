/* ==========================================================================
   OFX — leitor de extratos bancários e de cartão (formato OFX/QFX).
   Aceita OFX 1.x (SGML, sem tags de fechamento nos campos) e 2.x (XML).
   Função pura: não mexe na tela nem no Firestore (facilita testar).
   ========================================================================== */

const Ofx = {
    decodeEntities(s) {
        return String(s)
            .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
            .replace(/&apos;|&#39;/gi, "'").replace(/&amp;/gi, '&');
    },

    // Valor de um campo simples: <TAG>valor (com ou sem </TAG>)
    tag(block, name) {
        const m = block.match(new RegExp('<' + name + '>\\s*([^<\\r\\n]*)', 'i'));
        return m ? this.decodeEntities(m[1]).trim() : '';
    },

    // 20261105120000[-3:BRT] → 2026-11-05
    parseDate(raw) {
        const m = String(raw || '').match(/^(\d{4})(\d{2})(\d{2})/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
    },

    // "-1234.56", "1.234,56", "1234,56", "(50.00)" → número
    parseAmount(raw) {
        let s = String(raw == null ? '' : raw).trim().replace(/[R$\s]/gi, '');
        if (!s) return NaN;
        let neg = false;
        if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
        if (s.startsWith('-')) { neg = !neg; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
        const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
        if (lastComma > -1 && lastDot > -1) {
            // o separador que aparece por último é o decimal
            s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
        } else if (lastComma > -1) {
            s = s.replace(',', '.');
        }
        const n = parseFloat(s);
        return isNaN(n) ? NaN : (neg ? -n : n);
    },

    describe(name, memo) {
        const n = (name || '').replace(/\s+/g, ' ').trim();
        const m = (memo || '').replace(/\s+/g, ' ').trim();
        if (n && m && !m.includes(n) && !n.includes(m)) return `${n} ${m}`;
        return m.length >= n.length ? m : n;
    },

    // → { ok, org, statements: [{ kind:'bank'|'card', bankId, acctId, key, currency, transactions: [...] }] }
    parse(text) {
        const src = String(text || '');
        const start = src.search(/<OFX>/i);
        if (start < 0) return { ok: false, org: '', statements: [] };
        const body = src.slice(start);
        const org = this.tag(body, 'ORG');

        const blocks = [];
        const re = /<(STMTRS|CCSTMTRS)>([\s\S]*?)<\/\1>/gi;
        let m;
        while ((m = re.exec(body))) blocks.push({ kind: m[1].toUpperCase() === 'CCSTMTRS' ? 'card' : 'bank', text: m[2] });
        if (!blocks.length && /<STMTTRN>/i.test(body)) blocks.push({ kind: /<CREDITCARDMSGSRSV1>/i.test(body) ? 'card' : 'bank', text: body });

        const statements = blocks.map(b => {
            const acctId = this.tag(b.text, 'ACCTID');
            const bankId = this.tag(b.text, 'BANKID');
            const transactions = [];
            const tre = /<STMTTRN>([\s\S]*?)(?=<\/STMTTRN>|<STMTTRN>|<\/BANKTRANLIST>)/gi;
            let t;
            while ((t = tre.exec(b.text))) {
                const blk = t[1];
                transactions.push({
                    fitId: this.tag(blk, 'FITID'),
                    date: this.parseDate(this.tag(blk, 'DTPOSTED')),
                    amount: this.parseAmount(this.tag(blk, 'TRNAMT')),
                    trnType: this.tag(blk, 'TRNTYPE'),
                    description: this.describe(this.tag(blk, 'NAME'), this.tag(blk, 'MEMO')),
                });
            }
            return {
                kind: b.kind, bankId, acctId,
                key: `${bankId}:${acctId}`.toLowerCase(),
                currency: this.tag(b.text, 'CURDEF'),
                transactions,
            };
        });
        return { ok: true, org, statements };
    },
};