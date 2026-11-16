/* ==========================================================================
   GOALS — metas de economia com barra de progresso e prazo.
   O saldo (currentAmount) só muda via aporte/resgate — cada um gera uma
   transação vinculada (ver Store.contributeToGoal), aparecendo em Transações.
   ========================================================================== */

const Goals = {
    editingId: null,
    contribGoalId: null,
    contribType: 'deposit',

    init() {
        $('#addGoalBtn').addEventListener('click', () => this.openModal());
        $('#goalModalClose').addEventListener('click', () => this.closeModal());
        $('#goalCancelBtn').addEventListener('click', () => this.closeModal());
        $('#goalModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'goalModalOverlay') this.closeModal(); });
        $('#goalSaveBtn').addEventListener('click', () => this.save());
        $('#goalDeleteBtn').addEventListener('click', () => this.remove());

        $('#goalGrid').addEventListener('click', (e) => {
            const editEl = e.target.closest('[data-goal-edit]');
            const contribEl = e.target.closest('[data-goal-contrib]');
            if (contribEl) { this.openContribModal(contribEl.dataset.goalContrib, contribEl.dataset.gtype); return; }
            if (editEl) this.openModal(editEl.dataset.goalEdit);
        });

        $('#goalContribModalClose').addEventListener('click', () => this.closeContribModal());
        $('#goalContribCancelBtn').addEventListener('click', () => this.closeContribModal());
        $('#goalContribModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'goalContribModalOverlay') this.closeContribModal(); });
        $$('#goalContribModalOverlay [data-gtype]').forEach(btn => {
            btn.addEventListener('click', () => this.setContribType(btn.dataset.gtype));
        });
        $('#goalContribSaveBtn').addEventListener('click', () => this.saveContrib());
    },

    // ---- Criar / editar meta (nome, valor alvo, prazo) ------------------------
    openModal(id = null) {
        this.editingId = id;
        $('#goalId').value = id || '';
        $('#goalDeleteBtn').classList.toggle('hidden-block', !id);
        // Valor inicial só faz sentido na criação — depois disso o saldo só muda via aporte/resgate
        $('#goalCurrentGroup').classList.toggle('hidden-block', !!id);

        if (id) {
            const g = Store.state.goals.find(x => x.id === id);
            if (!g) return;
            $('#goalModalTitle').textContent = 'Editar meta';
            $('#goalName').value = g.name;
            $('#goalTarget').value = g.targetAmount;
            $('#goalDeadline').value = g.deadline;
        } else {
            $('#goalModalTitle').textContent = 'Nova meta';
            $('#goalName').value = '';
            $('#goalTarget').value = '';
            $('#goalCurrent').value = 0;
            $('#goalDeadline').value = '';
        }
        $('#goalModalOverlay').classList.add('show');
    },

    closeModal() {
        $('#goalModalOverlay').classList.remove('show');
        this.editingId = null;
    },

    async save() {
        const name = $('#goalName').value.trim();
        const targetAmount = parseFloat($('#goalTarget').value);
        const deadline = $('#goalDeadline').value;

        if (!name || !targetAmount || targetAmount <= 0 || !deadline) {
            toast('Preencha nome, valor alvo e prazo.', 'error');
            return;
        }

        const btn = $('#goalSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            if (this.editingId) {
                await Store.updateGoal(this.editingId, { name, targetAmount, deadline });
                toast('Meta atualizada.');
            } else {
                const currentAmount = parseFloat($('#goalCurrent').value) || 0;
                await Store.addGoal({ name, targetAmount, currentAmount, deadline });
                toast('Meta criada.');
            }
            this.closeModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao salvar meta.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    async remove() {
        if (!this.editingId) return;
        if (!confirm('Excluir esta meta? O histórico de aportes/resgates já lançados em Transações é mantido.')) return;
        await Store.deleteGoal(this.editingId);
        toast('Meta excluída.');
        this.closeModal();
    },

    // ---- Aportar / resgatar -----------------------------------------------
    setContribType(type) {
        this.contribType = type;
        $$('#goalContribModalOverlay [data-gtype]').forEach(b => b.classList.toggle('active', b.dataset.gtype === type));
    },

    openContribModal(goalId, type = 'deposit') {
        this.contribGoalId = goalId;
        const goal = Store.state.goals.find(g => g.id === goalId);
        $('#goalContribTitle').textContent = goal ? `Movimentar — ${goal.name}` : 'Movimentar meta';
        this.setContribType(type);
        $('#goalContribAccount').innerHTML = Store.accountOptionsHtml('', 'Sem conta específica');
        $('#goalContribAmount').value = '';
        $('#goalContribDate').value = todayISO();
        $('#goalContribNote').value = '';
        $('#goalContribModalOverlay').classList.add('show');
    },

    closeContribModal() {
        $('#goalContribModalOverlay').classList.remove('show');
        this.contribGoalId = null;
    },

    async saveContrib() {
        const amount = parseFloat($('#goalContribAmount').value);
        const date = $('#goalContribDate').value;
        const note = $('#goalContribNote').value.trim();

        if (!amount || amount <= 0 || !date) {
            toast('Informe um valor válido e a data.', 'error');
            return;
        }

        const btn = $('#goalContribSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            await Store.contributeToGoal(this.contribGoalId, {
                type: this.contribType, amount, date, note,
                accountId: $('#goalContribAccount').value || null,
            });
            toast(this.contribType === 'deposit' ? 'Aporte registrado.' : 'Resgate registrado.');
            this.closeContribModal();
        } catch (err) {
            console.error(err);
            toast('Erro ao registrar movimentação.', 'error');
        } finally {
            setButtonLoading(btn, false);
        }
    },

    render() {
        const grid = $('#goalGrid');
        const goals = Store.state.goals;
        const cardsHtml = goals.map(g => {
            const pct = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100));
            const late = g.deadline < todayISO() && pct < 100;
            return `
      <div class="goal-card">
        <div class="gh" data-goal-edit="${g.id}" style="cursor:pointer;">
          <div>
            <h4>${escapeHtml(g.name)}</h4>
            <div class="deadline ${late ? 'late' : ''}">${late ? 'Prazo vencido · ' : 'Até '}${formatDateBR(g.deadline)}</div>
          </div>
          <div class="goal-pct">${pct}%</div>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
        <div class="goal-nums">
          <span class="cur num">${formatBRL(g.currentAmount)}</span>
          <span class="tgt num">de ${formatBRL(g.targetAmount)}</span>
        </div>
        <div class="goal-actions">
          <button class="goal-mini-btn deposit" data-goal-contrib="${g.id}" data-gtype="deposit">+ Aportar</button>
          <button class="goal-mini-btn withdraw" data-goal-contrib="${g.id}" data-gtype="withdraw">− Resgatar</button>
        </div>
      </div>`;
        }).join('');

        // Mantém o card "Nova meta" sempre presente
        grid.innerHTML = cardsHtml + `
      <button class="add-goal-card" id="addGoalBtn">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        Nova meta
      </button>`;
        $('#addGoalBtn').addEventListener('click', () => this.openModal());
    },
};