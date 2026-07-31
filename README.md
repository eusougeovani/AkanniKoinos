# Akanni Koinos — Financial Management WebApp

SaaS de gestão financeira pessoal/diária. Stack 100% Vanilla (HTML5, CSS3, JS ES6+),
Firebase (plano Spark) como back-end, Chart.js para os gráficos e jsPDF + AutoTable
para exportação de relatórios. Deploy estático via Vercel.

## 1. Estrutura de arquivos

```
akanni-koinos/
├── index.html              # Tela de login (split layout + Google)
├── app.html                # Shell da aplicação (SPA: sidebar + topbar + views)
├── firestore.rules         # Regras de segurança do Firestore (deploy via CLI/console)
├── vercel.json             # Config de deploy (rewrites, headers)
├── css/
│   └── style.css           # Design system completo (dark theme, mint/emerald)
└── js/
    ├── firebase-config.js  # Credenciais do projeto Firebase (EDITAR ANTES DE USAR)
    ├── utils.js             # Formatação, toasts, helpers de DOM
    ├── auth.js              # Login, cadastro, Google, guarda de rota, logout
    ├── store.js              # Camada única de acesso ao Firestore (CRUD + listeners)
    ├── charts.js             # Wrappers Chart.js com tema escuro
    ├── dashboard.js          # Stat cards + 4 gráficos do dashboard
    ├── transactions.js       # Listagem, filtros, busca e modal de receita/despesa
    ├── goals.js               # Metas de economia (progresso + prazo)
    ├── alerts.js              # Limites por categoria + painel de notificações
    ├── reports.js             # Exportação de PDF (mês/ano)
    ├── csv-import.js          # Parser de CSV com pré-visualização
    └── app.js                 # Boot, navegação, seletor de período, settings
```

## 2. Configurar o Firebase (plano Spark — gratuito)

1. Crie um projeto em https://console.firebase.google.com.
2. **Authentication** → aba *Sign-in method* → habilite:
   - **E-mail/senha**
   - **Google**
3. **Firestore Database** → *Criar banco de dados* → inicie em modo produção (as regras
   do arquivo `firestore.rules` já cobrem a segurança).
4. Em *Configurações do projeto → Geral → Seus apps*, crie um **app da Web** e copie o
   objeto `firebaseConfig`.
5. Cole os valores em `js/firebase-config.js`, substituindo os placeholders
   (`SUA_API_KEY`, `SEU_PROJETO`, etc).
6. Em **Authentication → Settings → Authorized domains**, adicione o domínio da Vercel
   (ex: `akanni-koinos.vercel.app`) e `localhost` para testes locais.

### Publicando as regras de segurança

Usando a Firebase CLI:
```bash
npm install -g firebase-tools
firebase login
firebase init firestore   # aponte para o firestore.rules já existente
firebase deploy --only firestore:rules
```
Ou cole o conteúdo de `firestore.rules` diretamente em **Firestore → Regras** no console.

### O que as regras garantem

- Cada usuário só lê/escreve os próprios documentos, sempre sob `users/{uid}` — nunca
  os dados de outra pessoa (`request.auth.uid == userId`).
- Toda transação, meta e orçamento passa por validação de tipo/formato antes de ser
  aceita (campos obrigatórios, valores numéricos positivos etc).
- Qualquer coleção fora da estrutura prevista é bloqueada por padrão
  (`match /{document=**} { allow read, write: if false; }`).
- Nenhuma consulta usada no app (`orderBy` de campo único) exige índice composto —
  nada extra a configurar em **Firestore → Índices**.

## 3. Modelo de dados (Firestore)

```
users/{uid}
  name, email, photoURL, currency, vaultBalance, categories[]

users/{uid}/transactions/{txId}
  type: 'income' | 'expense'
  description, amount, category, date ('AAAA-MM-DD')
  expenseType: 'essential' | 'non-essential' | 'recurring'   (só despesas)
  paymentMethod: 'PIX' | 'Dinheiro' | 'Débito' | 'Crédito' | 'Boleto'  (só despesas)
  status: 'paid' | 'pending'                                  (só despesas)
  installments: { current, total, groupId } | null

users/{uid}/goals/{goalId}
  name, targetAmount, currentAmount, deadline

users/{uid}/budgets/{budgetId}
  category, limit   (limite mensal usado para os alertas de 80%/100%)
```

Parcelamentos são gravados como N documentos de transação (um por mês), ligados por
`installments.groupId`, gerados em lote com `WriteBatch` — assim cada parcela aparece
corretamente no mês em que vence, nos gráficos e nos relatórios.

## 4. Rodando localmente

Como o app usa `fetch`/módulos via `<script>` simples (sem bundler), basta servir os
arquivos estáticos — não abra `index.html` direto com `file://`, o SDK do Firebase
exige `http(s)://`:

```bash
npx serve .
# ou
python3 -m http.server 8000
```

## 5. Deploy na Vercel

1. Suba a pasta para um repositório no GitHub.
2. Na Vercel: **New Project → Import** o repositório.
3. Framework preset: **Other** (é um site estático puro — sem build step).
4. Deploy. O `vercel.json` já cuida dos rewrites e headers de segurança básicos.
5. Adicione a URL final aos *Authorized domains* do Firebase Authentication (passo 2.6).

## 6. Importação de CSV

O parser (`js/csv-import.js`) aceita arquivos com separador `,` ou `;` e reconhece
colunas por nome (case-insensitive, com ou sem acento): `data`/`date`,
`descricao`/`description`, `categoria`/`category` (opcional), `valor`/`amount`,
`tipo`/`type` (opcional — se ausente, valores negativos viram despesa e positivos
viram receita). Datas aceitas: `AAAA-MM-DD`, `DD/MM/AAAA` ou `DD-MM-AAAA`. Valores
aceitam formato brasileiro (`1.234,56`) ou internacional (`1234.56`). Linhas inválidas
aparecem esmaecidas na prévia e não são importadas.

## 7. Limitações conhecidas / próximos passos sugeridos

- O saldo do **Cofre** é ajustado por um prompt rápido (depósito/retirada) a partir do
  card do dashboard — um formulário dedicado com histórico de movimentações é uma
  evolução natural.
- As notificações de alerta (80%/100%) são recalculadas ao carregar os dados: para
  push notifications reais (fora do app aberto), seria necessário um Cloud Function
  agendada — fora do escopo do plano Spark sem billing habilitado.
- Multi-moeda não está previsto; o formato é fixo em `pt-BR`/BRL.
