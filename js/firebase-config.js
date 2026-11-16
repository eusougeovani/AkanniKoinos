/* ==========================================================================
   FIREBASE CONFIG
   Substitua os valores abaixo pelas credenciais do SEU projeto Firebase
   (Configurações do projeto → Geral → Seus apps → Config do SDK).
   Plano Spark (gratuito) é suficiente: usamos apenas Authentication e Firestore.
   ========================================================================== */

const firebaseConfig = {
    apiKey: "AIzaSyDN_DFp4lbO2LPNcY2h8TMuM7-MyqkyoVE",
    authDomain: "akannikoinos.firebaseapp.com",
    projectId: "akannikoinos",
    storageBucket: "akannikoinos.firebasestorage.app",
    messagingSenderId: "245687293846",
    appId: "1:245687293846:web:4db1d23e51703b703c2fb7",
    measurementId: "G-P4GMBVV23L"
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

// Contas/instituições padrão (editáveis em Configurações). Usadas quando o perfil ainda não tem contas.
const DEFAULT_ACCOUNTS = [
    "Carteira", "Nubank", "Itaú", "Bradesco", "Banco do Brasil",
    "Caixa", "Inter", "Santander"
];
