/* ==========================================================================
   GOALS — metas de economia com barra de progresso e prazo
   ========================================================================== */

const Goals = {
    editingId: null,

    init() {
        $('#addGoalBtn').addEventListener('click', () => this.openModal());
        $('#goalModalClose').addEventListener('click', () => this.closeModal());
        $('#goalCancelBtn').addEventListener('click', () => this.closeModal());
        $('#goalModalOverlay').addEventListener('click', (e) => { if (e.target.id === 'goalModalOverlay') this.closeModal(); });
        $('#goalSaveBtn').addEventListener('click', () => this.save());
        $('#goalDeleteBtn').addEventListener('click', () => this.remove());
        $('#goalGrid').addEventListener('click', (e) => {
            const card = e.target.closest('[data-goal-edit]');
            if (card) this.openModal(card.dataset.goalEdit);
        });
    },

    openModal(id = null) {
        this.editingId = id;
        $('#goalId').value = id || '';
        $('#goalDeleteBtn').classList.toggle('hidden-block', !id);

        if (id) {
            const g = Store.state.goals.find(x => x.id === id);
            if (!g) return;
            $('#goalModalTitle').textContent = 'Editar meta';
            $('#goalName').value = g.name;
            $('#goalTarget').value = g.targetAmount;
            $('#goalCurrent').value = g.currentAmount;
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
        const currentAmount = parseFloat($('#goalCurrent').value) || 0;
        const deadline = $('#goalDeadline').value;

        if (!name || !targetAmount || targetAmount <= 0 || !deadline) {
            toast('Preencha nome, valor alvo e prazo.', 'error');
            return;
        }

        const btn = $('#goalSaveBtn');
        setButtonLoading(btn, true, 'Salvando…');
        try {
            const payload = { name, targetAmount, currentAmount, deadline };
            if (this.editingId) {
                await Store.updateGoal(this.editingId, payload);
                toast('Meta atualizada.');
            } else {
                await Store.addGoal(payload);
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
        if (!confirm('Excluir esta meta?')) return;
        await Store.deleteGoal(this.editingId);
        toast('Meta excluída.');
        this.closeModal();
    },

    render() {
        const grid = $('#goalGrid');
        const goals = Store.state.goals;
        const cardsHtml = goals.map(g => {
            const pct = Math.min(100, Math.round((g.currentAmount / g.targetAmount) * 100));
            const late = new Date(g.deadline) < new Date() && pct < 100;
            return `
      <div class="goal-card" data-goal-edit="${g.id}" style="cursor:pointer;">
        <div class="gh">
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