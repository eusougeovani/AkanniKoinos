/* ==========================================================================
   VAULT — Cofre com histórico completo de depósitos e retiradas
   ========================================================================== */

const Vault = {
    editingId: null,
    currentType: 'deposit',

    init() {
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

        // Atalho: clicar no card "Cofre" do dashboard leva direto para esta view
        document.addEventListener('click', (e) => {
            const card = e.target.closest('.stat-card');
            if (card && card.querySelector('#statVault')) {
                $('.nav-item[data-view="vault"]').click();
            }
        });
    },

    setType(type) {
        this.currentType = type;
        $$('#vaultModalOverlay [data-vtype]').forEach(b => b.classList.toggle('active', b.dataset.vtype === type));
    },

    openModal(id = null) {
        this.editingId = id;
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
        } else {
            $('#vaultModalTitle').textContent = 'Nova movimentação do Cofre';
            this.setType('deposit');
            $('#vaultAmount').value = '';
            $('#vaultDate').value = todayISO();
            $('#vaultNote').value = '';
        }
        $('#vaultModalOverlay').classList.add('show');
    },

    closeModal() {
        $('#vaultModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    async save() {
        const amount = parseFloat($('#vaultAmount').value);
        const date = $('#vaultDate').value;
        const note = $('#vaultNote').value.trim();

        if (!amount || amount <= 0 || !date) {
            toast('Informe um valor válido e a data.', 'error');
            return;
        }

        const payload = { type: this.currentType, amount, date, note };
        const btn = $('#vaultSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateVaultMovement(this.editingId, payload);
                toast('Movimentação atualizada.');
            } else {
                await Store.addVaultMovement(payload);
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
        if (!this.editingId) return;
        if (!confirm('Excluir esta movimentação?')) return;
        await Store.deleteVaultMovement(this.editingId);
        toast('Movimentação excluída.');
        this.closeModal();
    },

    render() {
        const balance = Store.vaultBalance();
        $('#vaultBalanceValue').textContent = formatBRL(balance);
        $('#vaultBalanceValue').className = 'value num' + (balance >= 0 ? ' positive' : ' negative');

        const movs = Store.state.vaultMovements;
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