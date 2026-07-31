/* ==========================================================================
   FIREBASE CONFIG
   Substitua os valores abaixo pelas credenciais do SEU projeto Firebase
   (Configurações do projeto → Geral → Seus apps → Config do SDK).
   Plano Spark (gratuito) é suficiente: usamos apenas Authentication e Firestore.
   ========================================================================== */

const firebaseConfig = {
    apiKey: "SUA_API_KEY",
    authDomain: "SEU_PROJETO.firebaseapp.com",
    projectId: "SEU_PROJETO",
    storageBucket: "SEU_PROJETO.appspot.com",
    messagingSenderId: "SEU_SENDER_ID",
    appId: "SEU_APP_ID"
};

firebase.initializeApp(firebaseConfig);

const auth = firebase.auth();
const db = firebase.firestore();

// Habilita cache offline (funciona melhor em uma única aba)
db.enablePersistence({ synchronizeTabs: true }).catch((err) => {
    console.warn("Persistência offline não habilitada:", err.code);
});

const googleProvider = new firebase.auth.GoogleAuthProvider();

// Categorias padrão criadas para cada novo usuário
const DEFAULT_CATEGORIES = [
    "Moradia", "Alimentação", "Transporte", "Saúde", "Educação",
    "Lazer", "Assinaturas", "Compras", "Investimentos",
    "Salário", "Freelance", "Outros"
];