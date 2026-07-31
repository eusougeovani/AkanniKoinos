/* ==========================================================================
   CHARTS — configuração padrão do Chart.js para o tema escuro do Koinos
   ========================================================================== */

const ChartTheme = {
    mint: '#2FE6A0',
    mintDim: '#1B8F63',
    coral: '#FF6B6B',
    amber: '#FFB84D',
    blue: '#5B9EFF',
    violet: '#9B8CFF',
    grid: '#1A212B',
    text: '#8D99A8',
    categoryPalette: ['#2FE6A0', '#5B9EFF', '#FFB84D', '#9B8CFF', '#FF6B6B', '#4DD0E1', '#F06292', '#AED581', '#FFD54F', '#7986CB'],
};

if (window.Chart) {
    Chart.defaults.font.family = "'Outfit', sans-serif";
    Chart.defaults.color = ChartTheme.text;
    Chart.defaults.borderColor = ChartTheme.grid;
}

const ChartRegistry = {}; // title -> Chart instance, para destruir antes de recriar

function upsertChart(canvasId, config) {
    const el = document.getElementById(canvasId);
    if (!el) return null;
    if (ChartRegistry[canvasId]) {
        ChartRegistry[canvasId].destroy();
    }
    ChartRegistry[canvasId] = new Chart(el.getContext('2d'), config);
    return ChartRegistry[canvasId];
}

function buildDoughnut(canvasId, labels, data, colors) {
    return upsertChart(canvasId, {
        type: 'doughnut',
        data: {
            labels,
            datasets: [{
                data,
                backgroundColor: colors,
                borderColor: '#11161D',
                borderWidth: 3,
                hoverOffset: 6,
            }],
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            plugins: {
                legend: { display: false },
                tooltip: {
                    backgroundColor: '#1C2430',
                    borderColor: '#212934',
                    borderWidth: 1,
                    padding: 10,
                    callbacks: {
                        label: (ctx) => ` ${ctx.label}: ${formatBRL(ctx.parsed)}`,
                    },
                },
            },
        },
    });
}

function buildLine(canvasId, labels, datasets) {
    return upsertChart(canvasId, {
        type: 'line',
        data: {
            labels,
            datasets: datasets.map(ds => ({
                ...ds,
                tension: 0.35,
                fill: ds.fill ?? false,
                pointRadius: 0,
                pointHoverRadius: 4,
                borderWidth: 2.5,
            })),
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: {
                    display: datasets.length > 1,
                    labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' },
                },
                tooltip: {
                    backgroundColor: '#1C2430',
                    borderColor: '#212934',
                    borderWidth: 1,
                    padding: 10,
                    callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` },
                },
            },
            scales: {
                x: { grid: { color: ChartTheme.grid }, ticks: { color: ChartTheme.text, font: { size: 11 } } },
                y: {
                    grid: { color: ChartTheme.grid },
                    ticks: {
                        color: ChartTheme.text, font: { size: 11 },
                        callback: (v) => 'R$ ' + (v / 1000 >= 1 ? (v / 1000) + 'k' : v),
                    },
                },
            },
        },
    });
}

function buildBar(canvasId, labels, datasets) {
    return upsertChart(canvasId, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'circle' } },
                tooltip: {
                    backgroundColor: '#1C2430', borderColor: '#212934', borderWidth: 1, padding: 10,
                    callbacks: { label: (ctx) => ` ${ctx.dataset.label}: ${formatBRL(ctx.parsed.y)}` },
                },
            },
            scales: {
                x: { grid: { display: false }, ticks: { color: ChartTheme.text, font: { size: 11 } } },
                y: {
                    grid: { color: ChartTheme.grid },
                    ticks: { color: ChartTheme.text, font: { size: 11 }, callback: (v) => 'R$ ' + (v / 1000 >= 1 ? (v / 1000) + 'k' : v) },
                },
            },
        },
    });
}

// Mini sparkline (SVG puro, sem Chart.js) usada nos stat cards
function drawSparkline(svgId, values, color) {
    const svg = document.getElementById(svgId);
    if (!svg || !values.length) return;
    const w = 200, h = 40;
    const max = Math.max(...values, 1);
    const min = Math.min(...values, 0);
    const range = (max - min) || 1;
    const step = w / (values.length - 1 || 1);
    const points = values.map((v, i) => {
        const x = i * step;
        const y = h - ((v - min) / range) * h;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    svg.innerHTML = `
    <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <polygon points="0,${h} ${points} ${w},${h}" fill="${color}" opacity="0.12"/>
  `;
}