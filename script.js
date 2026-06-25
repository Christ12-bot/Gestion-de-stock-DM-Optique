/* ================================================
   script.js - DM OPTIQUE
   Séparé depuis dm_optique_v4.html

   Logique applicative complète :
   - Gestion patients et ordonnances
   - Comptabilité et transactions
   - Facturation et reçus
   - Inventaire / stock
   - Export CSV et sauvegarde JSON
   - Impression via iframe
================================================ */

// ======= ESCAPE XSS =======
function esc(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ======= SECURITY / VALIDATION =======
function validateAmount(v) {
  const n = parseFloat(v);
  if (!isFinite(n) || n <= 0) return { ok: false, msg: 'Montant invalide (doit être > 0).' };
  if (n > 999999999) return { ok: false, msg: 'Montant trop élevé (max 999 999 999 FCFA).' };
  return { ok: true, value: n };
}
function validateQuantity(v) {
  const n = parseInt(v, 10);
  if (!Number.isInteger(n) || n < 0) return { ok: false, msg: 'Quantité invalide (entier ≥ 0).' };
  return { ok: true, value: n };
}
function validateDate(v, allowFuture = false) {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return { ok: false, msg: 'Date invalide.' };
  const d = new Date(v + 'T12:00:00');
  if (isNaN(d.getTime())) return { ok: false, msg: 'Date invalide.' };
  if (!allowFuture && v > todayStr()) return { ok: false, msg: 'La date ne peut pas être dans le futur.' };
  return { ok: true, value: v };
}
function validateText(v, maxLen = 255, required = true) {
  const s = String(v || '').trim();
  if (required && s.length === 0) return { ok: false, msg: 'Ce champ est obligatoire.' };
  if (s.length > maxLen) return { ok: false, msg: `Maximum ${maxLen} caractères.` };
  return { ok: true, value: s };
}

// ======= SECURITY / CSV =======
function csvCell(v) {
  const s = String(v === null || v === undefined ? '' : v);
  let safe = s;
  if (['=', '+', '-', '@', '\t', '\r'].some(c => safe.startsWith(c))) {
    safe = "'" + safe;
  }
  if (safe.includes(';') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    safe = '"' + safe.replace(/"/g, '""') + '"';
  }
  return safe;
}

// ======= SECURITY / JSON IMPORT =======
const IMPORT_SCHEMA = {
  transactions: {
    required: ['id', 'date', 'type', 'amount', 'description', 'category'],
    types: { id: 'string', date: 'string', type: 'string', amount: 'number', description: 'string', category: 'string' }
  },
  inventory: {
    required: ['id', 'name', 'category', 'quantity', 'price'],
    types: { id: 'string', name: 'string', category: 'string', quantity: 'number', price: 'number' }
  },
  invoices: {
    required: ['id', 'patientName', 'date', 'total'],
    types: { id: 'string', patientName: 'string', date: 'string', total: 'number' }
  },
  patients: { required: ['id', 'nom'], types: { id: 'string', nom: 'string' } }
};
function validateImportSchema(d) {
  const TOP_KEYS = ['transactions','inventory','invoices','proformats','patients','nextInvoiceId','version','exportDate','cabinet'];
  const errors = [];
  for (const k of Object.keys(d)) {
    if (!TOP_KEYS.includes(k)) errors.push(`Clé inattendue : "${k}"`);
  }
  for (const [arrayName, schema] of Object.entries(IMPORT_SCHEMA)) {
    const arr = d[arrayName];
    if (!arr) continue;
    if (!Array.isArray(arr)) { errors.push(`"${arrayName}" doit être un tableau.`); continue; }
    arr.forEach((item, i) => {
      schema.required.forEach(field => {
        if (item[field] === undefined) errors.push(`${arrayName}[${i}] : champ manquant "${field}"`);
      });
      Object.entries(schema.types).forEach(([field, type]) => {
        if (item[field] !== undefined && typeof item[field] !== type)
          errors.push(`${arrayName}[${i}].${field} : type attendu "${type}"`);
      });
    });
  }
  return errors;
}

// ======= STATE =======
let state = {
  transactions: [],
  inventory: [],
  invoices: [],
  proformats: [],
  txType: 'income',
  invoiceLines: [],
  nextInvoiceId: 1000
};

// Undo buffer
let undoBuffer = null;
let undoTimer = null;

// ======= STORAGE =======
function save() {
  localStorage.setItem('dmoptique_data', JSON.stringify({
    transactions: state.transactions,
    inventory: state.inventory,
    invoices: state.invoices,
    proformats: state.proformats,
    patients: state.patients,
    nextInvoiceId: state.nextInvoiceId
  }));
}
function load() {
  const raw = localStorage.getItem('dmoptique_data');
  if (raw) {
    const d = JSON.parse(raw);
    state.transactions = d.transactions || [];
    state.inventory = d.inventory || [];
    state.invoices = d.invoices || [];
    state.proformats = d.proformats || [];
    state.patients = d.patients || [];
    state.nextInvoiceId = d.nextInvoiceId || (1000 + state.invoices.length);
  } else {
    const d = (n) => { const dt = new Date(); dt.setDate(dt.getDate()-n); return dt.toISOString().split('T')[0]; };
    state.transactions = [
      { id: uid(), date: d(0), type: 'income', amount: 35000, description: 'Consultation + examen', category: 'Consultation' },
      { id: uid(), date: d(1), type: 'income', amount: 85000, description: 'Vente montures', category: 'Vente Matériel' },
      { id: uid(), date: d(2), type: 'expense', amount: 45000, description: 'Réapprovisionnement verres', category: 'Fournisseur' },
      { id: uid(), date: d(3), type: 'income', amount: 25000, description: 'Consultation Dr. Kamdem', category: 'Consultation' },
      { id: uid(), date: d(5), type: 'expense', amount: 120000, description: 'Loyer mensuel', category: 'Loyer' },
      { id: uid(), date: d(6), type: 'income', amount: 60000, description: 'Vente verres progressifs', category: 'Vente Verres' },
    ];
    state.inventory = [
      { id: uid(), name: 'Monture Ray-Ban RX5154', category: 'Montures', quantity: 15, price: 45000, threshold: 5 },
      { id: uid(), name: 'Monture Silhouette 1590', category: 'Montures', quantity: 3, price: 75000, threshold: 5 },
      { id: uid(), name: 'Verre Essilor Varilux X', category: 'Verres Optiques', quantity: 8, price: 95000, threshold: 10 },
      { id: uid(), name: 'Lentilles Air Optix 30pk', category: 'Lentilles', quantity: 0, price: 18000, threshold: 5 },
      { id: uid(), name: 'Solution Renu 360ml', category: 'Solutions', quantity: 22, price: 7500, threshold: 10 },
      { id: uid(), name: 'Verre Zeiss Single 1.6', category: 'Verres Optiques', quantity: 12, price: 55000, threshold: 8 },
    ];
    state.invoices = [
      { id: uid(), displayId: '1042', patientName: 'MBARGA Alain', date: d(1), items: [{desc:'Consultation', qty:1, price:25000},{desc:'Monture Ray-Ban', qty:1, price:45000}], total: 70000, status: 'payée' },
      { id: uid(), displayId: '1041', patientName: 'FOTSO Marie', date: d(3), items: [{desc:'Examen de la vue', qty:1, price:15000}], total: 15000, status: 'payée' },
    ];
    state.nextInvoiceId = 1043;
    save();
  }
}

function uid() { return Math.random().toString(36).slice(2,10); }

// ======= FORMATTING =======
function fcfa(n) {
  return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(n) + ' FCFA';
}
function fmtDate(d) {
  if (!d) return '';
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
}
function todayStr() { return new Date().toISOString().split('T')[0]; }

// ======= TOAST =======
function toast(msg, withUndo = false) {
  const el = document.getElementById('toast');
  document.getElementById('toast-msg').textContent = msg;
  const undoBtn = document.getElementById('toast-undo');
  if (withUndo) undoBtn.classList.add('visible');
  else undoBtn.classList.remove('visible');
  el.classList.add('show');
  setTimeout(() => { el.classList.remove('show'); undoBtn.classList.remove('visible'); }, withUndo ? 5000 : 2800);
}

// ======= UNDO =======
function scheduleUndo(type, data) {
  undoBuffer = { type, data };
  if (undoTimer) clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { undoBuffer = null; }, 5000);
}
function undoDelete() {
  if (!undoBuffer) return;
  const { type, data } = undoBuffer;
  if (type === 'transaction') state.transactions.push(data);
  else if (type === 'inventory') state.inventory.push(data);
  else if (type === 'invoice') state.invoices.push(data);
  else if (type === 'patient') state.patients.push(data);
  else if (type === 'proformat') state.proformats.push(data);
  undoBuffer = null;
  saveSecure(); navigate(currentPage); updateNavBadge();
  toast('Restauré avec succès ✓');
}

// ======= MODAL =======
function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

// ======= NAVIGATION =======
let currentPage = 'dashboard';
function navigate(page) {
  currentPage = page;
  document.querySelectorAll('.nav-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.page === page);
  });
  const titles = { dashboard: 'Vue d\'ensemble', transactions: 'Comptabilité', invoices: 'Facturation', proformats: 'Proformats', inventory: 'Inventaire & Stock', patients: 'Carnet Patients', stats: 'Statistiques' };
  document.getElementById('topbar-title').textContent = titles[page] || page;
  renderPage(page);
  updateNavBadge();
}

function updateNavBadge() {
  const lowCount = state.inventory.filter(i => i.quantity <= (i.threshold || 10)).length;
  const btn = document.getElementById('nav-inventory');
  let badge = btn.querySelector('.badge');
  if (lowCount > 0) {
    if (!badge) { badge = document.createElement('span'); badge.className = 'badge'; btn.appendChild(badge); }
    badge.textContent = lowCount;
  } else if (badge) badge.remove();
}

// ======= STATS =======
function getStats() {
  return state.transactions.reduce((a, t) => {
    if (t.type === 'income') { a.income += t.amount; a.balance += t.amount; }
    else { a.expense += t.amount; a.balance -= t.amount; }
    return a;
  }, { income: 0, expense: 0, balance: 0 });
}

function getMonthStats(yyyy_mm) {
  const txs = state.transactions.filter(t => t.date && t.date.startsWith(yyyy_mm));
  return txs.reduce((a, t) => {
    if (t.type === 'income') { a.income += t.amount; a.balance += t.amount; }
    else { a.expense += t.amount; a.balance -= t.amount; }
    return a;
  }, { income: 0, expense: 0, balance: 0 });
}

// ======= PAGES =======
function renderPage(page) {
  const c = document.getElementById('content');
  const a = document.getElementById('topbar-actions');
  a.innerHTML = '';
  if (page === 'dashboard') { c.innerHTML = renderDashboard(); bindDashboard(); }
  else if (page === 'transactions') {
    c.innerHTML = renderTransactions(); bindTransactions();
    a.innerHTML = '<button class="btn btn-primary" onclick="openTxModal()"><b>+</b> Nouvelle opération</button>';
  }
  else if (page === 'invoices') {
    c.innerHTML = renderInvoices(); bindInvoices();
    a.innerHTML = '<button class="btn btn-primary" onclick="openInvoiceModal()"><b>+</b> Nouveau reçu</button>';
  }
  else if (page === 'inventory') {
    c.innerHTML = renderInventory(); bindInventory();
    a.innerHTML = '<button class="btn btn-primary" onclick="openInvModal()"><b>+</b> Ajouter produit</button>';
  }
  else if (page === 'patients') {
    c.innerHTML = renderPatients(); bindPatients();
    a.innerHTML = '<button class="btn btn-primary" onclick="openPatientModal()"><b>+</b> Nouveau patient</button>';
  }
  else if (page === 'proformats') {
    c.innerHTML = renderProformats(); bindProformats();
    a.innerHTML = '<button class="btn btn-primary" onclick="openProformatModal()"><b>+</b> Nouveau proformat</button>';
  }
  else if (page === 'stats') {
    c.innerHTML = renderStats();
  }
}

// --- DASHBOARD ---
function renderDashboard() {
  const s = getStats();
  const now = new Date();
  const ymm = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  const ms = getMonthStats(ymm);
  const lowItems = state.inventory.filter(i => i.quantity <= (i.threshold || 10));
  const recentTx = [...state.transactions].sort((a,b) => b.date.localeCompare(a.date)).slice(0, 5);
  const invValue = state.inventory.reduce((s,i) => s + i.price * i.quantity, 0);

  const monthNames = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const months6 = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const ms2 = getMonthStats(key);
    months6.push({ label: monthNames[d.getMonth()], income: ms2.income, expense: ms2.expense });
  }
  const maxVal = Math.max(...months6.map(m => Math.max(m.income, m.expense)), 1);

  // Improved SVG chart with Y-axis labels
  const svgW = 540; const svgH = 150;
  const chartLeft = 80; const chartRight = svgW - 10;
  const chartTop = 10; const chartBottom = svgH - 25;
  const chartW = chartRight - chartLeft;
  const chartH = chartBottom - chartTop;
  const step = chartW / 6;
  const barW = 16;

  let bars = '';
  // Y-axis lines and labels
  const ySteps = [0, 0.25, 0.5, 0.75, 1.0];
  ySteps.forEach(pct => {
    const y = chartBottom - pct * chartH;
    const val = maxVal * pct;
    const label = val >= 1000000 ? (val/1000000).toFixed(1)+'M' : val >= 1000 ? Math.round(val/1000)+'k' : Math.round(val);
    bars += `<line x1="${chartLeft}" y1="${y}" x2="${chartRight}" y2="${y}" stroke="#E2DED6" stroke-width="0.5"/>`;
    if (pct > 0) bars += `<text x="${chartLeft-6}" y="${y}" text-anchor="end" fill="#9E9A94" font-size="9" font-family="DM Sans" dominant-baseline="central">${label}</text>`;
  });

  months6.forEach((m, i) => {
    const x = chartLeft + i * step + step/2;
    const ih = (m.income / maxVal) * chartH;
    const eh = (m.expense / maxVal) * chartH;
    bars += `<rect x="${x - barW - 2}" y="${chartBottom - ih}" width="${barW}" height="${Math.max(ih,1)}" fill="#D0E8F8" rx="2"/>`;
    bars += `<rect x="${x + 2}" y="${chartBottom - eh}" width="${barW}" height="${Math.max(eh,1)}" fill="#F5CACA" rx="2"/>`;
    // Value labels on hover (title tooltip)
    if (m.income > 0) bars += `<title>Entrées: ${fcfa(m.income)}</title>`;
    bars += `<text x="${x}" y="${chartBottom + 14}" text-anchor="middle" fill="#9E9A94" font-size="10" font-family="DM Sans">${esc(m.label)}</text>`;
  });

  const lowHtml = lowItems.length === 0
    ? '<div style="color:var(--text3);font-size:13px;padding:12px 0">✅ Tous les stocks sont à un niveau correct.</div>'
    : lowItems.map(i => `
      <div class="alert ${i.quantity===0?'alert-red':'alert-orange'}">
        <span>${i.quantity===0?'🔴':'🟠'}</span>
        <div style="flex:1">
          <strong>${esc(i.name)}</strong>
          <div style="font-size:12px;margin-top:1px">${esc(i.category)} — ${i.quantity} restant${i.quantity>1?'s':''} <span style="opacity:.7">(seuil: ${i.threshold||10})</span></div>
        </div>
        <span class="badge ${i.quantity===0?'badge-red':'badge-orange'}">${i.quantity===0?'Rupture':'Faible'}</span>
      </div>`).join('');

  return `<div class="page">
  <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;margin-bottom:4px">
    <div class="section-title">Vue d'ensemble</div>
    <div style="display:flex;gap:8px">
      <button class="btn btn-sm" onclick="navigate('stats')" style="font-size:12px">📈 Statistiques</button>
      <button class="btn btn-sm" onclick="openModal('modal-backup')" style="font-size:12px">💾 Sauvegarder</button>
    </div>
  </div>
  <div class="section-sub">Tableau de bord du cabinet</div>

  <div class="stat-grid">
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--blue-bg);color:var(--blue)">💰</div>
      <div class="stat-label">Solde de caisse (total)</div>
      <div class="stat-value" style="color:${s.balance>=0?'var(--blue)':'var(--red)'}">${fcfa(s.balance)}</div>
      <div class="stat-delta">Depuis le début</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--green-bg);color:var(--green)">⬆</div>
      <div class="stat-label">Total entrées</div>
      <div class="stat-value" style="color:var(--green)">${fcfa(s.income)}</div>
      <div class="stat-delta">Ce mois: ${fcfa(ms.income)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--red-bg);color:var(--red)">⬇</div>
      <div class="stat-label">Total dépenses</div>
      <div class="stat-value" style="color:var(--red)">${fcfa(s.expense)}</div>
      <div class="stat-delta">Ce mois: ${fcfa(ms.expense)}</div>
    </div>
    <div class="stat-card" style="cursor:pointer" onclick="navigate('patients')">
      <div class="stat-icon" style="background:#FFF3E0;color:#E65100">👥</div>
      <div class="stat-label">Patients enregistrés</div>
      <div class="stat-value">${state.patients.length}</div>
      <div class="stat-delta">${state.invoices.length} reçus émis</div>
    </div>
    <div class="stat-card" style="cursor:pointer" onclick="navigate('stats')">
      <div class="stat-icon" style="background:#F3EDFA;color:#5B4BB5">📦</div>
      <div class="stat-label">Valeur stock</div>
      <div class="stat-value">${fcfa(invValue)}</div>
      <div class="stat-delta">${state.inventory.length} références</div>
    </div>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:20px">
    <div class="card" style="grid-column:span 2">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <div style="font-weight:600;font-size:14px">Activité des 6 derniers mois</div>
        <div style="display:flex;gap:12px;font-size:11px;color:var(--text2)">
          <span><span style="display:inline-block;width:10px;height:10px;background:#D0E8F8;border-radius:2px;margin-right:4px"></span>Entrées</span>
          <span><span style="display:inline-block;width:10px;height:10px;background:#F5CACA;border-radius:2px;margin-right:4px"></span>Sorties</span>
        </div>
      </div>
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;height:auto" xmlns="http://www.w3.org/2000/svg">${bars}</svg>
    </div>

    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:14px">Dernières opérations</div>
      ${recentTx.length === 0 ? '<div style="color:var(--text3);font-size:13px">Aucune opération.</div>' : recentTx.map(t => `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)">
          <div>
            <div style="font-size:13px;font-weight:500">${esc(t.description)}</div>
            <div style="font-size:11px;color:var(--text3)">${fmtDate(t.date)} · ${esc(t.category)}</div>
          </div>
          <span style="font-weight:600;font-size:13px;color:${t.type==='income'?'var(--green)':'var(--red)'}">
            ${t.type==='income'?'+':'−'}${fcfa(t.amount)}
          </span>
        </div>`).join('')}
    </div>

    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:14px;color:${lowItems.length?'var(--red)':'var(--text)'}">
        ${lowItems.length ? '⚠ Alertes stock' : '✅ Alertes stock'}
        ${lowItems.length ? `<span class="badge badge-red" style="margin-left:8px">${lowItems.length}</span>` : ''}
      </div>
      ${lowHtml}
    </div>
  </div>
  </div>`;
}
function bindDashboard() {}

// --- TRANSACTIONS ---
let txFilter = { month: '', search: '', type: '' };
let editingTxId = null;

function renderTransactions() {
  const months = [...new Set(state.transactions.map(t => t.date?.substring(0,7)).filter(Boolean))].sort().reverse();
  const now = new Date();
  const ymm = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}`;
  if (!txFilter.month) txFilter.month = months[0] || ymm;

  const filtered = state.transactions.filter(t => {
    const mok = !txFilter.month || t.date?.startsWith(txFilter.month);
    const tok = !txFilter.type || t.type === txFilter.type;
    const sok = !txFilter.search || t.description?.toLowerCase().includes(txFilter.search.toLowerCase()) || t.category?.toLowerCase().includes(txFilter.search.toLowerCase());
    return mok && tok && sok;
  }).sort((a,b) => b.date?.localeCompare(a.date));

  const ms = filtered.reduce((a,t) => {
    if(t.type==='income'){a.inc+=t.amount;}else{a.exp+=t.amount;}return a;
  },{inc:0,exp:0});

  const monthLabel = (ym) => {
    if(!ym) return 'Tous';
    const [y,m] = ym.split('-');
    return new Date(y,m-1).toLocaleDateString('fr-FR',{month:'long',year:'numeric'}).replace(/^\w/,s=>s.toUpperCase());
  };

  return `<div class="page">
  <div class="section-title">Comptabilité</div>
  <div class="section-sub">Historique des opérations</div>

  <div class="stat-grid" style="grid-template-columns:repeat(3,1fr);margin-bottom:20px">
    <div class="stat-card"><div class="stat-label">Entrées</div><div class="stat-value" style="color:var(--green);font-size:17px">${fcfa(ms.inc)}</div></div>
    <div class="stat-card"><div class="stat-label">Sorties</div><div class="stat-value" style="color:var(--red);font-size:17px">${fcfa(ms.exp)}</div></div>
    <div class="stat-card"><div class="stat-label">Bilan période</div><div class="stat-value" style="color:${ms.inc-ms.exp>=0?'var(--blue)':'var(--red)'};font-size:17px">${ms.inc-ms.exp>=0?'+':''}${fcfa(ms.inc-ms.exp)}</div></div>
  </div>

  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
    <div class="filter-row" style="margin-bottom:0;flex:1">
      <select id="filter-month" onchange="txFilter.month=this.value;renderPage('transactions')">
        <option value="">Tous les mois</option>
        ${months.map(m=>`<option value="${m}" ${txFilter.month===m?'selected':''}>${monthLabel(m)}</option>`).join('')}
      </select>
      <select id="filter-type" onchange="txFilter.type=this.value;renderPage('transactions')">
        <option value="">Tous types</option>
        <option value="income" ${txFilter.type==='income'?'selected':''}>Entrées</option>
        <option value="expense" ${txFilter.type==='expense'?'selected':''}>Sorties</option>
      </select>
      <input type="text" id="filter-search" placeholder="🔍 Rechercher..." value="${esc(txFilter.search)}" oninput="txFilter.search=this.value;renderPage('transactions')">
    </div>
    <button class="btn btn-sm btn-success" onclick="exportCSV()" style="white-space:nowrap">⬇ Export CSV</button>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Date</th><th>Description</th><th>Catégorie</th>
          <th class="th-right">Montant</th><th class="th-center">Type</th><th class="th-center">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.length === 0 ? '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text3)">Aucune opération trouvée.</td></tr>' :
        filtered.map(t => `
          <tr>
            <td style="color:var(--text2)">${fmtDate(t.date)}</td>
            <td style="font-weight:500">${esc(t.description)}</td>
            <td><span class="badge ${t.type==='income'?'badge-blue':'badge-orange'}">${esc(t.category)}</span></td>
            <td class="td-right" style="font-weight:600;color:${t.type==='income'?'var(--green)':'var(--red)'}">${t.type==='income'?'+':'−'}${fcfa(t.amount)}</td>
            <td class="td-center"><span class="badge ${t.type==='income'?'badge-green':'badge-red'}">${t.type==='income'?'Entrée':'Sortie'}</span></td>
            <td class="td-center" style="display:flex;gap:6px;justify-content:center">
              <button class="btn btn-sm edit-btn" onclick="editTx('${t.id}')">✏</button>
              <button class="btn btn-sm btn-danger" onclick="deleteTx('${t.id}')">🗑</button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>
  </div>
  </div>`;
}
function bindTransactions() {}

// --- INVOICES ---
let invSearch = '';
function renderInvoices() {
  const filtered = state.invoices.filter(i =>
    !invSearch || i.patientName?.toLowerCase().includes(invSearch.toLowerCase()) || i.displayId?.includes(invSearch)
  ).sort((a,b) => b.date?.localeCompare(a.date));

  return `<div class="page">
  <div class="section-title">Facturation & Reçus</div>
  <div class="section-sub">${state.invoices.length} reçu${state.invoices.length>1?'s':''} enregistré${state.invoices.length>1?'s':''}</div>

  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px">
    <input type="text" placeholder="🔍 Rechercher patient ou N° reçu..." value="${esc(invSearch)}" oninput="invSearch=this.value;renderPage('invoices')" style="max-width:340px">
    <button class="btn btn-sm btn-success" onclick="exportInvoicesCSV()">⬇ Export CSV</button>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>N° Reçu</th><th>Date</th><th>Patient</th>
          <th class="th-right">Total versé</th><th class="th-center">Statut</th><th class="th-right">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.length === 0 ? '<tr><td colspan="6" style="text-align:center;padding:40px;color:var(--text3)">Aucun reçu trouvé.</td></tr>' :
        filtered.map(i => `
          <tr>
            <td style="font-weight:600;color:var(--blue)">FAC-${esc(i.displayId || i.id.slice(-4).toUpperCase())}</td>
            <td style="color:var(--text2)">${fmtDate(i.date)}</td>
            <td style="font-weight:500">${esc(i.patientName)}</td>
            <td class="td-right" style="font-weight:600">${fcfa(i.total)}</td>
            <td class="td-center"><span class="badge badge-green">Payée</span></td>
            <td class="td-right" style="display:flex;gap:6px;justify-content:flex-end">
              <button class="btn btn-sm" onclick="viewInvoice('${i.id}')">👁 Voir</button>
              <button class="btn btn-sm btn-danger" onclick="deleteInvoice('${i.id}')">🗑</button>
            </td>
          </tr>`).join('')}
      </tbody>
    </table>
  </div>
  </div>`;
}
function bindInvoices() {}

// --- INVENTORY ---
let invSearchFilter = '', invCatFilter = '';
let editingInvId = null;

function renderInventory() {
  const cats = [...new Set(state.inventory.map(i => i.category))].sort();
  const filtered = state.inventory.filter(i => {
    const sok = !invSearchFilter || i.name?.toLowerCase().includes(invSearchFilter.toLowerCase());
    const cok = !invCatFilter || i.category === invCatFilter;
    return sok && cok;
  });
  const totalVal = state.inventory.reduce((s,i) => s + i.price*i.quantity, 0);

  return `<div class="page">
  <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;margin-bottom:4px">
    <div class="section-title">Inventaire & Stock</div>
    <button class="btn btn-sm btn-success" onclick="exportInventoryCSV()">⬇ Export CSV</button>
  </div>
  <div class="section-sub">Valeur totale du stock : <strong>${fcfa(totalVal)}</strong></div>

  <div class="filter-row">
    <input type="text" placeholder="🔍 Rechercher un produit..." value="${esc(invSearchFilter)}" oninput="invSearchFilter=this.value;renderPage('inventory')" style="max-width:300px">
    <select id="inv-cat-filter" onchange="invCatFilter=this.value;renderPage('inventory')">
      <option value="">Toutes catégories</option>
      ${cats.map(c => `<option value="${c}" ${invCatFilter===c?'selected':''}>${esc(c)}</option>`).join('')}
    </select>
  </div>

  <div class="table-wrap">
    <table>
      <thead>
        <tr>
          <th>Produit</th><th>Catégorie</th>
          <th class="th-right">Prix unitaire</th><th class="th-right">Quantité</th>
          <th class="th-right">Valeur</th><th class="th-center">Statut</th><th class="th-center">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.length === 0 ? '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--text3)">Aucun produit trouvé.</td></tr>' :
        filtered.map(i => {
          const threshold = i.threshold || 10;
          const status = i.quantity===0 ? ['badge-red','Rupture'] : i.quantity<=threshold ? ['badge-orange','Stock faible'] : ['badge-green','En stock'];
          const pct = Math.min(100, (i.quantity/Math.max(threshold*2,1))*100);
          const barColor = i.quantity===0?'var(--red)':i.quantity<=threshold?'var(--orange)':'var(--green)';
          return `<tr>
            <td style="font-weight:500">${esc(i.name)}</td>
            <td style="color:var(--text2)">${esc(i.category)}</td>
            <td class="td-right">${fcfa(i.price)}</td>
            <td class="td-right">
              <strong>${i.quantity}</strong>
              <div class="progress-bar"><div class="progress-fill" style="width:${pct}%;background:${barColor}"></div></div>
            </td>
            <td class="td-right" style="color:var(--text2)">${fcfa(i.price*i.quantity)}</td>
            <td class="td-center"><span class="badge ${status[0]}">${status[1]}</span></td>
            <td class="td-center" style="display:flex;gap:4px;justify-content:center">
              <button class="btn btn-sm edit-btn" onclick="editInvItem('${i.id}')">✏</button>
              <button class="btn btn-sm btn-danger" onclick="deleteInvItem('${i.id}')">🗑</button>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
  </div>
  </div>`;
}
function bindInventory() {}

// ======= ACTIONS =======

// TX
function setTxType(t) {
  state.txType = t;
  document.getElementById('btn-income').className = `toggle-btn ${t==='income'?'active-income':''}`;
  document.getElementById('btn-expense').className = `toggle-btn ${t==='expense'?'active-expense':''}`;
}
function openTxModal() {
  editingTxId = null;
  document.getElementById('modal-tx-title').textContent = 'Nouvelle opération';
  document.getElementById('tx-amount').value = '';
  document.getElementById('tx-desc').value = '';
  document.getElementById('tx-date').value = todayStr();
  setTxType('income');
  openModal('modal-tx');
}
function editTx(id) {
  const t = state.transactions.find(x => x.id === id);
  if (!t) return;
  editingTxId = id;
  document.getElementById('modal-tx-title').textContent = 'Modifier l\'opération';
  document.getElementById('tx-amount').value = t.amount;
  document.getElementById('tx-desc').value = t.description;
  document.getElementById('tx-date').value = t.date;
  document.getElementById('tx-cat').value = t.category;
  setTxType(t.type);
  openModal('modal-tx');
}
function saveTransaction() {
  const amountRaw = document.getElementById('tx-amount').value;
  const desc = document.getElementById('tx-desc').value.trim();
  const cat = document.getElementById('tx-cat').value;
  const date = document.getElementById('tx-date').value;
  const amtResult = validateAmount(amountRaw);
  if (!amtResult.ok) { toast(amtResult.msg); return; }
  const descResult = validateText(desc, 255, true);
  if (!descResult.ok) { toast(descResult.msg); return; }
  const dateResult = validateDate(date, false);
  if (!dateResult.ok) { toast(dateResult.msg); return; }
  const amount = amtResult.value;
  if (editingTxId) {
    const idx = state.transactions.findIndex(x => x.id === editingTxId);
    if (idx !== -1) state.transactions[idx] = { ...state.transactions[idx], date, type: state.txType, amount, description: descResult.value, category: cat };
    toast('Opération modifiée ✓');
  } else {
    state.transactions.push({ id: uid(), date, type: state.txType, amount, description: descResult.value, category: cat });
    toast('Opération enregistrée ✓');
  }
  editingTxId = null;
  saveSecure(); closeModal('modal-tx'); navigate(currentPage);
}
function deleteTx(id) {
  const item = state.transactions.find(t => t.id === id);
  if (!item) return;
  state.transactions = state.transactions.filter(t => t.id !== id);
  scheduleUndo('transaction', item);
  saveSecure(); navigate(currentPage);
  toast('Opération supprimée.', true);
}

// INVENTORY
function openInvModal() {
  editingInvId = null;
  document.getElementById('modal-inv-title').textContent = 'Ajouter au stock';
  document.getElementById('inv-save-btn').textContent = 'Enregistrer';
  document.getElementById('inv-name').value='';
  document.getElementById('inv-qty').value='';
  document.getElementById('inv-price').value='';
  document.getElementById('inv-threshold').value='10';
  openModal('modal-inv');
}
function editInvItem(id) {
  const item = state.inventory.find(i => i.id === id);
  if (!item) return;
  editingInvId = id;
  document.getElementById('modal-inv-title').textContent = 'Modifier le produit';
  document.getElementById('inv-save-btn').textContent = 'Mettre à jour';
  document.getElementById('inv-name').value = item.name;
  document.getElementById('inv-cat').value = item.category;
  document.getElementById('inv-qty').value = item.quantity;
  document.getElementById('inv-price').value = item.price;
  document.getElementById('inv-threshold').value = item.threshold || 10;
  openModal('modal-inv');
}
function saveInventoryItem() {
  const nameRaw = document.getElementById('inv-name').value.trim();
  const cat = document.getElementById('inv-cat').value;
  const qtyRaw = document.getElementById('inv-qty').value;
  const priceRaw = document.getElementById('inv-price').value;
  const threshold = parseInt(document.getElementById('inv-threshold').value) || 10;
  const nameResult = validateText(nameRaw, 255, true);
  if (!nameResult.ok) { toast(nameResult.msg); return; }
  const qtyResult = validateQuantity(qtyRaw);
  if (!qtyResult.ok) { toast(qtyResult.msg); return; }
  const priceResult = validateAmount(priceRaw);
  if (!priceResult.ok) { toast(priceResult.msg); return; }
  if (editingInvId) {
    const idx = state.inventory.findIndex(i => i.id === editingInvId);
    if (idx !== -1) state.inventory[idx] = { ...state.inventory[idx], name: nameResult.value, category: cat, quantity: qtyResult.value, price: priceResult.value, threshold };
    toast('Produit modifié ✓');
  } else {
    state.inventory.push({ id: uid(), name: nameResult.value, category: cat, quantity: qtyResult.value, price: priceResult.value, threshold });
    toast('Produit ajouté ✓');
  }
  editingInvId = null;
  saveSecure(); closeModal('modal-inv'); navigate(currentPage); updateNavBadge();
}
function deleteInvItem(id) {
  const item = state.inventory.find(i => i.id === id);
  if (!item) return;
  state.inventory = state.inventory.filter(i => i.id !== id);
  scheduleUndo('inventory', item);
  saveSecure(); navigate(currentPage); updateNavBadge();
  toast('Produit supprimé.', true);
}

// INVOICE
function openInvoiceModal() {
  _invSelectedPatientId = null;
  clearInvPatient();
  document.getElementById('inv-nom').value='';
  document.getElementById('inv-prenom').value='';
  document.getElementById('inv-gamme').value='UNIFOCALE';
  document.getElementById('inv-date').value=todayStr();
  // Reset prescription
  ['rx-od-sph','rx-od-cyl','rx-od-axe','rx-od-prisme','rx-od-visus','rx-od-add',
   'rx-og-sph','rx-og-cyl','rx-og-axe','rx-og-prisme','rx-og-visus','rx-og-add']
    .forEach(id => { const el = document.getElementById(id); if(el) el.value=''; });
  // Reset verres
  document.getElementById('verre-matiere').value='ORGANIQUE';
  document.getElementById('verre-type').value='UNIFOCAL';
  document.getElementById('verre-indice').value='1.60';
  document.getElementById('verre-traitements').value='ANTI REFLET / ANTI RAYURE';
  document.getElementById('verre-teinte').value='';
  document.getElementById('verre-prix').value='';
  // Reset monture
  document.getElementById('mont-type').value='ACETATE';
  document.getElementById('mont-marque').value='';
  document.getElementById('mont-nom').value='';
  document.getElementById('mont-mensurations').value='';
  document.getElementById('mont-couleur').value='';
  document.getElementById('mont-prix').value='';
  document.getElementById('inv-couverture').value='';
  updateInvoiceTotal();
  openModal('modal-invoice');
}
function updateInvoiceTotal() {
  const vp = parseFloat(document.getElementById('verre-prix')?.value) || 0;
  const mp = parseFloat(document.getElementById('mont-prix')?.value) || 0;
  const total = vp + mp;
  const el = document.getElementById('invoice-total-preview');
  if (el) el.textContent = fcfa(total);
  const cov = Math.min(100, Math.max(0, parseFloat(document.getElementById('inv-couverture')?.value) || 0));
  const prev = document.getElementById('invoice-coverage-preview');
  if (prev) {
    if (cov > 0) {
      prev.style.display = '';
      const partAssurance = Math.round(total * cov / 100);
      const partPatient = total - partAssurance;
      document.getElementById('invoice-part-assurance').textContent = fcfa(partAssurance);
      document.getElementById('invoice-part-patient').textContent = fcfa(partPatient);
    } else {
      prev.style.display = 'none';
    }
  }
}
function saveInvoice() {
  const nom = document.getElementById('inv-nom').value.trim();
  const prenom = document.getElementById('inv-prenom').value.trim();
  const gamme = document.getElementById('inv-gamme').value;
  const date = document.getElementById('inv-date').value;
  if (!nom || !date) { toast('Veuillez saisir le nom du patient.'); return; }
  if (date > todayStr()) { toast('La date ne peut pas être dans le futur.'); return; }
  const verrePrix = parseFloat(document.getElementById('verre-prix').value) || 0;
  const montPrix = parseFloat(document.getElementById('mont-prix').value) || 0;
  const total = verrePrix + montPrix;
  if (total === 0) { toast('Veuillez saisir au moins un prix (verres ou monture).'); return; }
  const cov = Math.min(100, Math.max(0, parseFloat(document.getElementById('inv-couverture').value) || 0));

  const rx = {
    od: {
      sph: document.getElementById('rx-od-sph').value.trim(),
      cyl: document.getElementById('rx-od-cyl').value.trim(),
      axe: document.getElementById('rx-od-axe').value.trim(),
      prisme: document.getElementById('rx-od-prisme').value.trim(),
      visus: document.getElementById('rx-od-visus').value.trim(),
      add: document.getElementById('rx-od-add').value.trim()
    },
    og: {
      sph: document.getElementById('rx-og-sph').value.trim(),
      cyl: document.getElementById('rx-og-cyl').value.trim(),
      axe: document.getElementById('rx-og-axe').value.trim(),
      prisme: document.getElementById('rx-og-prisme').value.trim(),
      visus: document.getElementById('rx-og-visus').value.trim(),
      add: document.getElementById('rx-og-add').value.trim()
    }
  };
  const verre = {
    matiere: document.getElementById('verre-matiere').value,
    type: document.getElementById('verre-type').value,
    indice: document.getElementById('verre-indice').value,
    traitements: document.getElementById('verre-traitements').value.trim(),
    teinte: document.getElementById('verre-teinte').value.trim(),
    prix: verrePrix
  };
  const monture = {
    type: document.getElementById('mont-type').value,
    marque: document.getElementById('mont-marque').value.trim(),
    nom: document.getElementById('mont-nom').value.trim(),
    mensurations: document.getElementById('mont-mensurations').value.trim(),
    couleur: document.getElementById('mont-couleur').value.trim(),
    prix: montPrix
  };

  state.nextInvoiceId = (state.nextInvoiceId || 1000) + 1;
  const displayId = String(state.nextInvoiceId);
  const patientName = `${nom}${prenom?' — '+prenom:''}`;
  const patientId = _invSelectedPatientId || resolvePatientId(nom);
  const inv = { id: uid(), displayId, nom, prenom, gamme, patientName, date, verre, monture, total, rx, status: 'payée', patientId, couverture: cov };
  state.invoices.push(inv);
  state.transactions.push({ id: uid(), date, type: 'income', amount: total, description: `Reçu FAC-${displayId} — ${nom}`, category: 'Facturation' });
  // Mettre à jour la gamme du patient si lié
  if (patientId) {
    const pt = state.patients.find(x => x.id === patientId);
    if (pt && gamme) pt.gamme = gamme;
  }
  saveSecure(); closeModal('modal-invoice'); navigate(currentPage);
  setTimeout(() => viewInvoice(inv.id), 100);
  toast('Reçu généré ✓');
}
function deleteInvoice(id) {
  const item = state.invoices.find(i => i.id === id);
  if (!item) return;
  state.invoices = state.invoices.filter(i => i.id !== id);
  scheduleUndo('invoice', item);
  saveSecure(); navigate(currentPage);
  toast('Reçu supprimé.', true);
}

function viewInvoice(id) {
  const inv = state.invoices.find(i => i.id === id);
  if (!inv) return;

  // Compatibilité avec anciens reçus (format items)
  const isLegacy = !inv.verre && inv.items;

  const legacyHtml = isLegacy ? `
    <table style="width:100%;border-collapse:collapse;margin-bottom:10px;">
      <thead>
        <tr style="background:#F7F6F2;">
          <th style="padding:8px 10px;border:1px solid #ddd;font-size:11px;text-transform:uppercase;color:#6B6761;text-align:left">Description</th>
          <th style="padding:8px 10px;border:1px solid #ddd;font-size:11px;text-transform:uppercase;color:#6B6761;text-align:center">Qté</th>
          <th style="padding:8px 10px;border:1px solid #ddd;font-size:11px;text-transform:uppercase;color:#6B6761;text-align:right">Prix</th>
          <th style="padding:8px 10px;border:1px solid #ddd;font-size:11px;text-transform:uppercase;color:#6B6761;text-align:right">Total</th>
        </tr>
      </thead>
      <tbody>
        ${(inv.items||[]).map(l=>`<tr><td style="padding:7px 10px;border:1px solid #eee">${esc(l.desc)}</td><td style="padding:7px 10px;border:1px solid #eee;text-align:center">${l.qty}</td><td style="padding:7px 10px;border:1px solid #eee;text-align:right">${fcfa(l.price)}</td><td style="padding:7px 10px;border:1px solid #eee;text-align:right;font-weight:600">${fcfa(l.qty*l.price)}</td></tr>`).join('')}
      </tbody>
    </table>
  ` : '';

  const rx = inv.rx;
  const v = inv.verre || {};
  const m = inv.monture || {};
  const nom = inv.nom || inv.patientName || '';
  const prenom = inv.prenom || '';
  const gamme = inv.gamme || '';

  const prescHtml = rx ? `
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;color:#1A1916;border-bottom:2px solid #aaa;padding-bottom:4px;margin-bottom:10px;text-decoration:underline">PRESCRIPTIONS</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:left;width:6%"></th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">SPHERE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">CYLINDRE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">AXE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">PRISME</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">VISUS</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:12px;font-style:italic">ADDITION</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-size:14px;font-style:italic;font-weight:700;text-align:center">OD</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.sph)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.cyl)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.axe)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.prisme)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.visus)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.od?.add)||'/'}</td>
          </tr>
          <tr>
            <td style="padding:8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-size:14px;font-style:italic;font-weight:700;text-align:center">OG</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.sph)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.cyl)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.axe)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.prisme)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.visus)||'/'}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(rx.og?.add)||'/'}</td>
          </tr>
        </tbody>
      </table>
    </div>` : '';

  const verresHtml = !isLegacy ? `
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;color:#1A1916;border-bottom:2px solid #aaa;padding-bottom:4px;margin-bottom:10px;text-decoration:underline">VERRES</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">MATIERE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">TYPE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">INDICE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">TRAITEMENTS</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">TEINTE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">PRIX</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;font-size:13px">${esc(v.matiere)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;font-size:13px">${esc(v.type)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(v.indice)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(v.traitements)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(v.teinte)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;color:#1A1916;font-size:14px">${v.prix?fcfa(v.prix):'—'}</td>
          </tr>
        </tbody>
      </table>
    </div>` : '';

  const montureHtml = !isLegacy ? `
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;color:#1A1916;border-bottom:2px solid #aaa;padding-bottom:4px;margin-bottom:10px;text-decoration:underline">MONTURE</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">TYPE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">MARQUE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">NOM</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">MENSURATIONS</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">COULEUR</th>
            <th style="padding:7px 8px;border:1px solid #ccc;text-align:center;font-family:'Courier New',monospace;font-size:11px;font-style:italic">PRIX</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;font-size:13px">${esc(m.type)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;font-size:13px">${esc(m.marque)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(m.nom)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(m.mensurations)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-size:13px">${esc(m.couleur)||'—'}</td>
            <td style="padding:9px 8px;border:1px solid #ccc;text-align:center;font-weight:700;color:#1A1916;font-size:14px">${m.prix?fcfa(m.prix):'—'}</td>
          </tr>
        </tbody>
      </table>
    </div>` : '';

  // Parse date
  const dateObj = inv.date ? new Date(inv.date+'T12:00:00') : new Date();
  const dateStr = `${String(dateObj.getDate()).padStart(2,'0')}/ ${String(dateObj.getMonth()+1).padStart(2,'0')}/${dateObj.getFullYear()}`;

  document.getElementById('invoice-preview').innerHTML = `
    <div class="invoice-doc" id="printable-invoice">

      <!-- EN-TÊTE : 3 colonnes -->
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;align-items:start;margin-bottom:12px;gap:8px;">
        <!-- Colonne gauche : infos légales -->
        <div style="font-size:10px;line-height:1.6;color:#1A1916;">
          <div style="font-weight:700;">CABINET LUNETTERIE</div>
          <div>AUT .N°:</div>
          <div style="font-size:9.5px;">0382/AECP/MINSANTE/SG/DOSTS/SDOS/SPMS</div>
          <div>N° : 021/ONOC/2016</div>
          <div>N° CONT : M022217087426T</div>
        </div>
        <!-- Colonne centrale : logo / nom -->
        <div style="text-align:center;">
          <img src="data:image/jpeg;base64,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zzzzzzzzzygQzzzzzzzzzzzzzzzzzyzzzzzzQm8u0xzzzzzzzzzzyyw2/UqLvzzzzTxzzzzzzwBzzzzzjTzzzzzzywzzyzjzzzzzTzzzzzzzzzr3zyiiRzzzzzjzzyzzzzzzzzzzzxz+nrVnTzzzzzzTzzzzzzxSxzzzzzzzzzzzzzzzzzzzzzzjTzzzF1zjDBzzzzzzzzzzzzzzzzzzzzzzzzzzzmVKjXzzzzzzzzzzzzzzTTzzzzzzzzzzzzzzzxzzzzzzzzjg3zwTzzzzzzzzzzzzzzzzzzzzzzjzzzzzzzyuTLvTzzzzzzzzzzzzwjzzzzzzzzzwzzzjTzzzzzzzz/J7xqGEI33mQdOziPn/AM88888888888888888w5kb+M98888888888888888888888c848888888888ja/88qkZuiFSmKnwXTNyW3888888888c88888osuX8N+q788808888888888888U888088888888888k488888oIvLfv7FBt/x5biT6884w48888888840+6X888oKz88888888880sc848888888888888880xZc88888s/u9d9de+9tMOL+8f188888888888kBDjR3888s1yT8888888888888888888888888888g0b/wDPPPPPPPPPPPPPPPPPPPF8hdNPPPPPPPPPOAB+deYvPLPLFzm/PPPPPPPPPPPPPPPPPPPPPPPPPPL/AL3zTjzzzzrfdbzzzjzzzzzwiMgnbzzzzzzzww/X3Hnk9TzzzzgXqnzzzzzzzxzzzzzzzzzzzzTjzzzm7TzyyzzzzyuPZ7zzzzzzyzzzw+l1RzzzzzzyAdueGdEMPzzzzzzwkxzzzzzzzzzzzzzzzzzzzzzzzz2xLzzzzzzzzz39Grzzzzzzzzzzy+7xquvDzywSeIJKcgpLfzzzzzzyyrXzzzzzzzzzzzzzzzzzzzzzzz6LTzzzzzzzzwAK0HzzzzzzzzzzyitX+zqFzyD1LqKfywIKvzzzzzzzzlbvzzzzzzzzzzzzzzzzzzzzzsCTzzzzzzzzzyihG3zzzzzzzzzzzyZKefD2kDGAxxezyyDCPzzzzzzzzyOBzzzzzzzzzzzzzzzzzzzzy3r/AM888888888spCT88888888888orIQLtxhR18kDc884wwfU88888888sgb8888888888888888888vx3888888888888N8q88888888884uKCAcPz709FHc888olc3U888888888P/088888888888888888sxs+88888888888YMKN88888888888lOMF88b7Hv1888888rTV8888888888skX888888888888888886CE888888888888Ew8P888888888szkPJ38s8Hvbc88888s3vAc8c888c8888rM88888888888888888qfd888888888884APfh88888888/v9HCQ8888MtU888888ojDI08888888888omx8888888888888888gq888888888888wcbVj/AOuMnc8BfgobdvPPPPPLPPPPPPPPDT4HPPPPPPPPPPPCdfPPPPPPPPPPPPPPKSzvPPPPPPPPPO+uuNnKfaAYgXmpDylqAPPPPPOcPSbi2tF/HpPP8vPPPPOPPPPH1nPPPPPPPPPPPPPPLOr/ADzzzzzzupIvGRmU/wByv3rms8KZLAtWOlA++XP1j4r+mN+2AlTpOww188s888smd88888888888888tqV848887yf3qxLDb2OoxwrITTPs9uPSa7vC6sKX78iTSYPEYEAj0uIZPpx888884v08888888888888bme8888lxcqfYDRS7vd88st/4ALfxM88NeePqAlZFDiM+NdNr7hWyRg3p76688883l88888888888888DE88888OFsCFxEP8APPPPPPPPPHZTWk5/PBPPDOifBffPPPPPPPGaLcoSavqb/PPPP2PPPPPPPPPPPPPOB+fPPPPK3THzpfPPPPNNEMIMOPLJJ7T5E7VivzN/fPPPPPPPPPPBVGSKmx0RfPPPKGlPPPPPPPPHPPPLKv8Azzzzz3zzjDTzzzxAjCyhAAQjCw6IIljlmfbXzzzzzzzzzzzzznuSxPdMWfzzzygrTzzzzzzjzzzzzyjfzzzzzzx9nhDzzThDkMISyfaDxz1mFTzRycI7zzzzzzzzzzzzzyXJ8XLXzzzzzygTzzzzzzzzzzzzyjejzzzzzzzycNTzxSaDbM6ssyLc2wR1fbzzzBB3zzzzzjzzzzzzzwrPlAdbzzzzzyiRzzzzzzzzzzzzTyHzzzzzzzzzHrzzzLRAzmXEQ/C6Q/CRx7zzwxb3zzzzzzzzzzzzzzFUoJ1zzzzzzygyzzzzjzzzzzzzzw2l3zzzzzzwNtyCzeEiRvVhzfwhgPQjlPzzykc3zzzzzzzzzzzzy9T+D17zzzzzzyghTzzzzzzzzzzzzS9FTzzzzzzy8ObyyBRQ3GtnFrBfxBiHT3zzzzpPzzzzzTzzzzzzxbVBzp3zzzzzzywhTzzzzzzzzzzzzwlzzzzzzzzzybLzwyjihpXWfkjjRzS9hzzzzz+lTzzzzzzzzzzyt1ae5tzzzzzzzyxVzzzzzzzzzzzzzz5NJTzzzzzzyndzzxzBTQR0Z5DzwAAjzzzzzzyADzzzzzzzzzz25fd+k3zzzzzzzyQnzzzzzzzzzzzzzyi2bzzzzzzzzwBBnjzxzyRwwxzzAehvzzzzzzw1fnzzzzzzzz3N1Fe8lTzzzzzzzy+vzzzzzzzzzzzzzzxq1fzzzzzzzyy8vTTzzzzzzzzz39Xzzzzzzzzw8LXTzzzzyl3zFRu93zzzzzzzzjO/wzzzxzzzzzzzzzz/AM88888888888M7Bfw08w8w9ayVc8888888888IFzUQ88w48YJKSV8888888888988888888888888883nA08888888888MiioKcxt3yc8c888888888888c55TfVx81vCeM88888888888d8888888888888888KE6O888888888888M8KPrNcc88888888888888888cMQsB0h8c888888888888b38888888888888o88vE/S088888MKUg85S0wMnc8888xE04koM48JM8QQ8QcBUAMY08swEkIY888888Hc8888888888884088sXi8e88888pGAmPXq8seh888sngstkMd9J0F3YElw5T0gFQQ88oUjRQwc8888oX888888888888888888byZa788887ocs/QF9kWe9884888hk/M4BU0zU8bMDc8sdcL88pVTIwE88888jU888888888888888888+PJu58888cU4Y3qafD57988D8840cTzDY0oX08bM9Y4gtw5U8kwnBFU8888wR8888E88s88w888888888/aro4888HVUxZyNuFQK888Ng4wVQgAM88s4c8ccBQgpJo4U49gJssc8888g888808888888888888sc8tgxWE/88uh02cDhcM8s088scFs4EE88884IU8Q8s8FdEoUAJQ8U9ZU088oc88888888888888888888888p2Ks38c8c888M888888888ssc8s8888888s888ssscM88scsssMc884Mc88888408888888888888888FMPx71888888888888888888888888888888888888888888888888s8888888c88888888888888888vC+vFn18888888888888888888888888888888888888888888888swf88888888888888888888888884u+dnG08888888888888888888888888888888c88888888888889a888408888888888884888888888uH+lIQ7888888888888888888wx578888888808888888888887sd8888840sc8888888888888s88c88I7MnK8a8888888888888884d4BbzB18888888888888888888td888888888888888888888848888888u5To3PT8888/xx151x15v4T1BEO4JW390xx11w19w88840nHd888888888sM888888088888888888888O0pc/pGd08dd/8A/wD/AP8A7fWZBOPVTOf7bTzz/wC33/8Ad888/Gof8888884084888888888888888888888888vzckYr7+58888888888ZonqW86m8888808888888osCr888888888888888888808888888M8888888888p8Lx9NmEW988888888srYS8c8888888888888ylkV8888888888888888888888888888888888888888vHBCV00/H498888888888888o888888885q+cx98888888408888888888888888s88888888888888088dCBAQa98eDu7888888888888888840LS0t888888888888888888888888008888888888888888sc8888dbEcsrbw/8APPPPPPHPPPPPPNM/UY22XfPPPPPPPPOPPPPGMPPPHPPPPOHPPPPLPPPPPPLPPPPPPPPPPPPPH7by1/MmHnsMusNPcdYEHnhy3dfPPPPPPPPPPPLPPPPPPPPPPPPPPDPPPPPPPPPPPOPKFPPNPPPPPPPPPPPP+sRGRBgggstPQQQhfOf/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" alt="DM OPTIQUE" style="width:70px;height:70px;object-fit:contain;margin:4px auto;display:block;border-radius:50%;background:#fff;">
        </div>
        <!-- Colonne droite : coordonnées -->
        <div style="font-size:10px;line-height:1.6;color:#1A1916;text-align:right;">
          <div style="font-weight:700;">BONABERI / DOUALA / CAMEROUN</div>
          <div>📱 (+236) 656 122 239 / 675 819 909</div>
          <div>📧 dmoptique.cm@gmail.com</div>
        </div>
      </div>

      <hr style="border:none;border-top:1.5px solid #999;margin:8px 0 14px;">

      <!-- REÇU + numéro -->
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px;">
        <div>
          <div style="font-size:40px;font-weight:900;letter-spacing:2px;color:#1A1916;line-height:1;font-family:serif;">REÇU</div>
          <div style="font-size:11px;font-weight:700;color:#333;margin-top:4px;">FACT DM/${String(dateObj.getMonth()+1).padStart(2,'0')}/${String(dateObj.getFullYear()).slice(-2)} N° ${inv.displayId||inv.id.slice(-4)}</div>
        </div>
        <div style="text-align:right;font-size:12px;line-height:2;">
          <div><strong>Noms :</strong> ${esc(nom.toUpperCase())}</div>
          ${prenom?`<div><strong>Prénoms :</strong> ${esc(prenom.toUpperCase())}</div>`:''}
          ${gamme?`<div><strong>Gamme :</strong> ${esc(gamme.toUpperCase())}</div>`:''}
          <div style="margin-top:4px;"><strong>Douala le, ${dateStr}</strong></div>
        </div>
      </div>

      <!-- PRESCRIPTION + VERRES + MONTURE -->
      ${prescHtml}
      ${verresHtml}
      ${montureHtml}
      ${legacyHtml}

      <!-- PRIX TOTAL -->
      <div style="text-align:center;margin:16px 0 14px;">
        <span style="font-family:'Courier New',monospace;font-size:16px;font-weight:900;text-decoration:underline;letter-spacing:1px;">PRIX TOTAL LUNETTE:</span>
        <span style="font-family:'Courier New',monospace;font-size:20px;font-weight:900;color:#1A1916;margin-left:12px;font-style:italic;">${fcfa(inv.total)}</span>
      </div>

      <!-- NOTE DE BAS DE PAGE -->
      <div style="font-size:10px;color:#444;line-height:1.5;margin-bottom:18px;">
        <span style="text-decoration:underline;font-weight:600;">NB :</span> Nos Verriers partenaires assurent la couverture de vos <span style="text-decoration:underline;">VERRES OPTIQUES</span> de <strong>''${inv.couverture > 0 ? inv.couverture : 50}% sur 12mois''</strong>.<br>
        En cas de perte, vol de votre équipement et en cas rayures (entrainant une vision floue).
      </div>

      <!-- SIGNATURES -->
      <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-top:10px;">
        <div style="text-align:center;min-width:160px;">
          <div style="font-size:11px;font-weight:700;margin-bottom:30px;">Signature client</div>
          <div style="border-top:1px solid #999;width:120px;"></div>
        </div>
        <div style="text-align:center;min-width:160px;">
          <div style="font-size:11px;font-weight:700;margin-bottom:30px;">Signature caisse</div>
          <div style="border-top:1px solid #999;width:120px;margin-left:auto;"></div>
        </div>
      </div>
    </div>`;
  openModal('modal-view-invoice');
}

// ======= EXPORT CSV =======
function downloadFile(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function exportCSV() {
  const headers = ['Date','Description','Catégorie','Type','Montant (FCFA)'];
  const rows = [...state.transactions]
    .sort((a,b) => b.date.localeCompare(a.date))
    .map(t => [t.date, csvCell(t.description), csvCell(t.category), csvCell(t.type==='income'?'Entrée':'Sortie'), csvCell(t.amount)]);
  const csv = [headers, ...rows].map(r => r.join(';')).join('\n');
  downloadFile('\uFEFF' + csv, 'dm_optique_transactions.csv', 'text/csv;charset=utf-8');
  toast('Export CSV téléchargé ✓');
}

function exportInvoicesCSV() {
  const _doExportInvoicesCSV = () => {
    const headers = ['N° Reçu','Date','Patient','Montant (FCFA)','Statut'];
    const rows = [...state.invoices]
      .sort((a,b) => b.date.localeCompare(a.date))
      .map(i => [csvCell(`FAC-${i.displayId}`), csvCell(i.date), csvCell(i.patientName), csvCell(i.total), csvCell('Payée')]);
    const csv = [headers, ...rows].map(r => r.join(';')).join('\n');
    downloadFile('\uFEFF' + csv, 'dm_optique_factures.csv', 'text/csv;charset=utf-8');
    toast('Export CSV téléchargé ✓');
  };
  confirmPrivacyExport(_doExportInvoicesCSV, true);
}

function exportInventoryCSV() {
  const headers = ['Produit','Catégorie','Quantité','Prix unitaire (FCFA)','Valeur stock (FCFA)','Seuil alerte','Statut'];
  const rows = state.inventory.map(i => {
    const status = i.quantity===0?'Rupture':i.quantity<=(i.threshold||10)?'Stock faible':'En stock';
    return [csvCell(i.name), csvCell(i.category), csvCell(i.quantity), csvCell(i.price), csvCell(i.price*i.quantity), csvCell(i.threshold||10), csvCell(status)];
  });
  const csv = [headers, ...rows].map(r => r.join(';')).join('\n');
  downloadFile('\uFEFF' + csv, 'dm_optique_inventaire.csv', 'text/csv;charset=utf-8');
  toast('Export CSV téléchargé ✓');
}

// ======= BACKUP / RESTORE =======
function confirmPrivacyExport(exportFn, hasPatients = false) {
  const msg = hasPatients
    ? 'Ce fichier contient des données personnelles et médicales de patients. Assurez-vous de le stocker dans un emplacement sécurisé et de respecter la confidentialité des informations.'
    : 'Ce fichier contient des données financières sensibles. Assurez-vous de le stocker dans un emplacement sécurisé.';
  document.getElementById('privacy-warning-msg').textContent = msg;
  document.getElementById('privacy-warning-confirm').onclick = () => {
    closeModal('modal-privacy-warning');
    exportFn();
  };
  openModal('modal-privacy-warning');
}

function exportData() {
  const _doExportData = () => {
    const data = {
      version: 2,
      exportDate: new Date().toISOString(),
      cabinet: 'DM OPTIQUE SARL',
      transactions: state.transactions,
      inventory: state.inventory,
      invoices: state.invoices,
      proformats: state.proformats,
      patients: state.patients,
      nextInvoiceId: state.nextInvoiceId
    };
    const json = JSON.stringify(data, null, 2);
    downloadFile(json, `dm_optique_backup_${todayStr()}.json`, 'application/json');
    toast('Sauvegarde exportée ✓');
  };
  confirmPrivacyExport(_doExportData, true);
}

function importData(input) {
  const file = input.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) {
    const msg = document.getElementById('backup-msg');
    msg.style.display = 'block';
    msg.style.color = 'var(--red-text)';
    msg.style.background = 'var(--red-bg)';
    msg.style.padding = '10px 14px';
    msg.style.borderRadius = 'var(--radius)';
    msg.textContent = '✗ Fichier trop volumineux (max 5 Mo).';
    return;
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const d = JSON.parse(e.target.result);
      if (!d.transactions && !d.inventory && !d.invoices) throw new Error('Format invalide');
      const errors = validateImportSchema(d);
      if (errors.length > 0) {
        const msg = document.getElementById('backup-msg');
        msg.style.display = 'block';
        msg.style.color = 'var(--red-text)';
        msg.style.background = 'var(--red-bg)';
        msg.style.padding = '10px 14px';
        msg.style.borderRadius = 'var(--radius)';
        msg.textContent = '✗ Structure invalide : ' + errors.slice(0,3).join(' | ');
        return;
      }
      state.transactions = d.transactions || [];
      state.inventory = d.inventory || [];
      state.invoices = d.invoices || [];
      state.proformats = d.proformats || [];
      state.patients = d.patients || [];
      state.nextInvoiceId = d.nextInvoiceId || (1000 + state.invoices.length);
      saveSecure();
      const msg = document.getElementById('backup-msg');
      msg.style.display = 'block';
      msg.style.color = 'var(--green-text)';
      msg.style.background = 'var(--green-bg)';
      msg.style.padding = '10px 14px';
      msg.style.borderRadius = 'var(--radius)';
      msg.textContent = `✓ Import réussi — ${state.transactions.length} transactions, ${state.invoices.length} reçus, ${state.inventory.length} produits.`;
      navigate(currentPage); updateNavBadge();
    } catch(err) {
      const msg = document.getElementById('backup-msg');
      msg.style.display = 'block';
      msg.style.color = 'var(--red-text)';
      msg.style.background = 'var(--red-bg)';
      msg.style.padding = '10px 14px';
      msg.style.borderRadius = 'var(--radius)';
      msg.textContent = '✗ Fichier invalide. Assurez-vous d\'utiliser un fichier exporté depuis DM OPTIQUE.';
    }
  };
  reader.readAsText(file);
}


// ======= IMPRESSION DIRECTE (iframe) =======
function printInvoice() {
  const content = document.getElementById('invoice-preview');
  if (!content) return;

  const printStyles = `
    @page { margin: 15mm 12mm; size: A4; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: Arial, sans-serif; background: #fff; color: #000; font-size: 13px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .invoice-doc { max-width: 100%; }
    table { border-collapse: collapse; width: 100%; }
    td, th { border: 1px solid #ccc; padding: 6px 8px; }
    hr { border: none; border-top: 1.5px solid #999; margin: 8px 0; }
  `;

  const iframe = document.createElement('iframe');
  iframe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;border:0;opacity:0;pointer-events:none;';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(`<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <title>Recu DM OPTIQUE</title>
  <style>${printStyles}</style>
</head>
<body>
  ${content.innerHTML}
</body>
</html>`);
  doc.close();

  iframe.onload = () => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => { if (iframe.parentNode) document.body.removeChild(iframe); }, 1500);
  };
}

// ======= PROFORMATS =======
let pfSearch = '';

function renderProformats() {
  let pfs = state.proformats.slice().sort((a,b) => (b.date||'').localeCompare(a.date||''));
  if (pfSearch) {
    const q = pfSearch.toLowerCase();
    pfs = pfs.filter(p => ((p.nom||'')+' '+(p.prenom||'')+' '+(p.displayId||'')).toLowerCase().includes(q));
  }

  const rows = pfs.map(p => `<tr>
    <td style="font-family:monospace;font-size:12px;color:var(--text3)">PF-${esc(p.displayId||p.id.slice(-4))}</td>
    <td><div style="font-weight:600">${esc(p.nom||'')}</div><div style="font-size:11px;color:var(--text3)">${esc(p.prenom||'')}</div></td>
    <td>${esc(p.gamme||'—')}</td>
    <td>${fmtDate(p.date)}</td>
    <td style="font-weight:600;color:var(--blue)">${fcfa(p.total)}</td>
    <td style="white-space:nowrap;text-align:center">
      <button class="btn btn-sm" onclick="viewProformat('${p.id}')">👁 Voir</button>
      <button class="btn btn-sm btn-danger" style="margin-left:4px" onclick="deleteProformat('${p.id}')">🗑</button>
    </td>
  </tr>`).join('');

  return `<div class="page">
  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:4px">
    <div class="section-title">Proformats</div>
  </div>
  <div class="section-sub">${state.proformats.length} proformat${state.proformats.length>1?'s':''} — <em style="color:var(--text3);font-size:12px">Non inclus dans la comptabilité</em></div>

  <div class="stat-grid" style="margin-bottom:20px">
    <div class="stat-card">
      <div class="stat-icon" style="background:#FFF8E1;color:#F57F17">📋</div>
      <div class="stat-label">Total proformats</div>
      <div class="stat-value">${state.proformats.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--blue-bg);color:var(--blue)">💰</div>
      <div class="stat-label">Valeur devis totale</div>
      <div class="stat-value">${fcfa(state.proformats.reduce((s,p)=>s+p.total,0))}</div>
      <div class="stat-delta">Estimation non encaissée</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--green-bg);color:var(--green)">📊</div>
      <div class="stat-label">Panier moyen</div>
      <div class="stat-value">${state.proformats.length ? fcfa(Math.round(state.proformats.reduce((s,p)=>s+p.total,0)/state.proformats.length)) : '—'}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:#F3EDFA;color:#5B4BB5">📅</div>
      <div class="stat-label">Ce mois-ci</div>
      <div class="stat-value">${state.proformats.filter(p=>p.date&&p.date.startsWith(new Date().toISOString().slice(0,7))).length}</div>
    </div>
  </div>

  <div class="card">
    <div class="filter-row" style="margin-bottom:16px">
      <input type="text" placeholder="🔍 Rechercher patient ou numéro..." value="${esc(pfSearch)}"
        oninput="pfSearch=this.value;renderPage('proformats')" style="max-width:340px">
    </div>
    ${pfs.length === 0
      ? `<div class="empty-state"><div class="icon">📋</div><p>${pfSearch ? 'Aucun proformat trouvé.' : 'Aucun proformat.<br>Créez-en un pour un patient !'}</p></div>`
      : `<div class="table-wrap"><table>
          <thead><tr><th>N°</th><th>Patient</th><th>Gamme</th><th>Date</th><th>Montant estimé</th><th class="th-center">Actions</th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`
    }
  </div></div>`;
}
function bindProformats() {}

function openProformatModal() {
  _pfSelectedPatientId = null;
  clearPfPatient();
  // Reset champs patient
  ['pf-nom','pf-prenom','pf-od-cyl','pf-od-axe','pf-od-prisme','pf-od-visus',
   'pf-og-cyl','pf-og-axe','pf-og-prisme','pf-og-visus',
   'pf-mont-marque','pf-mont-nom','pf-mont-mens','pf-mont-couleur']
    .forEach(id => { const el=document.getElementById(id); if(el) el.value=''; });
  document.getElementById('pf-date').value = todayStr();
  document.getElementById('pf-gamme').value = 'UNIFOCALE';
  document.getElementById('pf-od-sph').value = '/';
  document.getElementById('pf-og-sph').value = '/';
  document.getElementById('pf-od-add').value = '/';
  document.getElementById('pf-og-add').value = '/';
  document.getElementById('pf-od-sph-custom').style.display='none';
  document.getElementById('pf-og-sph-custom').style.display='none';
  document.getElementById('pf-matiere-org').checked = true;
  document.getElementById('pf-matiere-min').checked = false;
  document.querySelector('input[name="pf-type"][value="UNIFOCAL"]').checked = true;
  document.querySelector('input[name="pf-qualite"][value="Verres d\'Origine"]').checked = true;
  document.getElementById('pf-traitements').value = 'Anti-Rayure / Anti-reflet';
  document.getElementById('pf-teinte').value = '';
  document.getElementById('pf-verre-prix').value = '';
  document.getElementById('pf-mont-prix').value = '';
  document.getElementById('pf-couverture').value = '';
  document.getElementById('pf-mont-type').value = 'ACETATE';
  // Toggle custom sph
  ['od','og'].forEach(eye => {
    const sel = document.getElementById(`pf-${eye}-sph`);
    const inp = document.getElementById(`pf-${eye}-sph-custom`);
    if(sel) sel.onchange = () => { inp.style.display = sel.value==='custom'?'block':'none'; };
  });
  updatePfTotal();
  openModal('modal-proformat');
}

function updatePfTotal() {
  const vp = parseFloat(document.getElementById('pf-verre-prix')?.value) || 0;
  const mp = parseFloat(document.getElementById('pf-mont-prix')?.value) || 0;
  const total = vp + mp;
  const el = document.getElementById('pf-total-preview');
  if(el) el.textContent = fcfa(total);
  const cov = Math.min(100, Math.max(0, parseFloat(document.getElementById('pf-couverture')?.value) || 0));
  const prev = document.getElementById('pf-coverage-preview');
  if (prev) {
    if (cov > 0) {
      prev.style.display = '';
      const partAssurance = Math.round(total * cov / 100);
      const partPatient = total - partAssurance;
      document.getElementById('pf-part-assurance').textContent = fcfa(partAssurance);
      document.getElementById('pf-part-patient').textContent = fcfa(partPatient);
    } else {
      prev.style.display = 'none';
    }
  }
}

function saveProformat() {
  const nom = document.getElementById('pf-nom').value.trim();
  const date = document.getElementById('pf-date').value;
  if (!nom || !date) { toast('Veuillez saisir le nom du patient.'); return; }

  const getSph = (eye) => {
    const sel = document.getElementById(`pf-${eye}-sph`);
    if(sel.value === 'custom') return document.getElementById(`pf-${eye}-sph-custom`).value.trim() || '/';
    return sel.value;
  };
  const getAdd = (eye) => document.getElementById(`pf-${eye}-add`).value;
  const getType = () => {
    const r = document.querySelector('input[name="pf-type"]:checked');
    return r ? r.value : 'UNIFOCAL';
  };
  const getQualite = () => {
    const r = document.querySelector('input[name="pf-qualite"]:checked');
    return r ? r.value : 'Verres d\'Origine';
  };

  const matieres = [];
  if(document.getElementById('pf-matiere-org').checked) matieres.push('ORGANIQUE');
  if(document.getElementById('pf-matiere-min').checked) matieres.push('MINÉRALE');

  const vp = parseFloat(document.getElementById('pf-verre-prix').value) || 0;
  const mp = parseFloat(document.getElementById('pf-mont-prix').value) || 0;
  const total = vp + mp;
  if(total === 0) { toast('Veuillez saisir au moins un prix.'); return; }
  const cov = Math.min(100, Math.max(0, parseFloat(document.getElementById('pf-couverture').value) || 0));

  state.nextInvoiceId = (state.nextInvoiceId || 1000) + 1;
  const displayId = String(state.nextInvoiceId);
  const patientId = _pfSelectedPatientId || resolvePatientId(nom);

  const pf = {
    id: uid(), displayId, nom, date, patientId,
    prenom: document.getElementById('pf-prenom').value.trim(),
    gamme: document.getElementById('pf-gamme').value,
    rx: {
      od: { sph: getSph('od'), cyl: document.getElementById('pf-od-cyl').value.trim()||'/', axe: document.getElementById('pf-od-axe').value.trim()||'A', prisme: document.getElementById('pf-od-prisme').value.trim()||'/', visus: document.getElementById('pf-od-visus').value.trim()||'/', add: getAdd('od') },
      og: { sph: getSph('og'), cyl: document.getElementById('pf-og-cyl').value.trim()||'/', axe: document.getElementById('pf-og-axe').value.trim()||'A', prisme: document.getElementById('pf-og-prisme').value.trim()||'/', visus: document.getElementById('pf-og-visus').value.trim()||'/', add: getAdd('og') }
    },
    verre: {
      matieres: matieres.join(' / ') || 'ORGANIQUE',
      type: getType(),
      qualite: getQualite(),
      traitements: document.getElementById('pf-traitements').value.trim(),
      teinte: document.getElementById('pf-teinte').value.trim(),
      prix: vp
    },
    monture: {
      type: document.getElementById('pf-mont-type').value,
      marque: document.getElementById('pf-mont-marque').value.trim(),
      nom: document.getElementById('pf-mont-nom').value.trim(),
      mensurations: document.getElementById('pf-mont-mens').value.trim(),
      couleur: document.getElementById('pf-mont-couleur').value.trim(),
      prix: mp
    },
    total,
    couverture: cov
  };

  state.proformats.push(pf);
  saveSecure();
  closeModal('modal-proformat');
  navigate('proformats');
  setTimeout(() => viewProformat(pf.id), 120);
  toast('Proformat généré ✓');
}

function deleteProformat(id) {
  const pf = state.proformats.find(x=>x.id===id);
  if(!pf) return;
  scheduleUndo('proformat', pf);
  state.proformats = state.proformats.filter(x=>x.id!==id);
  saveSecure(); navigate('proformats');
  toast('Proformat supprimé', true);
}

function viewProformat(id) {
  const pf = state.proformats.find(i=>i.id===id);
  if(!pf) return;

  const rx = pf.rx||{};
  const v = pf.verre||{};
  const m = pf.monture||{};
  const dateObj = pf.date ? new Date(pf.date+'T12:00:00') : new Date();
  const dateStr = `${String(dateObj.getDate()).padStart(2,'0')}/ ${String(dateObj.getMonth()+1).padStart(2,'0')} / ${dateObj.getFullYear()}`;

  // Récupérer le logo (même que celui utilisé dans le reçu)
  const logoEl = document.querySelector('.sidebar-logo img');
  const logoSrc = logoEl ? logoEl.src : '';
  const logoHtml = logoSrc ? `<img src="${logoSrc}" alt="DM OPTIQUE" style="width:80px;height:80px;object-fit:contain;display:block;margin:0 auto;">` : '<div style="font-size:22px;text-align:center">👁</div>';

  document.getElementById('proformat-preview').innerHTML = `
  <div class="invoice-doc" id="printable-proformat">

    <!-- EN-TÊTE 3 colonnes -->
    <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:start;gap:8px;margin-bottom:10px;">
      <div style="font-size:9.5px;line-height:1.6;">
        <div style="font-weight:700;font-size:10px;">CABINET DE CONSULTATION<br>OPTOMÉTRIQUE ET LUNETTERIE</div>
        <div>AUT .N°:</div>
        <div>0382/AECP/MINSANTE/SG/DOSTS/SDOS/SPMS</div>
        <div>N° : 021/ONOC/2016</div>
        <div>N° CONT : M022217087426T</div>
      </div>
      <div style="text-align:center;min-width:160px;">
        ${logoHtml}
        <div style="font-size:8.5px;font-style:italic;color:#555;margin-top:2px;">«Notre Compétence,<br>l'Excellence De Votre Vision»</div>
      </div>
      <div style="font-size:9.5px;line-height:1.6;text-align:right;">
        <div style="font-weight:700;">BONABERI / DOUALA / CAMEROUN</div>
        <div>📱 656 122 239 / 675 819 909</div>
        <div>📧 dmoptique.cm@gmail.com</div>
      </div>
    </div>

    <hr style="border:none;border-top:1.5px solid #999;margin:6px 0 12px;">

    <!-- TITRE PROFORMAT + infos patient -->
    <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">
      <div>
        <div style="font-size:42px;font-weight:900;letter-spacing:3px;font-family:serif;color:#1A1916;line-height:1;">PROFORMAT</div>
        <div style="font-size:11px;font-weight:700;color:#444;margin-top:4px;">PF-${esc(pf.displayId||pf.id.slice(-4))}</div>
      </div>
      <div style="text-align:right;font-size:12px;line-height:2.2;">
        <div><strong>Noms</strong> &nbsp;&nbsp; ${esc((pf.nom||'').toUpperCase())}</div>
        <div><strong>Prénoms :</strong> ${esc((pf.prenom||'').toUpperCase())}</div>
        <div><strong>Gamme :</strong> ${esc(pf.gamme||'')}</div>
        <div style="margin-top:4px"><strong>Douala le, ${dateStr}</strong></div>
      </div>
    </div>

    <!-- PRESCRIPTIONS -->
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;text-decoration:underline;margin-bottom:10px;">PRESCRIPTIONS</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px 8px;border:1px solid #ccc;width:6%"></th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">SPHERE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">CYLINDRE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">AXE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">PRISME</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">VISUS</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">ADDITION</th>
          </tr>
        </thead>
        <tbody>
          ${['od','og'].map(eye => `<tr>
            <td style="padding:8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-size:14px;font-style:italic;font-weight:700;text-align:center">${eye.toUpperCase()}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.sph||'/')}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.cyl||'/')}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.axe||'A')}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.prisme||'/')}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.visus||'/')}</td>
            <td style="padding:8px;border:1px solid #ccc;text-align:center;font-size:12px">${esc(rx[eye]?.add||'/')}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <!-- VERRES -->
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;text-decoration:underline;margin-bottom:10px;">VERRES</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px;border:1px solid #ccc;font-style:italic;font-family:'Courier New',monospace;text-align:center">MATIERE</th>
            <th style="padding:7px;border:1px solid #ccc;font-style:italic;font-family:'Courier New',monospace;text-align:center">TYPE</th>
            <th style="padding:7px;border:1px solid #ccc;font-style:italic;font-family:'Courier New',monospace;text-align:center">QUALITÉ <span style="font-size:9px">(fonction du Choix)</span></th>
            <th style="padding:7px;border:1px solid #ccc;font-style:italic;font-family:'Courier New',monospace;text-align:center">TRAITEMENTS / TEINTE</th>
            <th style="padding:7px;border:1px solid #ccc;font-style:italic;font-family:'Courier New',monospace;text-align:center">PRIX <span style="font-size:9px">(fonction qualité)</span></th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700">${esc(v.matieres||'ORGANIQUE')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700">${esc(v.type||'UNIFOCAL')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center">${esc(v.qualite||'Verres d\'Origine')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center">${esc(v.traitements||'—')}${v.teinte?'<br><em>'+esc(v.teinte)+'</em>':''}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700;color:#1A1916;font-size:14px">&lt;&lt;${v.prix?fcfa(v.prix):'—'}&gt;&gt;</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- MONTURE -->
    <div style="margin-bottom:14px;">
      <div style="font-family:'Courier New',monospace;font-size:16px;font-weight:800;text-align:center;letter-spacing:4px;text-decoration:underline;margin-bottom:10px;">MONTURE</div>
      <table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead>
          <tr style="background:#f5f5f5;">
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">TYPE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">MARQUE</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">NOM</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">MENSURATIONS</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">COULEUR</th>
            <th style="padding:7px 8px;border:1px solid #ccc;font-family:'Courier New',monospace;font-style:italic;text-align:center">PRIX</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700">${esc(m.type||'—')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700">${esc(m.marque||'—')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center">${esc(m.nom||'—')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center">${esc(m.mensurations||'—')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center">${esc(m.couleur||'—')}</td>
            <td style="padding:10px 8px;border:1px solid #ccc;text-align:center;font-weight:700;color:#1A1916;font-size:14px">${m.prix?fcfa(m.prix):'—'}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- PRIX TOTAL -->
    <div style="text-align:center;margin:16px 0 20px;">
      <span style="font-family:'Courier New',monospace;font-size:16px;font-weight:900;text-decoration:underline;letter-spacing:1px;font-style:italic;">PRIX TOTAL LUNETTE:</span>
      <span style="font-family:'Courier New',monospace;font-size:20px;font-weight:900;color:#1A1916;margin-left:14px;font-style:italic;">${fcfa(pf.total)}</span>
    </div>

    <!-- SIGNATURE (une seule : caisse) -->
    <div style="display:flex;justify-content:flex-end;margin-top:10px;">
      <div style="text-align:center;min-width:180px;">
        <div style="font-size:11px;font-weight:700;margin-bottom:32px;">Signature caisse</div>
        <div style="border-top:1px solid #999;width:130px;margin-left:auto;"></div>
      </div>
    </div>

  </div>`;
  openModal('modal-view-proformat');
}

function printProformat() {
  const content = document.getElementById('proformat-preview');
  if(!content) return;
  const iframe = document.createElement('iframe');
  iframe.style.cssText='position:fixed;top:0;left:0;width:0;height:0;border:0;opacity:0;pointer-events:none;';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(`<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Proformat DM OPTIQUE</title>
  <style>
    @page{margin:15mm 12mm;size:A4}
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:Arial,sans-serif;background:#fff;color:#000;font-size:13px;line-height:1.5;-webkit-print-color-adjust:exact;print-color-adjust:exact}
    table{border-collapse:collapse;width:100%}
    td,th{border:1px solid #ccc;padding:6px 8px}
    hr{border:none;border-top:1.5px solid #999;margin:8px 0}
  </style></head><body>${content.innerHTML}</body></html>`);
  doc.close();
  iframe.onload = () => { iframe.contentWindow.focus(); iframe.contentWindow.print(); setTimeout(()=>{if(iframe.parentNode)document.body.removeChild(iframe);},1500); };
}

// ======= SYNCHRONISATION PATIENT ↔ FACTURATION ↔ PROFORMAT =======

let _invSelectedPatientId = null;
let _pfSelectedPatientId  = null;

// --- Autocomplete générique (prefix='inv' ou 'pf') ---
function ptAutocomplete(query, prefix) {
  const dd = document.getElementById(prefix + '-pt-dropdown');
  if (!dd) return;
  const q = query.trim().toLowerCase();
  if (!q) { dd.classList.remove('open'); return; }

  const matches = state.patients.filter(p =>
    (p.nom + ' ' + (p.prenom||'')).toLowerCase().includes(q)
  ).slice(0, 8);

  if (!matches.length) {
    dd.innerHTML = '<div class="pt-ac-item" style="color:var(--text3);font-style:italic;cursor:default">Aucun patient trouvé</div>';
    dd.classList.add('open');
    return;
  }

  dd.innerHTML = matches.map(p => {
    const invCount = state.invoices.filter(i => i.patientId === p.id || (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase()).length;
    const pfCount  = state.proformats.filter(i => i.patientId === p.id || (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase()).length;
    const lastInv  = state.invoices.filter(i => i.patientId === p.id || (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase())
                      .sort((a,b)=>(b.date||'').localeCompare(a.date||''))[0];
    const lastDate = lastInv ? fmtDate(lastInv.date) : 'Jamais';
    return `<div class="pt-ac-item" onclick="selectPatientFor('${p.id}','${prefix}')">
      <div>
        <div class="pt-ac-name">${esc(p.nom)} ${esc(p.prenom||'')}</div>
        <div class="pt-ac-sub">Dernière visite : ${lastDate} · ${esc(p.telephone||'—')}</div>
      </div>
      <div style="display:flex;gap:4px;flex-shrink:0">
        <span class="pt-ac-badge">🧾 ${invCount}</span>
        <span class="pt-ac-badge" style="background:#f3edfa;color:#5b4bb5">📋 ${pfCount}</span>
      </div>
    </div>`;
  }).join('');
  dd.classList.add('open');
}

function selectPatientFor(patientId, prefix) {
  const p = state.patients.find(x => x.id === patientId);
  if (!p) return;

  // Cacher le champ de recherche, afficher la bannière
  document.getElementById(prefix + '-pt-search-zone').style.display = 'none';
  const banner = document.getElementById(prefix + '-pt-banner');
  banner.classList.add('show');
  document.getElementById(prefix + '-pt-banner-name').textContent = (p.nom + ' ' + (p.prenom||'')).trim();

  const invCount = state.invoices.filter(i => i.patientId===p.id || (i.nom||'').toLowerCase()===(p.nom||'').toLowerCase()).length;
  const pfCount  = state.proformats.filter(i => i.patientId===p.id || (i.nom||'').toLowerCase()===(p.nom||'').toLowerCase()).length;
  document.getElementById(prefix + '-pt-banner-sub').textContent =
    `${esc(p.telephone||'')} · ${invCount} reçu(s) · ${pfCount} proformat(s)`;

  // Remplir les champs
  const nomId   = prefix === 'inv' ? 'inv-nom'   : 'pf-nom';
  const prenomId = prefix === 'inv' ? 'inv-prenom' : 'pf-prenom';
  const gammeId  = prefix === 'inv' ? 'inv-gamme'  : 'pf-gamme';

  document.getElementById(nomId).value   = p.nom || '';
  document.getElementById(prenomId).value = p.prenom || '';
  if (p.gamme) document.getElementById(gammeId).value = p.gamme;

  if (prefix === 'inv') _invSelectedPatientId = patientId;
  else                  _pfSelectedPatientId  = patientId;

  // Fermer le dropdown
  document.getElementById(prefix + '-pt-dropdown').classList.remove('open');
}

function clearInvPatient() {
  _invSelectedPatientId = null;
  document.getElementById('inv-pt-search-zone').style.display = 'block';
  document.getElementById('inv-pt-banner').classList.remove('show');
  document.getElementById('inv-pt-search').value = '';
}
function clearPfPatient() {
  _pfSelectedPatientId = null;
  document.getElementById('pf-pt-search-zone').style.display = 'block';
  document.getElementById('pf-pt-banner').classList.remove('show');
  document.getElementById('pf-pt-search').value = '';
}

// Ouvre le modal invoice pré-rempli avec un patient
function openInvoiceFromPatient(patientId) {
  closeModal('modal-fiche-patient');
  openInvoiceModal();
  setTimeout(() => selectPatientFor(patientId, 'inv'), 50);
}
// Ouvre le modal proformat pré-rempli avec un patient
function openProformatFromPatient(patientId) {
  closeModal('modal-fiche-patient');
  openProformatModal();
  setTimeout(() => selectPatientFor(patientId, 'pf'), 50);
}

// Lier automatiquement un invoice/proformat à un patient par nom
function resolvePatientId(nom) {
  if (!nom) return null;
  const p = state.patients.find(x => (x.nom||'').toLowerCase() === (nom||'').toLowerCase());
  return p ? p.id : null;
}

// --- Fiche Patient ---
function openFichePatient(patientId) {
  const p = state.patients.find(x => x.id === patientId);
  if (!p) return;

  document.getElementById('fiche-pt-title').textContent = '👤 ' + p.nom + (p.prenom ? ' ' + p.prenom : '');

  const invs = state.invoices
    .filter(i => i.patientId === patientId || (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase())
    .sort((a,b) => (b.date||'').localeCompare(a.date||''));
  const pfs = state.proformats
    .filter(i => i.patientId === patientId || (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase())
    .sort((a,b) => (b.date||'').localeCompare(a.date||''));

  const age = p.datenaissance
    ? Math.floor((Date.now() - new Date(p.datenaissance)) / (365.25*24*3600*1000)) + ' ans'
    : '—';
  const totalCA = invs.reduce((s,i) => s+i.total, 0);

  const invRows = invs.length ? invs.map(i => `
    <tr>
      <td style="font-family:monospace;font-size:11px;color:var(--text3)">FAC-${esc(i.displayId||i.id.slice(-4))}</td>
      <td>${fmtDate(i.date)}</td>
      <td>${esc(i.gamme||'—')}</td>
      <td style="font-weight:600;color:var(--green)">${fcfa(i.total)}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm" onclick="viewInvoice('${i.id}')">👁 Voir</button>
      </td>
    </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;color:var(--text3);font-style:italic;padding:20px">Aucune facturation</td></tr>';

  const pfRows = pfs.length ? pfs.map(i => `
    <tr>
      <td style="font-family:monospace;font-size:11px;color:var(--text3)">PF-${esc(i.displayId||i.id.slice(-4))}</td>
      <td>${fmtDate(i.date)}</td>
      <td>${esc(i.gamme||'—')}</td>
      <td style="font-weight:600;color:var(--blue)">${fcfa(i.total)}</td>
      <td style="white-space:nowrap">
        <button class="btn btn-sm" onclick="viewProformat('${i.id}')">👁 Voir</button>
      </td>
    </tr>`).join('')
    : '<tr><td colspan="5" style="text-align:center;color:var(--text3);font-style:italic;padding:20px">Aucun proformat</td></tr>';

  document.getElementById('fiche-patient-content').innerHTML = `
  <div style="padding:20px 24px 0;">
    <!-- Info card -->
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:20px;">
      <div style="background:var(--blue-bg);border-radius:10px;padding:14px;">
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--blue-text);font-weight:700;margin-bottom:6px;">Contact</div>
        <div style="font-size:13px;font-weight:600">${esc(p.nom)} ${esc(p.prenom||'')}</div>
        <div style="font-size:12px;color:var(--text2);margin-top:3px">${esc(p.telephone||'—')}</div>
        <div style="font-size:12px;color:var(--text2)">${esc(p.email||'—')}</div>
        ${p.datenaissance ? `<div style="font-size:12px;color:var(--text2)">${age}</div>` : ''}
      </div>
      <div style="background:var(--green-bg);border-radius:10px;padding:14px;">
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:var(--green-text);font-weight:700;margin-bottom:6px;">Historique</div>
        <div style="font-size:22px;font-weight:700;color:var(--green)">${invs.length}</div>
        <div style="font-size:12px;color:var(--text2)">Facture${invs.length>1?'s':''} · ${fcfa(totalCA)}</div>
        <div style="font-size:22px;font-weight:700;color:var(--blue);margin-top:8px">${pfs.length}</div>
        <div style="font-size:12px;color:var(--text2)">Proformat${pfs.length>1?'s':''}</div>
      </div>
      <div style="background:#FFF8E1;border-radius:10px;padding:14px;">
        <div style="font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#F57F17;font-weight:700;margin-bottom:6px;">Notes</div>
        <div style="font-size:12px;color:var(--text2);font-style:italic">${esc(p.notes||'Aucune note')}</div>
        <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px;">
          <button class="btn btn-primary btn-sm" onclick="openInvoiceFromPatient('${p.id}')" style="font-size:12px;justify-content:center">🧾 Nouvelle Facturation</button>
          <button class="btn btn-sm" onclick="openProformatFromPatient('${p.id}')" style="font-size:12px;justify-content:center;background:var(--blue-bg);color:var(--blue);border-color:var(--blue)">📋 Nouveau Proformat</button>
        </div>
      </div>
    </div>

    <!-- Tabs -->
    <div class="fiche-tabs">
      <div class="fiche-tab active" onclick="ficheTab(this,'fiche-inv')">🧾 Facturations (${invs.length})</div>
      <div class="fiche-tab" onclick="ficheTab(this,'fiche-pf')">📋 Proformats (${pfs.length})</div>
    </div>

    <div id="fiche-inv" class="fiche-tab-content active" style="padding-bottom:20px;">
      <div class="table-wrap"><table>
        <thead><tr><th>N°</th><th>Date</th><th>Gamme</th><th>Montant</th><th></th></tr></thead>
        <tbody>${invRows}</tbody>
      </table></div>
    </div>
    <div id="fiche-pf" class="fiche-tab-content" style="padding-bottom:20px;">
      <div class="table-wrap"><table>
        <thead><tr><th>N°</th><th>Date</th><th>Gamme</th><th>Montant</th><th></th></tr></thead>
        <tbody>${pfRows}</tbody>
      </table></div>
    </div>
  </div>`;

  openModal('modal-fiche-patient');
}

function ficheTab(el, contentId) {
  // Désactiver tous les onglets
  el.closest('.fiche-tabs').querySelectorAll('.fiche-tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.fiche-tab-content').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  document.getElementById(contentId).classList.add('active');
}

// Fermeture du dropdown au clic extérieur
document.addEventListener('click', e => {
  if (!e.target.closest('.pt-autocomplete-wrap')) {
    document.querySelectorAll('.pt-autocomplete-dropdown').forEach(d => d.classList.remove('open'));
  }
});

// ======= PATIENTS =======
let patientSearch = '';
let editingPatientId = null;

function renderPatients() {
  let pts = state.patients.slice().sort((a,b) => (a.nom||'').localeCompare(b.nom||''));
  if (patientSearch) {
    const q = patientSearch.toLowerCase();
    pts = pts.filter(p => (p.nom+' '+(p.prenom||'')+' '+(p.telephone||'')).toLowerCase().includes(q));
  }

  const rows = pts.map(p => {
    const visits = state.invoices.filter(i => (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase()).length;
    const lastVisit = state.invoices
      .filter(i => (i.nom||'').toLowerCase() === (p.nom||'').toLowerCase())
      .sort((a,b) => (b.date||'').localeCompare(a.date||''))[0];
    return `<tr style="cursor:pointer" onclick="openFichePatient('${p.id}')">
      <td>
        <div style="font-weight:600">${esc(p.nom||'')}</div>
        <div style="font-size:11px;color:var(--text3)">${esc(p.prenom||'')}</div>
      </td>
      <td>${esc(p.telephone||'—')}</td>
      <td>${esc(p.email||'—')}</td>
      <td class="td-center"><span class="badge badge-blue">${visits}</span></td>
      <td>${lastVisit ? fmtDate(lastVisit.date) : '—'}</td>
      <td>${lastVisit ? fcfa(lastVisit.total) : '—'}</td>
      <td class="td-center" style="white-space:nowrap" onclick="event.stopPropagation()">
        <button class="btn btn-sm btn-primary" onclick="openFichePatient('${p.id}')" title="Fiche complète">📋 Fiche</button>
        <button class="btn btn-sm edit-btn" style="margin-left:4px" onclick="editPatient('${p.id}')" title="Modifier">✏</button>
        <button class="btn btn-sm btn-danger" style="margin-left:4px" onclick="deletePatient('${p.id}')" title="Supprimer">🗑</button>
      </td>
    </tr>`;
  }).join('');

  return `<div class="page">
  <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:10px;margin-bottom:4px">
    <div class="section-title">Carnet Patients</div>
  </div>
  <div class="section-sub">${state.patients.length} patient${state.patients.length>1?'s':''} enregistré${state.patients.length>1?'s':''}</div>

  <div class="stat-grid" style="margin-bottom:20px">
    <div class="stat-card">
      <div class="stat-icon" style="background:#FFF3E0;color:#E65100">👥</div>
      <div class="stat-label">Total patients</div>
      <div class="stat-value">${state.patients.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--blue-bg);color:var(--blue)">🧾</div>
      <div class="stat-label">Reçus émis</div>
      <div class="stat-value">${state.invoices.length}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--green-bg);color:var(--green)">💰</div>
      <div class="stat-label">CA Total patients</div>
      <div class="stat-value">${fcfa(state.invoices.reduce((s,i)=>s+i.total,0))}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:#F3EDFA;color:#5B4BB5">📊</div>
      <div class="stat-label">Panier moyen</div>
      <div class="stat-value">${state.invoices.length ? fcfa(Math.round(state.invoices.reduce((s,i)=>s+i.total,0)/state.invoices.length)) : '—'}</div>
    </div>
  </div>

  <div class="card">
    <div class="filter-row" style="margin-bottom:16px">
      <input type="text" placeholder="🔍 Rechercher un patient..." value="${esc(patientSearch)}"
        oninput="patientSearch=this.value;renderPage('patients')" style="max-width:340px">
    </div>
    ${pts.length === 0
      ? `<div class="empty-state"><div class="icon">👥</div><p>${patientSearch ? 'Aucun patient trouvé.' : 'Aucun patient enregistré.<br>Ajoutez votre premier patient !'}</p></div>`
      : `<div class="table-wrap"><table>
          <thead><tr>
            <th>Nom / Prénom</th><th>Téléphone</th><th>Email</th>
            <th class="th-center">Visites</th><th>Dernière visite</th><th>Dernier montant</th><th class="th-center">Actions</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table></div>`
    }
  </div></div>`;
}
function bindPatients() {}

function openPatientModal(id) {
  editingPatientId = id || null;
  const p = id ? state.patients.find(x => x.id === id) : null;
  document.getElementById('pt-nom').value = p ? (p.nom||'') : '';
  document.getElementById('pt-prenom').value = p ? (p.prenom||'') : '';
  document.getElementById('pt-telephone').value = p ? (p.telephone||'') : '';
  document.getElementById('pt-email').value = p ? (p.email||'') : '';
  document.getElementById('pt-datenaissance').value = p ? (p.datenaissance||'') : '';
  document.getElementById('pt-notes').value = p ? (p.notes||'') : '';
  document.getElementById('modal-patient-title').textContent = id ? 'Modifier patient' : 'Nouveau patient';
  openModal('modal-patient');
}
function editPatient(id) { openPatientModal(id); }

function savePatient() {
  const nom = document.getElementById('pt-nom').value.trim();
  if (!nom) { toast('Veuillez saisir le nom du patient.'); return; }
  const p = {
    id: editingPatientId || uid(),
    nom, prenom: document.getElementById('pt-prenom').value.trim(),
    telephone: document.getElementById('pt-telephone').value.trim(),
    email: document.getElementById('pt-email').value.trim(),
    datenaissance: document.getElementById('pt-datenaissance').value,
    notes: document.getElementById('pt-notes').value.trim()
  };
  if (editingPatientId) {
    const idx = state.patients.findIndex(x => x.id === editingPatientId);
    if (idx !== -1) state.patients[idx] = p;
  } else {
    state.patients.push(p);
  }
  saveSecure(); closeModal('modal-patient'); navigate('patients');
  toast(editingPatientId ? 'Patient mis à jour ✓' : 'Patient ajouté ✓');
  editingPatientId = null;
}

function deletePatient(id) {
  const p = state.patients.find(x => x.id === id);
  if (!p) return;
  scheduleUndo('patient', p);
  state.patients = state.patients.filter(x => x.id !== id);
  saveSecure(); navigate('patients');
  toast('Patient supprimé', true);
}

// ======= STATS AVANCÉES =======
function renderStats() {
  const monthNames = ['Jan','Fév','Mar','Avr','Mai','Jun','Jul','Aoû','Sep','Oct','Nov','Déc'];
  const now = new Date();

  // 12 derniers mois
  const months12 = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    const ms = getMonthStats(key);
    months12.push({ label: monthNames[d.getMonth()], key, ...ms });
  }

  // Top catégories
  const catMap = {};
  state.transactions.filter(t => t.type === 'income').forEach(t => {
    catMap[t.category] = (catMap[t.category]||0) + t.amount;
  });
  const topCats = Object.entries(catMap).sort((a,b) => b[1]-a[1]).slice(0,5);
  const maxCat = topCats[0]?.[1] || 1;

  // Stats globales
  const totalIncome = state.transactions.filter(t=>t.type==='income').reduce((s,t)=>s+t.amount,0);
  const totalExpense = state.transactions.filter(t=>t.type==='expense').reduce((s,t)=>s+t.amount,0);
  const totalInvoices = state.invoices.reduce((s,i)=>s+i.total,0);
  const avgMonthIncome = months12.length ? Math.round(months12.reduce((s,m)=>s+m.income,0)/12) : 0;

  // Graphe 12 mois
  const svgW = 600; const svgH = 180;
  const cL = 70; const cR = svgW - 10; const cT = 10; const cB = svgH - 28;
  const cW = cR - cL; const cH = cB - cT;
  const maxVal = Math.max(...months12.map(m => Math.max(m.income, m.expense)), 1);
  const step = cW / 12;
  const barW = Math.min(13, step/2 - 2);
  let bars = '';
  const ySteps = [0, 0.25, 0.5, 0.75, 1.0];
  ySteps.forEach(pct => {
    const y = cB - pct * cH;
    const val = maxVal * pct;
    const lbl = val >= 1000000 ? (val/1000000).toFixed(1)+'M' : val >= 1000 ? Math.round(val/1000)+'k' : Math.round(val);
    bars += `<line x1="${cL}" y1="${y}" x2="${cR}" y2="${y}" stroke="#E2DED6" stroke-width="0.5"/>`;
    if (pct > 0) bars += `<text x="${cL-5}" y="${y}" text-anchor="end" fill="#9E9A94" font-size="9" dominant-baseline="central">${lbl}</text>`;
  });
  months12.forEach((m, i) => {
    const x = cL + i * step + step/2;
    const ih = (m.income/maxVal)*cH;
    const eh = (m.expense/maxVal)*cH;
    bars += `<rect x="${x-barW-1}" y="${cB-ih}" width="${barW}" height="${Math.max(ih,1)}" fill="#1E5FAD" opacity="0.7" rx="2"/>`;
    bars += `<rect x="${x+1}" y="${cB-eh}" width="${barW}" height="${Math.max(eh,1)}" fill="#B83030" opacity="0.6" rx="2"/>`;
    bars += `<text x="${x}" y="${cB+16}" text-anchor="middle" fill="#9E9A94" font-size="9">${esc(m.label)}</text>`;
  });

  // Camembert catégories (SVG simple)
  const catColors = ['#1E5FAD','#2E7D52','#B83030','#B86010','#5B4BB5'];
  const totalCat = topCats.reduce((s,c)=>s+c[1],0)||1;
  let pieHtml = topCats.map(([cat,amt],i) => `
    <div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-bottom:1px solid var(--border)">
      <div style="width:10px;height:10px;border-radius:2px;background:${catColors[i]||'#ccc'};flex-shrink:0"></div>
      <div style="flex:1;font-size:13px">${esc(cat)}</div>
      <div style="font-size:12px;color:var(--text3)">${Math.round(amt/totalCat*100)}%</div>
      <div style="font-size:13px;font-weight:600;color:var(--green)">${fcfa(amt)}</div>
    </div>`).join('');

  return `<div class="page">
  <div class="section-title" style="margin-bottom:4px">Statistiques</div>
  <div class="section-sub">Analyse financière complète</div>

  <div class="stat-grid" style="margin-bottom:20px">
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--green-bg);color:var(--green)">💹</div>
      <div class="stat-label">CA Total (entrées)</div>
      <div class="stat-value" style="color:var(--green)">${fcfa(totalIncome)}</div>
      <div class="stat-delta">Moy./mois: ${fcfa(avgMonthIncome)}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--red-bg);color:var(--red)">📉</div>
      <div class="stat-label">Total dépenses</div>
      <div class="stat-value" style="color:var(--red)">${fcfa(totalExpense)}</div>
      <div class="stat-delta">Marge: ${totalIncome>0?Math.round((1-totalExpense/totalIncome)*100)+'%':'—'}</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:var(--blue-bg);color:var(--blue)">🧾</div>
      <div class="stat-label">CA Facturation</div>
      <div class="stat-value" style="color:var(--blue)">${fcfa(totalInvoices)}</div>
      <div class="stat-delta">${state.invoices.length} reçus</div>
    </div>
    <div class="stat-card">
      <div class="stat-icon" style="background:#FFF3E0;color:#E65100">🏥</div>
      <div class="stat-label">Résultat net</div>
      <div class="stat-value" style="color:${totalIncome-totalExpense>=0?'var(--green)':'var(--red)'}">${fcfa(totalIncome-totalExpense)}</div>
      <div class="stat-delta">Entrées − Sorties</div>
    </div>
  </div>

  <div style="display:grid;grid-template-columns:2fr 1fr;gap:16px">
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
        <div style="font-weight:600;font-size:14px">Évolution sur 12 mois</div>
        <div style="display:flex;gap:12px;font-size:11px;color:var(--text2)">
          <span><span style="display:inline-block;width:10px;height:10px;background:#1E5FAD;opacity:0.7;border-radius:2px;margin-right:4px"></span>Entrées</span>
          <span><span style="display:inline-block;width:10px;height:10px;background:#B83030;opacity:0.6;border-radius:2px;margin-right:4px"></span>Sorties</span>
        </div>
      </div>
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;height:auto" xmlns="http://www.w3.org/2000/svg">${bars}</svg>
    </div>

    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:14px">Top catégories (entrées)</div>
      ${topCats.length === 0
        ? '<div style="color:var(--text3);font-size:13px">Aucune donnée.</div>'
        : pieHtml + `<div style="font-size:11px;color:var(--text3);margin-top:10px;text-align:right">Total: ${fcfa(totalCat)}</div>`
      }
    </div>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px">
    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:14px">Détail mensuel (12 mois)</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Mois</th><th class="th-right">Entrées</th><th class="th-right">Sorties</th><th class="th-right">Solde</th></tr></thead>
        <tbody>${months12.slice().reverse().map(m => `<tr>
          <td>${esc(m.label)} <span style="font-size:11px;color:var(--text3)">${m.key}</span></td>
          <td class="td-right" style="color:var(--green)">${m.income?fcfa(m.income):'—'}</td>
          <td class="td-right" style="color:var(--red)">${m.expense?fcfa(m.expense):'—'}</td>
          <td class="td-right" style="color:${m.income-m.expense>=0?'var(--green)':'var(--red)'}; font-weight:600">${fcfa(m.income-m.expense)}</td>
        </tr>`).join('')}
        </tbody>
      </table></div>
    </div>
    <div class="card">
      <div style="font-weight:600;font-size:14px;margin-bottom:14px">Performance facturation</div>
      <div class="table-wrap"><table>
        <thead><tr><th>Mois</th><th class="th-right">Nb reçus</th><th class="th-right">Montant</th></tr></thead>
        <tbody>${months12.slice().reverse().map(m => {
          const invMonth = state.invoices.filter(i => i.date && i.date.startsWith(m.key));
          const total = invMonth.reduce((s,i)=>s+i.total,0);
          return `<tr>
            <td>${esc(m.label)} <span style="font-size:11px;color:var(--text3)">${m.key}</span></td>
            <td class="td-right">${invMonth.length||'—'}</td>
            <td class="td-right" style="color:var(--blue);font-weight:${total?600:400}">${total?fcfa(total):'—'}</td>
          </tr>`;
        }).join('')}
        </tbody>
      </table></div>
    </div>
  </div></div>`;
}

// ======= INIT =======
document.querySelectorAll('.nav-btn').forEach(b => {
  b.addEventListener('click', () => navigate(b.dataset.page));
});
document.getElementById('menu-toggle').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('open');
});
document.addEventListener('click', e => {
  const sidebar = document.getElementById('sidebar');
  if (sidebar.classList.contains('open') && !sidebar.contains(e.target) && !e.target.closest('#menu-toggle')) {
    sidebar.classList.remove('open');
  }
});

const today = new Date();
document.getElementById('today-date').textContent = today.toLocaleDateString('fr-FR', { weekday:'long', day:'2-digit', month:'long' }).replace(/^\w/, s => s.toUpperCase());

document.getElementById('tx-date').value = todayStr();
document.getElementById('inv-date').value = todayStr();

// ======= SECURITY / CRYPTO =======
const CryptoStore = {
  _rawPin: null,
  async deriveKey(pin, salt) {
    const base = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey']
    );
    return crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
    );
  },
  async encrypt(plaintext) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv   = crypto.getRandomValues(new Uint8Array(12));
    const key  = await this.deriveKey(this._rawPin, salt);
    const buf  = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plaintext));
    const b64  = a => btoa(String.fromCharCode(...new Uint8Array(a)));
    return JSON.stringify({ v: 1, salt: b64(salt), iv: b64(iv), data: b64(buf) });
  },
  async decrypt(stored) {
    const { salt, iv, data } = JSON.parse(stored);
    const f   = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
    const key = await this.deriveKey(this._rawPin, f(salt));
    return new TextDecoder().decode(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: f(iv) }, key, f(data))
    );
  },
  setPin(rawPin) { this._rawPin = rawPin; },
  isReady()      { return !!this._rawPin; }
};

// ======= SECURITY / SECURE STORAGE =======
async function saveSecure() {
  if (!CryptoStore.isReady()) { save(); return; }
  const plaintext = JSON.stringify({
    transactions:   state.transactions,
    inventory:      state.inventory,
    invoices:       state.invoices,
    proformats:     state.proformats,
    patients:       state.patients,
    nextInvoiceId:  state.nextInvoiceId
  });
  try {
    const encrypted = await CryptoStore.encrypt(plaintext);
    localStorage.setItem('dmoptique_data_enc', encrypted);
    localStorage.removeItem('dmoptique_data');
  } catch (e) {
    console.error('Échec chiffrement, fallback non chiffré', e);
    save();
  }
}

async function loadSecure() {
  const enc = localStorage.getItem('dmoptique_data_enc');
  if (enc && CryptoStore.isReady()) {
    try {
      const plain = await CryptoStore.decrypt(enc);
      const d = JSON.parse(plain);
      state.transactions  = d.transactions  || [];
      state.inventory     = d.inventory     || [];
      state.invoices      = d.invoices      || [];
      state.proformats    = d.proformats    || [];
      state.patients      = d.patients      || [];
      state.nextInvoiceId = d.nextInvoiceId || 1000;
    } catch (e) {
      toast('Impossible de déchiffrer les données. Vérifiez votre PIN ou restaurez une sauvegarde.');
      load(); // fallback to unencrypted
    }
  } else {
    load();
  }
}

// ======= SECURITY / SESSION LOCK =======
const SecuritySession = {
  TIMEOUT_MS:   5 * 60 * 1000,
  MAX_ATTEMPTS: 5,
  timer:    null,
  attempts: 0,
  locked:   false,
  pinHash:  null,

  async _hashPin(pin) {
    const buf    = new TextEncoder().encode(pin);
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
  },

  async setupPin(pin) {
    const hash = await this._hashPin(pin);
    localStorage.setItem('dmoptique_pin_hash', hash);
    // Générer un code de secours à 8 chiffres
    const recoveryCode = String(Math.floor(10000000 + Math.random() * 90000000));
    const recoveryHash = await this._hashPin(recoveryCode);
    localStorage.setItem('dmoptique_recovery_hash', recoveryHash);
    localStorage.setItem('dmoptique_recovery_hint', recoveryCode.slice(0,2) + '****' + recoveryCode.slice(-2));
    this.pinHash = hash;
    this.attempts = 0;
    return recoveryCode;
  },

  lock() {
    this.locked = true;
    clearTimeout(this.timer);
    document.getElementById('lock-screen').classList.add('active');
  },

  async unlock(pin) {
    if (this.attempts >= this.MAX_ATTEMPTS) {
      toast('Trop de tentatives. Veuillez recharger la page.');
      return false;
    }
    const hash = await this._hashPin(pin);
    if (hash === this.pinHash) {
      this.attempts = 0;
      this.locked   = false;
      document.getElementById('lock-screen').classList.remove('active');
      document.getElementById('lock-error').textContent = '';
      this.resetTimer();
      return true;
    }
    this.attempts++;
    return false;
  },

  resetTimer() {
    if (this.locked) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.lock(), this.TIMEOUT_MS);
  },

  async resetPinWithRecovery(recoveryCode, newPin) {
    const recoveryHash = localStorage.getItem('dmoptique_recovery_hash');
    if (!recoveryHash) return { ok: false, msg: 'Aucun code de secours enregistré.' };
    const inputHash = await this._hashPin(recoveryCode.trim());
    if (inputHash !== recoveryHash) return { ok: false, msg: 'Code de secours incorrect.' };
    const newCode = await this.setupPin(newPin);
    CryptoStore.setPin(newPin);
    return { ok: true, recoveryCode: newCode };
  },

  init() {
    this.pinHash = localStorage.getItem('dmoptique_pin_hash');
    if (!this.pinHash) {
      // First run: ask user to create a PIN
      setTimeout(() => openModal('modal-pin-setup'), 500);
      return;
    }
    ['click', 'keydown', 'mousemove', 'touchstart'].forEach(ev =>
      document.addEventListener(ev, () => this.resetTimer(), { passive: true })
    );
    this.resetTimer();
  }
};

function confirmPinSetup() {
  const pin     = document.getElementById('setup-pin').value;
  const confirm = document.getElementById('setup-pin-confirm').value;
  const err     = document.getElementById('pin-setup-error');
  if (!/^\d{4,8}$/.test(pin)) {
    err.textContent = 'Le PIN doit contenir 4 à 8 chiffres.';
    return;
  }
  if (pin !== confirm) {
    err.textContent = 'Les deux codes ne correspondent pas.';
    return;
  }
  err.textContent = '';
  SecuritySession.setupPin(pin).then((recoveryCode) => {
    CryptoStore.setPin(pin);
    saveSecure();
    closeModal('modal-pin-setup');
    SecuritySession.init();
    // Afficher le code de secours
    document.getElementById('recovery-code-display').textContent = recoveryCode;
    openModal('modal-recovery-code');
  });
}

function confirmPinReset() {
  const recoveryCode = document.getElementById('reset-recovery-code').value.trim();
  const newPin       = document.getElementById('reset-new-pin').value;
  const confirmPin   = document.getElementById('reset-confirm-pin').value;
  const err          = document.getElementById('reset-pin-error');
  if (!/^\d{4,8}$/.test(newPin)) {
    err.textContent = 'Le nouveau PIN doit contenir 4 à 8 chiffres.';
    return;
  }
  if (newPin !== confirmPin) {
    err.textContent = 'Les deux PIN ne correspondent pas.';
    return;
  }
  err.textContent = '';
  SecuritySession.resetPinWithRecovery(recoveryCode, newPin).then(result => {
    if (!result.ok) { err.textContent = result.msg; return; }
    closeModal('modal-reset-pin');
    document.getElementById('recovery-code-display').textContent = result.recoveryCode;
    openModal('modal-recovery-code');
    toast('PIN réinitialisé avec succès ✓');
  });
}
// ======= INITIALISATION =======
load();
navigate('dashboard');
updateNavBadge();
SecuritySession.init();

