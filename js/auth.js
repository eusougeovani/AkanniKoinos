/* ==========================================================================
   AUTH — login, cadastro, Google, guarda de rota e logout
   Este arquivo roda tanto em index.html (tela de login) quanto em app.html
   (onde apenas faz a guarda de autenticação + logout).
   ========================================================================== */

async function ensureUserDocument(user, extra = {}) {
    const ref = db.collection('users').doc(user.uid);
    const snap = await ref.get();
    if (!snap.exists) {
        await ref.set({
            name: extra.name || user.displayName || user.email.split('@')[0],
            email: user.email,
            photoURL: user.photoURL || null,
            currency: 'BRL',
            categories: DEFAULT_CATEGORIES,
            vaultBalance: 0,
            accountsMigrated: true, // usuário novo já nasce no modelo de contas
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        });
    }
}

// ---------------------------------------------------------------------------
// LOGIN PAGE (index.html)
// ---------------------------------------------------------------------------
if ($('#loginForm')) {

    // Se já estiver logado, pula direto pro app.
    // No cadastro/Google o observer dispara ANTES de o nome/documento serem gravados;
    // o flag evita o redirecionamento precoce (cada fluxo redireciona sozinho ao terminar).
    let authFlowBusy = false;
    auth.onAuthStateChanged((user) => {
        if (user && !authFlowBusy) window.location.href = 'app.html';
    });

    $('#showRegister').addEventListener('click', (e) => {
        e.preventDefault();
        $('#loginView').classList.add('hidden-block');
        $('#registerView').classList.remove('hidden-block');
    });
    $('#showLogin').addEventListener('click', (e) => {
        e.preventDefault();
        $('#registerView').classList.add('hidden-block');
        $('#loginView').classList.remove('hidden-block');
    });

    $('#loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#loginSubmitBtn');
        const errBox = $('#loginError');
        errBox.classList.remove('show');
        setButtonLoading(btn, true, 'Entrando…');
        try {
            const email = $('#loginEmail').value.trim();
            const pass = $('#loginPassword').value;
            await auth.signInWithEmailAndPassword(email, pass);
            window.location.href = 'app.html';
        } catch (err) {
            errBox.textContent = friendlyAuthError(err);
            errBox.classList.add('show');
            setButtonLoading(btn, false);
        }
    });

    $('#registerForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#registerSubmitBtn');
        const errBox = $('#registerError');
        errBox.classList.remove('show');
        setButtonLoading(btn, true, 'Criando…');
        authFlowBusy = true;
        try {
            const name = $('#regName').value.trim();
            const email = $('#regEmail').value.trim();
            const pass = $('#regPassword').value;
            const cred = await auth.createUserWithEmailAndPassword(email, pass);
            await cred.user.updateProfile({ displayName: name });
            await ensureUserDocument(cred.user, { name });
            window.location.href = 'app.html';
        } catch (err) {
            errBox.textContent = friendlyAuthError(err);
            errBox.classList.add('show');
            setButtonLoading(btn, false);
        }
    });

    $('#googleLoginBtn').addEventListener('click', async () => {
        const btn = $('#googleLoginBtn');
        setButtonLoading(btn, true, 'Conectando…');
        authFlowBusy = true;
        try {
            const result = await auth.signInWithPopup(googleProvider);
            await ensureUserDocument(result.user);
            window.location.href = 'app.html';
        } catch (err) {
            $('#loginError').textContent = friendlyAuthError(err);
            $('#loginError').classList.add('show');
            setButtonLoading(btn, false);
        }
    });
}

// ---------------------------------------------------------------------------
// APP SHELL (app.html) — guarda de rota + logout
// ---------------------------------------------------------------------------
if ($('#appShell')) {
    auth.onAuthStateChanged((user) => {
        if (!user) {
            window.location.href = 'index.html';
            return;
        }
        // Delegamos a inicialização do app para App.start (js/app.js),
        // garantindo que o documento do usuário exista antes de tudo.
        ensureUserDocument(user).finally(() => {
            window.App && window.App.start(user);
        });
    });

    document.addEventListener('click', (e) => {
        if (e.target.closest('#logoutBtn') || e.target.closest('#topbarLogoutBtn')) {
            auth.signOut().then(() => window.location.href = 'index.html');
        }
    });
}