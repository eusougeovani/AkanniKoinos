/* ==========================================================================
   APP — inicialização, navegação entre views, seletor de período e settings
   ========================================================================== */

const PAGE_TITLES = {
    dashboard: 'Dashboard', transactions: 'Transações', goals: 'Metas de economia', vault: 'Cofre',
    alerts: 'Alertas de gastos', reports: 'Relatórios', import: 'Importar CSV', settings: 'Configurações',
};

const App = {
    started: false,

    start(user) {
        if (this.started) return;
        this.started = true;

        Store.init(user.uid);
        this.setupSidebar();
        this.setupNav();
        this.setupPeriodSelector();
        this.setupProfileChip(user);
        this.setupTheme();

        Transactions.init();
        Goals.init();
        Vault.init();
        Alerts.init();
        Reports.init();
        CsvImport.init();

        Store.subscribe((state) => this.renderAll(state));

        // primeira renderização assim que os dados chegarem (mesmo vazios)
        setTimeout(() => {
            $('#bootLoader').style.display = 'none';
            $('#appShell').style.display = 'grid';
            this.renderAll(Store.state);
        }, 300);
    },

    renderAll(state) {
        Dashboard.render();
        Transactions.render();
        Goals.render();
        Vault.render();
        Alerts.render();
        this.renderSettings(state);
    },

    // ---- Sidebar --------------------------------------------------------
    setupSidebar() {
        $('#collapseBtn').addEventListener('click', () => {
            $('#appShell').classList.toggle('collapsed');
        });

        // Menu mobile: hambúrguer abre, backdrop ou navegação fecham
        $('#mobileMenuBtn').addEventListener('click', () => {
            $('#appShell').classList.toggle('mobile-open');
        });
        $('#sidebarBackdrop').addEventListener('click', () => {
            $('#appShell').classList.remove('mobile-open');
        });
    },

    setupNav() {
        $$('.nav-item').forEach(item => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                const view = item.dataset.view;
                $$('.nav-item').forEach(n => n.classList.remove('active'));
                item.classList.add('active');
                $$('.view').forEach(v => v.classList.remove('active'));
                $(`#view-${view}`).classList.add('active');
                $('#pageTitle').textContent = PAGE_TITLES[view] || 'Akanni Koinos';
                $('#appShell').classList.remove('mobile-open');
            });
        });
    },

    // ---- Seletor de mês/ano ----------------------------------------------
    setupPeriodSelector() {
        const monthSel = $('#monthSelect');
        const yearSel = $('#yearSelect');
        const months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
        monthSel.innerHTML = months.map((m, i) => `<option value="${i}">${m}</option>`).join('');

        const currentYear = new Date().getFullYear();
        const years = [];
        // Janela ampla o suficiente para histórico antigo e planejamento de longo prazo
        for (let y = currentYear - 10; y <= currentYear + 20; y++) years.push(y);
        yearSel.innerHTML = years.map(y => `<option value="${y}">${y}</option>`).join('');

        monthSel.value = Store.state.selectedMonth;
        yearSel.value = Store.state.selectedYear;

        const apply = () => {
            Store.state.selectedMonth = parseInt(monthSel.value, 10);
            Store.state.selectedYear = parseInt(yearSel.value, 10);
            this.renderAll(Store.state);
        };
        monthSel.addEventListener('change', apply);
        yearSel.addEventListener('change', apply);

        $('#prevMonthBtn').addEventListener('click', () => {
            let m = Store.state.selectedMonth - 1, y = Store.state.selectedYear;
            if (m < 0) { m = 11; y -= 1; }
            Store.state.selectedMonth = m; Store.state.selectedYear = y;
            monthSel.value = m; yearSel.value = y;
            this.renderAll(Store.state);
        });
        $('#nextMonthBtn').addEventListener('click', () => {
            let m = Store.state.selectedMonth + 1, y = Store.state.selectedYear;
            if (m > 11) { m = 0; y += 1; }
            Store.state.selectedMonth = m; Store.state.selectedYear = y;
            monthSel.value = m; yearSel.value = y;
            this.renderAll(Store.state);
        });
    },

    // ---- Perfil / topbar ----------------------------------------------------
    setupProfileChip(user) {
        $('#uName').textContent = user.displayName || user.email;
        if (user.photoURL) {
            const img = document.createElement('img');
            img.id = 'avatarFallback';
            img.alt = '';
            img.referrerPolicy = 'no-referrer';
            img.src = user.photoURL;
            $('#avatarFallback').replaceWith(img);
        } else {
            $('#avatarFallback').textContent = initials(user.displayName || user.email);
        }

        // Chip do perfil abre um dropdown com período, alertas (quando houver) e logout
        $('#profileChip').addEventListener('click', (e) => {
            e.stopPropagation();
            $('#profileChip').classList.toggle('open');
            $('#topbarControls').classList.toggle('show');
        });
        document.addEventListener('click', (e) => {
            if (!e.target.closest('#topbarControls') && !e.target.closest('#profileChip')) {
                $('#profileChip').classList.remove('open');
                $('#topbarControls').classList.remove('show');
            }
        });
    },

    // ---- Tema claro/escuro --------------------------------------------------
    setupTheme() {
        const applyTheme = (theme) => {
            if (theme === 'light') document.documentElement.setAttribute('data-theme', 'light');
            else document.documentElement.removeAttribute('data-theme');
            try { localStorage.setItem('koinos-theme', theme); } catch (e) { /* localStorage indisponível — segue só com Firestore */ }
            $('#themeSwitch').setAttribute('aria-checked', theme === 'light' ? 'true' : 'false');
        };

        // Sincroniza o switch assim que o perfil chega do Firestore (pode divergir do localStorage local)
        Store.subscribe((state) => {
            const wantsLight = state.profile.theme === 'light';
            const isLightNow = document.documentElement.getAttribute('data-theme') === 'light';
            if (wantsLight !== isLightNow) applyTheme(wantsLight ? 'light' : 'dark');
        });

        $('#themeSwitch').addEventListener('click', async () => {
            const isLight = document.documentElement.getAttribute('data-theme') === 'light';
            const next = isLight ? 'dark' : 'light';
            applyTheme(next);
            Dashboard.render(); // recoloreia os gráficos na hora, sem esperar o Firestore
            try {
                await Store.updateProfile({ theme: next });
            } catch (err) {
                console.error(err);
                toast('Não foi possível salvar a preferência de tema.', 'error');
            }
        });
    },

    // ---- Settings ----------------------------------------------------------
    renderSettings(state) {
        if (!$('#settingsName')) return;
        if (document.activeElement !== $('#settingsName')) $('#settingsName').value = state.profile.name || '';
        $('#settingsEmail').value = state.profile.email || '';
        if (document.activeElement !== $('#settingsCategories')) {
            $('#settingsCategories').value = (state.profile.categories || []).join(', ');
        }
        if (document.activeElement !== $('#settingsAccounts')) {
            $('#settingsAccounts').value = (state.profile.accounts || []).join(', ');
        }

        if (!this._settingsBound) {
            this._settingsBound = true;
            $('#saveSettingsBtn').addEventListener('click', async () => {
                const name = $('#settingsName').value.trim();
                const categories = $('#settingsCategories').value.split(',').map(c => c.trim()).filter(Boolean);
                const accounts = $('#settingsAccounts').value.split(',').map(a => a.trim()).filter(Boolean);
                const btn = $('#saveSettingsBtn');
                setButtonLoading(btn, true, 'Salvando…');
                try {
                    await Store.updateProfile({
                        name,
                        categories: categories.length ? categories : DEFAULT_CATEGORIES,
                        accounts: accounts.length ? accounts : DEFAULT_ACCOUNTS,
                    });
                    toast('Configurações salvas.');
                } catch (err) {
                    console.error(err);
                    toast('Erro ao salvar configurações.', 'error');
                } finally {
                    setButtonLoading(btn, false);
                }
            });
        }
    },
};

window.App = App;