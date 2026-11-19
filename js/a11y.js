/* ==========================================================================
   A11Y — melhorias de acessibilidade aplicadas sobre o HTML do app, sem precisar
   mexer em cada tela:
   - rótulos ligados aos campos (label for), ícones decorativos escondidos do leitor de tela,
     botões só com ícone ganham nome, gráficos ganham descrição;
   - diálogos: role="dialog", foco vai para dentro, Tab fica preso, Esc fecha, foco volta ao gatilho;
   - menu lateral no celular: inert quando fechado, Esc fecha, aria-expanded;
   - tabelas: scope nos cabeçalhos e data-label em cada célula (a versão de celular mostra
     cada linha como um cartão com os rótulos).
   ========================================================================== */

const A11y = {
    _uid: 0,
    _raf: null,

    init() {
        this.enhance(document);
        this.setupDialogs();
        this.setupDrawer();
        this.setupDropdown();
        document.addEventListener('keydown', (e) => this.onKeydown(e));

        // alternância de "ativo" (classe .active) reflete em aria-pressed na hora
        new MutationObserver((muts) => {
            muts.forEach(m => { if (m.target.matches && m.target.matches(this.TOGGLE_SELECTOR)) this.syncPressed(m.target.parentElement || document); });
        }).observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });

        // conteúdo gerado depois (linhas de tabela, cartões, botões) é ajustado em lote
        new MutationObserver(() => {
            if (this._raf) return;
            this._raf = requestAnimationFrame(() => { this._raf = null; this.enhance(document); });
        }).observe(document.body, { childList: true, subtree: true });
    },

    enhance(root) {
        this.labelFields(root);
        this.labelIconButtons(root);
        this.hideDecorativeSvgs(root);
        this.describeCanvases(root);
        this.labelTables(root);
        this.syncPressed(root);
    },

    // <label> sem for → liga ao primeiro campo do mesmo grupo
    labelFields(root) {
        root.querySelectorAll('label:not([for])').forEach(label => {
            if (label.querySelector('input, select, textarea')) return; // já envolve o campo
            const group = label.closest('.form-group, .form-row, .field') || label.parentElement;
            const control = (label.nextElementSibling && label.nextElementSibling.matches('input, select, textarea') && label.nextElementSibling)
                || (group && group.querySelector('input:not([type=hidden]), select, textarea'));
            if (!control) {
                // rótulo de um grupo de botões (ex.: forma de pagamento): vira o nome do grupo
                const grp = label.nextElementSibling;
                if (grp) {
                    if (!label.id) label.id = `lbl-${++this._uid}`;
                    grp.setAttribute('role', 'group');
                    grp.setAttribute('aria-labelledby', label.id);
                }
                return;
            }
            if (!control.id) control.id = `fld-${++this._uid}`;
            label.setAttribute('for', control.id);
        });
    },

    // Botões que alternam (tipo, forma de pagamento, período…) anunciam o estado "ativo" como aria-pressed
    TOGGLE_SELECTOR: '.method-opt, .type-toggle button, .chip-toggle button, [data-gtype], [data-vtype]',
    syncPressed(root) {
        root.querySelectorAll(this.TOGGLE_SELECTOR).forEach(b => b.setAttribute('aria-pressed', b.classList.contains('active') ? 'true' : 'false'));
    },

    // botão só com ícone: usa o title (ou o rótulo do menu) como nome acessível
    labelIconButtons(root) {
        root.querySelectorAll('button:not([aria-label]), [role="button"]:not([aria-label])').forEach(btn => {
            const text = (btn.textContent || '').replace(/\s+/g, '').length;
            if (text > 0 || btn.getAttribute('aria-labelledby')) return;
            const name = btn.getAttribute('title') || (btn.classList.contains('modal-close') ? 'Fechar' : '');
            if (name) btn.setAttribute('aria-label', name);
        });
    },

    hideDecorativeSvgs(root) {
        root.querySelectorAll('svg:not([aria-hidden]):not([role])').forEach(svg => {
            if (svg.querySelector('title')) return;
            svg.setAttribute('aria-hidden', 'true');
            svg.setAttribute('focusable', 'false');
        });
    },

    describeCanvases(root) {
        root.querySelectorAll('canvas').forEach(cv => {
            if (!cv.hasAttribute('role')) cv.setAttribute('role', 'img');
            if (!cv.hasAttribute('aria-label')) {
                const h = cv.closest('.card') && cv.closest('.card').querySelector('h3');
                cv.setAttribute('aria-label', h ? `Gráfico: ${h.textContent.trim()}` : 'Gráfico');
            }
        });
    },

    // Cabeçalho vira rótulo de cada célula; marca a célula principal, o valor e as ações
    labelTables(root) {
        root.querySelectorAll('table').forEach(table => {
            const ths = Array.from(table.querySelectorAll('thead th'));
            if (!ths.length) return;
            ths.forEach(th => { if (!th.hasAttribute('scope')) th.setAttribute('scope', 'col'); });
            const heads = ths.map(th => th.textContent.trim());
            let primary = heads.findIndex(h => /^(descri|compra|nome)/i.test(h));
            if (primary < 0) primary = 0;
            const role = (h, i) => {
                if (i === primary) return 'primary';
                if (/^(valor|total)/i.test(h)) return 'amount';
                if (h === '') return 'actions';
                return '';
            };
            table.querySelectorAll('tbody tr').forEach(tr => {
                Array.from(tr.children).forEach((td, i) => {
                    if (td.tagName !== 'TD' || td.hasAttribute('colspan')) return;
                    const h = heads[i] || '';
                    const r = role(h, i);
                    if (td.dataset.label !== h) td.dataset.label = h;
                    if ((td.dataset.role || '') !== r) { if (r) td.dataset.role = r; else delete td.dataset.role; }
                });
            });
        });
    },

    // ---- diálogos ---------------------------------------------------------------------------
    focusables(container) {
        return Array.from(container.querySelectorAll(
            'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )).filter(el => el.offsetParent !== null || el === document.activeElement);
    },

    setupDialogs() {
        document.querySelectorAll('.modal-overlay').forEach(ov => {
            const modal = ov.querySelector('.modal');
            if (!modal) return;
            modal.setAttribute('role', 'dialog');
            modal.setAttribute('aria-modal', 'true');
            const title = modal.querySelector('.modal-head h3');
            if (title) {
                if (!title.id) title.id = `${ov.id || 'dlg' + (++this._uid)}Title`;
                modal.setAttribute('aria-labelledby', title.id);
            }
            modal.setAttribute('tabindex', '-1');

            new MutationObserver(() => {
                const open = ov.classList.contains('show');
                if (open && !ov._a11yOpen) {
                    ov._a11yOpen = true;
                    ov._opener = document.activeElement;
                    document.body.classList.add('modal-open');
                    requestAnimationFrame(() => {
                        const first = this.focusables(modal).find(el => !el.classList.contains('modal-close'));
                        (first || modal).focus({ preventScroll: true });
                    });
                } else if (!open && ov._a11yOpen) {
                    ov._a11yOpen = false;
                    if (!document.querySelector('.modal-overlay.show')) document.body.classList.remove('modal-open');
                    const back = ov._opener;
                    ov._opener = null;
                    if (back && document.contains(back) && typeof back.focus === 'function') back.focus({ preventScroll: true });
                }
            }).observe(ov, { attributes: true, attributeFilter: ['class'] });
        });
    },

    // ---- menu lateral (gaveta no celular) -------------------------------------------------------
    isMobile() {
        return window.matchMedia && window.matchMedia('(max-width: 720px)').matches;
    },
    setupDrawer() {
        const shell = document.getElementById('appShell');
        const sidebar = document.querySelector('.sidebar');
        if (!shell || !sidebar) return;
        const toggles = () => [document.getElementById('mobileMenuBtn'), document.getElementById('bnMore')].filter(Boolean);
        const sync = () => {
            const open = shell.classList.contains('mobile-open');
            const closedOnMobile = this.isMobile() && !open;
            // inert tira o menu fechado da ordem de tabulação e do leitor de tela
            if (closedOnMobile) sidebar.setAttribute('inert', ''); else sidebar.removeAttribute('inert');
            sidebar.setAttribute('aria-hidden', closedOnMobile ? 'true' : 'false');
            toggles().forEach(b => b.setAttribute('aria-expanded', open ? 'true' : 'false'));
            return open;
        };
        let wasOpen = false;
        new MutationObserver(() => {
            const open = sync();
            if (open && !wasOpen) {
                requestAnimationFrame(() => { const first = sidebar.querySelector('.nav-item.active, .nav-item'); if (first) first.focus({ preventScroll: true }); });
            } else if (!open && wasOpen && this.isMobile()) {
                const t = toggles().find(b => b.offsetParent !== null);
                if (t) t.focus({ preventScroll: true });
            }
            wasOpen = open;
        }).observe(shell, { attributes: true, attributeFilter: ['class'] });
        if (window.matchMedia) window.matchMedia('(max-width: 720px)').addEventListener('change', sync);
        toggles().forEach(b => b.setAttribute('aria-controls', 'appSidebar'));
        sidebar.id = sidebar.id || 'appSidebar';
        sync();
    },

    // menu do perfil (período, alertas, sair)
    setupDropdown() {
        const chip = document.getElementById('profileChip');
        const panel = document.getElementById('topbarControls');
        if (!chip || !panel) return;
        chip.setAttribute('aria-haspopup', 'true');
        chip.setAttribute('aria-controls', 'topbarControls');
        const sync = () => chip.setAttribute('aria-expanded', chip.classList.contains('open') ? 'true' : 'false');
        new MutationObserver(sync).observe(chip, { attributes: true, attributeFilter: ['class'] });
        sync();
    },

    onKeydown(e) {
        // Dentro de um diálogo: Esc fecha, Tab circula
        const ov = Array.from(document.querySelectorAll('.modal-overlay.show')).pop();
        if (ov) {
            const modal = ov.querySelector('.modal');
            if (e.key === 'Escape') {
                e.preventDefault();
                const close = ov.querySelector('.modal-close') || ov.querySelector('[id$="CancelBtn"]');
                if (close) close.click();
                return;
            }
            if (e.key === 'Tab' && modal) {
                const items = this.focusables(modal);
                if (!items.length) { e.preventDefault(); modal.focus(); return; }
                const first = items[0], last = items[items.length - 1];
                if (e.shiftKey && (document.activeElement === first || document.activeElement === modal)) { e.preventDefault(); last.focus(); }
                else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
            }
            return;
        }
        if (e.key !== 'Escape') return;
        const shell = document.getElementById('appShell');
        if (shell && shell.classList.contains('mobile-open')) { shell.classList.remove('mobile-open'); return; }
        const chip = document.getElementById('profileChip');
        if (chip && chip.classList.contains('open')) { chip.click(); chip.focus(); }
    },
};