/* ==========================================================================
   VAULT — Cofres nomeados (sem meta/prazo), cada um com histórico próprio de
   depósitos e retiradas. Cada movimentação gera uma transação vinculada
   (ver Store.addVaultMovement) e aparece também em Transações.
   ========================================================================== */

const Vault = {
    selectedVaultId: null,
    editingMovId: null,
    currentType: 'deposit',

    init() {
        // Nível 1: grade de cofres
        $('#addVaultBtn').addEventListener('click', () => this.openNewVaultModal());
        $('#newVaultModalClose').addEventListener('click', () => this.closeNewVaultModal());
        $('#newVaultCancelBtn').addEventListener('click', () => this.closeNewVaultModal());
        $('#newVaultModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'newVaultModalOverlay') this.closeNewVaultModal(); });
        $('#newVaultSaveBtn').addEventListener('click', () => this.saveNewVault());

        $('#vaultGrid').addEventListener('click', (e) => {
            const card = e.target.closest('[data-vault-open]');
            if (card) this.openVault(card.dataset.vaultOpen);
        });

        // Nível 2: detalhe do cofre selecionado
        $('#vaultBackBtn').addEventListener('click', () => this.backToList());
        $('#deleteVaultBtn').addEventListener('click', () => this.removeVault());
        $('#newVaultMovBtn').addEventListener('click', () => this.openModal());

        $('#vaultModalClose').addEventListener('click', () => this.closeModal());
        $('#vaultCancelBtn').addEventListener('click', () => this.closeModal());
        $('#vaultModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'vaultModalOverlay') this.closeModal(); });
        $$('#vaultModalOverlay [data-vtype]').forEach(btn => {
            btn.addEventListener('click', () => this.setType(btn.dataset.vtype));
        });
        $('#vaultSaveBtn').addEventListener('click', () => this.save());
        $('#vaultDeleteBtn').addEventListener('click', () => this.remove());

        $('#vaultTableBody').addEventListener('click', (e) => {
            const editBtn = e.target.closest('[data-vault-edit]');
            if (editBtn) this.openModal(editBtn.dataset.vaultEdit);
        });

        // Atalho: card "Cofre" do dashboard leva direto para a lista de cofres
        document.addEventListener('click', (e) => {
            const card = e.target.closest('.stat-card');
            if (card && card.querySelector('#statVault')) {
                this.backToList();
                $('.nav-item[data-view="vault"]').click();
            }
        });
    },

    // ---- Nível 1: lista de cofres -------------------------------------------
    openNewVaultModal() {
        $('#newVaultName').value = '';
        $('#newVaultModalOverlay').classList.add('show');
    },
    closeNewVaultModal() {
        $('#newVaultModalOverlay').classList.remove('show');
    },
    async saveNewVault() {
        const name = $('#newVaultName').value.trim();
        if (!name) { toast('Dê um nome ao cofre.', 'error'); return; }
        const btn = $('#newVaultSaveBtn');
        setButtonLoading(btn, true, 'Criando…');
        try {
            await Store.addVault(name);
            toast('Cofre criado.');
            this.closeNewVaultModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao criar cofre.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    openVault(vaultId) {
        this.selectedVaultId = vaultId;
        $('#vaultListLevel').classList.add('hidden-block');
        $('#vaultDetailLevel').classList.remove('hidden-block');
        this.renderDetail();
    },
    backToList() {
        this.selectedVaultId = null;
        $('#vaultDetailLevel').classList.add('hidden-block');
        $('#vaultListLevel').classList.remove('hidden-block');
    },

    async removeVault() {
        if (!this.selectedVaultId) return;
        const vault = Store.state.vaults.find(v => v.id === this.selectedVaultId);
        if (!confirm(`Excluir o cofre "${vault ? vault.name : ''}"? Isso também remove seu histórico de movimentações e as transações vinculadas a ele.`)) return;
        try {
            await Store.deleteVault(this.selectedVaultId);
            toast('Cofre excluído.');
            this.backToList();
        } catch (err) {
            console.error(err);
            toast('Erro ao excluir cofre.', 'error');
        }
    },

    // ---- Nível 2: movimentações do cofre selecionado -------------------------
    setType(type) {
        this.currentType = type;
        $$('#vaultModalOverlay [data-vtype]').forEach(b => b.classList.toggle('active', b.dataset.vtype === type));
    },

    openModal(id = null) {
        this.editingMovId = id;
        $('#vaultMovId').value = id || '';
        $('#vaultDeleteBtn').classList.toggle('hidden-block', !id);

        if (id) {
            const mv = Store.state.vaultMovements.find(x => x.id === id);
            if (!mv) return;
            $('#vaultModalTitle').textContent = 'Editar movimentação';
            this.setType(mv.type);
            $('#vaultAmount').value = mv.amount;
            $('#vaultDate').value = mv.date;
            $('#vaultNote').value = mv.note || '';
            $('#vaultAccount').innerHTML = Store.accountOptionsHtml(mv.accountId || '', 'Sem conta específica');
            $('#vaultAccount').value = mv.accountId || '';
        } else {
            $('#vaultModalTitle').textContent = 'Nova movimentação do Cofre';
            this.setType('deposit');
            $('#vaultAmount').value = '';
            $('#vaultDate').value = todayISO();
            $('#vaultNote').value = '';
            $('#vaultAccount').innerHTML = Store.accountOptionsHtml('', 'Sem conta específica');
        }
        $('#vaultModalOverlay').classList.add('show');
    },

    closeModal() {
        $('#vaultModalOverlay').classList.remove('show');
        this.editingMovId = null;
    },

    async save() {
        const amount = parseFloat($('#vaultAmount').value);
        const date = $('#vaultDate').value;
        const note = $('#vaultNote').value.trim();

        if (!amount || amount <= 0 || !date) {
            toast('Informe um valor válido e a data.', 'error');
            return;
        }

        const payload = { type: this.currentType, amount, date, note, accountId: $('#vaultAccount').value || null };
        const btn = $('#vaultSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingMovId) {
                await Store.updateVaultMovement(this.editingMovId, payload);
                toast('Movimentação atualizada.');
            } else {
                await Store.addVaultMovement(this.selectedVaultId, payload);
                toast(this.currentType === 'deposit' ? 'Depósito registrado.' : 'Retirada registrada.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao salvar movimentação.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async remove() {
        if (!this.editingMovId) return;
        if (!confirm('Excluir esta movimentação? A transação vinculada também será removida.')) return;
        await Store.deleteVaultMovement(this.editingMovId);
        toast('Movimentação excluída.');
        this.closeModal();
    },

    // ---- Render ---------------------------------------------------------------
    render() {
        this.renderGrid();
        // Se o cofre aberto foi excluído em outra aba/sessão, volta pra lista
        if (this.selectedVaultId && !Store.state.vaults.find(v => v.id === this.selectedVaultId)) {
            this.backToList();
            return;
        }
        if (this.selectedVaultId) this.renderDetail();
    },

    renderGrid() {
        const grid = $('#vaultGrid');
        const vaults = Store.state.vaults;

        const cardsHtml = vaults.map(v => {
            const balance = Store.vaultBalanceFor(v.id);
            return `
      <div class="goal-card" data-vault-open="${v.id}" style="cursor:pointer;">
        <div class="gh">
          <div><h4>${escapeHtml(v.name)}</h4></div>
        </div>
        <div class="goal-pct num" style="font-size:20px;">${formatBRL(balance)}</div>
      </div>`;
        }).join('');

        grid.innerHTML = cardsHtml + `
      <button class="add-goal-card" id="addVaultBtn">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        Novo cofre
      </button>`;
        $('#addVaultBtn').addEventListener('click', () => this.openNewVaultModal());
    },

    renderDetail() {
        const vault = Store.state.vaults.find(v => v.id === this.selectedVaultId);
        if (!vault) return;

        $('#vaultDetailName').textContent = vault.name;
        const balance = Store.vaultBalanceFor(vault.id);
        $('#vaultBalanceValue').textContent = formatBRL(balance);
        $('#vaultBalanceValue').className = 'value num' + (balance >= 0 ? ' positive' : ' negative');

        const movs = Store.movementsForVault(vault.id);
        const tbody = $('#vaultTableBody');

        if (movs.length === 0) {
            tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:40px; color:var(--text-tertiary)">Nenhuma movimentação registrada ainda.</td></tr>`;
        } else {
            tbody.innerHTML = movs.map(mv => `
        <tr>
          <td>${formatDateBR(mv.date)}</td>
          <td><span class="pill ${mv.type === 'deposit' ? 'paid' : 'pending'}">${mv.type === 'deposit' ? 'Depósito' : 'Retirada'}</span></td>
          <td>${escapeHtml(mv.note) || '—'}</td>
          <td class="amount-cell num ${mv.type === 'deposit' ? 'income' : 'expense'}">${mv.type === 'deposit' ? '+' : '-'} ${formatBRL(mv.amount)}</td>
          <td>
            <div class="row-actions">
              <button data-vault-edit="${mv.id}" title="Editar">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
            </div>
          </td>
        </tr>
      `).join('');
        }

        $('#vaultCount').textContent = `${movs.length} movimentaç${movs.length === 1 ? 'ão' : 'ões'}`;
    },
};