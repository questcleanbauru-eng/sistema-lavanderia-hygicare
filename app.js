// ============================================================
// APP.JS — Sistema Lavanderia Hygicare
// ============================================================

// ---------- LAZY LOAD CHART.JS ----------
// Carregado sob demanda ao entrar na tela de gráficos — não bloqueia o carregamento inicial
const CHARTJS_URL = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js';
let _chartJsPromise = null;
function loadChartJs() {
  if (window.Chart) return Promise.resolve();
  if (_chartJsPromise) return _chartJsPromise;
  _chartJsPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = CHARTJS_URL;
    s.onload  = resolve;
    s.onerror = () => reject(new Error('Falha ao carregar Chart.js'));
    document.head.appendChild(s);
  });
  return _chartJsPromise;
}

// ---------- LAZY LOAD PDF.JS (importar receita de PDF) ----------
// jsdelivr (não cdnjs) porque já é o único CDN de script liberado na CSP do app
const PDFJS_URL        = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
let _pdfJsPromise = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve();
  if (_pdfJsPromise) return _pdfJsPromise;
  _pdfJsPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PDFJS_URL;
    s.onload  = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL; resolve(); };
    s.onerror = () => reject(new Error('Falha ao carregar PDF.js'));
    document.head.appendChild(s);
  });
  return _pdfJsPromise;
}

// ---------- HELPERS ----------
// URL efetiva para chamadas API — usa proxy same-origin para evitar CORS
function gasApiUrl() {
  if (window.location.protocol !== 'file:' && window.location.hostname !== 'localhost') {
    return '/api/proxy';
  }
  return CONFIG.GAS_URL; // fallback local (sem service worker)
}

// ============================================================
// NOTIFICAÇÕES PUSH — chegam mesmo com o app fechado (diferente de
// notificação local, que só funciona com a aba aberta). Fica em escopo
// top-level (fora do DOMContentLoaded) porque precisa ser chamável tanto da
// tela de login (antes do IIFE interno que define callGAS) quanto de
// qualquer tela depois. Por isso usa fetch cru contra o GAS, igual ao
// cadastro de PIN.
//
// Chave pública VAPID — não é secreta, pode ficar no client (a privada só
// existe no servidor, em /api/send-push.js).
const VAPID_PUBLIC_KEY = 'BM9vf6TAeI5Qx9YVwga0iEP91FgcItSKsq--2Xr7bTwsdXQXCYaW6Rpy9PdLuhKoMm1H85DiMN8v3zpS7OLmIS8';

// Captura o prompt de instalação (Chrome/Edge/Android) assim que o navegador
// oferece — precisa ficar registrado bem cedo, fora de qualquer handler.
window._deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window._deferredInstallPrompt = e;
  if (document.getElementById('_push-gate')) _checkInstallPushGate();
});
window.addEventListener('appinstalled', () => { window._deferredInstallPrompt = null; });

function _urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

function _isIOSDevice() {
  return /iP(hone|od|ad)/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function _isStandaloneApp() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
// ---------- RELATÓRIOS NO APP INSTALADO (iPhone / Android) ----------
// No app instalado na tela inicial, window.open('') (janela em branco onde os
// relatórios são escritos) não aparece — nada abria ao tocar em PDF. Aqui as
// janelas em branco viram uma tela dentro do app, com um botão que gera o
// arquivo PDF e abre o "Compartilhar" do celular (Salvar em Arquivos, Imprimir,
// WhatsApp). No computador / navegador nada muda.
const HTML2PDF_URL = 'https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.2/dist/html2pdf.bundle.min.js';
function _inAppReportWindow() {
  document.getElementById('_report-inapp')?.remove();
  const wrap = document.createElement('div');
  wrap.id = '_report-inapp';
  wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:#fff;display:flex;flex-direction:column';
  wrap.innerHTML = `
    <div style="display:flex;gap:8px;align-items:center;padding:calc(8px + env(safe-area-inset-top,0px)) 10px 8px;background:#0f172a;flex-shrink:0">
      <button type="button" data-r="close" style="min-height:44px;padding:0 14px;border:none;border-radius:8px;background:#374151;color:#fff;font-weight:700;font-size:14px;cursor:pointer">← Voltar</button>
      <button type="button" data-r="pdf" disabled style="flex:1;min-height:44px;padding:0 10px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-weight:700;font-size:14px;cursor:pointer;opacity:.6">⏳ Preparando PDF…</button>
      <button type="button" data-r="print" title="Imprimir" aria-label="Imprimir" style="min-height:44px;min-width:44px;border:none;border-radius:8px;background:#1e293b;color:#fff;font-size:18px;cursor:pointer">🖨️</button>
    </div>
    <iframe title="Relatório" style="flex:1;width:100%;border:none;background:#fff"></iframe>`;
  document.body.appendChild(wrap);
  const frame = wrap.querySelector('iframe');
  const btnPdf = wrap.querySelector('[data-r="pdf"]');
  let buf = '', timer = null, pdfFile = null, gen = 0;
  const fake = {
    closed: false,
    focus() {}, blur() {},
    close() { fake.closed = true; wrap.remove(); },
    print() { try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) {} },
    document: {
      open()  { buf = ''; },
      write(h) { buf += h; clearTimeout(timer); timer = setTimeout(render, 30); },
      writeln(h) { fake.document.write(h + '\n'); },
      close() { clearTimeout(timer); render(); },
    },
  };
  function render() {
    // a barra interna do relatório (Fechar / Salvar PDF) não funciona dentro do app
    const html = buf.replace(/<\/head>/i, '<style>.abar,.action-bar{display:none!important}</style></head>');
    frame.srcdoc = html;
    pdfFile = null;
    const my = ++gen;
    btnPdf.disabled = true; btnPdf.style.opacity = '.6'; btnPdf.textContent = '⏳ Preparando PDF…';
    frame.onload = () => {
      if (my !== gen) return;
      const title = (frame.contentDocument?.title || 'Relatorio').replace(/[\\/:*?"<>|]+/g, '-').trim();
      if (/Gerando/i.test(frame.contentDocument?.body?.innerText || '') && buf.length < 600) return; // ainda é a tela de "Gerando…"
      setTimeout(() => _buildPdf(my, title), 1200); // dá tempo dos gráficos desenharem
    };
  }
  async function _buildPdf(my, title) {
    try {
      const w = frame.contentWindow, d = frame.contentDocument;
      if (!w.html2pdf) await new Promise((res, rej) => {
        const sc = d.createElement('script'); sc.src = HTML2PDF_URL; sc.onload = res; sc.onerror = () => rej(new Error('html2pdf'));
        d.head.appendChild(sc);
      });
      // opções criadas dentro do iframe (arrays de outra "janela" não passam no Array.isArray do html2pdf)
      const opt = w.JSON.parse(JSON.stringify({
        margin: [5, 5, 5, 5],
        image: { type: 'jpeg', quality: 0.95 },
        html2canvas: { scale: 2, useCORS: true, windowWidth: 760, backgroundColor: '#ffffff' },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', '.sec', '.photoblock', '.sigs', '.pump-block', '.mach-block', '.client-block', '.op-block', '.rpt-footer'] },
      }));
      const blob = await w.html2pdf().set(opt).from(d.body).outputPdf('blob');
      if (my !== gen || fake.closed) return;
      pdfFile = new File([blob], title + '.pdf', { type: 'application/pdf' });
      btnPdf.disabled = false; btnPdf.style.opacity = '1'; btnPdf.textContent = '📄 Salvar / Compartilhar PDF';
    } catch (e) {
      console.warn('[relatório] PDF não gerado, usando impressão:', e);
      if (my !== gen || fake.closed) return;
      btnPdf.disabled = false; btnPdf.style.opacity = '1'; btnPdf.textContent = '🖨️ Imprimir / Salvar PDF';
      pdfFile = null;
    }
  }
  wrap.querySelector('[data-r="close"]').onclick = () => fake.close();
  wrap.querySelector('[data-r="print"]').onclick = () => fake.print();
  btnPdf.onclick = async () => {
    if (!pdfFile) return fake.print();
    try {
      if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({ files: [pdfFile], title: pdfFile.name.replace(/\.pdf$/, '') });
        return;
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    // sem "Compartilhar" de arquivos: baixa o PDF
    const url = URL.createObjectURL(pdfFile);
    const a = document.createElement('a'); a.href = url; a.download = pdfFile.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  };
  return fake;
}
(function _patchOpenForInstalledApp() {
  if (!_isStandaloneApp()) return;
  const _open = window.open.bind(window);
  window.open = function(url, target, features) {
    if (!url || url === 'about:blank') return _inAppReportWindow();
    return _open(url, target, features);
  };
})();

function _pushApiSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// Salva/atualiza no Sheets a inscrição deste dispositivo pro usuário logado.
// Consulta as inscrições existentes ANTES de decidir insert x update (evita
// duplicar quando o endpoint já está salvo), e devolve true/false. Usada
// tanto pela ativação manual (subscribePush) quanto pela auto-cura de
// _gateStatus (quando o navegador já tem a inscrição local mas o servidor
// não tem mais registro dela — ex.: alguém limpou a aba na planilha).
async function _savePushSubscriptionToServer(sub) {
  if (!currentUser?.username || !sub) return false;
  const j = sub.toJSON();
  const payload = {
    username: currentUser.username,
    endpoint: j.endpoint,
    p256dh: j.keys?.p256dh || '',
    auth: j.keys?.auth || '',
    ua: navigator.userAgent,
    created_at: new Date().toISOString(),
  };
  try {
    const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.PUSH_SUBSCRIPTIONS}`);
    const rows = r.ok ? ((await r.json()).data || []) : [];
    const existing = rows.find(x => x.endpoint === payload.endpoint);
    const body = new URLSearchParams({ payload: JSON.stringify(
      existing
        ? { action: 'update', sheet: SHEETS.PUSH_SUBSCRIPTIONS, id: existing.id, data: payload }
        : { action: 'insert', sheet: SHEETS.PUSH_SUBSCRIPTIONS, data: payload }
    ) });
    await fetch(gasApiUrl(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    return true;
  } catch (e) { console.warn('_savePushSubscriptionToServer', e); return false; }
}

// Ativa a inscrição push do dispositivo atual e salva vinculada ao usuário
// logado (aba PushSubscriptions — suporta vários dispositivos por usuário,
// um endpoint por linha). Retorna true/false.
async function subscribePush() {
  if (!_pushApiSupported() || !currentUser?.username) return false;
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return false;
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: _urlB64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await _savePushSubscriptionToServer(sub);
    localStorage.setItem('hygicare_push_enabled_' + currentUser.username, '1');
    return true;
  } catch (e) { console.warn('subscribePush', e); return false; }
}

// Cancela a inscrição deste dispositivo e remove a linha salva.
async function unsubscribePush() {
  try {
    if (!('serviceWorker' in navigator)) return;
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      const endpoint = sub.endpoint;
      await sub.unsubscribe();
      try {
        const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.PUSH_SUBSCRIPTIONS}`);
        const rows = r.ok ? ((await r.json()).data || []) : [];
        const existing = rows.find(x => x.endpoint === endpoint);
        if (existing) {
          const body = new URLSearchParams({ payload: JSON.stringify({ action: 'delete', sheet: SHEETS.PUSH_SUBSCRIPTIONS, id: existing.id }) });
          await fetch(gasApiUrl(), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
        }
      } catch (e) { /* best effort */ }
    }
  } catch (e) { console.warn('unsubscribePush', e); }
  if (currentUser?.username) localStorage.setItem('hygicare_push_enabled_' + currentUser.username, '0');
}

// Dispara uma notificação push pro usuário indicado (username de login).
// Sempre "fire and forget" pra quem só quer notificar sem se importar com o
// resultado (ex.: salvar uma visita não pode falhar por causa disso) — mas
// devolve { sent, removed } (ou null se algo deu errado) pra quem quiser
// mostrar o resultado pro usuário (ex.: tela de Avisos, botão de teste).
async function sendPushToUser(username, msg) {
  if (!username) return null;
  try {
    const r = await fetch('/api/send-push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, title: msg?.title, body: msg?.body, data: msg?.data || {} }),
    });
    const j = await r.json().catch(() => null);
    return j && j.status === 'ok' ? j : null;
  } catch (e) { console.warn('sendPushToUser (ignorado):', e); return null; }
}
window.sendPushToUser = sendPushToUser;

// ── Navegação ao tocar numa notificação push ──────────────
// `data` vem do payload da notificação: { screen, clientId, visitId }.
// Simula um clique no item do menu (em vez de chamar show()/renderX() direto,
// que vivem num escopo à parte) — reaproveita a mesma lógica de abertura de
// tela que o menu já usa. Chamado pelo listener de 'message' do service
// worker (aba já aberta) e por _handlePushLaunchParams (aba nova).
function _pushNavigate(data) {
  const screenId = data && data.screen;
  if (!screenId) return;
  const item = document.querySelector(`.drawer-item[data-target="${screenId}"]`) ||
               document.querySelector(`.bnav-btn[data-target="${screenId}"]`);
  item?.click();
}
window._pushNavigate = _pushNavigate;

// Quando a notificação abre uma aba NOVA (nenhuma outra estava aberta), o
// service worker manda pra cá via querystring (?pushScreen=...) em vez de
// postMessage — não tem pra quem mandar mensagem ainda.
function _handlePushLaunchParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const screen = params.get('pushScreen');
    if (!screen) return;
    _pushNavigate({ screen });
    ['pushScreen', 'pushClient', 'pushVisit'].forEach(k => params.delete(k));
    const qs = params.toString();
    history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : ''));
  } catch (e) { /* ignora */ }
}
window._handlePushLaunchParams = _handlePushLaunchParams;

// ---------- Gate de instalar o app + ativar notificações (opcional) ----------
// Chegou a ser obrigatório (tela cheia, sem "agora não"), mas isso travava
// usuários que não conseguiam/queriam autorizar notificação no login — a
// obrigatoriedade foi desativada em _checkInstallPushGate. _gateStatus()
// continua sendo usado só pra exibir status (menu ☰ → Notificações, card
// de admin), nunca mais pra bloquear.
async function _gateStatus() {
  const installed = _isStandaloneApp();
  // Admin fica isento de instalar — só precisa de notificação ativada.
  // Continua podendo instalar se quiser, só não é obrigado.
  const installExempt = currentUser?.role === 'admin';
  let pushOn = false;
  if (_pushApiSupported() && currentUser?.username) {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (Notification.permission === 'granted' && sub) {
        // o navegador acha que está inscrito — confere se o SERVIDOR também
        // tem esse endpoint salvo (pode ter sido apagado por fora, ex.:
        // alguém limpou a aba na planilha, ou um envio anterior removeu por
        // 404/410). Sem essa checagem, o app ficava "ativado" pra sempre no
        // aparelho mesmo sem chegar nenhuma notificação de verdade.
        try {
          const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.PUSH_SUBSCRIPTIONS}`);
          const rows = r.ok ? ((await r.json()).data || []) : null;
          if (Array.isArray(rows)) {
            pushOn = rows.some(x => x.endpoint === sub.endpoint);
            if (!pushOn) pushOn = await _savePushSubscriptionToServer(sub); // auto-cura: re-salva sozinho
          } else {
            pushOn = true; // não deu pra confirmar (ex.: offline) — assume o que o navegador diz
          }
        } catch (e) { pushOn = true; }
      }
    } catch (e) { /* trata como não ativado */ }
  }
  return { installed, pushOn, installExempt };
}
function _removeInstallPushGate() {
  document.getElementById('_push-gate')?.remove();
}
function _renderInstallPushGate(installed, pushOn, installExempt) {
  let el = document.getElementById('_push-gate');
  if (!el) {
    el = document.createElement('div');
    el.id = '_push-gate';
    // mesmo fundo em degradê da tela de login — pra não parecer uma tela "estranha"
    el.style.cssText = 'position:fixed;inset:0;z-index:999999;'
      + 'background:linear-gradient(160deg,#eef2ff 0%,#f8fafc 45%,#ecfeff 100%);'
      + 'display:flex;align-items:center;justify-content:center;padding:1.25rem;overflow-y:auto';
    document.body.appendChild(el);
  }
  const ios    = _isIOSDevice();
  const denied = ('Notification' in window) && Notification.permission === 'denied';

  const step1 = installed
    ? `<div class="_pg-step _pg-done">✅ App instalado</div>`
    : installExempt
      ? `<div class="_pg-step" style="opacity:.8">
          <div class="_pg-step-title">1️⃣ Instalar o app <span style="font-weight:400;color:var(--muted)">(dispensado para admin)</span></div>
          <div class="_pg-step-body">
            Como administrador, você pode continuar usando pelo navegador normalmente.
            ${window._deferredInstallPrompt
              ? `<button id="_pg-install-btn" class="btn-secondary" style="width:100%;margin-top:0.6rem">📲 Instalar mesmo assim</button>`
              : `Se quiser instalar mesmo assim, use o menu do navegador (⋮ ou ⋯) → "Instalar app".`}
          </div>
        </div>`
      : ios
      ? `<div class="_pg-step">
          <div class="_pg-step-title">1️⃣ Instale o app na Tela de Início</div>
          <div class="_pg-step-body">Toque em <strong>Compartilhar</strong> (⬆️, na barra do Safari) e depois em <strong>"Adicionar à Tela de Início"</strong>. Em seguida, feche esta aba e abra o app pelo ícone que apareceu na sua tela.</div>
        </div>`
      : `<div class="_pg-step">
          <div class="_pg-step-title">1️⃣ Instale o app</div>
          <div class="_pg-step-body">
            ${window._deferredInstallPrompt
              ? `<button id="_pg-install-btn" class="btn-primary" style="width:100%;margin-top:0.3rem">📲 Instalar app</button>`
              : `Use o menu do navegador (⋮ ou ⋯) e escolha <strong>"Instalar app"</strong> ou <strong>"Adicionar à tela inicial"</strong>.`}
            <div style="font-size:0.78rem;color:var(--primary,#2563eb);font-weight:600;margin-top:0.6rem">⚠️ Já instalou? Esta aqui ainda é a aba do navegador. Feche-a e abra pelo ícone do app na sua tela — ou clique em <strong>"Abrir no app"</strong>, se aparecer na barra de endereço.</div>
          </div>
        </div>`;

  const step2 = pushOn
    ? `<div class="_pg-step _pg-done">✅ Notificações ativadas</div>`
    : denied
      ? `<div class="_pg-step">
          <div class="_pg-step-title">2️⃣ Ative as notificações</div>
          <div class="_pg-step-body">Seu navegador bloqueou as notificações deste site. Abra as configurações do site (ícone 🔒 ou ⓘ ao lado do endereço) → Notificações → Permitir, e recarregue a página.</div>
        </div>`
      : `<div class="_pg-step">
          <div class="_pg-step-title">2️⃣ Ative as notificações</div>
          <div class="_pg-step-body"><button id="_pg-push-btn" class="btn-primary" style="width:100%;margin-top:0.3rem">🔔 Ativar notificações</button></div>
        </div>`;

  el.innerHTML = `
    <div style="max-width:420px;width:100%;margin:0 auto;text-align:center;background:#fff;border:1px solid var(--border);border-radius:20px;padding:2.1rem 1.75rem 1.75rem;box-shadow:0 12px 40px -12px rgba(15,23,42,.18)">
      <div style="font-size:2.1rem;margin-bottom:0.5rem">🔔📲</div>
      <h2 style="margin:0 0 0.4rem;font-size:1.15rem;color:var(--text)">Antes de continuar</h2>
      <p style="margin:0 0 1.2rem;font-size:0.85rem;color:var(--muted);line-height:1.5">Para usar o Hygicare Lavanderia é preciso instalar o app e ativar as notificações — assim você recebe avisos importantes mesmo com o app fechado.</p>
      <div style="text-align:left">
        ${step1}
        ${step2}
      </div>
      <button id="_pg-logout" class="btn-secondary" style="width:100%;margin-top:0.6rem">Sair</button>
    </div>
    <style>
      #_push-gate ._pg-step{background:var(--primary-light,#eff6ff);border:1px solid var(--border);border-radius:10px;padding:0.9rem 1rem;margin-bottom:0.7rem}
      #_push-gate ._pg-done{background:#ecfdf5;border-color:#a7f3d0;color:var(--success-dark,#059669);font-weight:700;font-size:0.9rem;text-align:center}
      #_push-gate ._pg-step-title{font-weight:700;font-size:0.9rem;margin-bottom:0.35rem;color:var(--text)}
      #_push-gate ._pg-step-body{font-size:0.82rem;color:var(--text);line-height:1.5}
    </style>`;

  document.getElementById('_pg-install-btn')?.addEventListener('click', async () => {
    const p = window._deferredInstallPrompt;
    if (!p) return;
    p.prompt();
    try { await p.userChoice; } catch (e) { /* usuário recusou — tela continua explicando */ }
    window._deferredInstallPrompt = null;
    _checkInstallPushGate();
  });
  document.getElementById('_pg-push-btn')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = '⏳';
    await subscribePush();
    await _checkInstallPushGate();
  });
  document.getElementById('_pg-logout')?.addEventListener('click', () => {
    _removeInstallPushGate();
    document.getElementById('btn-logout')?.click();
  });
}
// Reavalia e mostra/some o gate. Se o navegador não suporta push de jeito
// nenhum, não tem como exigir — deixa passar (com aviso no console).
async function _checkInstallPushGate() {
  // Obrigatoriedade desativada — instalar o app e ativar notificação viram
  // opcionais pra todo mundo (alguns usuários travavam no login por não
  // conseguir/querer autorizar notificação). Seguem disponíveis, só não
  // bloqueiam mais: menu ☰ → Notificações (_openPushSettings).
  _removeInstallPushGate();
}
window._checkInstallPushGate = _checkInstallPushGate;

// ---------- Configurar notificações (acessível a QUALQUER usuário, não só admin) ----------
// O card "Notificações Push" do Admin é só um atalho de conveniência/teste
// pra quem administra; a ativação de verdade pra todo mundo acontece pelo
// gate obrigatório. Este popup, no menu ☰, é o "voltar aqui depois" pra
// qualquer usuário — checar status, desativar, reativar ou testar.
async function _openPushSettings() {
  if (!currentUser?.username) return;
  const { installed, pushOn, installExempt } = await _gateStatus();
  const overlay = document.createElement('div');
  overlay.id = '_push-settings';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:99999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
  const statusLine = pushOn
    ? '<div style="color:var(--success-dark,#059669);font-weight:700;font-size:0.95rem">🔔 Ativado neste dispositivo</div>'
    : '<div style="color:#b45309;font-weight:700;font-size:0.95rem">🔕 Não ativado neste dispositivo</div>';
  const installNote = (installed || installExempt) ? '' : '<div style="font-size:0.78rem;color:var(--muted);margin-top:0.5rem">⚠️ Você está pelo navegador, não pelo app instalado — as notificações não funcionam de forma confiável assim.</div>';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:12px;padding:1.1rem;max-width:340px;width:100%;box-shadow:0 20px 50px rgba(0,0,0,.3)">
      <div style="font-size:1.05rem;font-weight:700;margin-bottom:0.7rem;color:var(--text)">🔔 Notificações</div>
      ${statusLine}
      ${installNote}
      <div style="display:flex;gap:0.5rem;margin-top:1.1rem">
        ${pushOn
          ? `<button id="_ps-off" class="btn-secondary" style="flex:1">Desativar</button><button id="_ps-test" class="btn-primary" style="flex:1">Testar</button>`
          : `<button id="_ps-on" class="btn-primary" style="flex:1">Ativar</button>`}
      </div>
      <button id="_ps-close" class="btn-secondary" style="width:100%;margin-top:0.6rem">Fechar</button>
    </div>`;
  document.body.appendChild(overlay);
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.getElementById('_ps-close').addEventListener('click', () => overlay.remove());
  document.getElementById('_ps-on')?.addEventListener('click', async () => {
    const btn = document.getElementById('_ps-on'); btn.disabled = true; btn.textContent = '⏳';
    const ok = await subscribePush();
    overlay.remove();
    toast(ok ? '🔔 Notificações ativadas!' : 'Não foi possível ativar — verifique as permissões do navegador.', ok ? 'success' : 'warning');
  });
  document.getElementById('_ps-off')?.addEventListener('click', async () => {
    await unsubscribePush();
    overlay.remove();
    toast('🔕 Notificações desativadas neste dispositivo.', 'info');
  });
  document.getElementById('_ps-test')?.addEventListener('click', async () => {
    const btn = document.getElementById('_ps-test'); btn.disabled = true; btn.textContent = '⏳ Enviando…';
    const res = await sendPushToUser(currentUser.username, {
      title: '✅ Teste — Hygicare Lavanderia',
      body: 'Se você recebeu isto, as notificações estão funcionando!',
      data: { screen: 'screen-home' },
    });
    overlay.remove();
    toast(res && res.sent > 0 ? `📨 Teste enviado (${res.sent} dispositivo${res.sent!==1?'s':''}).` : 'Falha no teste — tente novamente.', res && res.sent > 0 ? 'success' : 'warning');
  });
}
window._openPushSettings = _openPushSettings;
// Reavalia quando o usuário volta pra esta aba (ex.: foi ativar notificação
// nas configurações do site e voltou, sem recarregar a página).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && document.getElementById('_push-gate')) _checkInstallPushGate();
});

function fmtDate(iso) {
  if (!iso) return '?';
  // Parse YYYY-MM-DD as local date (avoids UTC midnight → dia anterior no UTC-3)
  const parts = String(iso).split('T')[0].split('-');
  if (parts.length === 3) {
    const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
    if (!isNaN(d)) return d.toLocaleDateString('pt-BR');
  }
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('pt-BR');
}

function findClientById(id, clients) {
  return clients.find(c => Number(c.id) === Number(id));
}

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Retorna HTML do logo para PDFs. onDark=true → texto branco (para fundo escuro)
function getPdfLogoHtml(onDark = true) {
  const b64 = localStorage.getItem('hygicare_logo_b64');
  if (b64) return `<img src="${b64}" style="height:38px;max-width:130px;object-fit:contain;display:block">`;
  const name = localStorage.getItem('pdf_company_name') || 'HYGICARE';
  const sub  = localStorage.getItem('pdf_company_subtitle') || 'Lavanderia Industrial';
  const clr  = onDark ? '#fff' : getPdfColor();
  const subClr = onDark ? 'rgba(255,255,255,0.65)' : '#6b7280';
  return `<div style="font-weight:900;font-size:16px;color:${clr};letter-spacing:.04em;line-height:1.1">${escHtml(name)}<div style="font-size:8px;color:${subClr};text-transform:uppercase;letter-spacing:.07em;font-weight:400;margin-top:1px">${escHtml(sub)}</div></div>`;
}

// Cor principal dos PDFs — lida do localStorage (sinc. via aba Config do GAS)
function getPdfColor() { return localStorage.getItem('pdf_color') || '#1a3f5c'; }

// Rodapé padrão dos PDFs — usa nome/subtítulo configurados + texto extra opcional
function getPdfFooterHtml(reportType) {
  const name   = localStorage.getItem('pdf_company_name')    || 'HYGICARE';
  const sub    = localStorage.getItem('pdf_company_subtitle') || 'Lavanderia Industrial';
  const extra  = localStorage.getItem('pdf_footer_text')     || '';
  const type   = reportType ? ` · ${reportType}` : '';
  const date   = new Date().toLocaleDateString('pt-BR');
  return `${escHtml(name)} ${escHtml(sub)}${type} · Gerado em ${date}${extra ? '<br>' + escHtml(extra) : ''}`;
}

// Grupos de processo (Admin → Cores dos Processos) — por cliente. Leitura
// pura (só localStorage), por isso fica top-level: tanto buildReportHtml
// (fora do IIFE que define callGAS) quanto as telas de dentro do IIFE
// (Admin, Gráficos) conseguem chamar, sem depender de em qual escopo cada
// uma está. Quem GRAVA (_saveProcGroupsForClient, que chama callGAS) fica
// dentro do IIFE, perto da tela que o usa.
function _procGroupsStore() {
  try { return JSON.parse(localStorage.getItem('hygicare_proc_groups') || '{}'); } catch (e) { return {}; }
}
function _procGroupsForClient(clientId) {
  if (!clientId) return [];
  const store = _procGroupsStore();
  const byClient = store.byClient || {};
  if (byClient[String(clientId)]) return byClient[String(clientId)].groups || [];
  return store.groups || []; // compat: config antiga (global, de antes do agrupamento por cliente)
}

// ---------- SORT ORDER — Máquinas e Processos ----------
function _getMachOrder()  { try { return JSON.parse(localStorage.getItem('hygicare_machine_order') || '{}'); } catch { return {}; } }
function _getProcOrder()  { try { return JSON.parse(localStorage.getItem('hygicare_process_order') || '{}'); } catch { return {}; } }
function _saveMachOrder(o){ localStorage.setItem('hygicare_machine_order', JSON.stringify(o)); }
function _saveProcOrder(o){ localStorage.setItem('hygicare_process_order', JSON.stringify(o)); }
function _applyOrder(items, orderObj, groupKey, idKey) {
  const key = String(groupKey);
  const arr  = orderObj[key] || [];
  if (!arr.length) return items;
  return [...items].sort((a, b) => {
    const ia = arr.indexOf(Number(a[idKey]));
    const ib = arr.indexOf(Number(b[idKey]));
    const pa = ia < 0 ? 9999 : ia;
    const pb = ib < 0 ? 9999 : ib;
    return pa - pb;
  });
}
function _swapOrder(arr, idA, idB) {
  const ia = arr.indexOf(idA), ib = arr.indexOf(idB);
  if (ia < 0 || ib < 0) return arr;
  const copy = [...arr];
  [copy[ia], copy[ib]] = [copy[ib], copy[ia]];
  return copy;
}

// ---------- TOAST SYSTEM ----------
function toast(msg, type = 'info', duration = 3500, action = null) {
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<span>${icons[type]}</span><span>${msg}</span>${action ? `<button class="toast-action-btn">${action.label}</button>` : ''}`;
  if (action) el.querySelector('.toast-action-btn').addEventListener('click', () => { action.fn(); el.remove(); });
  document.getElementById('toast-container').appendChild(el);
  const timer = setTimeout(() => {
    el.style.animation = 'toastOut 0.3s ease forwards';
    setTimeout(() => el.remove(), 300);
  }, duration);
  if (action) el.querySelector('.toast-action-btn').addEventListener('click', () => clearTimeout(timer));
  return el;
}

// ---------- DIALOG DE CONFIRMAÇÃO ----------
function confirmAction(msg, confirmLabel = 'Confirmar', danger = true) {
  return new Promise(resolve => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
    const btnColor = danger ? '#ef4444' : '#2563eb';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:12px;padding:1.1rem 1rem;max-width:320px;width:100%;text-align:center;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
        <p style="font-size:0.92rem;line-height:1.5;margin-bottom:1rem;color:#111827">${msg}</p>
        <div style="display:flex;gap:0.75rem;justify-content:center">
          <button id="_cd-cancel" style="flex:1;padding:0.55rem;min-height:44px;border:1.5px solid #e5e7eb;border-radius:10px;background:#f9fafb;cursor:pointer;font-size:0.95rem;font-weight:600">Cancelar</button>
          <button id="_cd-ok" style="flex:1;padding:0.55rem;min-height:44px;border:none;border-radius:10px;background:${btnColor};color:#fff;cursor:pointer;font-size:0.95rem;font-weight:700">${confirmLabel}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const close = v => { overlay.remove(); resolve(v); };
    overlay.querySelector('#_cd-ok').onclick     = () => close(true);
    overlay.querySelector('#_cd-cancel').onclick = () => close(false);
    overlay.onclick = e => { if (e.target === overlay) close(false); };
  });
}

// ---------- DIALOG DE VAZÃO ----------
function _vazaoPrompt(machineCount) {
  return new Promise(resolve => {
    const plural = machineCount > 1 ? ` para cada uma das ${machineCount} máquinas` : '';
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:12px;padding:1.1rem 1rem;max-width:340px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
        <div style="font-size:1.75rem;text-align:center;margin-bottom:0.4rem">💧</div>
        <h3 style="font-size:1rem;font-weight:700;color:#1e293b;text-align:center;margin-bottom:0.4rem">Cadastrar Bombas de Vazão?</h3>
        <p style="font-size:0.83rem;color:#64748b;text-align:center;margin-bottom:1.25rem;line-height:1.4">Criar automaticamente BOMBA 1 a BOMBA N${plural}?</p>
        <div style="display:flex;gap:0.5rem;margin-bottom:0.5rem">
          <button id="_vz-5" style="flex:1;padding:0.7rem;background:#3b82f6;color:#fff;border:none;border-radius:10px;font-weight:700;cursor:pointer;font-size:0.9rem">5 Bombas</button>
          <button id="_vz-6" style="flex:1;padding:0.7rem;background:#3b82f6;color:#fff;border:none;border-radius:10px;font-weight:700;cursor:pointer;font-size:0.9rem">6 Bombas</button>
        </div>
        <button id="_vz-no" style="width:100%;padding:0.6rem;background:#f1f5f9;color:#64748b;border:1px solid #e2e8f0;border-radius:10px;font-weight:600;cursor:pointer;font-size:0.875rem">Não, obrigado</button>
      </div>`;
    document.body.appendChild(overlay);
    const close = v => { overlay.remove(); resolve(v); };
    overlay.querySelector('#_vz-5').onclick = () => close(5);
    overlay.querySelector('#_vz-6').onclick = () => close(6);
    overlay.querySelector('#_vz-no').onclick = () => close(null);
  });
}

// ---------- API COUNTER ----------
const API_KEY       = 'hygicare_api_count';        // escrita
const API_KEY_READ  = 'hygicare_api_count_read';   // leitura
const API_MONTH_KEY = 'hygicare_api_month_v2';     // v2 = formato YYYY-MM

function getApiCount(type = 'write') {
  const month = new Date().toISOString().slice(0, 7); // ex: '2026-05'
  const stored = localStorage.getItem(API_MONTH_KEY);
  // Só zera se realmente mudou o mês (formato YYYY-MM)
  if (stored !== month) {
    localStorage.setItem(API_MONTH_KEY, month);
    // Migração: se tinha dados válidos no mês atual com chave antiga, preserva
    const oldMonth = localStorage.getItem('hygicare_api_month');
    const isOldFormat = oldMonth && (oldMonth.length <= 2); // formato antigo era número
    if (!isOldFormat && stored && stored.slice(0, 7) === month) {
      // mesmo mês em outro formato — não zera
    } else {
      localStorage.setItem(API_KEY,      '0');
      localStorage.setItem(API_KEY_READ, '0');
    }
  }
  return parseInt(localStorage.getItem(type === 'read' ? API_KEY_READ : API_KEY) || '0');
}

function addApiCount(n = 1, type = 'write') {
  const key   = type === 'read' ? API_KEY_READ : API_KEY;
  // Lê diretamente do localStorage para não acionar o reset do getApiCount
  const current = parseInt(localStorage.getItem(key) || '0');
  const count = current + n;
  localStorage.setItem(key, String(count));
  if (type === 'write') updateApiDisplay(count);
  return count;
}

function updateApiDisplay(count) {
  const el = document.getElementById('api-count');
  const badge = document.getElementById('api-badge');
  if (!el || !badge) return;
  el.textContent = count;
  badge.classList.remove('api-warn', 'api-alert');
  if (count >= 450) badge.classList.add('api-alert');
  else if (count >= 350) badge.classList.add('api-warn');
}

// ---------- ESTADO ----------
let currentUser = null;
const savedSession = localStorage.getItem('lavanderia_session');
if (savedSession) {
  try {
    const parsed = JSON.parse(savedSession);
    // Sessão expira em 8 horas
    if (parsed.expiresAt && Date.now() > parsed.expiresAt) {
      localStorage.removeItem('lavanderia_session');
    } else {
      currentUser = parsed;
    }
  } catch (e) { localStorage.removeItem('lavanderia_session'); }
}

// Migração: garante que a chave de mês v2 existe no formato correto
// para evitar reset indevido dos contadores
(function migrateApiMonth() {
  const currentMonth = new Date().toISOString().slice(0, 7);
  if (!localStorage.getItem('hygicare_api_month_v2')) {
    localStorage.setItem('hygicare_api_month_v2', currentMonth);
  }
})();

// ---------- MAIN ----------
document.addEventListener('DOMContentLoaded', async () => {

  // Service Worker
  if ('serviceWorker' in navigator) {
    try {
      const swReg = await navigator.serviceWorker.register('/service-worker.js', { scope: '/' });
      // Quando nova versão é instalada: mostra barra informativa (não força reload)
      swReg.addEventListener('updatefound', () => {
        const newSW = swReg.installing;
        if (!newSW) return;
        newSW.addEventListener('statechange', () => {
          if (newSW.state === 'installed' && navigator.serviceWorker.controller) {
            window._pendingSW = newSW;
            const bar = document.getElementById('update-bar');
            if (bar) bar.style.display = 'flex';
          }
        });
      });
      // Quando o novo SW assumir o controle: recarrega a página
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.location.reload();
      });
      // Checa nova versão ao carregar e toda vez que a aba volta a ficar visível
      swReg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') swReg.update().catch(() => {});
      });
    } catch (e) { console.warn('SW falhou:', e); }

    // Toque numa notificação push com o app já aberto numa aba: o SW foca
    // essa aba e manda os dados aqui pra gente navegar até a tela certa.
    navigator.serviceWorker.addEventListener('message', ev => {
      if (ev.data?.type === 'PUSH_NAVIGATE') window._pushNavigate?.(ev.data.data || {});
    });
  }

  // Offline indicator
  function updateOnlineStatus() {
    const banner = document.getElementById('offline-banner');
    if (banner) {
      if (!navigator.onLine) banner.classList.remove('hidden');
      else banner.classList.add('hidden');
    }
  }
  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();

  // DOM refs — login
  const loginScreen = document.getElementById('login-screen');
  const appMain = document.getElementById('app-main');
  const formLogin = document.getElementById('form-login');
  const loginError = document.getElementById('login-error');
  const btnLogout = document.getElementById('btn-logout');
  const userNameSpan = document.getElementById('header-user-name');

  // ---------- LOGIN ----------
  document.getElementById('btn-toggle-pw')?.addEventListener('click', () => {
    const pwInput = document.getElementById('login-password');
    const btn     = document.getElementById('btn-toggle-pw');
    if (pwInput.type === 'password') {
      pwInput.type = 'text';
      btn.textContent = '🙈';
    } else {
      pwInput.type = 'password';
      btn.textContent = '👁️';
    }
  });

  // ---- PIN em caixas separadas (estilo OTP) ----
  function _wirePinBoxes(container, onComplete) {
    if (!container || container.dataset.wired) return;
    container.dataset.wired = '1';
    const boxes = [...container.querySelectorAll('.pin-box')];
    const fireComplete = () => { if (boxes.every(b => b.value) && onComplete) onComplete(boxes.map(b => b.value).join('')); };
    boxes.forEach((box, i) => {
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(0, 1);
        if (box.value && i < boxes.length - 1) boxes[i + 1].focus();
        fireComplete();
      });
      box.addEventListener('keydown', ev => {
        if (ev.key === 'Backspace' && !box.value && i > 0) { boxes[i - 1].focus(); boxes[i - 1].value = ''; ev.preventDefault(); }
        else if (ev.key === 'ArrowLeft'  && i > 0) boxes[i - 1].focus();
        else if (ev.key === 'ArrowRight' && i < boxes.length - 1) boxes[i + 1].focus();
      });
      box.addEventListener('paste', ev => {
        ev.preventDefault();
        const digits = ((ev.clipboardData || window.clipboardData).getData('text') || '').replace(/\D/g, '').slice(0, boxes.length).split('');
        digits.forEach((d, j) => { if (boxes[j]) boxes[j].value = d; });
        boxes[Math.min(digits.length, boxes.length - 1)]?.focus();
        fireComplete();
      });
      box.addEventListener('focus', () => box.select());
    });
  }
  const _readPinBoxes  = c => { const v = [...(c?.querySelectorAll('.pin-box') || [])].map(b => b.value).join(''); return /^\d{4}$/.test(v) ? v : ''; };
  const _clearPinBoxes = c => c?.querySelectorAll('.pin-box').forEach(b => (b.value = ''));
  const _focusPinBoxes = c => c?.querySelector('.pin-box')?.focus();

  // Alternar entre login por Senha e por PIN
  let _loginMode = 'password';
  const _loginPinBoxes = document.getElementById('login-pin-boxes');
  _wirePinBoxes(_loginPinBoxes, () => {
    if (formLogin.username.value.trim()) formLogin.requestSubmit();
  });
  document.querySelectorAll('#login-tabs [data-login-mode]').forEach(tab => {
    tab.addEventListener('click', () => {
      _loginMode = tab.dataset.loginMode;
      document.querySelectorAll('#login-tabs .login-tab').forEach(t => t.classList.toggle('active', t === tab));
      const isPin = _loginMode === 'pin';
      document.getElementById('login-pw-group').style.display  = isPin ? 'none' : '';
      document.getElementById('login-pin-group').style.display = isPin ? '' : 'none';
      loginError.classList.add('hidden');
      if (isPin) { _clearPinBoxes(_loginPinBoxes); _focusPinBoxes(_loginPinBoxes); }
      else document.getElementById('login-password').focus();
    });
  });

  formLogin.addEventListener('submit', async e => {
    e.preventDefault();
    const username = formLogin.username.value.trim();
    const password = formLogin.password.value;
    const pin      = _readPinBoxes(_loginPinBoxes);
    const btn = document.getElementById('btn-login');

    if (_loginMode === 'pin' && !/^\d{4}$/.test(pin)) {
      loginError.textContent = '❌ Digite um PIN de 4 dígitos';
      loginError.classList.remove('hidden');
      return;
    }
    if (_loginMode === 'password' && !password) {
      loginError.textContent = '❌ Digite a senha';
      loginError.classList.remove('hidden');
      return;
    }

    loginError.classList.add('hidden');
    btn.textContent = '⏳ Verificando...';
    btn.disabled = true;

    let users = [...(window.USERS || [])];
    // PIN pode vir do Sheets como número (ex.: "0451" → 451); normaliza para 4 dígitos
    const _pin4 = v => { const s = String(v == null ? '' : v).replace(/\D/g, ''); return /^\d{1,4}$/.test(s) ? s.padStart(4, '0') : ''; };
    let _sheetHasPin = null; // null = não deu pra checar a planilha

    if (CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
      try {
        const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.USERS}`);
        if (r.ok) {
          const res = await r.json();
          const data = res.data || [];
          const sheetUsers = data.map(u => ({
            username: u.username, password: u.password, pin: u.pin,
            role: u.role || 'vendedor', name: u.name, sellerName: u.sellerName || u.name,
            manager: u.manager || '',
            active: String(u.active || '').toUpperCase() !== 'FALSE'
          })).filter(u => u.active !== false);
          sheetUsers.forEach(su => {
            const idx = users.findIndex(u => u.username === su.username);
            if (idx >= 0) { if (!_pin4(su.pin) && _pin4(users[idx].pin)) su.pin = users[idx].pin; users[idx] = su; }
            else users.push(su);
          });
          const _suMe = sheetUsers.find(su => su.username === username);
          _sheetHasPin = _suMe ? !!_pin4(_suMe.pin) : false;
        }
      } catch (e) { console.warn('Fallback para usuários locais'); }
    }

    // Também consulta usuários criados pela tela (IndexedDB)
    try {
      const dbUsers = await getAll('users');
      dbUsers.forEach(du => {
        if (du.username && du.password) {
          const idx = users.findIndex(u => u.username === du.username);
          // não deixa um registro local sem PIN apagar um PIN já conhecido
          const keepPin = _pin4(du.pin) ? du.pin : (idx >= 0 ? users[idx].pin : du.pin);
          const mapped = { username: du.username, password: du.password, pin: keepPin,
            role: du.role || 'vendedor', name: du.name, sellerName: du.name, id: du.id, manager: du.manager || '' };
          if (idx >= 0) users[idx] = mapped; else users.push(mapped);
        }
      });
    } catch(e) { console.warn('IndexedDB users fallback', e); }

    const user = _loginMode === 'pin'
      ? users.find(u => u.username === username && _pin4(u.pin) && _pin4(u.pin) === pin)
      : users.find(u => u.username === username && String(u.password) === String(password));
    btn.textContent = 'Entrar';
    btn.disabled = false;

    if (user) {
      currentUser = { username: user.username, role: user.role, name: user.name,
        sellerName: user.sellerName, manager: user.manager || '',
        permissions: user.permissions || '', sellers_access: user.sellers_access || '',
        expiresAt: Date.now() + 8 * 60 * 60 * 1000 };
      localStorage.setItem('lavanderia_session', JSON.stringify(currentUser));
      localStorage.setItem('hygicare_last_username', currentUser.username);
      // Salvar lista de usuários para o select de vendedor
      localStorage.setItem('hygicare_users', JSON.stringify(users));
      localStorage.setItem('_autoSync', '1');
      showApp();
      // Login por senha e PIN ainda não está na planilha → oferecer cadastro
      // (a menos que tenha adiado nos últimos 7 dias)
      const _needsPin = !_pin4(user.pin) || _sheetHasPin === false;
      if (_loginMode === 'password' && _needsPin) {
        const skipTs = parseInt(localStorage.getItem('hygicare_pin_skip_' + user.username) || '0', 10);
        if (!skipTs || (Date.now() - skipTs) > 7 * 864e5) {
          setTimeout(() => _openPinSetup(user.username), 700);
        }
      }
    } else {
      if (_loginMode === 'pin') {
        const cand = users.find(u => u.username === username);
        console.warn('[PIN] falha login', { username, pinDigitado: pin,
          usuarioEncontrado: !!cand, pinDoUsuario: cand ? _pin4(cand.pin) : '(n/a)',
          totalUsuarios: users.length });
        _clearPinBoxes(_loginPinBoxes);
        _focusPinBoxes(_loginPinBoxes);
      }
      loginError.textContent = _loginMode === 'pin' ? '❌ Usuário ou PIN incorretos' : '❌ Usuário ou senha incorretos';
      loginError.classList.remove('hidden');
    }
  });

  // ---- Modal: cadastrar PIN no primeiro login ----
  const _pinSetupBoxes = document.getElementById('pin-setup-boxes');
  _wirePinBoxes(_pinSetupBoxes);
  function _openPinSetup(username) {
    const modal = document.getElementById('modal-pin-setup');
    if (!modal) return;
    modal.dataset.username = username;
    _clearPinBoxes(_pinSetupBoxes);
    document.getElementById('pin-setup-error').style.display = 'none';
    modal.classList.remove('hidden');
    setTimeout(() => _focusPinBoxes(_pinSetupBoxes), 50);
  }
  document.getElementById('pin-setup-skip')?.addEventListener('click', () => {
    const modal = document.getElementById('modal-pin-setup');
    if (modal.dataset.username) localStorage.setItem('hygicare_pin_skip_' + modal.dataset.username, String(Date.now()));
    modal.classList.add('hidden');
  });
  document.getElementById('pin-setup-save')?.addEventListener('click', async () => {
    const modal  = document.getElementById('modal-pin-setup');
    const errEl  = document.getElementById('pin-setup-error');
    const btn    = document.getElementById('pin-setup-save');
    const username = modal.dataset.username || '';
    const pin = _readPinBoxes(_pinSetupBoxes);
    const showErr = m => { errEl.textContent = m; errEl.style.display = ''; };
    if (!/^\d{4}$/.test(pin)) return showErr('Digite os 4 dígitos.');
    btn.disabled = true; btn.textContent = '⏳';
    try {
      const allUsers = await dbGetAll_raw('users');
      const me = allUsers.find(u => (u.username || '').toLowerCase() === username.toLowerCase());
      if (!me) { showErr('Não foi possível salvar agora. Configure o PIN pela tela Usuários.'); return; }
      const dupe = allUsers.find(u => String(u.pin || '') === pin && Number(u.id) !== Number(me.id));
      if (dupe) { showErr('Esse PIN já está em uso. Escolha outro.'); return; }
      const updated = { ...me, pin };
      await dbPut('users', updated);
      // callGAS/patchSheetDB vivem num escopo interno não acessível aqui →
      // envia a atualização direto pela API do Apps Script
      let synced = false;
      if (navigator.onLine && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        try {
          const r = await fetch(gasApiUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ payload: JSON.stringify({ action: 'update', sheet: SHEETS.USERS, id: updated.id, data: updated }) }),
          });
          synced = r.ok && ((await r.json()).status === 'ok');
        } catch (e) { synced = false; }
      }
      localStorage.removeItem('hygicare_pin_skip_' + username);
      // reflete o novo PIN na lista em cache (pra próxima tela de login já abrir na aba PIN)
      try {
        const cached = JSON.parse(localStorage.getItem('hygicare_users') || '[]');
        const ci = cached.findIndex(u => (u.username || '').toLowerCase() === username.toLowerCase());
        if (ci >= 0) { cached[ci].pin = pin; localStorage.setItem('hygicare_users', JSON.stringify(cached)); }
      } catch (e) {}
      modal.classList.add('hidden');
      toast(synced
        ? '✅ PIN cadastrado! Da próxima vez você pode entrar pela aba PIN.'
        : '✅ PIN salvo neste aparelho. Vai sincronizar quando houver conexão.', 'success', 6000);
    } catch (err) {
      showErr('Erro: ' + err.message);
    } finally {
      btn.disabled = false; btn.textContent = 'Salvar PIN';
    }
  });

  // ---------- LOGOUT ----------
  btnLogout.addEventListener('click', () => {
    if (confirm('Deseja sair do sistema?')) {
      currentUser = null;
      localStorage.removeItem('lavanderia_session');
      location.reload();
    }
  });

  function _hideAppLoading() {
    const el = document.getElementById('app-loading');
    if (el) el.style.display = 'none';
    _applyCustomLogo();
    loginScreen.style.display = '';
    _prefillLoginUser();
  }

  // Preenche o usuário lembrado e mostra o aviso na tela de login
  function _prefillLoginUser() {
    const uEl  = document.getElementById('login-username');
    const hint = document.getElementById('login-remembered');
    const saved = localStorage.getItem('hygicare_last_username') || '';
    if (!(uEl && saved)) { if (hint) hint.style.display = 'none'; return; }
    uEl.value = saved;
    if (hint) hint.style.display = '';

    // Esse usuário já tem PIN cadastrado neste dispositivo? → abre direto na aba PIN
    let hasPin = false;
    try {
      const list = JSON.parse(localStorage.getItem('hygicare_users') || '[]');
      const me = list.find(u => (u.username || '').toLowerCase() === saved.toLowerCase());
      const d  = String(me && me.pin != null ? me.pin : '').replace(/\D/g, '');
      hasPin = /^\d{1,4}$/.test(d);
    } catch (e) {}

    if (hasPin) {
      document.querySelector('#login-tabs [data-login-mode="pin"]')?.click();
    } else {
      setTimeout(() => document.getElementById('login-password')?.focus(), 60);
    }
  }
  document.getElementById('login-forget-user')?.addEventListener('click', () => {
    localStorage.removeItem('hygicare_last_username');
    const uEl = document.getElementById('login-username');
    if (uEl) { uEl.value = ''; uEl.focus(); }
    const hint = document.getElementById('login-remembered');
    if (hint) hint.style.display = 'none';
  });

  // Atualizar o app pela própria tela de login (limpa cache + reinstala SW)
  if ('caches' in window) {
    caches.keys().then(ks => {
      const k = ks.find(x => x.startsWith('lavanderia-cache-'));
      const v = k ? k.replace('lavanderia-cache-', '') : '';
      const el = document.getElementById('login-app-version');
      if (el && v) el.textContent = '· ' + v;
    }).catch(() => {});
  }
  document.getElementById('login-update-app')?.addEventListener('click', async () => {
    const b = document.getElementById('login-update-app');
    if (b) { b.disabled = true; b.textContent = '⏳ Atualizando…'; }
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg) { await reg.update(); if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); }
      }
    } catch (e) { /* ignora */ }
    window.location.reload();
  });

  function _applyCustomLogo() {
    const b64 = localStorage.getItem('hygicare_logo_b64');
    if (!b64) return;
    ['login-logo-img','loading-logo-img','header-logo-img'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.src = b64;
    });
  }

  function showApp() {
    const loadEl = document.getElementById('app-loading');
    if (loadEl) loadEl.style.display = 'none';
    loginScreen.classList.add('hidden');
    loginScreen.style.display = 'none';
    appMain.classList.remove('hidden');
    _applyCustomLogo();
    userNameSpan.textContent = `👤 ${currentUser.name}`;
    const _roleLabel = { admin: 'Admin', gerente: 'Gerente', vendedor: 'Vendedor', consultor: 'Consultor', tecnico: 'Técnico', diretor: 'Diretor' }[currentUser.role] || 'Vendedor';
    const _subtitle  = document.getElementById('header-subtitle');
    if (_subtitle) {
      _subtitle.textContent = `${currentUser.name} · ${_roleLabel}`;
      if ('caches' in window) {
        caches.keys().then(keys => {
          const k = keys.find(k => k.startsWith('lavanderia-cache-'));
          const ver = k ? k.replace('lavanderia-cache-', '') : '';
          if (ver && _subtitle) _subtitle.textContent = `${currentUser.name} · ${_roleLabel} · ${ver}`;
        });
      }
    }
    updateApiDisplay(getApiCount());
    updateSyncStatus();
    initApp();
    // Verifica manutenção após login (lê estado salvo localmente)
    setTimeout(() => window._applyMaintenanceMode?.(), 200);
    // _checkInstallPushGate não bloqueia mais (virou opcional) — só garante
    // que o gate antigo some caso tenha ficado preso de uma sessão anterior
    setTimeout(() => _checkInstallPushGate(), 2200);
    // Veio de um toque numa notificação push que abriu uma aba nova? navega direto pra tela
    setTimeout(() => _handlePushLaunchParams(), 400);
  }

  if (currentUser) {
    showApp();
  } else {
    _hideAppLoading(); // mostra tela de login
  }

  // ---------- SYNC STATUS ----------
  function updateSyncStatus() {
    const lastSync  = localStorage.getItem('lastSyncTime');
    const online    = navigator.onLine;
    const dot       = document.getElementById('sync-dot');
    const label     = document.getElementById('sync-label');
    const syncEl    = document.getElementById('header-sync-status');
    const adminEl   = document.getElementById('last-sync-time');

    function relTime(iso) {
      const diff = Math.floor((Date.now() - new Date(iso)) / 1000);
      if (diff < 60)  return 'agora mesmo';
      if (diff < 3600) return `há ${Math.floor(diff/60)} min`;
      if (diff < 86400) return `há ${Math.floor(diff/3600)}h`;
      return new Date(iso).toLocaleDateString('pt-BR');
    }

    const syncText = lastSync ? `Sync ${relTime(lastSync)}` : 'Nunca sincronizado';
    const stale    = !lastSync || (Date.now() - new Date(lastSync)) > 4 * 60 * 60 * 1000;

    if (dot) { dot.className = 'sync-dot' + (!online ? ' offline' : stale ? ' stale' : ''); }
    if (label) label.textContent = !online ? 'Offline' : syncText;
    if (syncEl) syncEl.className = 'header-sync' + (!online ? ' offline' : '');
    if (adminEl && lastSync) adminEl.textContent = `Última sincronização: ${new Date(lastSync).toLocaleString('pt-BR')}`;
  }

  // Atualiza o sync status a cada minuto automaticamente
  setInterval(updateSyncStatus, 60000);
  window.addEventListener('online',  updateSyncStatus);
  window.addEventListener('offline', updateSyncStatus);

  // ============================================================
  // REPORT HTML BUILDER  (A4 landscape, 90% zoom, Chart.js)
  // ============================================================
  function buildReportHtml(g, autoPrint = false) {
    const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

    // Paleta padrão por processo (pode ser sobrescrita pelo Admin)
    const PROC_COLORS_DEFAULT = {
      'PESADO':'#1565c0','LEVE':'#42a5f5','PANO DE CHÃO':'#66bb6a',
      'COMPRESSAS':'#ef5350','DESENGOMA':'#ab47bc','COBERTORES':'#ff7043',
      'RETORNO':'#26c6da','AXILAS':'#d4e157','COMPRESSAS 30KG':'#ec407a',
      'PULVERIZAÇÃO':'#8d6e63','LEVE 70KG':'#29b6f6','PESADO 70KG':'#0d47a1'
    };
    const savedProcColors = JSON.parse(localStorage.getItem('hygicare_proc_colors') || '{}');
    const PROC_COLORS = { ...PROC_COLORS_DEFAULT, ...savedProcColors };
    const FALLBACK = ['#546e7a','#78909c','#90a4ae','#607d8b','#455a64','#37474f'];
    // Grupos de processo são por cliente (Admin → Cores dos Processos)
    const savedGroups = _procGroupsForClient(g.clientId);
    const getClr = (name, fi) => {
      const upper = (name||'').toUpperCase().trim();
      for (const grp of savedGroups) {
        // bate tanto por processo-membro (tabelas por máquina) quanto pelo
        // próprio nome do grupo (linha já somada do Total Geral)
        if ((grp.processes||[]).some(p => p.toUpperCase() === upper) || (grp.name||'').toUpperCase().trim() === upper) return grp.color;
      }
      if (PROC_COLORS[upper]) return PROC_COLORS[upper];
      // Cor pelo grupo configurado (já verificado acima via savedGroups)
      // Fallback: hash colorido pelo nome (mesma lógica de colorForProcess)
      const CLR_PALETTE = ['#2563eb','#16a34a','#f59e0b','#7c3aed','#0891b2','#be185d','#ea580c','#dc2626'];
      let h = 0;
      for (let ci = 0; ci < upper.length; ci++) h = (h * 31 + upper.charCodeAt(ci)) & 0xffffffff;
      return CLR_PALETTE[Math.abs(h) % CLR_PALETTE.length];
    };
    // Resolve o "nome de agregação" de um processo pro Total Geral: se ele
    // estiver dentro de um grupo configurado em Admin → Cores dos Processos,
    // usa o nome do GRUPO (soma tudo numa linha só); senão, mantém o nome
    // original do processo (comportamento de sempre).
    const groupNameFor = (name) => {
      const upper = (name||'').toUpperCase().trim();
      const grp = savedGroups.find(g => (g.processes||[]).some(p => p.toUpperCase() === upper));
      return grp ? grp.name : name;
    };

    // Separar linhas de manutenção dos dados reais
    const _isMaintRow = r => Number(r.maintenance) === 1;
    const _maintMachNames = new Set(g.rows.filter(_isMaintRow).map(r => r.machineName));
    const _dataRows = g.rows.filter(r => !_isMaintRow(r));

    // Agrupar linhas por máquina (data rows + stub para máquinas em manutenção)
    const byMachine = {};
    for (const mn of _maintMachNames) { if (!byMachine[mn]) byMachine[mn] = []; }
    for (const row of _dataRows) {
      if (!byMachine[row.machineName]) byMachine[row.machineName] = [];
      byMachine[row.machineName].push(row);
    }
    const machineEntries = Object.entries(byMachine)
      .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR', { numeric: true, sensitivity: 'base' }));

    // Tamanho dinâmico do relatório: poucas máquinas = layout maior,
    // aproveitando a folha A4 inteira; muitas máquinas = compacto, pra
    // continuar cabendo tudo em 1 página só.
    const sectionCount = machineEntries.length + 1; // +1 = Total Geral
    const TIERS = {
      large:   { bodyFont:12, hdrH:60,  hdrTitleFont:20, hdrInfoFont:11,  hdrSubFont:9.5, secMb:10, secHdPad:6,   secHdFont:13, chartPad:'8px 10px', chartGap:6, canvasSize:135, tableFont:11, theadPad:'5px 8px', theadFont:11, trH:26, tdPad:'4px 8px',   tfootFont:11, legFont:9,   legLH:1.4,  liGap:6, liMb:2,   ldSize:9, maintPad:'28px 10px', maintFont:13,   priceRowPad:'8px 18px', priceRowFont:13,   footerMt:12, footerPad:'8px 0 0', footerFont:9, pageMargin:11 },
      medium:  { bodyFont:10, hdrH:50,  hdrTitleFont:16, hdrInfoFont:9.5, hdrSubFont:8.5, secMb:6,  secHdPad:4,   secHdFont:11, chartPad:'5px 6px',  chartGap:4, canvasSize:105, tableFont:9,  theadPad:'3px 5px', theadFont:9,  trH:18, tdPad:'2.5px 5px', tfootFont:9,  legFont:7.5, legLH:1.3,  liGap:4, liMb:1,   ldSize:7, maintPad:'16px 6px',  maintFont:10.5, priceRowPad:'5px 14px', priceRowFont:10.5, footerMt:8,  footerPad:'6px 0 0', footerFont:8, pageMargin:9  },
      compact: { bodyFont:9,  hdrH:42,  hdrTitleFont:14, hdrInfoFont:8.5, hdrSubFont:7.5, secMb:4,  secHdPad:2.5, secHdFont:9.5,chartPad:'3px 5px',  chartGap:2, canvasSize:85,  tableFont:8,  theadPad:'2px 4px', theadFont:8,  trH:14, tdPad:'1.5px 4px', tfootFont:8,  legFont:6.5, legLH:1.25, liGap:3, liMb:0.5, ldSize:6, maintPad:'10px 4px',  maintFont:9,    priceRowPad:'3px 12px', priceRowFont:9,    footerMt:5,  footerPad:'4px 0 0', footerFont:7, pageMargin:7  },
    };
    const T = sectionCount <= 2 ? TIERS.large : sectionCount === 3 ? TIERS.medium : TIERS.compact;

    // Dias do período
    const [startStr, endStr] = (g.period || '').split(' → ');
    const parsePt = s => { const [d,m,y] = (s||'').split('/'); return new Date(+y,+m-1,+d); };
    const sd = parsePt(startStr), ed = parsePt(endStr);
    const diffDays = (!isNaN(sd) && !isNaN(ed)) ? Math.round((ed-sd)/86400000)+1 : 0;
    const daysLabel = diffDays > 0 ? `${diffDays} dia${diffDays!==1?'s':''}` : '';
    const today = new Date().toLocaleDateString('pt-BR');

    // --- Seções por máquina ---
    let chartInits = '';
    let sectionsHtml = '';

    machineEntries.forEach(([machineName, rows], idx) => {
      const machineKg   = rows.reduce((s,r) => s + parseFloat(r.total    ||0), 0);
      const machineExec = rows.reduce((s,r) => s + parseFloat(r.executed ||0), 0);
      const machineCanc = rows.reduce((s,r) => s + parseFloat(r.canceled ||0), 0);
      const cid = `ch${idx}`;

      const tRows = rows.map((r, i) => {
        const ex = parseFloat(r.executed||0), ca = parseFloat(r.canceled||0), kg = parseFloat(r.total||0);
        const pct = machineKg > 0 ? (kg/machineKg*100).toFixed(1) : '0.0';
        return `<tr>
          <td class="tc">${i+1}</td><td class="tl">${esc(r.procName)}</td>
          <td class="tc">${ex}</td>
          <td class="tc${ca>0?' t-red':''}">${ca}</td>
          <td class="tc">${ex+ca}</td>
          <td class="tc tb">${kg.toFixed(2)}</td>
          <td class="tc">${pct}%</td>
        </tr>`;
      }).join('');

      const active = rows.filter(r => parseFloat(r.total||0) > 0);
      const clrs   = active.map((r,i) => getClr(r.procName, i));
      const legend = active.map((r,i) =>
        `<div class="li"><div class="ld" style="background:${clrs[i]}"></div><span>${esc(r.procName)}</span></div>`
      ).join('');
      const isEmpty = !active.length;

      chartInits += isEmpty ? '' :
        `new Chart(document.getElementById('${cid}'),{type:'doughnut',data:{labels:${JSON.stringify(active.map(r=>r.procName))},datasets:[{data:${JSON.stringify(active.map(r=>parseFloat(r.total||0)))},backgroundColor:${JSON.stringify(clrs)},borderWidth:1,borderColor:'#fff'}]},options:{responsive:false,animation:false,plugins:{legend:{display:false},tooltip:{enabled:false}},cutout:'58%'}});`;

      const chartBlock = isEmpty
        ? `<p class="maint-txt">EM MANUTENÇÃO</p>`
        : `<canvas id="${cid}" width="${T.canvasSize}" height="${T.canvasSize}"></canvas><div class="leg">${legend}</div>`;

      const hasMaint = _maintMachNames.has(machineName);
      const maintBanner = hasMaint ? `<div style="background:#fef2f2;border:1px solid #fca5a5;border-radius:5px;padding:${T.secHdPad+1.5}px 10px;font-size:${T.tableFont+1.5}px;font-weight:700;color:#dc2626;margin-bottom:6px;display:inline-block">🔧 MÁQUINA EM MANUTENÇÃO NO PERÍODO</div>` : '';
      sectionsHtml += `
<div class="sec">
  <div class="sec-hd blue">${esc(machineName.toUpperCase())}</div>
  ${maintBanner}
  <div class="sec-body">
    <div class="tbl-area">
      <table>
        <thead><tr><th class="tc w30">Nº</th><th class="tl">Processos</th><th class="tc w80">Executado</th><th class="tc w80">Abortado</th><th class="tc w90">Total Proc</th><th class="tc w90">Total Kg</th><th class="tc w70">%</th></tr></thead>
        <tbody>${tRows}</tbody>
        <tfoot><tr><td colspan="2" class="tr">Total em KG:</td><td class="tc">${machineExec}</td><td class="tc">${machineCanc}</td><td class="tc">${machineExec+machineCanc}</td><td class="tc">${machineKg.toFixed(2)}</td><td></td></tr></tfoot>
      </table>
    </div>
    <div class="chart-area">${chartBlock}</div>
  </div>
</div>`;
    });

    // --- Total Geral (exclui linhas de manutenção) ---
    const totByProc = {};
    for (const row of _dataRows) {
      const k = groupNameFor(row.procName); // processos do mesmo grupo somam numa linha só
      if (!totByProc[k]) totByProc[k] = { ex:0, ca:0, kg:0, members: new Set() };
      totByProc[k].ex += parseFloat(row.executed||0);
      totByProc[k].ca += parseFloat(row.canceled||0);
      totByProc[k].kg += parseFloat(row.total   ||0);
      totByProc[k].members.add(row.procName);
    }
    const totProcs  = Object.entries(totByProc);
    const totExec   = _dataRows.reduce((s,r) => s + parseFloat(r.executed||0), 0);
    const totCanc   = _dataRows.reduce((s,r) => s + parseFloat(r.canceled||0), 0);
    const totLav    = totExec; // total de lavagens = soma de execuções

    const geralRows = totProcs.map(([proc, d], i) => {
      const pct = g.totalKg > 0 ? (d.kg/g.totalKg*100).toFixed(1) : '0.0';
      // Se essa linha é um GRUPO somando mais de um processo (Admin → Cores
      // dos Processos), mostra quais processos entraram na soma — pra não
      // parecer que "Pesado" sumiu com o Centro Cirúrgico, por exemplo.
      const otherMembers = [...d.members].filter(m => m.toUpperCase().trim() !== proc.toUpperCase().trim());
      const obs = otherMembers.length
        ? `<div class="grp-note">🔗 agrupa: ${otherMembers.map(esc).join(', ')}</div>` : '';
      return `<tr>
        <td class="tc">${i+1}</td><td class="tl">${esc(proc)}${obs}</td>
        <td class="tc">${d.ex}</td>
        <td class="tc${d.ca>0?' t-red':''}">${d.ca}</td>
        <td class="tc">${d.ex+d.ca}</td>
        <td class="tc tb">${d.kg.toFixed(2)}</td>
        <td class="tc">${pct}%</td>
      </tr>`;
    }).join('');

    const geralActive = totProcs.filter(([,d]) => d.kg > 0);
    const geralClrs   = geralActive.map(([p],i) => getClr(p, i));
    const geralLegend = geralActive.map(([p],i) =>
      `<div class="li"><div class="ld" style="background:${geralClrs[i]}"></div><span>${esc(p)}</span></div>`
    ).join('');
    chartInits += geralActive.length
      ? `new Chart(document.getElementById('chtotal'),{type:'doughnut',data:{labels:${JSON.stringify(geralActive.map(([p])=>p))},datasets:[{data:${JSON.stringify(geralActive.map(([,d])=>d.kg))},backgroundColor:${JSON.stringify(geralClrs)},borderWidth:1,borderColor:'#fff'}]},options:{responsive:false,animation:false,plugins:{legend:{display:false},tooltip:{enabled:false}},cutout:'58%'}});`
      : '';

    // --- Seção de preço ---
    const precoKg   = g.precoKg || null;
    let priceSection = '';
    if (precoKg && precoKg > 0) {
      const fatTotal = g.totalKg * precoKg;
      const fmt = v => v.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});
      priceSection = `
<div class="sec" style="margin-top:8px">
  <div class="sec-hd blue">FATURAMENTO</div>
  <div style="padding:0">
    <div class="price-row">Preço por Kg<span>R$ ${fmt(precoKg)}</span></div>
    <div class="price-row">Total Kg Lavado<span>${fmt(g.totalKg)} kg</span></div>
    <div class="price-row" style="background:#e8f5e9;color:#1b5e20;font-weight:bold;font-size:${T.priceRowFont+2}px">
      PREÇO DO KG × TOTAL DE KG LAVADO<span>R$ ${fmt(fatTotal)}</span>
    </div>
  </div>
</div>`;
    }

    const printScript = autoPrint ? `setTimeout(()=>window.print(),800);` : '';

    return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>RELATÓRIO DE LAVANDERIA - ${esc(g.clientName)}${g.period ? ' - ' + esc(g.period.replace(/ → /g, ' a ')) : ''}</title>
<script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.4/dist/chart.umd.min.js"><\/script>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Arial,sans-serif;font-size:${T.bodyFont}px;color:#212121;background:#fff}
.hdr{display:flex;align-items:center;background:#1a3f5c;color:#fff;min-height:${T.hdrH}px;max-height:${T.hdrH}px;padding:0 8px;gap:8px;margin-bottom:${T.secMb+1}px}
.hdr-logo{width:30px;height:30px;background:rgba(255,255,255,.18);border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:7px;font-weight:800;text-align:center;line-height:1.2;flex-shrink:0;letter-spacing:.5px}
.hdr-c{flex:1;text-align:center;line-height:1.2}
.hdr-c h1{font-size:${T.hdrTitleFont}px;font-weight:bold;color:#fff;letter-spacing:.2px}
.hdr-info{font-size:${T.hdrInfoFont}px;color:#c5cae9;margin-top:2px}
.hdr-sub{font-size:${T.hdrSubFont}px;color:#9fa8da;margin-top:1px}
.sec{margin-bottom:${T.secMb}px;border:1px solid #ddd;page-break-inside:avoid}
.sec-hd{background:#1a3f5c;color:#fff;text-align:center;padding:${T.secHdPad}px;font-size:${T.secHdFont}px;font-weight:bold;letter-spacing:.3px}
.blue{background:#1a3f5c}.gray{background:#37474f}
.sec-body{display:flex;align-items:stretch}
.tbl-area{flex:0 0 75%;width:75%}
.chart-area{flex:0 0 25%;width:25%;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:${T.chartPad};border-left:1px solid #ddd;gap:${T.chartGap}px}
table{width:100%;border-collapse:collapse;font-size:${T.tableFont}px}
thead th{background:#e3e8f0;font-size:${T.theadFont}px;font-weight:bold;padding:${T.theadPad};border:1px solid #ddd;white-space:nowrap;text-align:center}
th.tl{text-align:left}
tbody tr{height:${T.trH}px;page-break-inside:avoid;break-inside:avoid}
thead{display:table-header-group}
tbody tr:nth-child(even) td{background:#f9f9f9}
tbody td{padding:${T.tdPad};border:1px solid #ddd;vertical-align:middle}
.tc{text-align:center}.tl{text-align:left}.tr{text-align:right}.tb{font-weight:bold}.t-red{color:#e53935;font-weight:bold}
.grp-note{font-weight:normal;font-size:${Math.max(6,T.tableFont-1)}px;color:#64748b;font-style:italic;margin-top:1px}
.w30{width:30px}.w80{width:80px}.w90{width:90px}.w70{width:70px}
tfoot td{background:#e3e8f0;font-weight:bold;padding:${T.tdPad};font-size:${T.tfootFont}px;border:1px solid #ddd}
.leg{width:100%;font-size:${T.legFont}px;line-height:${T.legLH}}
.li{display:flex;align-items:center;gap:${T.liGap}px;margin-bottom:${T.liMb}px;white-space:nowrap;overflow:hidden}
.ld{width:${T.ldSize}px;height:${T.ldSize}px;border-radius:2px;flex-shrink:0}
.maint-txt{color:#9e9e9e;font-style:italic;font-size:${T.maintFont}px;text-align:center;padding:${T.maintPad}}
.price-row{display:flex;justify-content:space-between;align-items:center;padding:${T.priceRowPad};border-bottom:1px solid #eee;font-size:${T.priceRowFont}px}
.price-row:last-child{border-bottom:none}
.rpt-footer{margin-top:${T.footerMt}px;border-top:2px solid #1a3f5c;padding:${T.footerPad};text-align:center;font-size:${T.footerFont}px;color:#555;line-height:1.5;page-break-inside:avoid}
.rpt-footer strong{color:#1a3f5c;font-size:${T.footerFont+0.5}px}
@media print{body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}@page{size:A4 portrait;margin:${T.pageMargin}mm}.sec{page-break-inside:avoid}.action-bar{display:none}}
@media screen{
  .action-bar{position:sticky;top:0;z-index:999;background:#1a3f5c;padding:6px 10px;display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}
  .action-bar button{padding:5px 12px;border:none;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
  .btn-close-rpt{background:#fff;color:#1a3f5c}
  .btn-print-rpt{background:#4caf50;color:#fff}
  .action-bar-label{color:#c5cae9;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
}
@media screen and (max-width:600px){
  body{font-size:9px}
  .hdr{min-height:48px;max-height:unset;padding:6px 8px}
  .hdr-c h1{font-size:13px}
  .hdr-info,.hdr-sub{font-size:8px}
  .hdr-logo{width:34px;height:34px;font-size:6px}
  .sec-body{flex-direction:column}
  .tbl-area{width:100%;flex:none}
  .chart-area{width:100%;flex:none;border-left:none;border-top:1px solid #ddd;flex-direction:row;justify-content:center;padding:8px;gap:12px}
  .chart-area canvas{width:90px!important;height:90px!important}
  table{font-size:8px}
  thead th,tbody td,tfoot td{padding:2px 3px}
  .w80,.w90{width:auto}
}
</style>
</head>
<body>
<div class="action-bar">
  <button class="btn-close-rpt" onclick="window.close()">✕ Fechar</button>
  <button class="btn-print-rpt" onclick="window.print()">🖨️ Salvar PDF</button>
  <span class="action-bar-label">${esc(g.clientName)} · ${esc(g.period)}</span>
</div>
<div class="hdr">
  <div style="flex-shrink:0">${getPdfLogoHtml(true)}</div>
  <div class="hdr-c">
    <h1>${esc(g.clientName)}</h1>
    <div class="hdr-info">Período: ${esc(g.period)}${daysLabel?'&nbsp;&nbsp;|&nbsp;&nbsp;'+daysLabel:''}</div>
    <div class="hdr-sub">Relatório de Produção &nbsp;·&nbsp; Emitido em ${today} &nbsp;·&nbsp; Hygicare Lavanderia</div>
  </div>
</div>

${sectionsHtml}

<div class="sec">
  <div class="sec-hd blue">TOTAL GERAL</div>
  <div class="sec-body">
    <div class="tbl-area">
      <table>
        <thead><tr><th class="tc w30">Nº</th><th class="tl">Processos</th><th class="tc w80">Executado</th><th class="tc w80">Abortado</th><th class="tc w90">Total Proc</th><th class="tc w90">Total Kg</th><th class="tc w70">%</th></tr></thead>
        <tbody>${geralRows||'<tr><td colspan="7" style="text-align:center;color:#9e9e9e;padding:10px">Sem registros</td></tr>'}</tbody>
        <tfoot>
          <tr><td colspan="2" class="tr">Total em KG:</td><td class="tc">${totExec}</td><td class="tc">${totCanc}</td><td class="tc">${totExec+totCanc}</td><td class="tc">${g.totalKg.toFixed(2)}</td><td></td></tr>
          <tr><td colspan="5" class="tr">LAVAGENS MAQ:</td><td class="tc">${totLav}</td><td></td></tr>
        </tfoot>
      </table>
    </div>
    <div class="chart-area">
      ${geralActive.length ? `<canvas id="chtotal" width="${T.canvasSize}" height="${T.canvasSize}"></canvas><div class="leg">${geralLegend}</div>` : '<p class="maint-txt">Sem dados</p>'}
    </div>
  </div>
</div>

${priceSection}

<div class="rpt-footer">${getPdfFooterHtml('Relatório de Produção')}</div>

<script>
window.addEventListener('load',function(){
${chartInits}
${printScript}
});
<\/script>
</body>
</html>`;
  }

  // ============================================================
  // INIT APP
  // ============================================================
  async function initApp() {

    // Expor funções de manutenção globalmente (showApp é escopo irmão, não acessa initApp)
    window._applyMaintenanceMode    = _applyMaintenanceMode;
    window._refreshMaintenanceToggle = _refreshMaintenanceToggle;

    // Aplicar configuracoes salvas no localStorage
    const savedGasUrl = localStorage.getItem('hygicare_cfg_gas_url');
    const savedSync   = localStorage.getItem('hygicare_cfg_sync_interval');
    if (savedGasUrl) CONFIG.GAS_URL = savedGasUrl;
    if (savedSync)   CONFIG.SYNC_INTERVAL_HOURS = parseInt(savedSync);

    // Carregar usuários do IndexedDB para window.USERS (login offline)
    try {
      const dbUsers = await getAll('users');
      dbUsers.forEach(du => {
        if (!du.username || !du.password) return;
        const idx = window.USERS.findIndex(u => u.username === du.username);
        const mapped = { username: du.username, password: du.password,
          role: du.role || 'vendedor', name: du.name, sellerName: du.name,
          manager: du.manager || '', permissions: du.permissions || '',
          sellers_access: du.sellers_access || '' };
        if (idx >= 0) window.USERS[idx] = mapped; else window.USERS.push(mapped);
      });
    } catch(e) {}

    // --- NAV ---
    const screens = document.querySelectorAll('.screen');
    const navBtns = document.querySelectorAll('.nav-btn');

    function _clearEditMode() {
      if (!_editingRecord) return;
      _editingRecord = null;
      prodClientSelect.disabled = false;
      const banner = document.getElementById('edit-mode-banner');
      if (banner) banner.style.display = 'none';
      const titleEl = document.getElementById('screen-form-title');
      if (titleEl) titleEl.textContent = '📝 Gerar Relatório';
      const cardTitle = document.getElementById('prod-card-title');
      if (cardTitle) cardTitle.textContent = 'Novo Registro';
      const saveBtn = document.getElementById('save-production');
      if (saveBtn) saveBtn.textContent = '💾 Salvar';
    }

    function show(id) {
      if (id !== 'screen-form') _clearEditMode();
      if (document.body.classList.contains('visit-focus-open')) window._closeVisitFocus?.();
      screens.forEach(s => s.classList.add('hidden'));
      const target = document.getElementById(id);
      target.classList.remove('hidden');
      // Scroll para o topo ao mudar de tela
      target.scrollTop = 0;
      document.querySelector('main')?.scrollTo(0, 0);
      window.scrollTo(0, 0);
      navBtns.forEach(b => {
        b.classList.toggle('active', b.dataset.screen === id || b.id === 'nav-' + id.replace('screen-', ''));
      });
      // Sync bottom nav active state
      document.querySelectorAll('.bnav-btn').forEach(b => {
        b.classList.toggle('active', b.dataset.target === id);
      });
      // FAB: oculto na tela de registro, home, ou sem permissão de envio
      const fab = document.getElementById('fab-btn');
      if (fab) fab.classList.toggle('hidden', id === 'screen-form' || id === 'screen-home' || !canDo('send_record'));
      // Close drawer if open
      closeDrawer();
    }
    window.show = show;

    // Sync pendentes de equipamentos quando conexão voltar
    window.addEventListener('online', () => {
      setTimeout(() => _syncPendingEquip().catch(() => {}), 1500);
    });

    // Chaves de ação — separa de chaves de tela
    const ACTION_KEYS = new Set(['send_record','edit_record','delete_record','pdf_report',
      'create_client','edit_client','delete_client','create_machine','edit_machine','delete_machine','edit_bomba',
      'create_process','edit_process','delete_process','create_recipe','edit_recipe','edit_vazao',
      'create_note','edit_note','delete_note']);

    // Chaves de tela — fonte única para formulário de usuário e applyNavPermissions
    const SCREEN_PERM_KEYS = ['clients','machines','processes','form','reports','charts','users','vazao','recipes','client_notes','pdf_reports','financeiro'];

    // Mutex: impede dois syncs completos simultâneos (IIFE de startup + _autoSync)
    let _fullSyncRunning = false;

    // Verifica se o usuário tem permissão para realizar uma ação
    function canDo(action) {
      if (!currentUser || currentUser.role === 'admin') return true;
      const permsStr = (currentUser.permissions || '').trim();
      if (!permsStr) return true;
      const perms = new Set(permsStr.split(',').map(s => s.trim()).filter(Boolean));
      // Se nenhuma chave de ação está definida, todas as ações são permitidas (backward compat)
      if (![...perms].some(p => ACTION_KEYS.has(p))) return true;
      return perms.has(action);
    }
    window.canDo = canDo;

    // ===== DRAWER / BOTTOM NAV =====
    const drawerOverlay = document.getElementById('drawer-overlay');
    const drawerEl      = document.getElementById('drawer-more');

    function openDrawer() {
      drawerOverlay?.classList.remove('hidden');
      drawerEl?.classList.remove('hidden');
    }
    function closeDrawer() {
      drawerOverlay?.classList.add('hidden');
      drawerEl?.classList.add('hidden');
    }

    document.getElementById('bnav-more')?.addEventListener('click', openDrawer);
    document.getElementById('btn-header-menu')?.addEventListener('click', openDrawer);
    drawerOverlay?.addEventListener('click', closeDrawer);

    // FAB — atalho para registrar
    document.getElementById('fab-btn')?.addEventListener('click', async () => {
      show('screen-form');
      await _initFormScreen();
    });

    // Bottom nav buttons (screen-targets)
    document.querySelectorAll('.bnav-btn[data-target]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const screenId = btn.dataset.target;
        show(screenId);
        if (screenId === 'screen-home')      await initHomeScreen();
        if (screenId === 'screen-clients')   { await renderClientsList(); await refreshSellerSelect(); }
        if (screenId === 'screen-machines')  await renderMachinesList();
        if (screenId === 'screen-processes') await renderProcessesList();
        if (screenId === 'screen-charts')    { await refreshChartsFilters(); await renderCharts(); }
        if (screenId === 'screen-vazao')     await initVazaoScreen();
        if (screenId === 'screen-recipes')   await initRecipesScreen();
        if (screenId === 'screen-form') await _initFormScreen();
        if (screenId === 'screen-reports') { await refreshReportClientFilter(); await refreshMonthYearFilter(); await renderRecordsList(); }
        if (screenId === 'screen-users')   await renderUsersList();
        if (screenId === 'screen-admin')   { refreshAdminPanel(); renderProcColorsAdmin(); renderNoteTypesAdmin(); renderVisitChecklistAdmin(); renderPushAdminCard(); renderPushReminderCard(); testApis(); }
        if (screenId === 'screen-alerts')  await renderAlertsScreen();
      });
    });

    // Drawer menu items
    document.querySelectorAll('.drawer-item[data-target]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const screenId = btn.dataset.target;
        closeDrawer();
        show(screenId);
        if (screenId === 'screen-clients')   { await renderClientsList(); await refreshSellerSelect(); }
        if (screenId === 'screen-machines')  await renderMachinesList();
        if (screenId === 'screen-processes') await renderProcessesList();
        if (screenId === 'screen-vazao')        await initVazaoScreen();
        if (screenId === 'screen-recipes')      await initRecipesScreen();
        if (screenId === 'screen-client-notes') await initClientNotesScreen();
        if (screenId === 'screen-users')        await renderUsersList();
        if (screenId === 'screen-admin')        { refreshAdminPanel(); renderProcColorsAdmin(); renderNoteTypesAdmin(); renderVisitChecklistAdmin(); renderPushAdminCard(); renderPushReminderCard(); testApis(); }
        if (screenId === 'screen-alerts')       await renderAlertsScreen();
      });
    });

    // Logout no drawer
    document.getElementById('drawer-logout')?.addEventListener('click', () => {
      document.getElementById('btn-logout')?.click();
    });
    document.getElementById('drawer-sw-update')?.addEventListener('click', () => {
      document.getElementById('btn-force-sw-update')?.click();
    });
    document.getElementById('drawer-pin')?.addEventListener('click', () => {
      closeDrawer();
      if (currentUser?.username) _openPinSetup(currentUser.username);
    });
    document.getElementById('drawer-push')?.addEventListener('click', () => {
      closeDrawer();
      _openPushSettings();
    });

    // Estado compartilhado entre funções (sem poluir window)
    let _shareCtx      = null;
    let _recordGroups  = {};
    let _editingRecord = null;
    let _saving        = false;

    function showOverlay(text) {
      const ov = document.getElementById('save-overlay');
      const ovTxt = document.getElementById('save-overlay-text');
      if (ov) ov.style.display = 'flex';
      if (ovTxt) ovTxt.textContent = text || 'Aguarde...';
    }
    function hideOverlay() {
      const ov = document.getElementById('save-overlay');
      if (ov) ov.style.display = 'none';
    }

    function setSaving(active, triggerBtn = null, loadingText = '⏳ Salvando...') {
      _saving = active;
      if (active) {
        showOverlay((loadingText || 'Salvando...').replace(/^[⏳🔄]\s*/, ''));
      } else {
        hideOverlay();
      }
      const allBtns = document.querySelectorAll('button');
      if (active) {
        allBtns.forEach(btn => {
          btn.dataset.wasDis = btn.disabled ? '1' : '0';
          btn.disabled = true;
        });
        if (triggerBtn) {
          triggerBtn.dataset.origTxt = triggerBtn.textContent;
          triggerBtn.textContent = loadingText;
        }
      } else {
        allBtns.forEach(btn => {
          btn.disabled = btn.dataset.wasDis === '1';
          delete btn.dataset.wasDis;
        });
        if (triggerBtn) {
          triggerBtn.textContent = triggerBtn.dataset.origTxt || triggerBtn.textContent;
          delete triggerBtn.dataset.origTxt;
        }
      }
    }

    // =====================================================
    // FILTRO DE DADOS POR USUÁRIO (vendedor / gerente)
    // =====================================================
    function getManagedSellerNames() {
      if (currentUser.role === 'consultor' || currentUser.role === 'tecnico') {
        const allUsers = JSON.parse(localStorage.getItem('hygicare_users') || '[]');
        const myName  = (currentUser.sellerName || currentUser.name || '').toLowerCase();
        const access  = (currentUser.sellers_access || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        // se algum nome no sellers_access for um gerente, expande para incluir os vendedores dele
        const expanded = new Set([myName, ...access]);
        for (const name of access) {
          allUsers
            .filter(u => (u.manager || '').toLowerCase() === name)
            .forEach(u => expanded.add((u.sellerName || u.name || '').toLowerCase()));
        }
        return expanded;
      }
      const allUsers = JSON.parse(localStorage.getItem('hygicare_users') || '[]');
      const myName = (currentUser.sellerName || currentUser.name || '').toLowerCase();
      return new Set([
        myName,
        ...allUsers
          .filter(u => (u.manager || '').toLowerCase() === myName)
          .map(u => (u.sellerName || u.name || '').toLowerCase())
      ]);
    }

    const _originalGetAll = window.getAll;

    async function dbGetAll_raw(store) {
      return await _originalGetAll(store);
    }
    window.dbGetAll_raw = dbGetAll_raw;

    if (!window._getAll_wrapped) {
      window._getAll_wrapped = true;
      window.getAll = async (store) => {
        const data = await _originalGetAll(store);
        if (!currentUser || currentUser.role === 'admin' || currentUser.role === 'diretor') return data;
        if (store !== 'clients') return data;
        if (currentUser.role === 'gerente' || currentUser.role === 'consultor' || currentUser.role === 'tecnico') {
          const managed = getManagedSellerNames();
          return data.filter(c => managed.has((c.seller || '').toLowerCase()));
        }
        const filtered = data.filter(c => (c.seller || '').toLowerCase() === (currentUser.sellerName || '').toLowerCase());
        if (filtered.length === 0 && data.length > 0 && currentUser.sellerName) {
          const sellers = [...new Set(data.map(c => c.seller).filter(Boolean))].slice(0, 5).join(', ');
          console.warn(`[Hygicare] Vendedor "${currentUser.sellerName}" não encontrou clientes. Vendedores na base: ${sellers}`);
          setTimeout(() => toast(`⚠️ Nenhum cliente encontrado para o vendedor "${currentUser.sellerName}". Verifique o campo Seller nas planilhas.`, 'warning', 10000), 2000);
        }
        return filtered;
      };
    }

    // Mapear nav buttons
    const navMap = {
      'nav-home':      'screen-home',
      'nav-clients':   'screen-clients',
      'nav-machines':  'screen-machines',
      'nav-processes': 'screen-processes',
      'nav-charts':    'screen-charts',
      'nav-vazao':     'screen-vazao',
      'nav-recipes':      'screen-recipes',
      'nav-client-notes':  'screen-client-notes',
      'nav-pdf-reports':   'screen-pdf-reports',
      'nav-form':          'screen-form',
      'nav-reports':   'screen-reports',
      'nav-alerts':    'screen-alerts',
      'nav-users':     'screen-users',
      'nav-financeiro': 'screen-financeiro',
      'nav-admin':     'screen-admin',
    };
    Object.entries(navMap).forEach(([btnId, screenId]) => {
      const el = document.getElementById(btnId);
      if (!el) return;
      el.addEventListener('click', async () => {
        show(screenId);
        if (screenId === 'screen-home')      await initHomeScreen();
        if (screenId === 'screen-clients')   { await renderClientsList(); await refreshSellerSelect(); }
        if (screenId === 'screen-machines')  await renderMachinesList();
        if (screenId === 'screen-processes') await renderProcessesList();
        if (screenId === 'screen-charts')    { await refreshChartsFilters(); await renderCharts(); }
        if (screenId === 'screen-vazao')        await initVazaoScreen();
        if (screenId === 'screen-recipes')      await initRecipesScreen();
        if (screenId === 'screen-client-notes') await initClientNotesScreen();
        if (screenId === 'screen-pdf-reports')  await initPdfReportsScreen();
        if (screenId === 'screen-pdf-config')   await initPdfConfigScreen();
        if (screenId === 'screen-form') await _initFormScreen();
        if (screenId === 'screen-reports') { await refreshReportClientFilter(); await refreshMonthYearFilter(); await renderRecordsList(); }
        if (screenId === 'screen-alerts')       await renderAlertsScreen();
        if (screenId === 'screen-users')        await renderUsersList();
        if (screenId === 'screen-financeiro')   await initFinanceiroScreen();
        if (screenId === 'screen-equipment')    await initEquipmentScreen();
        if (screenId === 'screen-admin')     { refreshAdminPanel(); renderProcColorsAdmin(); renderNoteTypesAdmin(); renderVisitChecklistAdmin(); renderPushAdminCard(); renderPushReminderCard(); testApis(); }
      });
    });

    // Mostrar botoes admin-only apenas para administradores
    if (currentUser?.role === 'admin') {
      document.querySelectorAll('.admin-only').forEach(el => el.classList.remove('hidden'));
      // drawer-equip-btn desativado
    }
    // Mostrar botão Financeiro/Equipamentos para usuários com permissão (mesmo não sendo admin)
    if (currentUser?.role !== 'admin') {
      const perms = (currentUser?.permissions || '').split(',').map(s => s.trim());
      if (perms.includes('financeiro')) {
        document.querySelector('.drawer-item[data-target="screen-financeiro"]')?.classList.remove('hidden');
      }
      // equipment desativado
    }

    document.getElementById('btn-pdf-executive')?.addEventListener('click', async () => {
      // Relatório Executivo foi fundido com Resumo → redireciona para Produção
      const s = document.getElementById('pdf-summary-start')?.value || '';
      const e = document.getElementById('pdf-summary-end')?.value   || '';
      const c = document.getElementById('pdf-summary-client')?.value || '';
      _printSummaryReport(s, e, c);
    });

    // Painel Admin dividido em seções (só visual: mostra/esconde grupos de cards)
    window._adminTab = function(tab) {
      document.querySelectorAll('#admin-tabs .qf-btn').forEach(b => {
        const on = b.dataset.adminTab === tab;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      document.querySelectorAll('#screen-admin .admin-group').forEach(g => {
        g.hidden = tab !== 'all' && g.dataset.adminGroup !== tab;
      });
    };

    function refreshAdminPanel() {
      const cfgGasUrl = localStorage.getItem('hygicare_cfg_gas_url') || CONFIG.GAS_URL || '';
      const cfgSync   = localStorage.getItem('hygicare_cfg_sync_interval') || CONFIG.SYNC_INTERVAL_HOURS;
      const cfgSheets = localStorage.getItem('hygicare_cfg_sheets_url') || 'https://docs.google.com/spreadsheets/d/1t_Oo7CWfCqjGjGvSwNqFNS1M2YaCPOMt5aLiabOzMGU/edit';
      const cfgEmail  = localStorage.getItem('hygicare_cfg_notify_email') || '';
      const apiUsedWrite = parseInt(localStorage.getItem('hygicare_api_count') || '0');

      const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
      set('cfg-gas-url',      cfgGasUrl);
      set('cfg-sync-interval', cfgSync);
      set('cfg-sheets-url',   cfgSheets);
      set('cfg-notify-email', cfgEmail);
      set('cfg-alert-days',   localStorage.getItem('hygicare_cfg_alert_days') || '60');
      set('cfg-selastic-threshold', localStorage.getItem('hygicare_cfg_selastic_threshold') || '30');
      set('cfg-selastic-direction', localStorage.getItem('hygicare_cfg_selastic_direction') || 'any');
      const periodoCb = document.getElementById('cfg-periodo-habilitado');
      if (periodoCb) periodoCb.checked = localStorage.getItem('hygicare_periodo_habilitado') === 'true';

      // E-mails automáticos
      const emailOpEl  = document.getElementById('cfg-email-operational');
      const emailMisEl = document.getElementById('cfg-email-missing');
      const emailVzEl  = document.getElementById('cfg-email-vazao');
      if (emailOpEl)  emailOpEl.checked  = localStorage.getItem('email_monthly_operational') === 'true';
      if (emailMisEl) emailMisEl.checked = localStorage.getItem('email_monthly_missing')     === 'true';
      if (emailVzEl)  emailVzEl.checked  = localStorage.getItem('email_monthly_vazao')       === 'true';
      set('cfg-email-tecnico', localStorage.getItem('email_tecnico') || '');
      const opSelEl  = document.getElementById('cfg-email-op-sellers');
      const misSelEl = document.getElementById('cfg-email-missing-sellers');
      const vzClEl   = document.getElementById('cfg-email-vazao-clients');
      if (opSelEl)  opSelEl.checked  = localStorage.getItem('email_op_sellers')      === 'true';
      if (misSelEl) misSelEl.checked = localStorage.getItem('email_missing_sellers') === 'true';
      if (vzClEl)   vzClEl.checked   = localStorage.getItem('email_vazao_clients')   === 'true';

      // ID do script no card de sistema
      const gasIdEl = document.getElementById('admin-gas-id');
      if (gasIdEl) {
        const match = cfgGasUrl.match(/\/s\/([^/]+)\/exec/);
        gasIdEl.textContent = match ? match[1].slice(0, 20) + '…' : '—';
      }

      // Versão real do cache do service worker
      const swVerEl = document.getElementById('admin-sw-version');
      if (swVerEl && 'caches' in window) {
        caches.keys().then(keys => {
          const k = keys.find(k => k.startsWith('lavanderia-cache-'));
          swVerEl.textContent = k ? k.replace('lavanderia-cache-', '') : 'desconhecido';
        });
      }

      updateApiDisplay(apiUsedWrite);

      // Preenche estado do toggle de manutenção
      _refreshMaintenanceToggle();
    }

    // ---- Manutenção: lê estado local e atualiza UI do admin ----
    function _refreshMaintenanceToggle() {
      const cfg = _getMaintenanceCfg();
      const cb  = document.getElementById('maint-toggle-cb');
      const extra = document.getElementById('maint-extra');
      const card  = document.getElementById('admin-maintenance-card');
      const statusEl = document.getElementById('maint-status');
      const msgEl = document.getElementById('maint-message');
      if (cb)  cb.checked = cfg.active;
      if (extra) extra.style.display = cfg.active ? 'flex' : 'none';
      if (card) card.classList.toggle('maint-active', cfg.active);
      if (msgEl && cfg.message) msgEl.value = cfg.message;
      if (statusEl) {
        statusEl.textContent = cfg.active
          ? `🔴 ATIVO desde ${cfg.since ? new Date(cfg.since).toLocaleString('pt-BR') : '—'}`
          : '🟢 App funcionando normalmente';
        statusEl.style.color = cfg.active ? '#b45309' : '#16a34a';
      }
      // Atualiza banner laranja do admin no topo da página
      _applyMaintenanceMode();
    }

    function _getMaintenanceCfg() {
      try { return JSON.parse(localStorage.getItem('hygicare_maintenance') || '{}'); }
      catch { return {}; }
    }

    window._toggleMaintenance = function() {
      const cb = document.getElementById('maint-toggle-cb');
      const extra = document.getElementById('maint-extra');
      const card  = document.getElementById('admin-maintenance-card');
      if (extra) extra.style.display = cb?.checked ? 'flex' : 'none';
      if (card)  card.classList.toggle('maint-active', cb?.checked || false);
      if (!cb?.checked) {
        window._saveMaintenance(false);
      }
    };

    window._saveMaintenance = async function(active) {
      const cb  = document.getElementById('maint-toggle-cb');
      const isActive = active !== false ? (cb?.checked ?? false) : false;
      const msg = document.getElementById('maint-message')?.value.trim()
        || 'Sistema em manutenção. Voltamos em breve! 🔧';
      const cfg = { active: isActive, message: isActive ? msg : '', since: isActive ? Date.now() : null };
      localStorage.setItem('hygicare_maintenance', JSON.stringify(cfg));

      // Sync com GAS: upsert na aba AppConfig
      const payload = { id: 1, key: 'maintenance', active: isActive ? '1' : '0', message: cfg.message, updated_at: new Date().toISOString() };
      showOverlay(isActive ? 'Ativando manutenção...' : 'Desativando manutenção...');
      try {
        const updated = await patchSheetDB(SHEETS.APP_CONFIG, 1, payload);
        if (!updated) await postToSheetDB(SHEETS.APP_CONFIG, payload);
      } finally { hideOverlay(); }

      _refreshMaintenanceToggle();
      toast(isActive ? '🔴 Modo manutenção ATIVADO' : '🟢 App reativado com sucesso', isActive ? 'warning' : 'success');
    };

    // ---- Verifica e aplica manutenção (chamada no init e após sync) ----
    function _applyMaintenanceMode() {
      const cfg    = _getMaintenanceCfg();
      const banner = document.getElementById('admin-maint-banner');
      if (currentUser?.role === 'admin') {
        // Admin vê banner laranja (não bloqueante)
        if (banner) banner.style.display = cfg.active ? 'flex' : 'none';
        return;
      }
      // Outros usuários: overlay bloqueante
      const overlay = document.getElementById('maintenance-overlay');
      const msgEl   = document.getElementById('maint-overlay-msg');
      if (!overlay) return;
      if (cfg.active) {
        if (msgEl) msgEl.textContent = cfg.message || 'Sistema em manutenção. Voltamos em breve!';
        overlay.style.display = 'flex';
        overlay.classList.add('active');
      } else {
        overlay.style.display = 'none';
        overlay.classList.remove('active');
      }
    }

    // ---- Sync leve de manutenção (roda periodicamente e ao voltar para aba) ----
    async function _syncMaintenanceRemote() {
      try {
        const res = await fetch(`${gasApiUrl()}?sheet=${SHEETS.APP_CONFIG}`);
        if (!res.ok) return;
        const json = await res.json();
        const row  = (json.data || []).find(r => r.key === 'maintenance');
        if (!row) return;
        const cfg = { active: String(row.active) === '1', message: row.message || '', since: null };
        const prev = _getMaintenanceCfg();
        localStorage.setItem('hygicare_maintenance', JSON.stringify(cfg));
        if (cfg.active !== prev.active) {
          _applyMaintenanceMode();
          if (cfg.active && currentUser?.role !== 'admin') {
            _showPushNotif('⚠️ Sistema em Manutenção', cfg.message || 'O sistema entrou em modo manutenção. Aguarde o retorno.');
          }
        }
      } catch { /* silencioso */ }
    }

    // Botão "Verificar se voltou" no overlay de manutenção
    window._checkMaintenance = async function() {
      const btn = document.getElementById('btn-maint-check');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Verificando...'; }
      await _syncMaintenanceRemote();
      if (btn) { btn.disabled = false; btn.textContent = '🔄 Verificar se voltou'; }
    };

    // Verifica ao voltar para a aba
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') _syncMaintenanceRemote();
    });

    // Verifica a cada 2 minutos
    setInterval(_syncMaintenanceRemote, 2 * 60 * 1000);

    // =====================================================
    // NOTIFICAÇÕES PUSH (Feature 7)
    // =====================================================
    function _showPushNotif(title, body) {
      if (!('Notification' in window) || Notification.permission !== 'granted') return;
      navigator.serviceWorker.ready.then(reg => {
        reg.showNotification(title, { body, icon: '/icon-192.png', badge: '/icon-192.png', tag: 'hygicare-alert' });
      }).catch(() => {});
    }

    window._requestNotifPermission = async function() {
      const btn    = document.getElementById('btn-enable-notif');
      const status = document.getElementById('notif-status');
      if (!('Notification' in window)) {
        if (status) status.textContent = '❌ Não suportado neste navegador.';
        return;
      }
      if (Notification.permission === 'granted') {
        if (status) status.textContent = '✅ Notificações já estão ativas!';
        if (btn) btn.textContent = '🔔 Já ativado';
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        if (status) status.textContent = '✅ Notificações ativadas com sucesso!';
        if (btn) { btn.textContent = '✅ Ativado'; btn.disabled = true; }
        _showPushNotif('🔔 Hygicare', 'Notificações ativadas! Você será avisado sobre manutenções.');
      } else {
        if (status) status.textContent = '❌ Permissão negada. Habilite nas configurações do navegador.';
      }
    };

    // Atualizar status do botão de notificações ao abrir o painel admin
    (function _initNotifStatus() {
      if (!('Notification' in window)) return;
      const btn    = document.getElementById('btn-enable-notif');
      const status = document.getElementById('notif-status');
      if (Notification.permission === 'granted') {
        if (btn) { btn.textContent = '✅ Já ativado'; btn.disabled = true; }
        if (status) status.textContent = '✅ Notificações ativas.';
      } else if (Notification.permission === 'denied') {
        if (status) status.textContent = '❌ Bloqueado — habilite nas configurações do navegador.';
      }
    })();

    // Testar conexão com o Google Apps Script
    async function testApis() {
      const dot    = document.getElementById('admin-status-dot');
      const txt    = document.getElementById('admin-status-text');
      const detail = document.getElementById('admin-status-detail');
      const btn    = document.getElementById('btn-test-apis');

      if (dot)    dot.style.background = '#f59e0b';
      if (txt)    txt.textContent      = 'Testando conexão...';
      if (detail) detail.textContent   = '';
      if (btn)    btn.disabled = true;

      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        if (dot)    dot.style.background = '#dc2626';
        if (txt)    txt.textContent      = '❌ URL do Apps Script não configurada';
        if (detail) detail.textContent   = 'Cole a URL no campo abaixo e salve.';
        if (btn)    btn.disabled = false;
        return;
      }

      const t0 = Date.now();
      try {
        const r  = await fetch(`${gasApiUrl()}?sheet=${SHEETS.CLIENTS}`);
        const ms = Date.now() - t0;
        if (r.ok) {
          const res = await r.json();
          const ok  = res.status === 'ok';
          if (dot)    dot.style.background = ok ? '#16a34a' : '#f59e0b';
          if (txt)    txt.textContent      = ok ? '✅ Google Apps Script funcionando normalmente' : '⚠️ Resposta inesperada do servidor';
          if (detail) detail.textContent   = `Latência: ${ms}ms`;
        } else {
          if (dot)    dot.style.background = '#dc2626';
          if (txt)    txt.textContent      = `❌ Erro HTTP ${r.status}`;
          if (detail) detail.textContent   = `Latência: ${Date.now() - t0}ms`;
        }
      } catch (e) {
        if (dot)    dot.style.background = '#dc2626';
        if (txt)    txt.textContent      = '❌ Sem conexão com o servidor';
        if (detail) detail.textContent   = e.message;
      }

      if (btn) btn.disabled = false;
    }

    document.getElementById('btn-test-apis')?.addEventListener('click', testApis);

    document.getElementById('btn-test-email')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-test-email');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Enviando...'; }
      try {
        const r   = await fetch(`${gasApiUrl()}?action=test-email`);
        const res = await r.json();
        toast(res.status === 'ok' ? '✅ E-mail de teste enviado!' : `❌ ${res.error || 'Erro ao enviar'}`, res.status === 'ok' ? 'success' : 'error');
      } catch (e) {
        toast('❌ Falha ao contatar o servidor', 'error');
      }
      if (btn) { btn.disabled = false; btn.textContent = '📨 Testar E-mail'; }
    });

    // Salvar configuracoes
    document.getElementById('btn-save-config').addEventListener('click', () => {
      const gasUrl      = document.getElementById('cfg-gas-url')?.value.trim()      || '';
      const sync        = document.getElementById('cfg-sync-interval')?.value.trim() || '';
      const sheets      = document.getElementById('cfg-sheets-url')?.value.trim()    || '';
      const notifyEmail = document.getElementById('cfg-notify-email')?.value.trim()  || '';
      const alertDays   = document.getElementById('cfg-alert-days')?.value.trim()    || '';
      const selasticThreshold = document.getElementById('cfg-selastic-threshold')?.value.trim() || '';
      const selasticDirection = document.getElementById('cfg-selastic-direction')?.value || 'any';

      if (gasUrl) { localStorage.setItem('hygicare_cfg_gas_url', gasUrl); CONFIG.GAS_URL = gasUrl; }
      if (sync)   { localStorage.setItem('hygicare_cfg_sync_interval', sync); CONFIG.SYNC_INTERVAL_HOURS = parseInt(sync); callGAS('upsert', 'Config', { chave: 'hygicare_cfg_sync_interval', valor: sync }); }
      if (sheets) localStorage.setItem('hygicare_cfg_sheets_url', sheets);
      if (alertDays && parseInt(alertDays) > 0) { localStorage.setItem('hygicare_cfg_alert_days', alertDays); callGAS('upsert', 'Config', { chave: 'hygicare_cfg_alert_days', valor: alertDays }); }
      if (selasticThreshold && parseInt(selasticThreshold) > 0) { localStorage.setItem('hygicare_cfg_selastic_threshold', selasticThreshold); callGAS('upsert', 'Config', { chave: 'hygicare_cfg_selastic_threshold', valor: selasticThreshold }); }
      localStorage.setItem('hygicare_cfg_selastic_direction', selasticDirection);
      callGAS('upsert', 'Config', { chave: 'hygicare_cfg_selastic_direction', valor: selasticDirection });
      localStorage.setItem('hygicare_cfg_notify_email', notifyEmail);

      // Persiste e-mail de notificação na aba Config do GAS para que "Testar E-mail" funcione
      if (notifyEmail) callGAS('upsert', 'Config', { chave: 'notification_email', valor: notifyEmail });

      const msg = document.getElementById('config-saved-msg');
      if (msg) { msg.textContent = '✅ Configuracoes salvas!'; setTimeout(() => msg.textContent = '', 3000); }
      refreshAdminPanel();
      testApis();
      toast('Configuracoes salvas!', 'success');
    });

    // ---- Cores dos Processos (Admin) — grupos com drag-and-drop ----
    let _pcaListenersSet = false;

    // Grupos de processo são POR CLIENTE — cada cliente tem sua própria
    // configuração (mesmo nome de processo em clientes diferentes não se
    // mistura). _pcaClientId guarda qual cliente está selecionado no painel
    // agora; os handlers de clique/drag abaixo usam essa variável.
    // _procGroupsStore/_procGroupsForClient (leitura) são top-level — ver
    // perto de getPdfColor — pra funcionar também fora deste IIFE.
    let _pcaClientId = localStorage.getItem('hygicare_pca_client') || '';
    function _saveProcGroupsForClient(clientId, groups) {
      if (!clientId) return;
      const store = _procGroupsStore();
      store.byClient = store.byClient || {};
      store.byClient[String(clientId)] = { groups };
      const json = JSON.stringify(store);
      localStorage.setItem('hygicare_proc_groups', json);
      callGAS('upsert', 'Config', { chave: 'hygicare_proc_groups', valor: json });
    }

    window._pcaDragStart = function(event) {
      event.dataTransfer.setData('text/plain', event.currentTarget.dataset.proc || '');
      event.currentTarget.style.opacity = '0.4';
      event.currentTarget.addEventListener('dragend', function() { this.style.opacity = ''; }, { once: true });
    };

    // Tira sufixos de máquina/capacidade do nome do processo pra achar o
    // "nome base" — ex.: "BRANCO - P1", "BRANCO 30kg", "BRANCO - 20 KG P7"
    // e "PESADO (P1)" todos viram "BRANCO"/"PESADO". Usado só pra SUGERIR
    // agrupamento automático — nunca mexe no nome real do processo.
    function _baseProcessName(name) {
      let s = (name || '').toUpperCase().trim();
      s = s.replace(/\s*\(\s*P\d+\s*\)\s*$/i, '').trim();               // "(P1)"
      s = s.replace(/\s*-?\s*(\d+\s*KG)?\s*-?\s*P\d+\s*$/i, '').trim(); // "- P1", "- 20 KG P7"
      s = s.replace(/\s*-?\s*\d+\s*KG\s*$/i, '').trim();                // "30kg", "- 30kg"
      s = s.replace(/\s*-\s*$/, '').trim();
      return s;
    }

    window._pcaAssign = async function(sel) {
      if (!_pcaClientId) return;
      const procName = sel.dataset.proc;
      const gi = sel.value === '' ? null : Number(sel.value);
      if (gi === null) return;
      const groups = _procGroupsForClient(_pcaClientId);
      groups.forEach(g => { g.processes = (g.processes||[]).filter(p => p !== procName); });
      if (groups[gi]) {
        if (!groups[gi].processes) groups[gi].processes = [];
        if (!groups[gi].processes.includes(procName)) groups[gi].processes.push(procName);
      }
      _saveProcGroupsForClient(_pcaClientId, groups);
      await renderProcColorsAdmin();
    };

    window._pcaDrop = async function(event, groupIdx) {
      event.preventDefault();
      event.currentTarget.style.background = '';
      event.currentTarget.style.borderColor = '';
      if (!_pcaClientId) return;
      const procName = event.dataTransfer.getData('text/plain');
      if (!procName) return;
      const groups = _procGroupsForClient(_pcaClientId);
      groups.forEach(g => { g.processes = (g.processes || []).filter(p => p !== procName); });
      if (groupIdx !== null && groups[groupIdx]) {
        if (!groups[groupIdx].processes) groups[groupIdx].processes = [];
        if (!groups[groupIdx].processes.includes(procName)) groups[groupIdx].processes.push(procName);
      }
      _saveProcGroupsForClient(_pcaClientId, groups);
      await renderProcColorsAdmin();
    };

    async function renderProcColorsAdmin() {
      const container = document.getElementById('admin-proc-colors');
      const clientSel = document.getElementById('pca-client-select');
      if (!container || !clientSel) return;

      // popula o select de clientes uma vez só; preserva a seleção atual
      if (!clientSel.dataset.filled) {
        const allClients = await dbGetAll_raw('clients');
        clientSel.innerHTML = '<option value="">-- Selecione um cliente --</option>' +
          allClients.sort((a,b) => (a.name||'').localeCompare(b.name||'','pt-BR'))
            .map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('');
        clientSel.dataset.filled = '1';
        if (_pcaClientId) clientSel.value = _pcaClientId;
        clientSel.addEventListener('change', () => {
          _pcaClientId = clientSel.value;
          localStorage.setItem('hygicare_pca_client', _pcaClientId);
          renderProcColorsAdmin();
        });
      }
      _pcaClientId = clientSel.value;

      if (!_pcaClientId) {
        container.innerHTML = '<p style="color:var(--muted);font-size:0.85rem;text-align:center;padding:1.5rem 0">👆 Selecione um cliente acima para gerenciar os grupos de processos dele.</p>';
        return;
      }

      const [allProcesses, allMachines] = await Promise.all([dbGetAll_raw('processes'), dbGetAll_raw('machines')]);
      const clientMachineIds = new Set(allMachines.filter(m => Number(m.client_id) === Number(_pcaClientId)).map(m => Number(m.id)));
      const processes = allProcesses.filter(p => clientMachineIds.has(Number(p.machine_id)));

      const groups = _procGroupsForClient(_pcaClientId);
      const assignedSet = new Set(groups.flatMap(g => g.processes || []));
      const allNames = [...new Set(processes.map(p => (p.name || '').toUpperCase().trim()).filter(Boolean))].sort();
      const ungrouped = allNames.filter(n => !assignedSet.has(n));

      if (!allNames.length) {
        container.innerHTML = '<p style="color:var(--muted);font-size:0.85rem;text-align:center;padding:1.5rem 0">Este cliente ainda não tem processos cadastrados.</p>';
        return;
      }

      const ungroupedHtml = ungrouped.length
        ? ungrouped.map(name => `
          <div class="pca-proc-item" draggable="true" data-proc="${escHtml(name)}"
               ondragstart="window._pcaDragStart(event)"
               style="display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0.6rem;margin-bottom:0.2rem;background:#fff;border:1px solid var(--border);border-radius:6px;cursor:grab;font-size:0.83rem;font-weight:500;color:var(--text);user-select:none">
            <span style="color:var(--muted);font-size:0.65rem;letter-spacing:-1px">⠿</span>
            <span style="flex:1">${escHtml(name)}</span>
            ${groups.length ? `<select class="pca-assign-sel" data-proc="${escHtml(name)}"
                style="font-size:0.72rem;border:1px solid var(--border);border-radius:4px;padding:2px 4px;color:var(--muted);cursor:pointer;max-width:90px;background:#fff"
                onchange="window._pcaAssign(this)">
              <option value="">→ grupo</option>
              ${groups.map((g, gi) => `<option value="${gi}">${escHtml(g.name)}</option>`).join('')}
            </select>` : ''}
          </div>`).join('')
        : '<p style="color:var(--muted);font-size:0.78rem;text-align:center;padding:0.75rem 0;margin:0">✓ Todos os processos estão agrupados</p>';

      const groupsHtml = groups.length
        ? groups.map((g, gi) => `
          <div class="pca-group" id="pca-grp-${gi}" style="border:1px solid var(--border);border-radius:8px;margin-bottom:0.5rem;overflow:hidden">
            <div style="display:flex;align-items:center;gap:0.5rem;padding:0.4rem 0.6rem;background:#f1f5f9;border-bottom:1px solid var(--border)">
              <input type="color" value="${escHtml(g.color || '#607d8b')}" data-gidx="${gi}"
                     class="pca-grp-color"
                     style="width:30px;height:30px;border:1.5px solid var(--border);border-radius:6px;cursor:pointer;padding:1px;flex-shrink:0">
              <span style="font-size:0.88rem;font-weight:700;color:var(--text);flex:1">${escHtml(g.name)}</span>
              <button class="pca-del-grp" data-gidx="${gi}"
                      style="color:#dc2626;background:none;border:none;cursor:pointer;font-size:0.85rem;padding:2px 6px;border-radius:4px"
                      title="Excluir grupo">✕</button>
            </div>
            <div class="pca-drop-zone" data-gidx="${gi}"
                 ondragover="event.preventDefault();event.currentTarget.style.background='#eff6ff'"
                 ondragleave="event.currentTarget.style.background=''"
                 ondrop="window._pcaDrop(event,${gi})"
                 style="min-height:48px;padding:0.35rem 0.5rem;background:#fff">
              ${(g.processes || []).map((pname, pi) => `
                <div style="display:flex;align-items:center;gap:0.4rem;padding:0.25rem 0.5rem;margin-bottom:0.2rem;background:#f8fafc;border:1px solid var(--border);border-radius:5px;font-size:0.82rem">
                  <span class="pca-dot-${gi}" style="width:10px;height:10px;border-radius:50%;background:${escHtml(g.color||'#607d8b')};flex-shrink:0;border:1px solid rgba(0,0,0,0.1)"></span>
                  <span style="flex:1;font-weight:500;color:var(--text)">${escHtml(pname)}</span>
                  <button class="pca-rm-proc" data-gidx="${gi}" data-pidx="${pi}"
                          style="color:var(--muted);background:none;border:none;cursor:pointer;font-size:0.75rem;padding:1px 5px;border-radius:3px"
                          title="Remover do grupo">✕</button>
                </div>`).join('')}
              ${!(g.processes||[]).length ? '<p style="color:var(--muted);font-size:0.75rem;text-align:center;padding:0.4rem 0;margin:0">Arraste processos aqui</p>' : ''}
            </div>
          </div>`).join('')
        : '<p style="color:var(--muted);font-size:0.82rem;text-align:center;padding:0.75rem 0;margin:0">Nenhum grupo criado. Clique em "+ Novo" para começar.</p>';

      container.innerHTML = `
        <div class="pca-grid">
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.5rem">
              <span style="font-size:0.74rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.4px">Sem grupo</span>
              ${ungrouped.length ? `<button class="pca-auto-grp" style="font-size:0.78rem;padding:2px 10px;border:1.5px solid #16a34a;border-radius:6px;background:#fff;color:#16a34a;cursor:pointer;font-weight:700" title="Junta sozinho nomes parecidos (ex.: BRANCO, BRANCO - P1, BRANCO 30kg) num grupo só, por nome base">🪄 Agrupar automaticamente</button>` : ''}
            </div>
            <div id="pca-ungrouped"
                 ondragover="event.preventDefault();event.currentTarget.style.borderColor='#2563eb'"
                 ondragleave="event.currentTarget.style.borderColor=''"
                 ondrop="window._pcaDrop(event,null)"
                 style="min-height:80px;max-height:380px;overflow-y:auto;border:2px dashed var(--border);border-radius:8px;padding:0.4rem;background:#f9fafb;transition:border-color 0.15s">
              ${ungroupedHtml}
            </div>
          </div>
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.5rem">
              <span style="font-size:0.74rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.4px">Grupos</span>
              <button class="pca-new-grp" style="font-size:0.78rem;padding:2px 10px;border:1.5px solid var(--primary);border-radius:6px;background:#fff;color:var(--primary);cursor:pointer;font-weight:700">+ Novo</button>
            </div>
            <div id="pca-groups" style="max-height:380px;overflow-y:auto">${groupsHtml}</div>
          </div>
        </div>`;

      if (!_pcaListenersSet) {
        _pcaListenersSet = true;
        container.addEventListener('click', async (e) => {
          if (!_pcaClientId) return;
          if (e.target.closest('.pca-new-grp')) {
            const name = prompt('Nome do grupo (ex: Pesado, Leve):');
            if (!name || !name.trim()) return;
            const groups = _procGroupsForClient(_pcaClientId);
            groups.push({ name: name.trim(), color: '#2563eb', processes: [] });
            _saveProcGroupsForClient(_pcaClientId, groups);
            await renderProcColorsAdmin();
          }
          if (e.target.closest('.pca-auto-grp')) {
            const [allProcesses2, allMachines2] = await Promise.all([dbGetAll_raw('processes'), dbGetAll_raw('machines')]);
            const clientMachineIds2 = new Set(allMachines2.filter(m => Number(m.client_id) === Number(_pcaClientId)).map(m => Number(m.id)));
            const clientProcesses2 = allProcesses2.filter(p => clientMachineIds2.has(Number(p.machine_id)));
            const groups2 = _procGroupsForClient(_pcaClientId);
            const assigned2 = new Set(groups2.flatMap(gr => gr.processes || []));
            const allNames2 = [...new Set(clientProcesses2.map(p => (p.name||'').toUpperCase().trim()).filter(Boolean))].sort();
            const ungrouped2 = allNames2.filter(n => !assigned2.has(n));

            // agrupa os processos "sem grupo" (deste cliente) pelo nome base
            // (ignora sufixo de máquina/capacidade) — só sugere, não mexe em
            // dados do processo
            const byBase = {};
            for (const n of ungrouped2) { const base = _baseProcessName(n); if (base) (byBase[base] ||= []).push(n); }

            const titleCase = s => s.toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase());
            let created = 0, merged = 0;
            for (const [base, names] of Object.entries(byBase)) {
              let grp = groups2.find(gr => (gr.name||'').toUpperCase().trim() === base);
              if (names.length < 2 && !grp) continue; // nome sozinho, sem variação — não cria grupo à toa
              if (!grp) { grp = { name: titleCase(base), color: '#2563eb', processes: [] }; groups2.push(grp); created++; }
              for (const n of names) { if (!grp.processes.includes(n)) { grp.processes.push(n); merged++; } }
            }

            if (!merged) { toast('Nada pra agrupar automaticamente — não achei nomes parecidos sobrando.', 'info'); return; }
            if (!await confirmAction(
              `Agrupar automaticamente ${merged} processo(s) em ${created} grupo(s) novo(s) (por nome parecido, ex.: "BRANCO" + "BRANCO - P1" + "BRANCO 30kg")?\n\nDá pra revisar/ajustar depois arrastando manualmente.`,
              '🪄 Agrupar', false)) return;

            _saveProcGroupsForClient(_pcaClientId, groups2);
            await renderProcColorsAdmin();
            toast(`✅ ${merged} processo(s) agrupados automaticamente em ${created} grupo(s) novo(s).`, 'success', 6000);
          }
          const delGrp = e.target.closest('.pca-del-grp');
          if (delGrp) {
            const gi = Number(delGrp.dataset.gidx);
            const groups = _procGroupsForClient(_pcaClientId);
            groups.splice(gi, 1);
            _saveProcGroupsForClient(_pcaClientId, groups);
            await renderProcColorsAdmin();
          }
          const rmProc = e.target.closest('.pca-rm-proc');
          if (rmProc) {
            const gi = Number(rmProc.dataset.gidx), pi = Number(rmProc.dataset.pidx);
            const groups = _procGroupsForClient(_pcaClientId);
            if (groups[gi]?.processes) groups[gi].processes.splice(pi, 1);
            _saveProcGroupsForClient(_pcaClientId, groups);
            await renderProcColorsAdmin();
          }
        });
        container.addEventListener('change', (e) => {
          if (!e.target.classList.contains('pca-grp-color')) return;
          if (!_pcaClientId) return;
          const gi = Number(e.target.dataset.gidx);
          const groups = _procGroupsForClient(_pcaClientId);
          if (groups[gi]) {
            groups[gi].color = e.target.value;
            _saveProcGroupsForClient(_pcaClientId, groups);
            document.querySelectorAll(`.pca-dot-${gi}`).forEach(s => s.style.background = e.target.value);
          }
        });
      }
    }

    function _ntSave(types) {
      const json = JSON.stringify(types);
      localStorage.setItem('hygicare_note_types', json);
      callGAS('upsert', 'Config', { chave: 'hygicare_note_types', valor: json });
    }

    const NT_EMOJIS = ['🔧','⚠️','🔌','📌','📋','📝','✅','❌','🔔','📞','💰','📦','🔑','⭐','🔍','📅','💬','🤝','⚙️','🛠️','🔒','💼','✍️','♻️','🧹','👕','🧺','💧','🌡️','⚡','🚗','🏠','💡','🎯','🔶','🔷','👁️','📊','🚀','🏷️'];

    function _ntOpenPicker(btn, idx) {
      document.querySelectorAll('.nt-picker').forEach(p => p.remove());
      const picker = document.createElement('div');
      picker.className = 'nt-picker';
      picker.style.cssText = 'position:fixed;z-index:99999;background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:0.5rem;box-shadow:0 8px 24px rgba(0,0,0,0.18);display:grid;grid-template-columns:repeat(8,1fr);gap:3px;width:280px';
      NT_EMOJIS.forEach(em => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = em;
        b.style.cssText = 'font-size:1.25rem;border:none;background:none;cursor:pointer;padding:5px;border-radius:6px;line-height:1;text-align:center';
        b.addEventListener('click', e => {
          e.stopPropagation();
          const types2 = getNoteTypes();
          types2[idx].icon = em;
          _ntSave(types2);
          picker.remove();
          renderNoteTypesAdmin();
        });
        b.addEventListener('mouseover', () => b.style.background = '#f1f5f9');
        b.addEventListener('mouseout',  () => b.style.background = 'none');
        picker.appendChild(b);
      });
      document.body.appendChild(picker);
      // Posicionar abaixo do botão
      const rect = btn.getBoundingClientRect();
      const top  = rect.bottom + 4 + window.scrollY;
      let   left = rect.left   + window.scrollX;
      if (left + 280 > window.innerWidth - 8) left = window.innerWidth - 288;
      picker.style.top  = top  + 'px';
      picker.style.left = left + 'px';
      const close = e => { if (!picker.contains(e.target) && e.target !== btn) { picker.remove(); document.removeEventListener('click', close, true); } };
      setTimeout(() => document.addEventListener('click', close, true), 10);
    }

    function renderNoteTypesAdmin() {
      const container = document.getElementById('admin-note-types');
      if (!container) return;
      const types = getNoteTypes();

      const rows = types.map((t, i) => `
        <div style="border:1px solid var(--border);border-radius:10px;margin-bottom:0.5rem;overflow:hidden">
          <div style="display:flex;align-items:center;gap:0.5rem;padding:0.45rem 0.6rem;background:var(--surface)">
            <button type="button" data-ni="${i}"
              style="font-size:1.4rem;border:1.5px solid var(--border);border-radius:8px;padding:2px 6px;background:#fff;cursor:pointer;line-height:1;flex-shrink:0"
              title="Escolher ícone">${t.icon}</button>
            <input type="text" value="${escHtml(t.label)}" data-nl="${i}" placeholder="Nome do tipo"
              style="flex:1;border:1px solid var(--border);border-radius:6px;padding:5px 8px;font-size:0.88rem;font-weight:600;min-width:0">
            ${types.length > 1 ? `<button type="button" data-ndel="${i}" style="color:#dc2626;background:none;border:none;cursor:pointer;font-size:1rem;padding:2px 6px;flex-shrink:0" title="Remover">✕</button>` : ''}
          </div>
          <div style="display:flex;align-items:center;gap:0.75rem;padding:0.35rem 0.6rem;background:#f8fafc;border-top:1px solid var(--border)">
            <label style="display:flex;align-items:center;gap:0.3rem;font-size:0.75rem;color:var(--muted);cursor:pointer">
              Cor <input type="color" value="${t.color}" data-nc="${i}" style="width:30px;height:26px;border:1px solid var(--border);border-radius:5px;cursor:pointer;padding:1px">
            </label>
            <label style="display:flex;align-items:center;gap:0.3rem;font-size:0.75rem;color:var(--muted);cursor:pointer">
              Fundo <input type="color" value="${t.bg}" data-nb="${i}" style="width:30px;height:26px;border:1px solid var(--border);border-radius:5px;cursor:pointer;padding:1px">
            </label>
            <div style="margin-left:auto;background:${t.bg};color:${t.color};border:1.5px solid ${t.color};border-radius:6px;padding:3px 8px;font-size:0.78rem;font-weight:700;white-space:nowrap">
              ${t.icon} ${escHtml(t.label)}
            </div>
          </div>
        </div>`).join('');

      container.innerHTML = `
        ${rows}
        <button id="btn-nt-add" style="margin-top:0.3rem;font-size:0.85rem;padding:6px 14px;border:1.5px dashed var(--primary);border-radius:8px;background:#fff;color:var(--primary);cursor:pointer;font-weight:700;width:100%">+ Novo Tipo</button>`;

      container.querySelectorAll('button[data-ni]').forEach(el => {
        el.addEventListener('click', () => _ntOpenPicker(el, Number(el.dataset.ni)));
      });
      container.querySelectorAll('input[data-nl]').forEach(el => {
        el.addEventListener('change', () => {
          const i = Number(el.dataset.nl), types2 = getNoteTypes();
          if (!el.value.trim()) return;
          types2[i].label = el.value.trim();
          _ntSave(types2); renderNoteTypesAdmin();
        });
      });
      container.querySelectorAll('input[data-nc]').forEach(el => {
        el.addEventListener('input', () => {
          const i = Number(el.dataset.nc), types2 = getNoteTypes();
          types2[i].color = el.value;
          _ntSave(types2); renderNoteTypesAdmin();
        });
      });
      container.querySelectorAll('input[data-nb]').forEach(el => {
        el.addEventListener('input', () => {
          const i = Number(el.dataset.nb), types2 = getNoteTypes();
          types2[i].bg = el.value;
          _ntSave(types2); renderNoteTypesAdmin();
        });
      });
      container.querySelectorAll('button[data-ndel]').forEach(el => {
        el.addEventListener('click', () => {
          const i = Number(el.dataset.ndel), types2 = getNoteTypes();
          types2.splice(i, 1);
          _ntSave(types2); renderNoteTypesAdmin();
        });
      });
      document.getElementById('btn-nt-add')?.addEventListener('click', () => {
        const types2 = getNoteTypes();
        types2.push({ key: 'tipo_' + Date.now(), icon: '📋', label: 'Novo Tipo', color: '#64748b', bg: '#f8fafc' });
        _ntSave(types2); renderNoteTypesAdmin();
      });
    }

    document.getElementById('btn-reset-note-types')?.addEventListener('click', () => {
      if (!confirm('Restaurar tipos padrão? (Manutenção, Aviso, Instalação, Lembrete)')) return;
      localStorage.removeItem('hygicare_note_types');
      callGAS('upsert', 'Config', { chave: 'hygicare_note_types', valor: '' });
      renderNoteTypesAdmin();
      toast('Tipos restaurados para o padrão', 'info', 2000);
    });

    // ---- Checklist de Visita (Admin) ----
    function _vckSave(items) {
      const json = JSON.stringify(items);
      localStorage.setItem('hygicare_visit_checklist', json);
      callGAS('upsert', 'Config', { chave: 'hygicare_visit_checklist', valor: json });
    }
    function renderVisitChecklistAdmin() {
      const container = document.getElementById('admin-visit-checklist');
      if (!container) return;
      const items = _visitDefaultChecklist();
      container.innerHTML = items.map((label, i) => `
        <div style="display:flex;align-items:center;gap:0.5rem;margin-bottom:0.4rem">
          <span style="color:var(--muted);font-size:0.8rem;width:16px;text-align:right">${i + 1}.</span>
          <input type="text" value="${escHtml(label)}" data-vci="${i}" placeholder="Item do checklist"
            style="flex:1;border:1px solid var(--border);border-radius:6px;padding:6px 9px;font-size:0.88rem;min-width:0">
          <button type="button" data-vcdel="${i}" style="color:#dc2626;background:none;border:none;cursor:pointer;font-size:1rem;padding:2px 6px;flex-shrink:0" title="Remover">✕</button>
        </div>`).join('') +
        `<button id="btn-vck-add" style="margin-top:0.3rem;font-size:0.85rem;padding:6px 14px;border:1.5px dashed var(--primary);border-radius:8px;background:#fff;color:var(--primary);cursor:pointer;font-weight:700;width:100%">+ Novo item</button>`;

      container.querySelectorAll('input[data-vci]').forEach(el => {
        el.addEventListener('change', () => {
          const arr = _visitDefaultChecklist();
          arr[Number(el.dataset.vci)] = el.value.trim();
          _vckSave(arr.filter(Boolean));
          renderVisitChecklistAdmin();
        });
      });
      container.querySelectorAll('button[data-vcdel]').forEach(el => {
        el.addEventListener('click', () => {
          const arr = _visitDefaultChecklist();
          arr.splice(Number(el.dataset.vcdel), 1);
          _vckSave(arr);
          renderVisitChecklistAdmin();
        });
      });
      document.getElementById('btn-vck-add')?.addEventListener('click', () => {
        const arr = _visitDefaultChecklist();
        arr.push('Novo item');
        _vckSave(arr);
        renderVisitChecklistAdmin();
      });
    }
    document.getElementById('btn-reset-visit-checklist')?.addEventListener('click', () => {
      if (!confirm('Restaurar checklist padrão de visita?')) return;
      localStorage.removeItem('hygicare_visit_checklist');
      callGAS('upsert', 'Config', { chave: 'hygicare_visit_checklist', valor: '' });
      renderVisitChecklistAdmin();
      toast('Checklist restaurado.', 'info', 2000);
    });

    // ── Card Notificações Push (Admin) ────────────────────────
    async function renderPushAdminCard() {
      const statusEl = document.getElementById('push-status');
      if (!statusEl) return;
      if (!_pushApiSupported()) {
        statusEl.textContent = '⚠️ Este navegador não suporta notificações push.';
        statusEl.style.color = 'var(--muted)';
        return;
      }
      const perm = Notification.permission;
      const { pushOn } = await _gateStatus(); // já confere/auto-cura contra o servidor
      if (pushOn) {
        statusEl.textContent = '🔔 Ativado neste dispositivo.';
        statusEl.style.color = 'var(--success-dark, #16a34a)';
      } else if (perm === 'denied') {
        statusEl.textContent = '🔕 Bloqueado pelo navegador — ative nas permissões do site.';
        statusEl.style.color = 'var(--danger, #dc2626)';
      } else {
        statusEl.textContent = '🔕 Não ativado neste dispositivo.';
        statusEl.style.color = 'var(--muted)';
      }
    }
    document.getElementById('btn-push-enable')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-push-enable');
      btn.disabled = true; const orig = btn.textContent; btn.textContent = '⏳';
      const ok = await subscribePush();
      btn.disabled = false; btn.textContent = orig;
      toast(ok ? '🔔 Notificações ativadas neste dispositivo!' : 'Não foi possível ativar (permissão negada ou navegador sem suporte).', ok ? 'success' : 'warning');
      await renderPushAdminCard();
    });
    document.getElementById('btn-push-disable')?.addEventListener('click', async () => {
      await unsubscribePush();
      toast('🔕 Notificações desativadas neste dispositivo.', 'info');
      await renderPushAdminCard();
    });
    document.getElementById('btn-push-test')?.addEventListener('click', async () => {
      if (!currentUser?.username) return;
      const btn = document.getElementById('btn-push-test');
      btn.disabled = true; const orig = btn.textContent; btn.textContent = '⏳ Enviando…';
      const res = await sendPushToUser(currentUser.username, {
        title: '✅ Teste — Hygicare Lavanderia',
        body: 'Se você recebeu isto, as notificações push estão funcionando!',
        data: { screen: 'screen-admin' },
      });
      btn.disabled = false; btn.textContent = orig;
      if (res && res.sent > 0) {
        toast(`✅ Teste enviado para ${res.sent} dispositivo(s). Se não chegar em alguns segundos, o servidor (Vercel) pode não ter as chaves VAPID configuradas.`, 'success', 7000);
      } else if (res && res.sent === 0) {
        toast('⚠️ Você ainda não ativou notificações neste dispositivo — clique em "Ativar" acima antes de testar.', 'warning', 7000);
      } else {
        toast('❌ Falha ao enviar — confira se o servidor (Vercel) já tem VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY configuradas.', 'error', 7000);
      }
      await renderPushAdminCard();
    });

    // ── Card Lembrete Automático de Acesso (Admin) ──────────────
    // Config salva na aba Config (chave/valor), igual cor de processos etc.
    // O cron em /api/cron-push-reminder.js roda 1x por dia (servidor) e
    // decide sozinho se HOJE bate com a frequência configurada aqui.
    function _rmdDefaults() { return { enabled: false, frequency: 'monthly', weekday: 1, dayOfMonth: 1 }; }
    function _rmdToggleFreqFields() {
      const isWeekly = document.getElementById('rmd-frequency')?.value === 'weekly';
      const wf = document.getElementById('rmd-weekday-field');
      const mf = document.getElementById('rmd-dayofmonth-field');
      if (wf) wf.style.display = isWeekly ? '' : 'none';
      if (mf) mf.style.display = isWeekly ? 'none' : '';
    }
    document.getElementById('rmd-frequency')?.addEventListener('change', _rmdToggleFreqFields);

    async function renderPushReminderCard() {
      const enEl = document.getElementById('rmd-enabled');
      if (!enEl) return;
      let cfg = _rmdDefaults();
      let lastSent = '';
      try {
        const r = await fetch(`${gasApiUrl()}?sheet=Config`);
        if (r.ok) {
          const rows = (await r.json()).data || [];
          const cfgRow = rows.find(x => x.chave === 'hygicare_push_reminder_cfg');
          if (cfgRow && cfgRow.valor) { try { cfg = { ..._rmdDefaults(), ...JSON.parse(cfgRow.valor) }; } catch (e) {} }
          lastSent = rows.find(x => x.chave === 'hygicare_push_reminder_last_sent')?.valor || '';
        }
      } catch (e) { /* offline — mantém os campos com os valores padrão */ }

      enEl.checked = !!cfg.enabled;
      const freqEl = document.getElementById('rmd-frequency');
      if (freqEl) freqEl.value = cfg.frequency === 'weekly' ? 'weekly' : 'monthly';
      const wdEl = document.getElementById('rmd-weekday');
      if (wdEl) wdEl.value = String(cfg.weekday ?? 1);
      const domEl = document.getElementById('rmd-dayofmonth');
      if (domEl) domEl.value = String(cfg.dayOfMonth ?? 1);
      _rmdToggleFreqFields();

      const lastSentEl = document.getElementById('rmd-last-sent');
      if (lastSentEl) {
        lastSentEl.textContent = lastSent
          ? `Último envio automático: ${fmtDate(lastSent)}`
          : 'Ainda não foi enviado nenhum lembrete automático.';
      }
    }
    document.getElementById('btn-rmd-save')?.addEventListener('click', async () => {
      const btn = document.getElementById('btn-rmd-save');
      const msgEl = document.getElementById('rmd-save-msg');
      const cfg = {
        enabled: !!document.getElementById('rmd-enabled')?.checked,
        frequency: document.getElementById('rmd-frequency')?.value === 'weekly' ? 'weekly' : 'monthly',
        weekday: Number(document.getElementById('rmd-weekday')?.value || 1),
        dayOfMonth: Number(document.getElementById('rmd-dayofmonth')?.value || 1),
      };
      btn.disabled = true; const orig = btn.textContent; btn.textContent = '⏳ Salvando…';
      const ok = await callGAS('upsert', 'Config', { chave: 'hygicare_push_reminder_cfg', valor: JSON.stringify(cfg) });
      btn.disabled = false; btn.textContent = orig;
      if (msgEl) {
        msgEl.textContent = ok ? '✅ Configuração salva!' : '❌ Falha ao salvar — confira a conexão.';
        msgEl.style.color = ok ? 'var(--success-dark,#16a34a)' : 'var(--danger,#dc2626)';
      }
      if (ok) toast('🔔 Lembrete automático configurado!', 'success');
    });

    document.getElementById('btn-reset-proc-colors')?.addEventListener('click', () => {
      if (!_pcaClientId) return toast('Selecione um cliente primeiro.', 'warning');
      if (!confirm('Remover todos os grupos de processo deste cliente?')) return;
      _saveProcGroupsForClient(_pcaClientId, []);
      renderProcColorsAdmin();
      toast('Grupos deste cliente removidos.', 'info', 2500);
    });

    // Toggle período no formulário de registro
    document.getElementById('cfg-periodo-habilitado')?.addEventListener('change', function() {
      const val = String(this.checked);
      localStorage.setItem('hygicare_periodo_habilitado', val);
      callGAS('upsert', 'Config', { chave: 'hygicare_periodo_habilitado', valor: val });
      const endField = document.getElementById('prod-date-end-field');
      if (endField) endField.style.display = this.checked ? '' : 'none';
      toast(`Período ${this.checked ? 'habilitado — Data Início e Data Fim' : 'desabilitado — apenas Data de Início'}`, 'success', 3000);
    });

    // ---- Share modal ----
    const closeShareModal = () => {
      document.getElementById('modal-share').classList.add('hidden');
      _shareCtx = null;
    };

    document.getElementById('share-close')?.addEventListener('click', closeShareModal);
    document.getElementById('modal-share')?.addEventListener('click', e => {
      if (e.target === document.getElementById('modal-share')) closeShareModal();
    });

    function openNotifyEmail(to) {
      if (!to) return toast('Informe o e-mail do vendedor', 'error');
      const ctx = _shareCtx;
      if (!ctx) return;
      const { g } = ctx;
      const subject = `[Hygicare] Relatório disponível — ${g.clientName}`;
      const body = [
        'Olá,',
        '',
        'Um novo relatório operacional foi elaborado no sistema.',
        '',
        `Cliente: ${g.clientName}`,
        `Período: ${g.period}`,
        `Total lavado: ${g.totalKg || 0} kg`,
        `Gerado por: ${currentUser?.name || 'Sistema'}`,
        `Data: ${new Date().toLocaleString('pt-BR')}`,
        '',
        'Acesse o sistema para visualizar e salvar o PDF.',
        '',
        'Hygicare Lavanderia — Sistema de Gestão',
      ].join('\n');
      const mailto = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      window.open(mailto, '_blank');
      const statusEl = document.getElementById('share-status');
      if (statusEl) statusEl.textContent = `✅ E-mail aberto para ${to} — clique em Enviar no seu aplicativo`;
    }

    function buildShareText(g) {
      return [
        `📋 *Relatório Hygicare*`,
        ``,
        `👥 Cliente: ${g.clientName}`,
        `📅 Período: ${g.period}`,
        `⚖️ Total lavado: ${(g.totalKg || 0).toLocaleString('pt-BR', {minimumFractionDigits:2})} kg`,
        `👤 Gerado por: ${currentUser?.name || 'Sistema'}`,
        `🗓️ Data: ${new Date().toLocaleString('pt-BR')}`,
        ``,
        `Acesse o sistema para visualizar e salvar o PDF.`,
      ].join('\n');
    }

    document.getElementById('share-btn-seller')?.addEventListener('click', () => {
      const email = document.getElementById('share-email-seller').value.trim();
      openNotifyEmail(email);
    });

    document.getElementById('share-btn-whatsapp')?.addEventListener('click', () => {
      const ctx = _shareCtx;
      if (!ctx) return;
      const text = buildShareText(ctx.g);
      window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
      const statusEl = document.getElementById('share-status');
      if (statusEl) statusEl.textContent = '💬 WhatsApp aberto — escolha o contato para enviar';
    });

    document.getElementById('share-btn-print')?.addEventListener('click', () => {
      if (_shareCtx) window._printGroup(_shareCtx.safeKey);
    });

    // ---- Enviar relatório no corpo do e-mail (via GAS, sem PDF) ----
    document.getElementById('share-btn-email-body')?.addEventListener('click', async () => {
      const ctx = _shareCtx;
      if (!ctx) return;
      const { g } = ctx;
      const btn      = document.getElementById('share-btn-email-body');
      const statusEl = document.getElementById('share-status');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Enviando...'; }
      try {
        const senderEmail = currentUser?.email || '';
        const res = await callGAS('sendProductionReportBody', null, {
          clientName:  g.clientName,
          period:      g.period,
          totalKg:     g.totalKg,
          rows:        g.rows || [],
          senderName:  currentUser?.name || 'Usuário',
          senderEmail: senderEmail,
        });
        if (res !== false) {
          const to = res?.to || 'destinatário';
          if (statusEl) statusEl.textContent = `✅ E-mail enviado para ${to}`;
          toast('E-mail enviado com sucesso!', 'success');
        } else {
          if (statusEl) statusEl.textContent = '❌ Erro ao enviar — verifique a URL do GAS e o e-mail admin';
          toast('Erro ao enviar e-mail', 'error');
        }
      } catch(e) {
        if (statusEl) statusEl.textContent = '❌ Erro ao enviar';
        toast('Erro ao enviar e-mail', 'error');
      }
      if (btn) { btn.disabled = false; btn.innerHTML = '<span style="font-size:1.3rem">📧</span> Enviar no E-mail'; }
    });

    // ---- Salvar configurações de e-mails automáticos ----
    document.getElementById('btn-save-email-config')?.addEventListener('click', () => {
      const op     = document.getElementById('cfg-email-operational')?.checked     ?? false;
      const mis    = document.getElementById('cfg-email-missing')?.checked         ?? false;
      const vz     = document.getElementById('cfg-email-vazao')?.checked           ?? false;
      const tec    = document.getElementById('cfg-email-tecnico')?.value.trim()    || '';
      const opSel  = document.getElementById('cfg-email-op-sellers')?.checked      ?? false;
      const misSel = document.getElementById('cfg-email-missing-sellers')?.checked ?? false;
      const vzCl   = document.getElementById('cfg-email-vazao-clients')?.checked   ?? false;

      localStorage.setItem('email_monthly_operational', String(op));
      localStorage.setItem('email_monthly_missing',     String(mis));
      localStorage.setItem('email_monthly_vazao',       String(vz));
      localStorage.setItem('email_op_sellers',          String(opSel));
      localStorage.setItem('email_missing_sellers',     String(misSel));
      localStorage.setItem('email_vazao_clients',       String(vzCl));
      if (tec) localStorage.setItem('email_tecnico', tec);

      callGAS('upsert', 'Config', { chave: 'email_monthly_operational', valor: String(op)     });
      callGAS('upsert', 'Config', { chave: 'email_monthly_missing',     valor: String(mis)    });
      callGAS('upsert', 'Config', { chave: 'email_monthly_vazao',       valor: String(vz)     });
      callGAS('upsert', 'Config', { chave: 'email_op_sellers',          valor: String(opSel)  });
      callGAS('upsert', 'Config', { chave: 'email_missing_sellers',     valor: String(misSel) });
      callGAS('upsert', 'Config', { chave: 'email_vazao_clients',       valor: String(vzCl)   });
      if (tec) callGAS('upsert', 'Config', { chave: 'email_tecnico', valor: tec });

      const msg = document.getElementById('email-config-msg');
      if (msg) { msg.textContent = '✅ Configurações de e-mail salvas!'; setTimeout(() => msg.textContent = '', 3000); }
      toast('Configurações de e-mail salvas!', 'success');
    });

    // ---- Disparar e-mails agora ----
    async function dispararEmailAgora(action, btnId, label) {
      const btn = document.getElementById(btnId);
      const msg = document.getElementById('email-config-msg');
      if (btn) { btn.disabled = true; btn.textContent = '⏳ Enviando...'; }
      if (msg) msg.textContent = '';
      try {
        await callGAS(action, null, {});
        toast(`${label} enviado com sucesso!`, 'success');
        if (msg) { msg.textContent = `✅ ${label} enviado!`; setTimeout(() => msg.textContent = '', 4000); }
      } catch(e) {
        toast(`Erro ao enviar ${label}`, 'error');
        if (msg) { msg.textContent = `❌ Erro: ${e.message}`; setTimeout(() => msg.textContent = '', 6000); }
      }
      if (btn) { btn.disabled = false; btn.textContent = '🚀 Disparar Agora'; }
    }
    document.getElementById('btn-send-operational-now')?.addEventListener('click', () =>
      dispararEmailAgora('sendOperationalNow', 'btn-send-operational-now', 'Relatório Operacional'));
    document.getElementById('btn-send-missing-now')?.addEventListener('click', () =>
      dispararEmailAgora('sendMissingNow', 'btn-send-missing-now', 'Clientes sem Relatório'));
    document.getElementById('btn-send-vazao-now')?.addEventListener('click', () =>
      dispararEmailAgora('sendVazaoNow', 'btn-send-vazao-now', 'Relatório de Vazão'));

    // ---- Configurar disparo mensal — instrução manual (ScriptApp não funciona via web) ----
    document.getElementById('btn-setup-trigger')?.addEventListener('click', () => {
      const msg = document.getElementById('email-config-msg');
      if (msg) {
        msg.innerHTML =
          '⏰ <strong>Passo a passo para ativar o disparo mensal:</strong><br>'
        + '1. Abra o Apps Script → menu <strong>Acionadores</strong> (ícone de relógio ⏰ na barra lateral)<br>'
        + '2. Clique em <strong>+ Adicionar acionador</strong><br>'
        + '3. Função: <code>runMonthlyTrigger</code> · Tipo: <strong>Baseado em tempo → Temporizador mensal → Dia 1 → 8h–9h</strong><br>'
        + '4. Salvar → pronto, disparará todo dia 1 às 8h automaticamente.';
        msg.style.color = '#1d4ed8';
      }
    });

    // Aplicar permissões de acesso nos itens de navegação
    // Pode ser chamada múltiplas vezes (ex: após sync atualizar permissões)
    function applyNavPermissions() {
      if (!currentUser || currentUser.role === 'admin') return;

      const map = {
        clients:      'screen-clients',
        machines:     'screen-machines',
        processes:    'screen-processes',
        form:         'screen-form',
        reports:      'screen-reports',
        charts:       'screen-charts',
        vazao:        'screen-vazao',
        recipes:      'screen-recipes',
        client_notes: 'screen-client-notes',
        pdf_reports:  'screen-pdf-reports',
        users:        'screen-users',
      };

      // Primeiro restaura visibilidade de todos os itens do mapa (incluindo nav-admin)
      [...Object.values(map), 'screen-admin'].forEach(screenId => {
        const navId = 'nav-' + screenId.replace('screen-', '');
        document.getElementById(navId)?.style.removeProperty('display');
        document.querySelector(`.bnav-btn[data-target="${screenId}"]`)?.style.removeProperty('display');
        document.querySelector(`.drawer-item[data-target="${screenId}"]`)?.style.removeProperty('display');
      });

      // Consultor/Diretor nunca acessa o admin
      if (currentUser.role === 'consultor' || currentUser.role === 'diretor') {
        document.getElementById('nav-admin')?.style.setProperty('display', 'none');
        document.querySelector('.bnav-btn[data-target="screen-admin"]')?.style.setProperty('display', 'none');
        document.querySelector('.drawer-item[data-target="screen-admin"]')?.style.setProperty('display', 'none');
      }

      const permsStr = (currentUser.permissions || '').trim();
      if (!permsStr) return; // sem restrições = acesso total
      const allowed = new Set(permsStr.split(',').map(s => s.trim()).filter(Boolean));
      // Se permissions tem SOMENTE chaves de ação (sem chaves de tela), não oculta nav
      const screenKeys = new Set(Object.keys(map));
      const hasAnyScreenKey = [...allowed].some(p => screenKeys.has(p));
      if (!hasAnyScreenKey) return;
      Object.entries(map).forEach(([perm, screenId]) => {
        if (allowed.has(perm)) return;
        const navId = 'nav-' + screenId.replace('screen-', '');
        document.getElementById(navId)?.style.setProperty('display', 'none');
        document.querySelector(`.bnav-btn[data-target="${screenId}"]`)?.style.setProperty('display', 'none');
        document.querySelector(`.drawer-item[data-target="${screenId}"]`)?.style.setProperty('display', 'none');
      });
      // Atualiza visibilidade do FAB com permissões atualizadas
      const _fab = document.getElementById('fab-btn');
      if (_fab) {
        const _activeScreen = [...document.querySelectorAll('.screen')].find(s => !s.classList.contains('hidden'))?.id;
        _fab.classList.toggle('hidden',
          _activeScreen === 'screen-form' || _activeScreen === 'screen-home' || !canDo('send_record')
        );
      }
    }
    applyNavPermissions();

    // Setar active inicial
    document.getElementById('nav-clients').classList.add('active');

    // --- ELEMENTOS FORM ---
    const formClientCard   = document.getElementById('form-client-card');
    const formMachineCard  = document.getElementById('form-machine-card');
    const formProcessCard  = document.getElementById('form-process-card');
    const formClient   = document.getElementById('form-client');
    const formMachine  = document.getElementById('form-machine');
    const formProcess  = document.getElementById('form-process');
    const machineClientSelect  = document.getElementById('machine-client-select');
    const processMachineSelect = document.getElementById('process-machine-select');
    const prodClientSelect     = document.getElementById('prod-client-select');
    const reportClientSelect   = document.getElementById('filter-client-records');
    const editClientIdField   = document.getElementById('edit-client-id');
    const editMachineIdField  = document.getElementById('edit-machine-id');
    const editProcessIdField  = document.getElementById('edit-process-id');

    // Abrir formulários
    document.getElementById('btn-new-client').onclick = () => {
      if (!canDo('create_client')) return toast('Sem permissão para criar clientes.', 'error');
      editClientIdField.value = '';
      document.getElementById('form-client-title').textContent = 'Novo Cliente';
      formClient.reset();
      document.getElementById('cod-financeiro-row').classList.toggle('hidden', currentUser?.role !== 'admin');
      formClientCard.classList.remove('hidden');
    };
    function _machineRowHtml(name = '', capacity = '') {
      return `<div class="multi-form-row">
        <div class="form-field" style="flex:2;margin:0"><label>Nome da Máquina *</label><input class="form-input mach-name" placeholder="Ex: Lavadora Industrial 1" value="${name}" required /></div>
        <div class="form-field" style="flex:0 0 110px;margin:0"><label>Cap. (kg) *</label><input class="form-input mach-cap" type="number" step="0.01" placeholder="50" value="${capacity}" required /></div>
        <button type="button" class="btn-rm-row" title="Remover">×</button>
      </div>`;
    }
    function _processRowHtml(name = '', capacity = '') {
      return `<div class="multi-form-row">
        <div class="form-field" style="flex:2;margin:0"><label>Nome do Processo *</label><input class="form-input proc-name" placeholder="Ex: Lavagem Pesada" value="${name}" required /></div>
        <div class="form-field" style="flex:0 0 120px;margin:0"><label>Cap. específica (kg)</label><input class="form-input proc-cap" type="number" step="0.01" placeholder="Opcional" value="${capacity}" /></div>
        <button type="button" class="btn-rm-row" title="Remover">×</button>
      </div>`;
    }

    document.getElementById('btn-new-machine').onclick = () => {
      if (!canDo('create_machine')) return toast('Sem permissão para criar máquinas.', 'error');
      editMachineIdField.value = '';
      document.getElementById('form-machine-title').textContent = 'Nova Máquina';
      machineClientSelect.value = '';
      document.getElementById('machine-rows').innerHTML = _machineRowHtml();
      document.getElementById('machine-add-row-wrap').style.display = '';
      formMachineCard.classList.remove('hidden');
    };
    document.getElementById('btn-new-process').onclick = () => {
      if (!canDo('create_process')) return toast('Sem permissão para criar processos.', 'error');
      editProcessIdField.value = '';
      document.getElementById('form-process-title').textContent = 'Novo Processo';
      processMachineSelect.value = '';
      document.getElementById('process-rows').innerHTML = _processRowHtml();
      document.getElementById('process-add-row-wrap').style.display = '';
      const cpWrap = document.getElementById('process-copy-all-wrap');
      if (cpWrap) { cpWrap.style.display = ''; document.getElementById('process-copy-all').checked = false; }
      formProcessCard.classList.remove('hidden');
    };

    document.getElementById('btn-add-machine-row')?.addEventListener('click', () => {
      document.getElementById('machine-rows').insertAdjacentHTML('beforeend', _machineRowHtml());
    });
    document.getElementById('btn-add-process-row')?.addEventListener('click', () => {
      document.getElementById('process-rows').insertAdjacentHTML('beforeend', _processRowHtml());
    });
    document.getElementById('machine-rows')?.addEventListener('click', e => {
      if (e.target.classList.contains('btn-rm-row')) {
        const rows = document.querySelectorAll('#machine-rows .multi-form-row');
        if (rows.length > 1) e.target.closest('.multi-form-row').remove();
      }
    });
    document.getElementById('process-rows')?.addEventListener('click', e => {
      if (e.target.classList.contains('btn-rm-row')) {
        const rows = document.querySelectorAll('#process-rows .multi-form-row');
        if (rows.length > 1) e.target.closest('.multi-form-row').remove();
      }
    });

    // Fechar formulários
    const closePanel = (panel, form) => { panel.classList.add('hidden'); form.reset(); };
    document.getElementById('btn-close-client').onclick  = () => closePanel(formClientCard, formClient);
    document.getElementById('btn-close-machine').onclick = () => closePanel(formMachineCard, formMachine);
    document.getElementById('btn-close-process').onclick = () => closePanel(formProcessCard, formProcess);
    document.querySelectorAll('.btn-cancel-client').forEach(b => b.onclick = () => closePanel(formClientCard, formClient));
    document.querySelectorAll('.btn-cancel-machine').forEach(b => b.onclick = () => closePanel(formMachineCard, formMachine));
    document.querySelectorAll('.btn-cancel-process').forEach(b => b.onclick = () => closePanel(formProcessCard, formProcess));

    // --- SELECTS ---
    await refreshClientsSelects();

    // =====================================================
    // BOTÃO 🔄 ATUALIZAR — economia de API
    // =====================================================

    // Mapa de sheets individuais — definido ANTES do sync silencioso para evitar TDZ
    const SHEET_MAP = {
      clients:       { sheet: SHEETS.CLIENTS,       store: 'clients',       label: 'clientes'        },
      machines:      { sheet: SHEETS.MACHINES,      store: 'machines',      label: 'máquinas'        },
      processes:     { sheet: SHEETS.PROCESSES,     store: 'processes',     label: 'processos'       },
      records:       { sheet: SHEETS.RECORDS,       store: 'records',       label: 'registros'       },
      users:         { sheet: SHEETS.USERS,         store: 'users',         label: 'usuários'        },
      vazoes:          { sheet: SHEETS.VAZOES,          store: 'vazoes',          label: 'vazões'           },
      vazao_records:   { sheet: SHEETS.VAZAO_RECORDS,   store: 'vazao_records',   label: 'leituras vazão'   },
      recipes:         { sheet: SHEETS.RECIPES,         store: 'recipes',         label: 'receitas'         },
      recipe_products: { sheet: SHEETS.RECIPE_PRODUCTS, store: 'recipe_products', label: 'produtos receita' },
      client_notes:    { sheet: SHEETS.CLIENT_NOTES,    store: 'client_notes',    label: 'histórico clientes' },
      visits:          { sheet: SHEETS.VISITS,          store: 'visits',          label: 'visitas'            },
      financeiro:      { sheet: SHEETS.FINANCEIRO,      store: 'financeiro',      label: 'financeiro'         },
      // equipamentos NÃO entra no SHEET_MAP: a planilha recebe apenas resumo/backup,
      // o IDB é a fonte de verdade (guarda array de items + fotos base64).
    };

    // Sync silencioso na inicialização — preenche IndexedDB a partir do GAS
    // sem exibir diálogos de confirmação, para que dados apareçam automaticamente.
    (async () => {
      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return;
      if (!navigator.onLine) return;
      if (_fullSyncRunning) return;
      try {
        // Usa lastFullSyncTime: sync parcial (só usuários) não bloqueia o sync completo
        const lastFullSync = localStorage.getItem('lastFullSyncTime');
        const secsAgo = lastFullSync ? (Date.now() - new Date(lastFullSync).getTime()) / 1000 : Infinity;
        if (secsAgo < 30) return;

        _fullSyncRunning = true;
        const results = await Promise.allSettled(
          Object.values(SHEET_MAP).map(s =>
            fetch(`${gasApiUrl()}?sheet=${s.sheet}`)
              .then(r => r.ok ? r.json() : Promise.reject())
              .then(res => ({ store: s.store, items: res.data || [] }))
          )
        );

        for (const r of results) {
          if (r.status !== 'fulfilled') continue;
          const { store, items } = r.value;
          if (store === 'users' || store === 'client_notes' || store === 'visits' || items.length > 0) {
            await saveToStore(store, items);
          }
        }

        localStorage.setItem('lastSyncTime', new Date().toISOString());
        localStorage.setItem('lastFullSyncTime', new Date().toISOString());
        await syncAdminConfig();

        // Atualiza currentUser com dados frescos do banco (permissões, sellerName, etc.)
        if (currentUser) {
          const _freshUsers = await _originalGetAll('users');
          const _me = _freshUsers.find(u => u.username === currentUser.username);
          if (_me) {
            currentUser.sellers_access = _me.sellers_access || '';
            currentUser.permissions    = _me.permissions    || '';
            currentUser.manager        = _me.manager        || '';
            currentUser.sellerName     = _me.sellerName     || _me.name || '';
            localStorage.setItem('lavanderia_session', JSON.stringify(currentUser));
            applyNavPermissions();
          }
        }

        await refreshClientsSelects();
        await renderClientsList();
        await renderMachinesList();
        await renderProcessesList();
        await refreshReportClientFilter();
        await renderRecordsList();
        if (!document.getElementById('screen-home')?.classList.contains('hidden')) {
          await initHomeScreen();
        }
        await updateSyncStatus();
        // Busca configuração de manutenção do GAS e aplica para todos os usuários
        try {
          const cfgRes = await fetch(`${gasApiUrl()}?sheet=${SHEETS.APP_CONFIG}`);
          if (cfgRes.ok) {
            const cfgJson = await cfgRes.json();
            const maintRow = (cfgJson.data || []).find(r => r.key === 'maintenance');
            if (maintRow) {
              const cfg = { active: String(maintRow.active) === '1', message: maintRow.message || '', since: null };
              localStorage.setItem('hygicare_maintenance', JSON.stringify(cfg));
              _applyMaintenanceMode();
            }
          }
        } catch { /* falha silenciosa */ }

        toast('✅ Dados sincronizados automaticamente!', 'success', 3000);
        const dbUsers = await _originalGetAll('users');
        dbUsers.forEach(du => {
          if (!du.username) return;
          const idx = window.USERS.findIndex(u => u.username === du.username);
          const mapped = { username: du.username, password: du.password,
            role: du.role || 'vendedor', name: du.name, sellerName: du.sellerName || du.name };
          if (idx >= 0) window.USERS[idx] = mapped; else window.USERS.push(mapped);
        });
        localStorage.setItem('hygicare_users', JSON.stringify(dbUsers));
      } catch(e) { /* falha silenciosa — usuário pode sincronizar manualmente */ }
      finally { _fullSyncRunning = false; }
    })();

    async function doRefresh(target = 'all', skipConfirm = false) {
      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        return toast('Configure a URL do Google Apps Script no Painel Admin!', 'warning');
      }

      const isAll = target === 'all';
      const labelTarget = isAll ? 'Todos os dados' : (SHEET_MAP[target]?.label || target);

      if (isAll && _fullSyncRunning) {
        return toast('Sincronização já em andamento...', 'info', 2000);
      }

      if (isAll && !skipConfirm) {
        const ok = await confirmAction('Buscar dados atualizados do Google Sheets?\nIsso consome uma chamada de API.', '🔄 Atualizar', false);
        if (!ok) return;
      }

      if (isAll) _fullSyncRunning = true;

      const btn = document.getElementById('btn-refresh-data');
      btn.disabled = true;
      btn.textContent = '⏳ Buscando...';

      try {
        let sheetsToFetch = isAll ? Object.values(SHEET_MAP) : [SHEET_MAP[target]];
        const results = await Promise.allSettled(
          sheetsToFetch.map(s =>
            fetch(`${gasApiUrl()}?sheet=${s.sheet}`)
              .then(r => r.ok ? r.json() : Promise.reject(`HTTP ${r.status}`))
              .then(res => res.data || [])
          )
        );

        let imported = 0;
        for (let i = 0; i < sheetsToFetch.length; i++) {
          const { store, label } = sheetsToFetch[i];
          const result = results[i];
          if (result.status === 'fulfilled') {
            const items = Array.isArray(result.value) ? result.value : [];
            if (store === 'users' || store === 'client_notes' || items.length > 0) {
              const saved = await saveToStore(store, items);
              imported += saved;
            }
          } else {
            toast(`Erro ao buscar ${label}`, 'error');
          }
        }

        localStorage.setItem('lastSyncTime', new Date().toISOString());
        if (isAll) localStorage.setItem('lastFullSyncTime', new Date().toISOString());
        if (isAll) await syncAdminConfig();

        // Re-renderizar telas conforme o que foi atualizado
        const updated = isAll ? Object.keys(SHEET_MAP) : [target];

        // Atualizar currentUser ANTES dos re-renders para que canDo() use permissões corretas
        if ((updated.includes('users') || isAll) && currentUser) {
          const _freshUsers = await dbGetAll_raw('users');
          const _me = _freshUsers.find(u => u.username === currentUser.username);
          if (_me) {
            currentUser.sellers_access = _me.sellers_access || '';
            currentUser.permissions    = _me.permissions    || '';
            currentUser.manager        = _me.manager        || '';
            currentUser.sellerName     = _me.sellerName     || _me.name || '';
            localStorage.setItem('lavanderia_session', JSON.stringify(currentUser));
            // Re-aplica restrições de nav com as permissões atualizadas
            applyNavPermissions();
          }
        }

        if (updated.includes('clients') || updated.includes('machines') || updated.includes('processes') || isAll) {
          await refreshClientsSelects();
          await renderClientsList();
          await renderMachinesList();
          await renderProcessesList();
          await refreshReportClientFilter();
        }
        if (updated.includes('records') || isAll) {
          await renderRecordsList();
          // Atualiza KPIs da home se estiver visível
          if (!document.getElementById('screen-home')?.classList.contains('hidden')) {
            await initHomeScreen();
          }
        }
        if (updated.includes('users') || isAll) {
          const allDbUsers = await dbGetAll_raw('users');
          localStorage.setItem('hygicare_users', JSON.stringify(allDbUsers));
          // Reconstruir window.USERS do zero para refletir remoções
          window.USERS = window.USERS.filter(u => allDbUsers.some(du => du.username === u.username));
          allDbUsers.forEach(du => {
            if (!du.username) return;
            const idx = window.USERS.findIndex(u => u.username === du.username);
            const mapped = { username: du.username, password: du.password,
              role: du.role || 'vendedor', name: du.name, sellerName: du.sellerName || du.name };
            if (idx >= 0) window.USERS[idx] = mapped; else window.USERS.push(mapped);
          });
          // currentUser já foi atualizado antes dos re-renders acima
          refreshSellerSelect();
          await renderUsersList();
        }
        if (updated.includes('recipes') || updated.includes('recipe_products') || isAll) {
          await renderRecipesList();
          await updateRecipeBadge();
        }
        if ((updated.includes('client_notes') || isAll) && !document.getElementById('screen-client-notes')?.classList.contains('hidden')) {
          await renderClientNotesList();
        }
        if (updated.includes('financeiro') || isAll) {
          await refreshFinanceiroFilters();
          const finScreen = document.getElementById('screen-financeiro');
          if (!finScreen?.classList.contains('hidden')) {
            const activeTab = document.querySelector('#fin-tabs .qf-btn.active')?.dataset?.finTab;
            if (activeTab === 'view')          await renderFinanceiroView();
            else if (activeTab === 'cross')    await renderFinanceiroCruzamento();
            else if (activeTab === 'evolucao') await renderFinanceiroEvolucao();
            else if (activeTab === 'ranking')  await renderFinanceiroRanking();
            else if (activeTab === 'upload') {
              // Após sync: se agora há dados, vai direto para Dados
              const finRows = await dbGetAll_raw('financeiro');
              if (finRows.length > 0) _switchFinTab('view');
            }
          }
        }
        await updateSyncStatus();

        // Sincroniza configuração de manutenção do GAS
        if (isAll) {
          try {
            const cfgRes = await fetch(`${gasApiUrl()}?sheet=${SHEETS.APP_CONFIG}`);
            if (cfgRes.ok) {
              const cfgJson = await cfgRes.json();
              const maintRow = (cfgJson.data || []).find(r => r.key === 'maintenance');
              if (maintRow) {
                const cfg = { active: String(maintRow.active) === '1', message: maintRow.message || '', since: null };
                localStorage.setItem('hygicare_maintenance', JSON.stringify(cfg));
                _applyMaintenanceMode();
              }
            }
          } catch { /* falha silenciosa */ }
        }

        toast(`✅ "${labelTarget}" atualizado(s)! (${imported} registro(s))`, 'success');

      } catch (err) {
        console.error('❌ Erro no Atualizar:', err);
        const msg = err instanceof TypeError ? '❌ Sem conexão com a internet.' : `❌ Erro: ${err.message || err}`;
        toast(msg, 'error', 6000);
      } finally {
        if (isAll) _fullSyncRunning = false;
        btn.disabled = false;
        btn.textContent = '🔄 Atualizar';
      }
    }

    // Botão principal — atualiza tudo
    document.getElementById('btn-refresh-data').addEventListener('click', () => doRefresh('all'));

    // Botão de atualizar versão do app
    document.getElementById('btn-force-sw-update')?.addEventListener('click', () => {
      if (window._pendingSW) {
        toast('⏳ Aplicando atualização…', 'info', 2000);
        window._pendingSW.postMessage({ type: 'SKIP_WAITING' });
      } else {
        _forceSwUpdate();
      }
    });

    // Barra de nova versão
    document.getElementById('btn-update-now')?.addEventListener('click', () => {
      if (window._pendingSW) {
        window._pendingSW.postMessage({ type: 'SKIP_WAITING' });
      } else {
        _forceSwUpdate();
      }
    });
    document.getElementById('btn-update-bar-dismiss')?.addEventListener('click', () => {
      document.getElementById('update-bar').style.display = 'none';
    });
    document.getElementById('btn-force-sw-update-home')?.addEventListener('click', () => {
      document.getElementById('btn-force-sw-update')?.click();
    });

    async function _forceSwUpdate() {
      toast('⏳ Limpando cache e atualizando app…', 'info', 3000);
      try {
        // Limpar todos os caches do SW
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
        // Forçar o SW a buscar nova versão
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.update();
            // Se houver waiting SW, manda skipWaiting
            if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
        }
      } catch(e) { /* ignora erros de cache */ }
      // Recarrega a página para pegar o novo SW
      window.location.reload(true);
    }

    // =====================================================
    // HELPERS DE NORMALIZAÇÃO E PERSISTÊNCIA
    // =====================================================
    function normalizeItem(item) {
      const n = { ...item };
      ['id', 'client_id', 'machine_id', 'process_id'].forEach(f => {
        if (n[f] !== undefined && n[f] !== null && n[f] !== '') {
          const num = Number(n[f]);
          if (!isNaN(num)) n[f] = num;
        }
      });
      if (typeof n.active     === 'string') n.active      = n.active     === '' ? true  : (n.active     === 'TRUE' || n.active     === 'true');
      if (typeof n.send_client === 'string') n.send_client = n.send_client === 'TRUE' || n.send_client === 'true';
      if (typeof n.send_seller === 'string') n.send_seller = n.send_seller === 'TRUE' || n.send_seller === 'true';
      if (typeof n.vazao_only  === 'string') n.vazao_only  = n.vazao_only  === 'TRUE' || n.vazao_only  === 'true';
      if (typeof n.no_reports  === 'string') n.no_reports  = n.no_reports  === 'TRUE' || n.no_reports  === 'true';
      if (n.capacity !== undefined && n.capacity !== '') n.capacity = parseFloat(n.capacity) || 0;
      if (n.executed !== undefined && n.executed !== '')  n.executed = parseFloat(n.executed) || 0;
      if (n.canceled !== undefined && n.canceled !== '')  n.canceled = parseFloat(n.canceled) || 0;
      if (n.total    !== undefined && n.total    !== '')  n.total    = parseFloat(n.total)    || 0;
      return n;
    }

    async function saveToStore(storeName, items) {
      if (storeName === 'recipes') {
        const existing = await dbGetAll_raw('recipes');
        const snapById = new Map(existing.map(r => [Number(r.id), r]));
        const gasIds = new Set(items.map(item => Number(item.id)));
        await clearStore('recipes');
        let saved = 0;
        for (const item of items) {
          try {
            const n = normalizeItem(item);
            const old = snapById.get(Number(n.id));
            // Preservar campos do novo schema que o GAS pode não ter ainda (migração)
            if (old?.replaces_id && !n.replaces_id) n.replaces_id = old.replaces_id;
            if (old?.name        && !n.name)        n.name         = old.name;
            if (old?.version     && !n.version)     n.version      = old.version;
            if (old?.all_machines != null && (n.all_machines == null || n.all_machines === '')) n.all_machines = old.all_machines;
            if (old?.machine_info && !n.machine_info) n.machine_info = old.machine_info;
            await dbPut('recipes', n);
            saved++;
          } catch (err) { console.warn('⚠️ Erro ao salvar recipe:', err, item); }
        }
        // Preservar receitas pendentes locais que ainda não chegaram ao GAS
        for (const local of existing) {
          if (!gasIds.has(Number(local.id)) && local.status === 'pending') {
            try { await dbPut('recipes', local); saved++; } catch (_) {}
          }
        }
        return saved;
      }

      // Para users: sincronização completa com a planilha
      // — atualiza existentes, adiciona novos e REMOVE os que não estão mais na planilha
      if (storeName === 'users') {
        let saved = 0;
        const existing = await _originalGetAll('users');
        const sheetUsernames = items.map(i => (i.username || '').toLowerCase()).filter(Boolean);

        // Remover locais que não estão mais na planilha
        for (const local of existing) {
          if (local.username && !sheetUsernames.includes(local.username.toLowerCase())) {
            await dbDelete('users', local.id);
          }
        }

        // Upsert dos que vieram da planilha
        for (const item of items) {
          const n = normalizeItem(item);
          const local = existing.find(u => (u.username || '').toLowerCase() === (n.username || '').toLowerCase());
          try {
            if (local) { await dbPut('users', { ...local, ...n, id: local.id }); }
            else        { await dbAdd('users', n); }
            saved++;
          } catch (err) { console.warn('⚠️ Erro ao salvar user:', err, n); }
        }
        return saved;
      }
      // Para records: preservar price_kg local se o GAS não devolver o campo
      // (enquanto a coluna price_kg não existir na planilha)
      if (storeName === 'records') {
        const existingRecs = await _originalGetAll('records');
        const localByIdRec = new Map(existingRecs.map(r => [Number(r.id), r]));
        await clearStore('records');
        let saved = 0;
        for (const item of items) {
          const n = normalizeItem(item);
          const local = localByIdRec.get(Number(n.id));
          if (local?.price_kg && !n.price_kg) n.price_kg = local.price_kg;
          try { await dbPut('records', n); saved++; }
          catch (err) { console.warn('⚠️ Erro ao salvar record:', err, n); }
        }
        return saved;
      }

      // Para visits: preservar rascunhos locais e fotos (que não vão pra planilha)
      if (storeName === 'visits') {
        const existing = await _originalGetAll('visits');
        const localById = new Map(existing.map(v => [String(v.id), v]));
        const gasIds = new Set(items.map(i => String(i.id)));
        await clearStore('visits');
        let saved = 0;
        for (const item of items) {
          try {
            const n = normalizeItem(item);
            n.signed = n.signed === true || n.signed === 'TRUE' || n.signed === 'true' || n.signed === 1 || n.signed === '1';
            const old = localById.get(String(n.id));
            // só herda campos locais se for REALMENTE a mesma visita (mesmo cliente + data)
            const sameVisit = old && Number(old.client_id) === Number(n.client_id) &&
              String(old.date).slice(0,10) === String(n.date).slice(0,10);
            if (sameVisit) {
              if ((/"data:/.test(old.photos || '') || (old.photos && !n.photos))) n.photos = old.photos;
              if (old.tech_signature_img && !n.tech_signature_img) n.tech_signature_img = old.tech_signature_img;
              if (old.signature_img && !n.signature_img)     n.signature_img = old.signature_img;
            }
            await dbPut('visits', n); saved++;
          }
          catch (err) { console.warn('⚠️ Erro ao salvar visit:', err, item); }
        }
        for (const local of existing) {
          if (!gasIds.has(String(local.id)) && local.gas_synced === false) {
            try { await dbPut('visits', local); saved++; } catch (_) {}
          }
        }
        return saved;
      }

      await clearStore(storeName);
      let saved = 0;
      for (const item of items) {
        try { await dbPut(storeName, normalizeItem(item)); saved++; }
        catch (err) { console.warn(`⚠️ Erro ao salvar em ${storeName}:`, err, item); }
      }
      return saved;
    }

    // Índice sheet → entry de SHEET_MAP (para o post-save sync)
    const SHEET_MAP_BY_SHEET = Object.fromEntries(
      Object.values(SHEET_MAP).map(e => [e.sheet, e])
    );

    // Sync pontual de um único store após write no GAS
    const _postSaveTimers = {};

    // Re-renderiza a tela aberta que depende do store recém-sincronizado,
    // para o app "atualizar sozinho" após salvar / editar / excluir.
    const _visible = id => { const el = document.getElementById(id); return el && !el.classList.contains('hidden'); };
    // não re-renderizar por baixo do usuário enquanto ele digita numa tela
    const _screenHasFocus = id => {
      const s = document.getElementById(id), a = document.activeElement;
      return !!(s && a && s.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    };
    async function _rerenderVisibleForStore(store) {
      if (_saving) return;                       // não mexer durante um salvamento em curso
      if (document.getElementById('_report-overlay')) return;
      const ok = id => _visible(id) && !_screenHasFocus(id);
      try {
        switch (store) {
          case 'clients':
            if (ok('screen-clients')) { await renderClientsList(); await refreshSellerSelect(); }
            break;
          case 'machines':
            if (ok('screen-machines')) await renderMachinesList();
            break;
          case 'processes':
            if (ok('screen-processes')) await renderProcessesList();
            break;
          case 'records':
            if (ok('screen-reports')) await renderRecordsList();
            if (ok('screen-charts'))  await renderCharts();
            break;
          case 'users':
            if (ok('screen-users')) await renderUsersList();
            break;
          case 'vazoes':
          case 'vazao_records':
            if (ok('screen-vazao')) {
              await renderVazaoHistory();
              const cid = Number(document.getElementById('vazao-client')?.value || 0);
              if (cid) await renderVazaoLocalHistory(cid);
            }
            break;
          case 'recipes':
          case 'recipe_products':
            if (ok('screen-recipes')) { await renderRecipesList(); await updateRecipeBadge(); }
            break;
          case 'client_notes':
            if (ok('screen-client-notes')) await renderClientNotesList();
            break;
          case 'visits':
            if (ok('screen-client-notes')) await renderVisitsList();
            break;
          case 'financeiro':
            if (ok('screen-financeiro')) await renderFinanceiroView();
            break;
        }
      } catch (e) { /* re-render best-effort */ }
    }

    async function _syncStoreFromSheet(sheetName) {
      const entry = SHEET_MAP_BY_SHEET[sheetName];
      if (!entry) return;
      if (!navigator.onLine || !CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return;
      try {
        const r = await fetch(`${gasApiUrl()}?sheet=${sheetName}`);
        if (!r.ok) return;
        const items = (await r.json()).data || [];
        if (items.length > 0) await saveToStore(entry.store, items);
        await _rerenderVisibleForStore(entry.store);
      } catch(e) { /* falha silenciosa */ }
    }
    function _scheduleSyncAfterSave(sheetName) {
      clearTimeout(_postSaveTimers[sheetName]);
      // 2s de delay: dá tempo ao GAS de persistir na planilha antes de re-buscar
      _postSaveTimers[sheetName] = setTimeout(() => _syncStoreFromSheet(sheetName), 2000);
    }


    async function callGAS(action, sheetName, data, id) {
      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return false;
      if (!navigator.onLine) return false;
      try {
        const payload = { action, sheet: sheetName };
        if (data !== undefined && data !== null) payload.data = data;
        if (id  !== undefined) payload.id = id;
        const r = await fetch(gasApiUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ payload: JSON.stringify(payload) })
        });
        if (!r.ok) { console.warn(`GAS ${action} falhou [${r.status}]`); return false; }
        const res = await r.json();
        if (res.status !== 'ok') { console.warn('GAS error:', res.error); return false; }
        addApiCount(1, 'write');
        // Após write bem-sucedido, re-sincroniza o store afetado com a planilha
        if (['insert', 'update', 'delete'].includes(action) && sheetName !== 'Config') {
          _scheduleSyncAfterSave(sheetName);
        }
        return res.data || true;
      } catch (e) { console.warn('callGAS error:', e); return false; }
    }

    const postToSheetDB  = (sheet, data)     => callGAS('insert', sheet, data);
    const patchSheetDB   = (sheet, id, data) => callGAS('update', sheet, data, id);
    const deleteSheetDB  = (sheet, id)       => callGAS('delete', sheet, null, id);

    // Busca configurações de admin (grupos de cores, período) da aba Config
    // e aplica no localStorage — propaga para todos os usuários no próximo sync.
    async function syncAdminConfig() {
      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return;
      if (!navigator.onLine) return;
      try {
        const r = await fetch(`${gasApiUrl()}?sheet=Config`);
        if (!r.ok) return;
        const res = await r.json();
        addApiCount(1, 'read');
        const rows = res.data || [];
        const managed = ['hygicare_proc_groups', 'hygicare_note_types', 'hygicare_visit_checklist', 'hygicare_periodo_habilitado', 'hygicare_cfg_sync_interval', 'notification_email', 'hygicare_cfg_alert_days',
          'hygicare_cfg_selastic_threshold', 'hygicare_cfg_selastic_direction',
          'hygicare_logo_b64', 'pdf_color', 'pdf_company_name', 'pdf_company_subtitle', 'pdf_footer_text',
          'hygicare_machine_order', 'hygicare_process_order',
          'email_monthly_operational', 'email_monthly_missing', 'email_monthly_vazao', 'email_tecnico',
          'email_op_sellers', 'email_missing_sellers', 'email_vazao_clients'];
        rows.forEach(row => {
          const key = String(row.chave);
          if (managed.includes(key) && row.valor !== undefined && row.valor !== null) {
            if (row.valor === '') {
              localStorage.removeItem(key);
              if (key === 'notification_email') localStorage.removeItem('hygicare_cfg_notify_email');
            } else {
              localStorage.setItem(key, String(row.valor));
              if (key === 'hygicare_cfg_sync_interval') {
                const v = parseInt(row.valor);
                if (!isNaN(v) && v > 0) CONFIG.SYNC_INTERVAL_HOURS = v;
              }
              if (key === 'notification_email') {
                localStorage.setItem('hygicare_cfg_notify_email', String(row.valor));
              }
            }
          }
        });
      } catch(e) { /* silencioso — não bloqueia a experiência */ }
    }


    // =====================================================
    formClient.addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const data = Object.fromEntries(new FormData(formClient).entries());
      data.active      = !!data.active;
      data.send_client = !!data.send_client;
      data.send_seller = !!data.send_seller;
      data.vazao_only  = !!data.vazao_only;
      data.no_reports  = !!data.no_reports;

      const editId = editClientIdField.value ? Number(editClientIdField.value) : null;
      const submitBtn = formClient.querySelector('button[type="submit"]');
      setSaving(true, submitBtn);
      try {
        let id;
        if (editId) {
          // EDITAR — preserva created_at original
          const existing = (await dbGetAll_raw('clients')).find(c => Number(c.id) === editId);
          data.id = editId;
          data.created_at = existing?.created_at || new Date().toISOString();
          await dbPut('clients', data);
          const ok = await patchSheetDB(SHEETS.CLIENTS, editId, data);
          toast(ok ? 'Cliente atualizado e sincronizado!' : 'Cliente atualizado localmente (sync pendente)', ok ? 'success' : 'warning');
          id = editId;
        } else {
          // NOVO
          data.created_at = new Date().toISOString();
          id = await dbAdd('clients', data);
          data.id = id;
          const ok = await postToSheetDB(SHEETS.CLIENTS, data);
          toast(ok ? 'Cliente salvo e sincronizado!' : 'Cliente salvo localmente (sync pendente)', ok ? 'success' : 'warning');
        }

        await refreshClientsSelects();
        await renderClientsList();
        await updateSyncStatus();
        closePanel(formClientCard, formClient);

      } catch (err) {
        console.error(err);
        toast('Erro ao salvar cliente: ' + err.message, 'error');
      } finally {
        setSaving(false, submitBtn);
      }
    });

    // =====================================================
    // FORMULÁRIO — MÁQUINAS
    // =====================================================
    formMachine.addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const clientId = Number(machineClientSelect.value);
      if (!clientId) return toast('Selecione um cliente', 'warning');

      const editId = editMachineIdField.value ? Number(editMachineIdField.value) : null;
      const submitBtn = formMachine.querySelector('button[type="submit"]');

      // Para criação: pergunta sobre bombas ANTES de salvar
      let _vazaoBombas = null;
      if (!editId) {
        _vazaoBombas = await _vazaoPrompt(1);
      }

      setSaving(true, submitBtn);
      try {
        if (editId) {
          // Edição: usa a linha única (input.mach-name / mach-cap)
          const row = document.querySelector('#machine-rows .multi-form-row');
          const data = { id: editId, client_id: clientId,
            name: row.querySelector('.mach-name').value.trim(),
            capacity: parseFloat(row.querySelector('.mach-cap').value) || 0 };
          const existing = (await dbGetAll_raw('machines')).find(m => Number(m.id) === editId);
          data.created_at = existing?.created_at || new Date().toISOString();
          await dbPut('machines', data);
          const ok = await patchSheetDB(SHEETS.MACHINES, editId, data);
          toast(ok ? 'Máquina atualizada e sincronizada!' : 'Máquina atualizada localmente', ok ? 'success' : 'warning');
        } else {
          // Criação: itera todas as linhas
          const rows = [...document.querySelectorAll('#machine-rows .multi-form-row')];
          const allClients = await dbGetAll_raw('clients');
          const c = allClients.find(c => Number(c.id) === Number(clientId));
          let saved = 0;
          const _savedMachines = [];
          const _createdAt = new Date().toISOString();
          const allMachineRecords = [];
          for (const row of rows) {
            const name = row.querySelector('.mach-name').value.trim();
            if (!name) continue;
            const data = { client_id: clientId, name,
              capacity: parseFloat(row.querySelector('.mach-cap').value) || 0,
              created_at: _createdAt };
            const id = await dbAdd('machines', data);
            data.id = id;
            allMachineRecords.push(data);
            _savedMachines.push({ id, name });
            saved++;
          }
          if (allMachineRecords.length > 0) {
            await callGAS('insert', SHEETS.MACHINES, allMachineRecords);
            notifyEmail('nova_maquina', { name: allMachineRecords.map(m => m.name).join(', '), clientName: c?.name || '' });
          }
          toast(saved > 1 ? `${saved} máquinas salvas!` : 'Máquina salva!', 'success');

          if (_vazaoBombas && _savedMachines.length > 0) {
            const allBombaRecords = [];
            for (const { id: mid } of _savedMachines) {
              for (let i = 1; i <= _vazaoBombas; i++) {
                const vd = { machine_id: mid, name: `BOMBA ${i}`, unit: 'L/min', created_at: _createdAt };
                const vid = await dbAdd('vazoes', vd);
                vd.id = vid;
                allBombaRecords.push(vd);
              }
            }
            if (allBombaRecords.length > 0) await callGAS('insert', SHEETS.VAZOES, allBombaRecords);
            const plural = _savedMachines.length > 1 ? ` para ${_savedMachines.length} máquinas` : '';
            toast(`${_vazaoBombas} bombas cadastradas${plural}!`, 'success');
          }
        }

        await refreshMachinesForProcessSelect();
        await renderMachinesList();
        await updateSyncStatus();
        closePanel(formMachineCard, formMachine);
        document.getElementById('machine-rows').innerHTML = '';

      } catch (err) {
        toast('Erro ao salvar máquina: ' + err.message, 'error');
      } finally {
        setSaving(false, submitBtn);
      }
    });

    // =====================================================
    // FORMULÁRIO — PROCESSOS
    // =====================================================
    formProcess.addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const machineId = Number(processMachineSelect.value);
      if (!machineId) return toast('Selecione uma máquina', 'warning');

      const editId = editProcessIdField.value ? Number(editProcessIdField.value) : null;
      const submitBtn = formProcess.querySelector('button[type="submit"]');
      setSaving(true, submitBtn);
      try {
        if (editId) {
          const row = document.querySelector('#process-rows .multi-form-row');
          const capVal = row.querySelector('.proc-cap').value;
          const data = { id: editId, machine_id: machineId,
            name: row.querySelector('.proc-name').value.trim(),
            capacity: capVal ? parseFloat(capVal) : null };
          const existing = (await dbGetAll_raw('processes')).find(p => Number(p.id) === editId);
          data.created_at = existing?.created_at || new Date().toISOString();
          await dbPut('processes', data);
          const ok = await patchSheetDB(SHEETS.PROCESSES, editId, data);
          toast(ok ? 'Processo atualizado e sincronizado!' : 'Processo atualizado localmente', ok ? 'success' : 'warning');
        } else {
          const rows = [...document.querySelectorAll('#process-rows .multi-form-row')];
          const allMachines = await dbGetAll_raw('machines');
          const m = allMachines.find(m => Number(m.id) === Number(machineId));
          const existing = (await dbGetAll_raw('processes')).filter(p => Number(p.machine_id) === machineId);
          const existingNames = new Set(existing.map(p => (p.name || '').toLowerCase().trim()));
          let saved = 0, skipped = 0;
          const _newProcesses = [];
          for (const row of rows) {
            const name = row.querySelector('.proc-name').value.trim();
            if (!name) continue;
            if (existingNames.has(name.toLowerCase())) { skipped++; continue; }
            const capVal = row.querySelector('.proc-cap').value;
            const data = { machine_id: machineId, name,
              capacity: capVal ? parseFloat(capVal) : null,
              created_at: new Date().toISOString() };
            const id = await dbAdd('processes', data);
            data.id = id;
            await postToSheetDB(SHEETS.PROCESSES, data);
            notifyEmail('novo_processo', { name, machineName: m?.name || '' });
            _newProcesses.push({ name, capacity: capVal ? parseFloat(capVal) : null });
            saved++;
          }
          if (skipped > 0) toast(`⚠️ ${skipped} processo(s) ignorado(s) — já existem nessa máquina`, 'warning', 4000);
          if (saved > 0) toast(saved > 1 ? `${saved} processos salvos!` : 'Processo salvo!', 'success');
          else if (skipped === 0) toast('Nenhum processo para salvar', 'warning');

          const copyAll = document.getElementById('process-copy-all')?.checked;
          if (copyAll && _newProcesses.length > 0 && m?.client_id) {
            const otherMachines = allMachines.filter(om => Number(om.client_id) === Number(m.client_id) && Number(om.id) !== machineId);
            if (otherMachines.length > 0) {
              showOverlay('Copiando processos...');
              try {
                const allProcs = await dbGetAll_raw('processes');
                let copyCount = 0;
                for (const om of otherMachines) {
                  const omExisting = new Set(allProcs.filter(p => Number(p.machine_id) === Number(om.id)).map(p => (p.name || '').toLowerCase().trim()));
                  const batchProcs = [];
                  for (const { name, capacity } of _newProcesses) {
                    if (omExisting.has(name.toLowerCase())) continue;
                    const cd = { machine_id: Number(om.id), name, capacity, created_at: new Date().toISOString() };
                    const cid = await dbAdd('processes', cd);
                    cd.id = cid;
                    batchProcs.push(cd);
                    copyCount++;
                  }
                  if (batchProcs.length > 0) await callGAS('insert', SHEETS.PROCESSES, batchProcs);
                }
                if (copyCount > 0) toast(`${copyCount} processo(s) copiado(s) para ${otherMachines.length} outra(s) máquina(s)!`, 'success', 5000);
              } finally { hideOverlay(); }
            } else {
              toast('Nenhuma outra máquina encontrada para este cliente', 'warning');
            }
          }
        }

        await renderProcessesList();
        await updateSyncStatus();
        closePanel(formProcessCard, formProcess);
        document.getElementById('process-rows').innerHTML = '';
        const cpyCb = document.getElementById('process-copy-all');
        if (cpyCb) cpyCb.checked = false;

      } catch (err) {
        toast('Erro ao salvar processo: ' + err.message, 'error');
      } finally {
        setSaving(false, submitBtn);
      }
    });

    // =====================================================
    // EDITAR / EXCLUIR
    // =====================================================
    async function editClient(id) {
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(x => x.id === id);
      if (!c) return;
      editClientIdField.value = id;
      document.getElementById('form-client-title').textContent = '✏️ Editar Cliente';
      formClient.name.value         = c.name || '';
      formClient.city.value         = c.city || '';
      formClient.seller.value       = c.seller || '';
      formClient.email_client.value = c.email_client || '';
      formClient.email_seller.value = c.email_seller || '';
      formClient.price_kg.value     = c.price_kg || '';
      formClient.active.checked      = c.active !== false && c.active !== 0 && c.active !== 'false';
      formClient.send_client.checked = !!c.send_client;
      formClient.send_seller.checked = !!c.send_seller;
      formClient.vazao_only.checked  = !!c.vazao_only;
      formClient.no_reports.checked  = !!c.no_reports;
      formClient.cod_financeiro.value = c.cod_financeiro || '';
      document.getElementById('cod-financeiro-row').classList.toggle('hidden', currentUser?.role !== 'admin');
      formClientCard.classList.remove('hidden');
      formClientCard.scrollIntoView({ behavior: 'smooth' });
    }

    async function deleteClient(id, el) {
      const records = await dbGetAll_raw('records');
      const hasRecords = records.some(r => Number(r.client_id) === Number(id));
      const msg = hasRecords
        ? '⚠️ Este cliente possui registros de produção vinculados.\n\nExcluir mesmo assim? Todas as máquinas, processos e registros serão removidos.'
        : 'Excluir este cliente? Todas as máquinas e processos vinculados também serão removidos.';
      if (!await confirmAction(msg, 'Excluir')) return;

      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo cliente...');
      try {
        const gasOk = await deleteSheetDB(SHEETS.CLIENTS, id);
        if (!gasOk && navigator.onLine) {
          hideOverlay();
          if (!await confirmAction('Não foi possível excluir no Google Sheets.\nExcluir apenas localmente?', 'Excluir local')) {
            if (el) { el.disabled = false; el.textContent = '🗑️'; }
            return;
          }
          showOverlay('Excluindo cliente...');
        }
        // Excluir localmente em cascata
        const machines = (await dbGetAll_raw('machines')).filter(m => m.client_id === id);
        for (const m of machines) {
          const processes = (await dbGetAll_raw('processes')).filter(p => p.machine_id === m.id);
          for (const p of processes) {
            await dbDelete('processes', p.id);
            if (gasOk) await deleteSheetDB(SHEETS.PROCESSES, p.id);
          }
          await dbDelete('machines', m.id);
          if (gasOk) await deleteSheetDB(SHEETS.MACHINES, m.id);
        }
        await dbDelete('clients', id);
        toast(gasOk ? 'Cliente excluído!' : 'Cliente excluído localmente (não estava no Google Sheets)', gasOk ? 'success' : 'warning');
        await refreshClientsSelects();
        await renderClientsList();
      } finally { hideOverlay(); }
    }

    async function editMachine(id) {
      const machines = await dbGetAll_raw('machines');
      const m = machines.find(x => x.id === id);
      if (!m) return;
      editMachineIdField.value = id;
      document.getElementById('form-machine-title').textContent = '✏️ Editar Máquina';
      machineClientSelect.value = m.client_id;
      document.getElementById('machine-rows').innerHTML = _machineRowHtml(m.name || '', m.capacity || '');
      document.getElementById('machine-add-row-wrap').style.display = 'none';
      formMachineCard.classList.remove('hidden');
      formMachineCard.scrollIntoView({ behavior: 'smooth' });
    }

    async function deleteMachine(id, el) {
      const records = await dbGetAll_raw('records');
      const recCount = records.filter(r => Number(r.machine_id) === Number(id)).length;
      if (recCount > 0) {
        confirmAction(`🔒 Exclusão bloqueada\n\nEsta máquina possui ${recCount} registro(s) de produção e não pode ser excluída para preservar o histórico.\n\nVocê pode desativar os processos vinculados para ocultá-los.`, 'Entendido', false);
        return;
      }
      if (!await confirmAction('Excluir esta máquina? Os processos vinculados também serão removidos.', 'Excluir')) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo máquina...');
      try {
        const gasOk = await deleteSheetDB(SHEETS.MACHINES, id);
        if (!gasOk && navigator.onLine) {
          hideOverlay();
          if (!await confirmAction('Não foi possível excluir no Google Sheets.\nExcluir apenas localmente?', 'Excluir local')) {
            if (el) { el.disabled = false; el.textContent = '🗑️'; }
            return;
          }
          showOverlay('Excluindo máquina...');
        }
        const processes = (await dbGetAll_raw('processes')).filter(p => p.machine_id === id);
        for (const p of processes) {
          await dbDelete('processes', p.id);
          if (gasOk) await deleteSheetDB(SHEETS.PROCESSES, p.id);
        }
        await dbDelete('machines', id);
        toast(gasOk ? 'Máquina excluída!' : 'Máquina excluída localmente (não estava no Google Sheets)', gasOk ? 'success' : 'warning');
        await refreshMachinesForProcessSelect();
        await renderMachinesList();
      } finally { hideOverlay(); }
    }

    async function editProcess(id) {
      const processes = await dbGetAll_raw('processes');
      const p = processes.find(x => x.id === id);
      if (!p) return;
      editProcessIdField.value = id;
      document.getElementById('form-process-title').textContent = '✏️ Editar Processo';
      processMachineSelect.value = p.machine_id;
      document.getElementById('process-rows').innerHTML = _processRowHtml(p.name || '', p.capacity || '');
      document.getElementById('process-add-row-wrap').style.display = 'none';
      const cpWrap = document.getElementById('process-copy-all-wrap');
      if (cpWrap) cpWrap.style.display = 'none';
      formProcessCard.classList.remove('hidden');
      formProcessCard.scrollIntoView({ behavior: 'smooth' });
    }

    async function deleteProcess(id, el) {
      const allRecords = await dbGetAll_raw('records');
      const recCount = allRecords.filter(r => Number(r.process_id) === Number(id)).length;
      if (recCount > 0) {
        confirmAction(`🔒 Exclusão bloqueada\n\nEste processo possui ${recCount} registro(s) de produção e não pode ser excluído para preservar o histórico.\n\nUse a opção ⏸ Desativar para ocultá-lo sem perder os dados.`, 'Entendido', false);
        return;
      }
      if (!await confirmAction('Excluir este processo?', 'Excluir')) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo processo...');
      try {
        const gasOk = await deleteSheetDB(SHEETS.PROCESSES, id);
        if (!gasOk && navigator.onLine) {
          hideOverlay();
          if (!await confirmAction('Não foi possível excluir no Google Sheets.\nExcluir apenas localmente?', 'Excluir local')) {
            if (el) { el.disabled = false; el.textContent = '🗑️'; }
            return;
          }
          showOverlay('Excluindo processo...');
        }
        await dbDelete('processes', id);
        toast(gasOk ? 'Processo excluído!' : 'Processo excluído localmente (não estava no Google Sheets)', gasOk ? 'success' : 'warning');
        await renderProcessesList();
      } finally { hideOverlay(); }
    }

    // Expor para uso nos botões inline
    window._editClient   = editClient;
    window._deleteClient = deleteClient;
    window._editMachine  = editMachine;
    window._deleteMachine = deleteMachine;
    window._editProcess  = editProcess;
    window._deleteProcess = deleteProcess;
    window._toggleProcessActive = async function(id, el) {
      if (el) { el.disabled = true; }
      try {
        const all = await dbGetAll_raw('processes');
        const proc = all.find(p => Number(p.id) === Number(id));
        if (!proc) return;
        const updated = { ...proc, active: proc.active === false ? true : false };
        await dbPut('processes', updated);
        await patchSheetDB(SHEETS.PROCESSES, updated.id, updated);
        await renderProcessesList(
          document.getElementById('search-processes')?.value || '',
          Number(document.getElementById('filter-process-machine')?.value || 0)
        );
      } finally { if (el) el.disabled = false; }
    };

    // Liga/desliga uma flag booleana do cliente direto na lista (vazao_only / no_reports)
    window._toggleClientFlag = async function(id, field, el) {
      if (currentUser?.role !== 'admin') return toast('Apenas administradores podem alterar esta configuração.', 'error');
      if (field !== 'vazao_only' && field !== 'no_reports') return;
      if (el) el.disabled = true;
      try {
        const all = await dbGetAll_raw('clients');
        const c = all.find(x => Number(x.id) === Number(id));
        if (!c) return;
        const next = !c[field];
        const updated = { ...c, [field]: next };
        // "Apenas Vazão" e "Sem relatório/vazão" são mutuamente exclusivos
        if (next && field === 'vazao_only') updated.no_reports = false;
        if (next && field === 'no_reports') updated.vazao_only = false;
        await dbPut('clients', updated);
        await patchSheetDB(SHEETS.CLIENTS, updated.id, updated);
        const label = field === 'vazao_only' ? 'Apenas Vazão' : 'Sem relatório/vazão';
        toast(`${label}: ${next ? 'ativado' : 'desativado'}.`, 'success');
        await renderClientsList(document.getElementById('search-clients')?.value || '');
        await refreshClientsSelects();
      } catch(err) {
        toast('Erro: ' + err.message, 'error');
        if (el) el.disabled = false;
      }
    };

    window._toggleClientActive = async function(id, el) {
      if (currentUser?.role !== 'admin') return toast('Apenas administradores podem alterar o status do cliente.', 'error');
      if (el) el.disabled = true;
      try {
        const all = await dbGetAll_raw('clients');
        const c = all.find(x => Number(x.id) === Number(id));
        if (!c) return;
        const wasActive = c.active !== false && c.active !== 0 && c.active !== 'false';
        const updated = { ...c, active: !wasActive };
        await dbPut('clients', updated);
        await patchSheetDB(SHEETS.CLIENTS, updated.id, updated);
        toast(`Cliente ${!wasActive ? 'ativado' : 'inativado'}.`, 'success');
        await renderClientsList(document.getElementById('search-clients')?.value || '');
        await refreshClientsSelects();
      } catch(err) {
        toast('Erro: ' + err.message, 'error');
        if (el) el.disabled = false;
      }
    };

    // =====================================================
    // RENDER — CLIENTES
    // =====================================================
    let _clientsGrouped = false;
    function _clientItemHtml(c) {
      const vazaoOnly = !!c.vazao_only;
      const noReports = !!c.no_reports;
      const isActive  = c.active !== false && c.active !== 0 && c.active !== 'false';
      const isAdmin   = currentUser?.role === 'admin';
      return `
        <div class="list-item"${!isActive ? ' style="border-left:3px solid #dc2626;opacity:0.75"' : noReports ? ' style="border-left:3px solid #94a3b8;opacity:0.92"' : vazaoOnly ? ' style="border-left:3px solid #0ea5e9;opacity:0.92"' : ''}>
          <div class="list-item-content">
            <div class="list-item-name">
              <span class="cx-name">${!isActive ? '🔴' : noReports ? '🚫' : vazaoOnly ? '💧' : '👤'} ${c.name}</span>
              ${(!isActive && !isAdmin) ? '<span class="cx-pill cx-pill--red">Inativo</span>' : ''}
              ${(isActive && noReports && !isAdmin) ? '<span class="cx-pill cx-pill--gray">🚫 Sem relatório/vazão</span>' : ''}
              ${(isActive && vazaoOnly && !isAdmin) ? '<span class="cx-pill cx-pill--blue">Apenas Vazão</span>' : ''}
            </div>
            <div class="list-item-details cx-meta">
              <span>📍 ${c.city || 'Sem cidade'}</span>
              ${c.seller ? `<span>👨‍💼 ${c.seller}</span>` : ''}
              ${c.price_kg ? `<span>💰 R$ ${parseFloat(c.price_kg).toFixed(2)}/kg</span>` : ''}
              ${isAdmin && c.cod_financeiro ? `<span>🔢 Cód. ${c.cod_financeiro}</span>` : ''}
              ${c.email_client ? `<span>📧 ${c.email_client}</span>` : ''}
              ${c.send_client ? `<span class="cx-pill cx-pill--green">✉️ Envia cliente</span>` : ''}
              ${c.send_seller ? `<span class="cx-pill cx-pill--green">✉️ Envia vendedor</span>` : ''}
            </div>
          </div>
          <div class="list-item-actions">
            ${isAdmin ? `<button class="cx-toggle cx-toggle--status ${isActive ? 'is-on' : 'is-off'}" aria-pressed="${isActive}" title="Status do cliente — toque para ${isActive ? 'inativar' : 'ativar'}" onclick="window._toggleClientActive(${c.id},this)">${isActive ? '🟢 Ativo' : '🔴 Inativo'}</button>` : ''}
            ${isAdmin && isActive ? `<button class="cx-toggle cx-toggle--vazao ${vazaoOnly ? 'is-on' : ''}" aria-pressed="${vazaoOnly}" title="Apenas Vazão — sem alertas de relatório (${vazaoOnly ? 'ligado' : 'desligado'})" onclick="window._toggleClientFlag(${c.id},'vazao_only',this)">${vazaoOnly ? '✓' : '○'} 💧 Vazão</button>` : ''}
            ${isAdmin && isActive ? `<button class="cx-toggle cx-toggle--norep ${noReports ? 'is-on' : ''}" aria-pressed="${noReports}" title="Não emite relatório nem vazão (${noReports ? 'ligado' : 'desligado'})" onclick="window._toggleClientFlag(${c.id},'no_reports',this)">${noReports ? '✓' : '○'} 🚫 S/ relatório</button>` : ''}
            ${canDo('edit_client') ? `<button class="btn-edit" onclick="window._editClient(${c.id})">✏️ Editar</button>` : ''}
            ${canDo('delete_client') ? `<button class="btn-danger" title="Excluir cliente" aria-label="Excluir cliente" onclick="window._deleteClient(${c.id}, this)">🗑️</button>` : ''}
          </div>
        </div>`;
    }

    async function renderClientsList(filter) {
      if (filter === undefined) filter = document.getElementById('search-clients')?.value || '';
      document.getElementById('btn-new-client')?.classList.toggle('hidden', !canDo('create_client'));
      let clients = await getAll('clients');
      const countEl = document.getElementById('clients-count');
      if (countEl) countEl.textContent = clients.length;

      if (filter) {
        const f = filter.toLowerCase();
        clients = clients.filter(c =>
          (c.name || '').toLowerCase().includes(f) ||
          (c.city || '').toLowerCase().includes(f) ||
          (c.seller || '').toLowerCase().includes(f)
        );
      }

      const list = document.getElementById('clients-list');
      if (!clients.length) {
        list.innerHTML = `<div class="empty-state">📭 Nenhum cliente encontrado.<p>Clique em "+ Novo Cliente" para cadastrar ou use 🔄 Atualizar para importar do Google Sheets.</p></div>`;
        return;
      }

      if (_clientsGrouped) {
        const bySeller = {};
        for (const c of clients) {
          const s = c.seller || '(Sem vendedor)';
          if (!bySeller[s]) bySeller[s] = [];
          bySeller[s].push(c);
        }
        list.innerHTML = Object.entries(bySeller)
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([seller, cs], idx) => {
            const bodyId = `sg-${idx}`;
            return `
            <div class="client-group">
              <div class="client-group-hdr" style="cursor:pointer;user-select:none"
                   onclick="(function(h){const b=document.getElementById('${bodyId}');const open=b.style.display!=='none';b.style.display=open?'none':'block';h.querySelector('.sg-arr').textContent=open?'▶':'▼';})(this)">
                <span class="sg-arr" style="font-size:0.65rem;color:#94a3b8;min-width:12px;margin-right:0.3rem">▼</span>
                👨‍💼 ${seller}<span class="count-badge" style="margin-left:auto">${cs.length}</span>
              </div>
              <div id="${bodyId}">${cs.map(_clientItemHtml).join('')}</div>
            </div>`;
          })
          .join('');
      } else {
        list.innerHTML = clients.map(_clientItemHtml).join('');
      }
    }

    // Busca em tempo real
    document.getElementById('search-clients').addEventListener('input', e => renderClientsList(e.target.value));

    // Toggle lista / agrupado por vendedor
    document.getElementById('clients-view-toggle')?.querySelectorAll('.qf-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        document.getElementById('clients-view-toggle').querySelectorAll('.qf-btn').forEach(b => b.classList.remove('active'));
        this.classList.add('active');
        _clientsGrouped = this.dataset.cv === 'group';
        renderClientsList(document.getElementById('search-clients')?.value || '');
      });
    });

    // =====================================================
    // RENDER — MÁQUINAS
    // =====================================================
    async function renderMachinesList(filter, clientFilter) {
      if (filter === undefined)       filter       = document.getElementById('search-machines')?.value || '';
      if (clientFilter === undefined) clientFilter = Number(document.getElementById('filter-machine-client')?.value || 0);
      document.getElementById('btn-new-machine')?.classList.toggle('hidden', !canDo('create_machine'));
      let machines = await getAll('machines');
      const clients  = await getAll('clients');
      const vazoes   = await dbGetAll_raw('vazoes');
      const machWithVazao = new Set(vazoes.map(v => Number(v.machine_id)));
      // Para não-admin: restringir máquinas aos clientes acessíveis
      if (currentUser && currentUser.role !== 'admin') {
        const cIds = new Set(clients.map(c => Number(c.id)));
        machines = machines.filter(m => cIds.has(Number(m.client_id)));
      }
      const countEl  = document.getElementById('machines-count');
      if (countEl) countEl.textContent = machines.length;

      // Popular dropdown de clientes
      const clientSel = document.getElementById('filter-machine-client');
      if (clientSel) {
        const prev = clientSel.value;
        clientSel.innerHTML = '<option value="">Todos os clientes</option>' +
          clients.sort((a,b) => (a.name||'').localeCompare(b.name||'')).map(c =>
            `<option value="${c.id}">${c.name}</option>`).join('');
        if (prev) clientSel.value = prev;
        if (clientFilter) clientSel.value = clientFilter;
        _makeSearchable(clientSel);
      }

      const activeClient = clientFilter || Number(clientSel?.value || 0);
      if (activeClient) {
        machines = machines.filter(m => Number(m.client_id) === activeClient);
      }

      if (filter) {
        const f = filter.toLowerCase();
        machines = machines.filter(m => {
          const client = clients.find(c => Number(c.id) === Number(m.client_id));
          return (m.name || '').toLowerCase().includes(f) ||
                 (client?.name || '').toLowerCase().includes(f);
        });
      }

      const list = document.getElementById('machines-list-cad');
      if (!machines.length) {
        list.innerHTML = `<div class="empty-state">📭 Nenhuma máquina encontrada.<p>Cadastre clientes primeiro, depois adicione máquinas.</p></div>`;
        return;
      }

      // Agrupar por cliente
      const byClient = {};
      for (const m of machines) {
        const client = clients.find(c => Number(c.id) === Number(m.client_id));
        const clientName = client?.name || 'Cliente não encontrado';
        if (!byClient[clientName]) byClient[clientName] = { client, items: [] };
        byClient[clientName].items.push(m);
      }

      const machOrder = _getMachOrder();
      const canEdit = canDo('edit_machine');
      // Sem busca/filtro: grupos começam recolhidos. Com filtro ativo: abertos.
      const _startCollapsed = !String(filter || '').trim() && !clientFilter;
      list.innerHTML = Object.entries(byClient).sort((a,b) => a[0].localeCompare(b[0])).map(([clientName, { client, items }], idx) => {
        const groupId  = `mach-group-${idx}`;
        const clientId = client?.id;
        const ordered  = _applyOrder(items, machOrder, clientId, 'id');
        return `
        <div class="proc-client-group">
          <div class="client-group-separator" onclick="(function(el){const b=document.getElementById('${groupId}');const open=b.classList.toggle('collapsed');el.querySelector('.cg-chevron').style.transform=open?'rotate(-90deg)':'rotate(0deg)'})(this)" style="cursor:pointer;user-select:none">
            <span>👤 ${clientName}</span>
            <div style="display:flex;align-items:center;gap:0.5rem">
              <span class="cx-count">${items.length} máquina(s)</span>
              <span class="cg-chevron" style="font-size:0.75rem;transition:transform 0.2s;display:inline-block${_startCollapsed ? ';transform:rotate(-90deg)' : ''}">▼</span>
            </div>
          </div>
          <div id="${groupId}"${_startCollapsed ? ' class="collapsed"' : ''}>
            ${ordered.map((m, i) => `
              <div class="list-item" data-machine-id="${m.id}">
                <div class="list-item-content">
                  <div class="list-item-name">
                    <span class="cx-name">⚙️ ${m.name}</span>
                    <span class="cx-pill cx-pill--yellow">${m.capacity} kg</span>
                    ${!machWithVazao.has(Number(m.id)) ? (canDo('edit_bomba') ? `<button class="cx-pill cx-pill--warn cx-pill-btn" onclick="window._quickAddVazoes(${m.id},'${m.name.replace(/'/g,"\\'")}');event.stopPropagation()" title="Clique para cadastrar vazão">⚠️ Sem vazão — cadastrar</button>` : `<span class="cx-pill cx-pill--warn">⚠️ Sem vazão</span>`) : ''}
                  </div>
                </div>
                <div class="list-item-actions">
                  ${canEdit ? `<div class="cx-move">
                    <button title="Subir" aria-label="Subir" onclick="window._moveMachine(${m.id},${clientId},'up')" ${i===0?'disabled':''}>▲</button>
                    <button title="Descer" aria-label="Descer" onclick="window._moveMachine(${m.id},${clientId},'down')" ${i===ordered.length-1?'disabled':''}>▼</button>
                  </div>` : ''}
                  ${canDo('edit_bomba') ? `<button class="cx-btn" onclick="window._manageVazoes(${m.id},'${m.name.replace(/'/g,"\\'")}')">💧 Vazões</button>` : ''}
                  ${canEdit ? `<button class="btn-edit" onclick="window._editMachine(${m.id})">✏️ Editar</button>` : ''}
                  ${canDo('delete_machine') ? `<button class="btn-danger" title="Excluir máquina" aria-label="Excluir máquina" onclick="window._deleteMachine(${m.id}, this)">🗑️</button>` : ''}
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      `}).join('');
    }

    document.getElementById('search-machines').addEventListener('input', e => renderMachinesList(e.target.value));
    document.getElementById('filter-machine-client').addEventListener('change', e => renderMachinesList(document.getElementById('search-machines').value, Number(e.target.value)));

    window._moveMachine = async function(machId, clientId, dir) {
      const machines = await dbGetAll_raw('machines');
      const clientMachs = machines.filter(m => Number(m.client_id) === Number(clientId));
      const order = _getMachOrder();
      const key   = String(clientId);
      let arr = order[key] || clientMachs.map(m => Number(m.id));
      // Garantir que todos os IDs do cliente estejam no array
      clientMachs.forEach(m => { if (!arr.includes(Number(m.id))) arr.push(Number(m.id)); });
      const idx = arr.indexOf(Number(machId));
      if (idx < 0) return;
      const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= arr.length) return;
      arr = _swapOrder(arr, arr[idx], arr[swapIdx]);
      order[key] = arr;
      _saveMachOrder(order);
      callGAS('upsert', 'Config', { chave: 'hygicare_machine_order', valor: JSON.stringify(order) });
      await renderMachinesList(document.getElementById('search-machines')?.value || '', Number(document.getElementById('filter-machine-client')?.value || 0));
    };

    // =====================================================
    // RENDER — PROCESSOS
    // =====================================================
    async function renderProcessesList(filter, machineFilter) {
      if (filter === undefined)        filter        = document.getElementById('search-processes')?.value || '';
      if (machineFilter === undefined) machineFilter = Number(document.getElementById('filter-process-machine')?.value || 0);
      document.getElementById('btn-new-process')?.classList.toggle('hidden', !canDo('create_process'));
      await refreshMachinesForProcessSelect();
      let processes = await getAll('processes');
      let machines  = await getAll('machines');
      const clients = await getAll('clients');
      // Para não-admin: restringir máquinas/processos aos clientes acessíveis
      if (currentUser && currentUser.role !== 'admin') {
        const cIds = new Set(clients.map(c => Number(c.id)));
        machines  = machines.filter(m => cIds.has(Number(m.client_id)));
        const mIds = new Set(machines.map(m => Number(m.id)));
        processes = processes.filter(p => mIds.has(Number(p.machine_id)));
      }
      const countEl  = document.getElementById('processes-count');
      if (countEl) countEl.textContent = processes.length;

      // Popular dropdown de máquinas (agrupado por cliente)
      const machineSel = document.getElementById('filter-process-machine');
      if (machineSel) {
        const prev = machineSel.value;
        const byClientOpts = {};
        machines.sort((a,b) => (a.name||'').localeCompare(b.name||'')).forEach(m => {
          const c = clients.find(c => Number(c.id) === Number(m.client_id));
          const g = c?.name || 'Sem cliente';
          if (!byClientOpts[g]) byClientOpts[g] = [];
          byClientOpts[g].push(m);
        });
        machineSel.innerHTML = '<option value="">Todas as máquinas</option>' +
          Object.entries(byClientOpts).sort((a,b) => a[0].localeCompare(b[0])).map(([grp, ms]) =>
            `<optgroup label="${grp}">${ms.map(m => `<option value="${m.id}" data-group="${grp}" data-search="${m.name} ${grp}">⚙️ ${m.name}</option>`).join('')}</optgroup>`
          ).join('');
        if (prev) machineSel.value = prev;
        if (machineFilter) machineSel.value = machineFilter;
        _makeSearchable(machineSel);
      }

      const activeMachine = machineFilter || Number(machineSel?.value || 0);
      if (activeMachine) {
        processes = processes.filter(p => Number(p.machine_id) === activeMachine);
      }

      if (filter) {
        const f = filter.toLowerCase();
        processes = processes.filter(p => {
          const machine = machines.find(m => Number(m.id) === Number(p.machine_id));
          const client  = clients.find(c => Number(c.id) === Number(machine?.client_id));
          return (p.name || '').toLowerCase().includes(f) ||
                 (machine?.name || '').toLowerCase().includes(f) ||
                 (client?.name || '').toLowerCase().includes(f);
        });
      }

      const list = document.getElementById('processes-list-cad');
      if (!processes.length) {
        list.innerHTML = `<div class="empty-state">📭 Nenhum processo encontrado.<p>Cadastre máquinas primeiro, depois adicione processos.</p></div>`;
        return;
      }

      // Agrupar por cliente
      const byClient = {};
      for (const p of processes) {
        const machine = machines.find(m => Number(m.id) === Number(p.machine_id));
        const client  = clients.find(c => Number(c.id) === Number(machine?.client_id));
        const clientName = client?.name || 'Cliente não encontrado';
        if (!byClient[clientName]) byClient[clientName] = { items: [] };
        byClient[clientName].items.push({ p, machine });
      }

      const procOrder = _getProcOrder();
      const canEditP  = canDo('edit_process');
      // Sem busca/filtro: grupos começam recolhidos. Com filtro ativo: abertos.
      const _startCollapsed = !String(filter || '').trim() && !machineFilter;
      list.innerHTML = Object.entries(byClient).sort((a,b) => a[0].localeCompare(b[0])).map(([clientName, { items }], idx) => {
        const groupId = `proc-group-${idx}`;
        // Agrupar itens por máquina para ordenação por máquina
        const byMach = {};
        items.forEach(item => {
          const mid = String(item.machine?.id || '0');
          if (!byMach[mid]) byMach[mid] = { machine: item.machine, procs: [] };
          byMach[mid].procs.push(item.p);
        });
        const orderedItems = [];
        Object.values(byMach).forEach(({ machine, procs }) => {
          const mid     = String(machine?.id || '0');
          const ordered = _applyOrder(procs, procOrder, mid, 'id');
          ordered.forEach(p => orderedItems.push({ p, machine }));
        });
        return `
        <div class="proc-client-group">
          <div class="client-group-separator" onclick="(function(el){const b=document.getElementById('${groupId}');const open=b.classList.toggle('collapsed');el.querySelector('.cg-chevron').style.transform=open?'rotate(-90deg)':'rotate(0deg)'})(this)" style="cursor:pointer;user-select:none">
            <span>👤 ${clientName}</span>
            <div style="display:flex;align-items:center;gap:0.5rem">
              <span class="cx-count">${items.length} processo(s)</span>
              <span class="cg-chevron" style="font-size:0.75rem;transition:transform 0.2s;display:inline-block${_startCollapsed ? ';transform:rotate(-90deg)' : ''}">▼</span>
            </div>
          </div>
          <div id="${groupId}"${_startCollapsed ? ' class="collapsed"' : ''}>
            ${orderedItems.map(({ p, machine }, i) => {
              const isActive = p.active !== false;
              const capStr = p.capacity ? `${p.capacity} kg` : `${machine?.capacity || 0} kg (da máquina)`;
              const mid    = machine?.id;
              const machProcs = orderedItems.filter(it => Number(it.machine?.id) === Number(mid));
              const posInMach = machProcs.indexOf(orderedItems[i]);
              const firstInMach = posInMach === 0;
              const lastInMach  = posInMach === machProcs.length - 1;
              return `
                <div class="list-item" style="${isActive ? '' : 'opacity:0.5;background:#f8fafc'}">
                  <div class="list-item-content">
                    <div class="list-item-name">
                      <span class="cx-name">🔄 ${p.name}</span>
                      <span class="cx-pill cx-pill--yellow">${capStr}</span>
                      ${isActive ? '' : '<span class="cx-pill cx-pill--gray">Desativado</span>'}
                    </div>
                    <div class="list-item-details cx-meta">
                      <span>⚙️ ${machine?.name || 'Máquina não encontrada'}</span>
                    </div>
                  </div>
                  <div class="list-item-actions">
                    ${canEditP ? `<div class="cx-move">
                      <button title="Subir" aria-label="Subir" onclick="window._moveProcess(${p.id},${mid},'up')" ${firstInMach?'disabled':''}>▲</button>
                      <button title="Descer" aria-label="Descer" onclick="window._moveProcess(${p.id},${mid},'down')" ${lastInMach?'disabled':''}>▼</button>
                    </div>` : ''}
                    ${canEditP ? `<button class="btn-edit" onclick="window._editProcess(${p.id})">✏️ Editar</button>` : ''}
                    ${canEditP ? `<button class="cx-btn" aria-pressed="${isActive}" title="Processo ${isActive ? 'ativo' : 'desativado'}" onclick="window._toggleProcessActive(${p.id},this)">${isActive ? '🚫 Desativar' : '✅ Ativar'}</button>` : ''}
                    ${canDo('delete_process') ? `<button class="btn-danger" title="Excluir processo" aria-label="Excluir processo" onclick="window._deleteProcess(${p.id}, this)">🗑️</button>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `}).join('');
    }

    document.getElementById('search-processes').addEventListener('input', e => renderProcessesList(e.target.value));
    document.getElementById('filter-process-machine').addEventListener('change', e => renderProcessesList(document.getElementById('search-processes').value, Number(e.target.value)));

    window._moveProcess = async function(procId, machId, dir) {
      const allProcs = await dbGetAll_raw('processes');
      const machProcs = allProcs.filter(p => Number(p.machine_id) === Number(machId));
      const order = _getProcOrder();
      const key   = String(machId);
      let arr = order[key] || machProcs.map(p => Number(p.id));
      machProcs.forEach(p => { if (!arr.includes(Number(p.id))) arr.push(Number(p.id)); });
      const idx = arr.indexOf(Number(procId));
      if (idx < 0) return;
      const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= arr.length) return;
      arr = _swapOrder(arr, arr[idx], arr[swapIdx]);
      order[key] = arr;
      _saveProcOrder(order);
      callGAS('upsert', 'Config', { chave: 'hygicare_process_order', valor: JSON.stringify(order) });
      await renderProcessesList(document.getElementById('search-processes')?.value || '', Number(document.getElementById('filter-process-machine')?.value || 0));
    };

    // =====================================================
    // PRODUÇÃO
    // =====================================================
    prodClientSelect.addEventListener('change', async e => {
      const clientId = Number(e.target.value);
      await renderMachinesAndProcesses(clientId);

      // Mostrar último relatório pelo calendário (date_end mais recente)
      const infoEl  = document.getElementById('last-report-info');
      const datesEl = document.getElementById('last-report-dates');
      if (!infoEl || !datesEl) return;
      if (!clientId) { infoEl.style.display = 'none'; return; }
      const records = (await dbGetAll_raw('records')).filter(r => Number(r.client_id) === clientId);
      if (!records.length) { infoEl.style.display = 'none'; return; }
      // Ordenar pelo date_end do calendário (mais recente primeiro)
      records.sort((a, b) => (b.date_end || b.date_start || '').localeCompare(a.date_end || a.date_start || ''));
      const last = records[0];
      const start = fmtDate(last.date_start);
      const end   = fmtDate(last.date_end);
      datesEl.textContent = start === end ? start : `${start} até ${end}`;
      infoEl.style.display = '';
    });

    async function renderMachinesAndProcesses(clientId) {
      const allMachines  = await getAll('machines');
      const rawMachines  = allMachines.filter(m => Number(m.client_id) === Number(clientId));
      const machines     = _applyOrder(rawMachines, _getMachOrder(), clientId, 'id');
      const processes    = await getAll('processes');
      const procOrder    = _getProcOrder();
      const container    = document.getElementById('machines-list');
      container.innerHTML = '';

      if (!machines.length) {
        container.innerHTML = `<div class="empty-state">⚙️ Este cliente não possui máquinas cadastradas.</div>`;
        return;
      }

      for (const m of machines) {
        const rawProcs = processes.filter(p => Number(p.machine_id) === Number(m.id) && p.active !== false);
        const procs    = _applyOrder(rawProcs, procOrder, m.id, 'id');
        const block = document.createElement('div');
        block.className = 'machine-block';
        block.dataset.machineId = m.id;

        let tableRows = '';
        for (const p of procs) {
          const cap = (p.capacity && p.capacity > 0) ? p.capacity : m.capacity;
          tableRows += `
            <tr class="process-row" data-process-id="${p.id}">
              <td><strong>${p.name}</strong></td>
              <td><input name="executed" type="number" min="0" step="1" /></td>
              <td><input name="canceled" type="number" min="0" step="1" /></td>
              <td><input name="capacity" type="number" step="0.01" value="${cap}" /></td>
              <td><input name="total" type="number" step="0.01" readonly /></td>
            </tr>
          `;
        }

        if (!procs.length) {
          tableRows = `<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:1rem">Nenhum processo cadastrado para esta máquina</td></tr>`;
        }

        const machTotalId = `mach-total-${m.id}`;
        block.innerHTML = `
          <div class="machine-block-header">
            <span>⚙️</span>
            <h4>${m.name} — ${m.capacity} kg</h4>
            <label style="margin-left:auto;display:flex;align-items:center;gap:0.35rem;font-size:0.78rem;color:#64748b;cursor:pointer;padding:0.15rem 0.55rem;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;white-space:nowrap;flex-shrink:0" title="Marcar que esta máquina esteve em manutenção no período">
              <input type="checkbox" class="mach-maintenance" style="accent-color:#dc2626;cursor:pointer" />🔧 Manutenção
            </label>
            <span class="mach-total-badge" id="${machTotalId}" style="margin-left:0.5rem;font-size:0.8rem;font-weight:700;color:var(--success-dark);background:#d1fae5;border:1px solid #6ee7b7;border-radius:20px;padding:2px 10px;display:none">0,00 kg</span>
          </div>
          <div class="machine-block-body">
            <table class="proc-table">
              <thead>
                <tr>
                  <th>Processo</th>
                  <th>Executados</th>
                  <th>Cancelados</th>
                  <th>Cap. (kg)</th>
                  <th>Total (kg)</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>
        `;

        container.appendChild(block);

        // Auto-calcular total da linha e somatório da máquina
        const updateMachTotal = () => {
          let sum = 0;
          block.querySelectorAll('.process-row').forEach(r => {
            sum += parseFloat(r.querySelector('[name="total"]').value || 0);
          });
          const badge = document.getElementById(machTotalId);
          if (badge) {
            if (sum > 0) {
              badge.textContent = `Total: ${sum.toFixed(2).replace('.', ',')} kg`;
              badge.style.display = '';
            } else {
              badge.style.display = 'none';
            }
          }
        };

        block.querySelectorAll('.process-row').forEach(row => {
          ['executed', 'canceled', 'capacity'].forEach(name => {
            row.querySelector(`[name="${name}"]`).addEventListener('input', () => {
              const ex = parseFloat(row.querySelector('[name="executed"]').value || 0);
              const ca = parseFloat(row.querySelector('[name="canceled"]').value || 0);
              const cp = parseFloat(row.querySelector('[name="capacity"]').value || 0);
              const result = (ex + ca) * cp;
              row.querySelector('[name="total"]').value = result > 0 ? result.toFixed(2) : '';
              updateMachTotal();
            });
          });
        });
      }
    }

    async function _initFormScreen() {
      const periodoOn = localStorage.getItem('hygicare_periodo_habilitado') === 'true';
      const endField  = document.getElementById('prod-date-end-field');
      const startEl   = document.getElementById('prod-date-start');
      const endEl     = document.getElementById('prod-date-end');
      const banner    = document.getElementById('edit-mode-banner');
      const saveBtn   = document.getElementById('save-production');
      const titleEl   = document.getElementById('screen-form-title');
      const cardTitle = document.getElementById('prod-card-title');

      if (_editingRecord) {
        // ── MODO EDIÇÃO ─────────────────────────────────────
        if (titleEl)   titleEl.textContent  = '✏️ Editar Relatório';
        if (cardTitle) cardTitle.textContent = 'Editar Registro';
        if (saveBtn)   saveBtn.textContent   = '💾 Salvar Edição';
        if (banner) {
          banner.style.display = '';
          banner.innerHTML = `✏️ Editando: <strong>${escHtml(_editingRecord.clientName)}</strong> &nbsp;·&nbsp; ${escHtml(_editingRecord.period)}&nbsp;&nbsp;<button onclick="window._cancelEdit()" style="font-size:0.8rem;padding:2px 10px;border:1px solid #d97706;border-radius:6px;background:#fff7ed;color:#92400e;cursor:pointer;font-weight:600;margin-left:0.5rem">✕ Cancelar edição</button>`;
        }

        // Pré-selecionar cliente (bloqueado)
        prodClientSelect.value    = String(_editingRecord.clientId);
        prodClientSelect.disabled = true;

        // Datas do registro
        if (startEl) startEl.value = _editingRecord.dateStartRaw || '';
        const hasRange = _editingRecord.dateEndRaw && _editingRecord.dateEndRaw !== _editingRecord.dateStartRaw;
        if (endField) endField.style.display = hasRange ? '' : 'none';
        if (endEl)    endEl.value = hasRange ? (_editingRecord.dateEndRaw || '') : '';

        // Renderiza todas as máquinas + processos
        await renderMachinesAndProcesses(_editingRecord.clientId);

        // Pré-preenche valores existentes
        _editingRecord.rows.forEach(row => {
          const processRow = document.querySelector(`.process-row[data-process-id="${row.procId}"]`);
          if (!processRow) return;
          const execIn = processRow.querySelector('[name="executed"]');
          const cancIn = processRow.querySelector('[name="canceled"]');
          if (execIn) { execIn.value = row.executed; execIn.dispatchEvent(new Event('input')); }
          if (cancIn) { cancIn.value = row.canceled; cancIn.dispatchEvent(new Event('input')); }
        });

      } else {
        // ── MODO NOVO REGISTRO ──────────────────────────────
        if (titleEl)   titleEl.textContent  = '📝 Gerar Relatório';
        if (cardTitle) cardTitle.textContent = 'Novo Registro';
        if (saveBtn)   saveBtn.textContent   = '💾 Salvar';
        if (banner)    banner.style.display  = 'none';
        prodClientSelect.disabled = false;
        if (endField) endField.style.display = periodoOn ? '' : 'none';

        // Sempre limpar — cliente e data são obrigatórios e não devem vir pré-preenchidos
        prodClientSelect.value = '';
        if (startEl) startEl.value = '';
        if (endEl)   endEl.value   = '';
        const machListEl = document.getElementById('machines-list');
        if (machListEl) machListEl.innerHTML = '';
      }
    }

    window._cancelEdit = function() {
      _clearEditMode();
      show('screen-reports');
      renderRecordsList();
    };

    document.getElementById('save-production').addEventListener('click', async () => {
      if (!canDo('send_record')) return toast('Sem permissão para registrar produção.', 'error');
      const clientId  = Number(prodClientSelect.value);
      if (!clientId) return toast('Selecione um cliente', 'warning');
      const _allClients = await dbGetAll_raw('clients');
      const _selClient  = _allClients.find(c => Number(c.id) === clientId);
      const _clientActive = !_selClient || (_selClient.active !== false && _selClient.active !== 0 && _selClient.active !== 'false');
      if (!_clientActive) return toast('Cliente inativo — não é possível registrar produção.', 'error');
      if (_saving) return; // guard must come before any await to prevent double-click race
      const isEditMode = !!_editingRecord;
      const editGroup  = _editingRecord;
      const periodoOn  = localStorage.getItem('hygicare_periodo_habilitado') === 'true';
      const _dateStartEl = document.getElementById('prod-date-start');
      let dateStart = _dateStartEl.value;
      let dateEnd   = (periodoOn || isEditMode) ? (document.getElementById('prod-date-end').value || dateStart) : dateStart;
      if (!dateStart) {
        _dateStartEl.classList.add('input-error');
        _dateStartEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        _dateStartEl.focus();
        try { _dateStartEl.showPicker?.(); } catch (e) {}
        setTimeout(() => _dateStartEl.classList.remove('input-error'), 3000);
        return toast('⚠️ Preencha a Data Início antes de salvar.', 'warning');
      }

      // Auto-corrigir sobreposição apenas em modo criação
      if (!isEditMode) {
        const prev = (await dbGetAll_raw('records'))
          .filter(r => Number(r.client_id) === clientId && r.date_end);
        if (prev.length) {
          const maxEnd = prev.reduce((m, r) => r.date_end > m ? r.date_end : m, '');
          if (maxEnd && maxEnd === dateStart) {
            const d = new Date(dateStart + 'T00:00:00');
            d.setDate(d.getDate() + 1);
            dateStart = d.toISOString().slice(0, 10);
            document.getElementById('prod-date-start').value = dateStart;
            toast(`Início ajustado para ${fmtDate(dateStart)} — evitando sobreposição com o período anterior`, 'info', 5000);
          }
        }
      }

      if (!CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        return toast('Configure a URL do Google Apps Script no Painel Admin!', 'warning');
      }

      // Captura o preço/kg do cliente no momento do envio (snapshot histórico)
      const _allClientsSnap = await dbGetAll_raw('clients');
      const _clientSnap = _allClientsSnap.find(c => Number(c.id) === clientId);
      const _priceKgSnap = parseFloat(_clientSnap?.price_kg || 0) || 0;

      const rows = [];
      const _maintCheckedIds = new Set();
      document.querySelectorAll('.machine-block').forEach(block => {
        const machineId = Number(block.dataset.machineId);
        if (block.querySelector('.mach-maintenance')?.checked) _maintCheckedIds.add(machineId);
        block.querySelectorAll('.process-row').forEach(row => {
          const procId   = Number(row.dataset.processId);
          const executed = parseFloat(row.querySelector('[name="executed"]').value || 0);
          const canceled = parseFloat(row.querySelector('[name="canceled"]').value || 0);
          const capacity = parseFloat(row.querySelector('[name="capacity"]').value || 0);
          const total    = parseFloat(row.querySelector('[name="total"]').value || 0);
          if (executed > 0 || canceled > 0) {
            rows.push({ client_id: clientId, machine_id: machineId, process_id: procId, executed, canceled, capacity, total, date_start: dateStart, date_end: dateEnd, price_kg: _priceKgSnap || undefined, created_at: new Date().toISOString(), synced_at: new Date().toISOString() });
          }
        });
      });
      // Máquinas em manutenção sem dados: salvar um registro marcador
      for (const mid of _maintCheckedIds) {
        if (!rows.some(r => Number(r.machine_id) === mid)) {
          rows.push({ client_id: clientId, machine_id: mid, process_id: 0, executed: 0, canceled: 0, capacity: 0, total: 0, maintenance: 1, date_start: dateStart, date_end: dateEnd, price_kg: _priceKgSnap || undefined, created_at: new Date().toISOString(), synced_at: new Date().toISOString() });
        }
      }

      if (!rows.length) return toast('Nenhum dado preenchido para salvar', 'warning');

      // Verificar relatório duplicado (apenas em modo novo)
      let _dupRecs = [];
      if (!isEditMode) {
        const _allRecs = await dbGetAll_raw('records');
        _dupRecs = _allRecs.filter(r =>
          Number(r.client_id) === clientId &&
          (r.date_start || '').slice(0, 10) === dateStart &&
          (r.date_end   || '').slice(0, 10) === dateEnd
        );
        if (_dupRecs.length > 0) {
          const _clientName = _clientSnap?.name || `#${clientId}`;
          const _periodLabel = dateEnd && dateEnd !== dateStart
            ? `${fmtDate(dateStart)} → ${fmtDate(dateEnd)}`
            : fmtDate(dateStart);
          const _ok = await confirmAction(
            `Já existe um relatório para ${_clientName} em ${_periodLabel}.\n\nDeseja substituir os dados existentes?`,
            '🔄 Substituir',
            true
          );
          if (!_ok) return;
        }
      }

      const btn        = document.getElementById('save-production');
      const progressEl = document.getElementById('save-progress');
      const logEl      = document.getElementById('save-progress-log');

      const logLine = (icon, msg) => {
        const line = document.createElement('div');
        line.textContent = `${icon} ${msg}`;
        logEl.appendChild(line);
        logEl.scrollTop = logEl.scrollHeight;
      };

      setSaving(true, btn, '⏳ Enviando...');
      logEl.innerHTML = '';
      progressEl.classList.remove('hidden');
      logLine('📋', `${rows.length} linha(s) a enviar...`);

      try {
        // ── MODO EDIÇÃO: apaga registros antigos antes de reinserir ──
        if (isEditMode && editGroup) {
          const _storedIds = new Set((editGroup._ids || []).map(Number));
          const oldRecs = (await dbGetAll_raw('records')).filter(r =>
            _storedIds.has(Number(r.id)) ||
            (Number(r.client_id) === editGroup.clientId &&
             (r.date_start || '').slice(0, 10) === editGroup.dateStartRaw &&
             (r.date_end   || '').slice(0, 10) === editGroup.dateEndRaw)
          );
          logLine('🗑️', `Removendo ${oldRecs.length} linha(s) antigas...`);
          for (const r of oldRecs) {
            await dbDelete('records', r.id);
            await deleteSheetDB(SHEETS.RECORDS, r.id);
          }
        }
        // ── SUBSTITUIÇÃO: apaga duplicatas confirmadas pelo usuário ──
        if (!isEditMode && _dupRecs.length > 0) {
          logLine('🗑️', `Substituindo ${_dupRecs.length} registro(s) existentes...`);
          for (const r of _dupRecs) {
            await dbDelete('records', r.id);
            await deleteSheetDB(SHEETS.RECORDS, r.id);
          }
        }
        // Grava todas as linhas localmente e envia num único lote ao Sheets
        const _savedIds = [];      // IDs locais — rollback se o envio falhar
        const _rowsWithId = [];
        for (const r of rows) {
          const newId   = await dbAdd('records', r);
          const rWithId = { ...r, id: newId };
          await dbPut('records', rWithId);
          _savedIds.push(newId);
          _rowsWithId.push(rWithId);
        }

        logLine('⏳', `Enviando ${_rowsWithId.length} linha(s) em um único lote...`);
        const ok = await callGAS('insert', SHEETS.RECORDS, _rowsWithId);

        if (!ok) {
          // Rollback: envio em lote é tudo-ou-nada, então basta limpar o local
          for (const sid of _savedIds) await dbDelete('records', sid);
          logLine('🛑', 'Falha no envio — nada foi salvo. Verifique a conexão e tente novamente.');
          toast('Erro ao enviar — nada foi salvo. Tente novamente.', 'error', 7000);
          return;
        }

        const synced = _rowsWithId.length;
        logLine('🎉', `Concluído! ${synced} linha(s) registradas com sucesso.`);

        localStorage.setItem('lastSyncTime', new Date().toISOString());
        localStorage.setItem('hygicare_last_client', String(clientId));
        await updateSyncStatus();

        const allClients = await dbGetAll_raw('clients');
        const c = allClients.find(c => Number(c.id) === clientId);
        const clientName = c?.name || `#${clientId}`;

        if (isEditMode) {
          _clearEditMode();
          toast(`✅ Edição salva com sucesso!`, 'success', 5000);
          await renderRecordsList();
          show('screen-reports');
        } else {
          await renderRecordsList();
          toast(`✅ ${synced} registro(s) enviados com sucesso!`, 'success', 5000);
          // Abre (se necessário) o relatório de visita deste cliente/dia
          try { await _ensureVisit(clientId, String(dateEnd || dateStart).slice(0, 10)); } catch (e) {}
          show('screen-home');
        }

        // Notificação ao vendedor — opt-in via toast (WhatsApp + E-mail)
        const sellerEmail = c?.email_seller || localStorage.getItem('hygicare_cfg_notify_email') || '';
        const waText = [
          `📋 *Relatório Hygicare*`,
          ``,
          `👥 Cliente: ${clientName}`,
          `📅 Período: ${dateStart} a ${dateEnd}`,
          `👤 Gerado por: ${currentUser?.name || 'Sistema'}`,
          `🗓️ Data: ${new Date().toLocaleString('pt-BR')}`,
          ``,
          `Acesse o sistema para visualizar e salvar o PDF.`,
        ].join('\n');
        setTimeout(() => toast('Notificar via WhatsApp?', 'info', 9000, {
          label: '💬 Zap',
          fn: () => window.open(`https://wa.me/?text=${encodeURIComponent(waText)}`, '_blank')
        }), 800);
        if (sellerEmail) {
          const subject = `[Hygicare] Relatório disponível — ${clientName}`;
          const body = [
            'Olá,',
            '',
            'Um novo relatório operacional foi elaborado no sistema.',
            '',
            `Cliente: ${clientName}`,
            `Período: ${dateStart} a ${dateEnd}`,
            `Gerado por: ${currentUser?.name || 'Sistema'}`,
            `Data: ${new Date().toLocaleString('pt-BR')}`,
            '',
            'Acesse o sistema para visualizar e salvar o PDF.',
            '',
            'Hygicare Lavanderia — Sistema de Gestão',
          ].join('\n');
          const mailto = `mailto:${sellerEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
          setTimeout(() => toast('Notificar vendedor por e-mail?', 'info', 9000, {
            label: '📧 Enviar',
            fn: () => window.open(mailto, '_blank')
          }), 1800);
        }

        document.getElementById('prod-client-select').value = '';
        document.getElementById('prod-date-start').value = '';
        document.getElementById('prod-date-end').value = '';
        document.getElementById('machines-list').innerHTML = '';
        setTimeout(() => { progressEl.classList.add('hidden'); logEl.innerHTML = ''; }, 4000);

      } catch (err) {
        console.error('❌ Erro ao salvar produção:', err);
        toast('❌ Sem conexão com a internet. Estabeleça conexão e tente novamente.', 'error', 7000);
      } finally {
        setSaving(false, btn);
      }
    });

    // =====================================================
    // SEARCHABLE SELECT
    // =====================================================
    function _makeSearchable(selectEl) {
      if (!selectEl || selectEl.dataset.ssInit) return;
      selectEl.dataset.ssInit = '1';

      // wrap
      const wrap = document.createElement('div');
      wrap.className = 'ss-wrap';
      selectEl.parentNode.insertBefore(wrap, selectEl);
      wrap.appendChild(selectEl);
      selectEl.style.display = 'none';

      const input = document.createElement('input');
      input.type = 'text';
      input.className = selectEl.className.includes('filter-select')
        ? 'filter-select ss-input'
        : 'form-input ss-input';
      input.placeholder = selectEl.options[0]?.text || 'Selecione...';
      input.autocomplete = 'off';
      wrap.appendChild(input);

      const drop = document.createElement('div');
      drop.className = 'ss-dropdown';
      wrap.appendChild(drop);

      function getOpts() {
        return Array.from(selectEl.options).map(o => ({
          val: o.value,
          text: o.text,
          search: (o.dataset.search || o.text).toLowerCase(),
          group: o.dataset.group || o.parentElement?.label || null
        }));
      }

      function renderDrop(query) {
        const q = (query || '').trim().toLowerCase();
        const opts = getOpts();
        drop.innerHTML = '';
        const filtered = q ? opts.filter(o => o.search.includes(q)) : opts;
        if (!filtered.length) {
          drop.innerHTML = '<div class="ss-empty">Nenhum resultado</div>';
        } else {
          let lastGroup = null;
          filtered.forEach(o => {
            if (o.group && o.group !== lastGroup) {
              lastGroup = o.group;
              const gh = document.createElement('div');
              gh.className = 'ss-group';
              gh.textContent = o.group;
              drop.appendChild(gh);
            }
            const d = document.createElement('div');
            d.className = 'ss-opt' + (o.val === selectEl.value ? ' ss-sel' : '');
            d.dataset.val = o.val;
            d.textContent = o.text;
            d.addEventListener('mousedown', e => {
              e.preventDefault();
              selectEl.value = o.val;
              input.value = o.val ? o.text : '';
              selectEl.dispatchEvent(new Event('change', { bubbles: true }));
              closeDrop();
            });
            drop.appendChild(d);
          });
          drop.querySelector('.ss-opt')?.classList.add('ss-hover');
        }
      }

      function openDrop(query) {
        // ao focar, mostra a lista inteira (não só o que bate com o valor já
        // selecionado) — assim dá pra trocar de opção direto, sem precisar
        // apagar o texto atual primeiro
        renderDrop(query !== undefined ? query : '');
        drop.style.display = 'block';
      }

      function closeDrop() {
        drop.style.display = 'none';
      }

      function syncInputFromSelect() {
        const sel = selectEl.options[selectEl.selectedIndex];
        input.value = (sel && sel.value) ? sel.text : '';
        input.placeholder = selectEl.options[0]?.text || 'Selecione...';
      }

      input.addEventListener('focus', () => { openDrop(); input.select(); });
      input.addEventListener('input', () => { renderDrop(input.value); drop.style.display = 'block'; });
      input.addEventListener('blur', () => {
        setTimeout(() => {
          closeDrop();
          syncInputFromSelect();
        }, 150);
      });
      input.addEventListener('keydown', e => {
        const items = drop.querySelectorAll('.ss-opt');
        const hovered = drop.querySelector('.ss-hover');
        let idx = Array.from(items).indexOf(hovered);
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (idx < items.length - 1) { hovered?.classList.remove('ss-hover'); items[idx + 1].classList.add('ss-hover'); }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (idx > 0) { hovered?.classList.remove('ss-hover'); items[idx - 1].classList.add('ss-hover'); }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (hovered) hovered.dispatchEvent(new MouseEvent('mousedown'));
        } else if (e.key === 'Escape') {
          closeDrop(); syncInputFromSelect();
        }
      });

      // sync when the underlying select is changed programmatically
      selectEl.addEventListener('change', syncInputFromSelect);

      // re-build when options are replaced (MutationObserver)
      new MutationObserver(() => {
        syncInputFromSelect();
        if (drop.style.display === 'block') renderDrop(input.value);
      }).observe(selectEl, { childList: true });

      syncInputFromSelect();
    }

    // =====================================================
    // SELECTS
    // =====================================================
    async function refreshClientsSelects() {
      const clients = await getAll('clients');
      const lastClientId = localStorage.getItem('hygicare_last_client') || '';
      [machineClientSelect, prodClientSelect].forEach(sel => {
        const val = sel.value;
        sel.innerHTML = '<option value="">-- Selecione um cliente --</option>';
        clients.forEach(c => {
          const isActive = c.active !== false && c.active !== 0 && c.active !== 'false';
          const o = document.createElement('option');
          o.value = c.id;
          o.textContent = `${isActive ? '' : '🔴 '}${c.name} (${c.city || ''})`;
          if (!isActive) o.style.color = '#dc2626';
          sel.appendChild(o);
        });
        if (val) { sel.value = val; }
      });
      _makeSearchable(machineClientSelect);
      _makeSearchable(prodClientSelect);
      await refreshSellerSelect();
      await refreshMachinesForProcessSelect();
    }

    // Popula o select de vendedor com usuários do tipo vendedor
    async function refreshSellerSelect() {
      // Lê do IndexedDB (fonte de verdade após Atualizar)
      let users = await _originalGetAll('users');
      // Fallback: localStorage
      if (!users.length) users = JSON.parse(localStorage.getItem('hygicare_users') || '[]');

      // Atualiza o select de vendedor no form de clientes
      const sel = document.getElementById('client-seller-select');
      if (sel) {
        const val = sel.value;
        sel.innerHTML = '<option value="">-- Selecione --</option>';
        users.forEach(u => {
          const name = u.name || u.username;
          const o = document.createElement('option');
          o.value = name;
          o.textContent = `${name} (${u.role || 'vendedor'})`;
          sel.appendChild(o);
        });
        if (val) sel.value = val;
      }

      // Atualiza também o select de vendedor nos filtros de gráficos
      const selChart = document.getElementById('chart-filter-seller');
      if (selChart) {
        const val = selChart.value;
        selChart.innerHTML = '<option value="">Todos os vendedores</option>';
        users.forEach(u => {
          const name = u.name || u.username;
          const o = document.createElement('option');
          o.value = name;
          o.textContent = name;
          selChart.appendChild(o);
        });
        if (val) selChart.value = val;
      }
    }

    async function refreshMachinesForProcessSelect() {
      const machines = await getAll('machines');
      const clients  = await getAll('clients');
      const val = processMachineSelect.value;
      const byClient = {};
      machines.forEach(m => {
        const client = clients.find(c => Number(c.id) === Number(m.client_id));
        const grp = client?.name || 'Sem cliente';
        if (!byClient[grp]) byClient[grp] = [];
        byClient[grp].push(m);
      });
      processMachineSelect.innerHTML = '<option value="">-- Selecione uma máquina --</option>' +
        Object.entries(byClient).sort((a,b) => a[0].localeCompare(b[0])).map(([grp, ms]) =>
          `<optgroup label="${grp}">${ms.map(m =>
            `<option value="${m.id}" data-group="${grp}" data-search="${m.name} ${grp}">${m.name}${m.capacity ? ' ['+m.capacity+' kg]' : ''}</option>`
          ).join('')}</optgroup>`
        ).join('');
      if (val) processMachineSelect.value = val;
      _makeSearchable(processMachineSelect);
    }

    // =====================================================
    // DELETE helper (não estava no db.js, vamos usar dbPut/IndexedDB direto)
    // =====================================================
    async function dbDelete(store, id) {
      const db = await openDB();
      return new Promise((res, rej) => {
        const tx = db.transaction(store, 'readwrite');
        const s  = tx.objectStore(store);
        const r  = s.delete(id);
        r.onsuccess = () => res();
        r.onerror   = e => rej(e.target.error);
      });
    }
    window.dbDelete = dbDelete;

    // =====================================================
    // TELA AVISOS
    // =====================================================
    function updateAlertsBadge(count, alertDays) {
      ['nav-alerts-badge', 'drawer-alerts-badge', 'bnav-alerts-badge'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.classList.toggle('hidden', count === 0);
      });
      const widget = document.getElementById('home-alerts-widget');
      const homeCount = document.getElementById('home-alerts-count');
      const homeDays  = document.getElementById('home-alerts-days');
      if (widget)    widget.style.display = count > 0 ? '' : 'none';
      if (homeCount) homeCount.textContent = count;
      if (homeDays && alertDays) homeDays.textContent = alertDays;
      // Badge nativo no ícone do PWA (Android Chrome / iOS Safari 16.4+)
      if ('setAppBadge' in navigator) {
        if (count > 0) navigator.setAppBadge(count).catch(() => {});
        else           navigator.clearAppBadge().catch(() => {});
      }
    }

    async function _computeOverdue() {
      const alertDays = parseInt(localStorage.getItem('hygicare_cfg_alert_days') || '60');
      let clients     = await getAll('clients');
      const records   = await dbGetAll_raw('records');

      // Filtrar clientes pelo papel do usuário logado
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        clients = clients.filter(c => managed.has((c.seller || '').toLowerCase()));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName || '').toLowerCase();
        clients = clients.filter(c => (c.seller || '').toLowerCase() === sellerName);
      }

      const lastDate  = {};
      for (const r of records) {
        const cid = Number(r.client_id);
        const date = r.date_end || r.date_start;
        if (!date) continue;
        if (!lastDate[cid] || date > lastDate[cid]) lastDate[cid] = date;
      }
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const threshold = new Date(today);
      threshold.setDate(threshold.getDate() - alertDays);
      const thresholdStr = threshold.toISOString().split('T')[0];
      const overdue = [];
      for (const c of clients) {
        if (c.vazao_only || c.no_reports) continue;
        const isActiveClient = c.active !== false && c.active !== 0 && c.active !== 'false';
        if (!isActiveClient) continue;
        const last = lastDate[Number(c.id)] || null;
        if (!last || last < thresholdStr) {
          const daysSince = last ? Math.floor((today.getTime() - new Date(last).getTime()) / 86400000) : null;
          overdue.push({ client: c, last, daysSince });
        }
      }
      overdue.sort((a, b) => {
        if (!a.last && !b.last) return (a.client.name || '').localeCompare(b.client.name || '');
        if (!a.last) return -1;
        if (!b.last) return 1;
        return (b.daysSince || 0) - (a.daysSince || 0);
      });
      return { overdue, alertDays };
    }

    async function _computeScheduledAlerts() {
      const alertDays = parseInt(localStorage.getItem('hygicare_cfg_alert_days') || '60');
      const allNotes  = await dbGetAll_raw('client_notes');
      let clients     = await window.getAll('clients');
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        clients = clients.filter(c => managed.has((c.seller || '').toLowerCase()));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sn = (currentUser.sellerName || '').toLowerCase();
        clients = clients.filter(c => (c.seller || '').toLowerCase() === sn);
      }
      const clientMap = Object.fromEntries(clients.map(c => [String(c.id), c]));
      const today = new Date(); today.setHours(0,0,0,0);
      const todayStr = today.toISOString().split('T')[0];
      const futureLimit = new Date(today); futureLimit.setDate(futureLimit.getDate() + alertDays);
      const futureLimitStr = futureLimit.toISOString().split('T')[0];
      const alerts = allNotes
        .filter(n => n.scheduled_date && n.scheduled_date <= futureLimitStr && clientMap[String(n.client_id)])
        .map(n => {
          const sd      = String(n.scheduled_date || '').substring(0, 10);
          const [sy,sm,sday] = sd.split('-').map(Number);
          const diffMs  = new Date(sy, sm - 1, sday) - today;
          const daysUntil = Number.isFinite(diffMs) ? Math.round(diffMs / 86400000) : 0;
          return { note: n, client: clientMap[String(n.client_id)], daysUntil };
        })
        .sort((a, b) => (a.note.scheduled_date || '').localeCompare(b.note.scheduled_date || ''));
      return { alerts, todayStr };
    }

    // Sugestão de troca de selastic: compara a última leitura de cada bomba
    // com a anterior (mesmo cálculo do histórico/relatório de Vazão) e
    // sinaliza quando a variação passa do limiar configurado em Admin. Não
    // sinaliza de novo se a troca já foi marcada na própria leitura mais
    // recente (já resolvido).
    async function _computeSelasticAlerts() {
      const threshold = parseInt(localStorage.getItem('hygicare_cfg_selastic_threshold') || '30');
      const direction = localStorage.getItem('hygicare_cfg_selastic_direction') || 'any';
      let clients = await getAll('clients');
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        clients = clients.filter(c => managed.has((c.seller || '').toLowerCase()));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName || '').toLowerCase();
        clients = clients.filter(c => (c.seller || '').toLowerCase() === sellerName);
      }
      const clientIds  = new Set(clients.map(c => Number(c.id)));
      const [vazaoRecs, machines] = await Promise.all([dbGetAll_raw('vazao_records'), dbGetAll_raw('machines')]);
      const machMap = Object.fromEntries(machines.map(m => [Number(m.id), m.name]));
      const recDateStr = r => ((r.date || r.created_at || '').substring(0, 10));

      // Agrupa por cliente+máquina+bomba
      const groups = {};
      for (const r of vazaoRecs) {
        if (!clientIds.has(Number(r.client_id)) || r.vazao_name === '__manutencao__') continue;
        const key = `${r.client_id}|||${r.machine_id}|||${(r.vazao_name||'').trim().toLowerCase()}`;
        (groups[key] ||= []).push(r);
      }

      const alerts = [];
      for (const recs of Object.values(groups)) {
        const sorted = recs.sort((a,b) => recDateStr(b).localeCompare(recDateStr(a)));
        const latest = sorted[0], prev = sorted[1];
        if (!latest || !prev || Number(prev.value) === 0) continue;
        if (Number(latest.selastic_changed)) continue; // já resolvido nesta leitura
        const pct = ((Number(latest.value) - Number(prev.value)) / Math.abs(Number(prev.value))) * 100;
        if (Math.abs(pct) < threshold) continue;
        // Salto implausível (ex.: 1 -> 700 = 69900%) é quase sempre leitura
        // de teste/placeholder na planilha, não desgaste real de mangueira —
        // nenhuma bomba muda de vazão várias centenas de vezes. Acima disso
        // é provavelmente erro de digitação, não sinal de troca.
        if (Math.abs(pct) > 300) continue;
        if (direction === 'drop' && pct >= 0) continue;
        if (direction === 'rise' && pct <= 0) continue;
        const client = clients.find(c => Number(c.id) === Number(latest.client_id));
        if (!client) continue;
        alerts.push({
          client, machineName: machMap[Number(latest.machine_id)] || `Máq. ${latest.machine_id}`,
          bombaName: latest.vazao_name, pct, date: latest.date || latest.created_at,
        });
      }
      alerts.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
      return { alerts, threshold, direction };
    }

    async function refreshAlertsBadge() {
      const [{ overdue, alertDays }, { alerts }, { alerts: selasticAlerts }] =
        await Promise.all([_computeOverdue(), _computeScheduledAlerts(), _computeSelasticAlerts()]);
      updateAlertsBadge(overdue.length + alerts.length + selasticAlerts.length, alertDays);
    }

    // Mostra logo abaixo do select se o usuário escolhido já tem alguma
    // inscrição push ativa — avisa ANTES de mandar, não só depois de falhar.
    function _updatePushNotifyUserStatus() {
      const sel    = document.getElementById('push-notify-user');
      const status = document.getElementById('push-notify-user-status');
      if (!sel || !status) return;
      const opt = sel.selectedOptions && sel.selectedOptions[0];
      if (!opt || !opt.value) { status.textContent = ''; return; }
      const subscribed = opt.dataset.sub === '1';
      status.textContent = subscribed
        ? '🔔 Este usuário tem notificações ativadas.'
        : '⚠️ Este usuário ainda não ativou notificações em nenhum dispositivo — o envio não vai chegar.';
      status.style.color = subscribed ? 'var(--success-dark,#16a34a)' : '#b45309';
    }
    async function renderPushNotifyCard() {
      const card = document.getElementById('push-notify-card');
      if (!card) return;
      if (currentUser?.role !== 'admin') { card.classList.add('hidden'); return; }
      card.classList.remove('hidden');
      const sel = document.getElementById('push-notify-user');
      if (sel && !sel.dataset.filled) {
        const [users, subsJson] = await Promise.all([
          dbGetAll_raw('users'),
          fetch(`${gasApiUrl()}?sheet=${SHEETS.PUSH_SUBSCRIPTIONS}`).then(r => r.ok ? r.json() : null).catch(() => null),
        ]);
        const subscribedUsers = new Set((subsJson?.data || []).map(s => String(s.username || '').trim().toLowerCase()));
        const list = users.filter(u => u.username)
          .sort((a, b) => (a.name || a.username).localeCompare(b.name || b.username, 'pt-BR'));
        sel.innerHTML = '<option value="">-- Selecione --</option>' + list.map(u => {
          const sub = subscribedUsers.has(String(u.username).trim().toLowerCase());
          return `<option value="${escHtml(u.username)}" data-sub="${sub ? '1' : '0'}">${sub ? '🔔' : '🔕'} ${escHtml(u.name || u.username)} (${escHtml(u.username)})${u.active === false ? ' — inativo' : ''}</option>`;
        }).join('');
        sel.dataset.filled = '1';
        _makeSearchable(sel);
        sel.addEventListener('change', _updatePushNotifyUserStatus);
      }
      _updatePushNotifyUserStatus();
    }
    document.getElementById('btn-push-notify-send')?.addEventListener('click', async () => {
      const sel     = document.getElementById('push-notify-user');
      const titleEl = document.getElementById('push-notify-title');
      const bodyEl  = document.getElementById('push-notify-body');
      const msgEl   = document.getElementById('push-notify-msg');
      const username = sel?.value || '';
      const title    = (titleEl?.value || '').trim();
      const body     = (bodyEl?.value || '').trim();
      if (msgEl) { msgEl.textContent = ''; msgEl.style.color = ''; }
      if (!username) return toast('Selecione um usuário.', 'warning');
      if (!title && !body) return toast('Escreva um título ou uma mensagem.', 'warning');

      const btn = document.getElementById('btn-push-notify-send');
      btn.disabled = true; const orig = btn.textContent; btn.textContent = '⏳ Enviando…';
      const res = await sendPushToUser(username, { title: title || 'Hygicare Lavanderia', body, data: { screen: 'screen-home' } });
      btn.disabled = false; btn.textContent = orig;

      if (res && res.sent > 0) {
        if (msgEl) { msgEl.textContent = `✅ Enviada para ${res.sent} dispositivo(s).`; msgEl.style.color = 'var(--success-dark,#16a34a)'; }
        toast('📨 Notificação enviada!', 'success');
        if (titleEl) titleEl.value = '';
        if (bodyEl) bodyEl.value = '';
      } else if (res && res.sent === 0) {
        if (msgEl) { msgEl.textContent = '⚠️ Esse usuário ainda não ativou notificações em nenhum dispositivo.'; msgEl.style.color = 'var(--muted)'; }
        toast('Usuário sem notificações ativadas.', 'warning');
      } else {
        if (msgEl) { msgEl.textContent = '❌ Não foi possível enviar (verifique a configuração do servidor).'; msgEl.style.color = 'var(--danger,#dc2626)'; }
        toast('Falha ao enviar notificação.', 'error');
      }
    });

    async function renderAlertsScreen() {
      await renderPushNotifyCard();
      const [{ overdue, alertDays }, { alerts: scheduled, todayStr }, { alerts: selastic, threshold: selasticThreshold }] = await Promise.all([
        _computeOverdue(), _computeScheduledAlerts(), _computeSelasticAlerts()
      ]);
      updateAlertsBadge(overdue.length + scheduled.length + selastic.length, alertDays);

      const countEl = document.getElementById('alerts-count-badge');
      if (countEl) countEl.textContent = overdue.length + scheduled.length + selastic.length;
      const daysEl = document.getElementById('alerts-days-display');
      if (daysEl) daysEl.textContent = alertDays;

      const list = document.getElementById('alerts-list');
      if (!list) return;

      // ── Seção de sugestão de troca de selastic ─────────────
      let selasticHtml = '';
      if (selastic.length) {
        const cards = selastic.map(({ client, machineName, bombaName, pct, date }) => {
          const severe = Math.abs(pct) >= selasticThreshold * 1.5;
          const bg     = severe ? '#fef2f2' : '#fffbeb';
          const border = severe ? '#ef4444' : '#f59e0b';
          const clr    = severe ? '#dc2626' : '#b45309';
          const arrow  = pct >= 0 ? '▲' : '▼';
          return `<div style="background:${bg};border:1px solid ${border};border-left:4px solid ${border};border-radius:6px;padding:0.45rem 0.75rem;margin-bottom:0.3rem">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem">
              <div style="min-width:0">
                <div style="font-weight:700;font-size:0.86rem;color:var(--text)">👤 ${escHtml(client.name)}</div>
                <div style="font-size:0.78rem;color:var(--muted);margin-top:2px">⚙️ ${escHtml(machineName)} · 💧 ${escHtml(bombaName)}</div>
                <div style="font-size:0.78rem;margin-top:0.15rem">
                  <span style="color:${clr};font-weight:700">${arrow} ${Math.abs(pct).toFixed(1)}% vs leitura anterior</span>
                  <span style="color:var(--muted);margin-left:0.5rem;font-size:0.75rem">Leitura de ${fmtDate(date)}</span>
                </div>
              </div>
              <button class="cx-btn cx-btn--primary" style="flex-shrink:0"
                onclick="(async()=>{const s=document.getElementById('vazao-client');if(s){s.value='${client.id}';s.dispatchEvent(new Event('change'));}show('screen-vazao')})()">
                💧 Ver vazão
              </button>
            </div>
          </div>`;
        }).join('');
        selasticHtml = `<div style="margin-bottom:0.85rem">
          <div style="font-weight:700;font-size:0.88rem;color:var(--text);background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:0.4rem 0.75rem;margin-bottom:0.3rem">
            🔧 Possível troca de selastic <span style="font-weight:400;font-size:0.8rem;color:var(--muted)">(${selastic.length} bomba${selastic.length!==1?'s':''} com variação ≥ ${selasticThreshold}%)</span>
          </div>
          ${cards}
        </div>`;
      }

      // ── Seção de agendamentos ─────────────────────────────
      let scheduledHtml = '';
      if (scheduled.length) {
        const NOTE_TYPE_ICONS = Object.fromEntries(getNoteTypes().map(t => [t.key, t.icon]));
        const cards = scheduled.map(({ note, client, daysUntil }) => {
          const overdue = daysUntil < 0;
          const isToday = daysUntil === 0;
          const bg     = overdue ? '#fef2f2' : isToday ? '#fffbeb' : '#eff6ff';
          const border = overdue ? '#ef4444' : isToday ? '#f59e0b' : '#3b82f6';
          const clr    = overdue ? '#dc2626' : isToday ? '#d97706' : '#1d4ed8';
          const icon   = NOTE_TYPE_ICONS[note.type] || '📋';
          const label  = overdue
            ? `Atrasado ${Math.abs(daysUntil)} dia${Math.abs(daysUntil)!==1?'s':''}`
            : isToday ? 'Hoje!'
            : `Em ${daysUntil} dia${daysUntil!==1?'s':''}`;
          return `<div style="background:${bg};border:1px solid ${border};border-left:4px solid ${border};border-radius:6px;padding:0.45rem 0.75rem;margin-bottom:0.3rem">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem">
              <div style="min-width:0">
                <div style="font-weight:700;font-size:0.86rem;color:var(--text)">${icon} ${escHtml(note.title)}</div>
                <div style="font-size:0.78rem;color:var(--muted);margin-top:2px">👤 ${escHtml(client.name)}</div>
                <div style="font-size:0.78rem;margin-top:0.15rem;display:flex;gap:0.75rem;align-items:center">
                  <span style="color:${clr};font-weight:700">📅 ${fmtDate(note.scheduled_date)} — ${label}</span>
                </div>
                ${note.content ? `<div style="font-size:0.78rem;color:var(--muted);margin-top:0.25rem">${escHtml(note.content)}</div>` : ''}
              </div>
              <div style="display:flex;gap:0.3rem;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end">
                <button class="cx-btn cx-btn--primary"
                  onclick="window._editNote(${note.id})">
                  ✏️ Ver
                </button>
                <button class="cx-btn cx-btn--green"
                  onclick="window._concludeScheduled(${note.id}, this)">
                  ✅ Concluir
                </button>
              </div>
            </div>
          </div>`;
        }).join('');
        scheduledHtml = `<div style="margin-bottom:0.85rem">
          <div style="font-weight:700;font-size:0.88rem;color:var(--text);background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:0.4rem 0.75rem;margin-bottom:0.3rem">
            📅 Agendamentos <span style="font-weight:400;font-size:0.8rem;color:var(--muted)">(${scheduled.length} lembrete${scheduled.length!==1?'s':''})</span>
          </div>
          ${cards}
        </div>`;
      }

      if (!overdue.length && !scheduled.length && !selastic.length) {
        list.innerHTML = `<div class="empty-state">✅ Tudo em dia!<p>Nenhum cliente está há mais de ${alertDays} dias sem relatório, não há agendamentos pendentes e nenhuma bomba com variação de vazão suspeita.</p></div>`;
        return;
      }

      // Agrupar por vendedor
      const bySeller = {};
      overdue.forEach(item => {
        const seller = item.client.seller || '(Sem vendedor)';
        if (!bySeller[seller]) bySeller[seller] = [];
        bySeller[seller].push(item);
      });

      window._alertWaMsgs = {};
      window._alertGroups = {};
      const overdueHtml = overdue.length ? Object.entries(bySeller).map(([seller, items], gi) => {
        const waMsg = `*Hygicare — Aviso de Relatórios Pendentes - App Lavanderia*\n\nVendedor: *${seller}*\n\nClientes sem relatório:\n` +
          items.map(({client, daysSince}) =>
            `• *${client.name}*${client.city?' ('+client.city+')':''} — ${daysSince !== null ? daysSince+' dias sem relatório' : 'sem registros'}`
          ).join('\n') + '\n\nPor favor, agende uma visita ou envie o relatório em breve.\n\n🔗 https://sistema-lavanderia-hygicare.vercel.app/';
        window._alertWaMsgs[gi] = waMsg;
        window._alertGroups[gi] = { seller, items };
        const waLink = `https://wa.me/?text=${encodeURIComponent(waMsg)}`;

        const cardsHtml = items.map(({ client, last, daysSince }) => {
          const severe    = daysSince === null || daysSince > alertDays * 2;
          const clr       = severe ? '#dc2626' : '#d97706';
          const bg        = severe ? '#fef2f2' : '#fffbeb';
          const border    = severe ? '#ef4444' : '#f59e0b';
          const lastStr   = last ? fmtDate(last) : 'Nunca';
          const daysLabel = daysSince !== null ? `${daysSince} dias sem relatório` : 'Sem registros';
          const clientId  = client.id;
          return `<div style="background:${bg};border:1px solid ${border};border-left:4px solid ${border};border-radius:6px;padding:0.45rem 0.75rem;margin-bottom:0.3rem">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.75rem">
              <div style="min-width:0">
                <div style="font-weight:700;font-size:0.86rem;color:var(--text)">👤 ${escHtml(client.name)}</div>
                ${client.city ? `<div style="font-size:0.78rem;color:var(--muted);margin-top:2px">📍 ${escHtml(client.city)}</div>` : ''}
                <div style="font-size:0.78rem;margin-top:0.15rem">
                  <span style="color:${clr};font-weight:700">⏱ ${daysLabel}</span>
                  <span style="color:var(--muted);margin-left:0.5rem;font-size:0.75rem">Último: ${lastStr}</span>
                </div>
              </div>
              <button class="cx-btn cx-btn--primary" style="flex-shrink:0"
                onclick="(async()=>{const s=document.getElementById('prod-client');if(s){s.value='${clientId}';s.dispatchEvent(new Event('change'));}show('screen-form')})()">
                + Registrar
              </button>
            </div>
          </div>`;
        }).join('');

        return `<div style="margin-bottom:0.75rem">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:0.4rem 0.75rem;margin-bottom:0.3rem">
            <div style="font-weight:700;font-size:0.88rem;color:var(--text)">👨‍💼 ${escHtml(seller)} <span style="font-weight:400;font-size:0.8rem;color:var(--muted)">(${items.length} cliente${items.length!==1?'s':''})</span></div>
            <div style="display:flex;gap:0.35rem;flex-shrink:0">
              ${currentUser?.role === 'admin' ? `<button type="button" data-notify-gi="${gi}" onclick="window._notifySellerOverdue(${gi})" title="Notificar ${escHtml(seller)} por push"
                style="display:inline-flex;align-items:center;gap:0.3rem;background:#fef3c7;color:#92400e;border:1px solid #fde68a;border-radius:6px;padding:0.3rem 0.6rem;font-size:0.78rem;font-weight:600;cursor:pointer">
                🔔 Notificar
              </button>` : ''}
              <button type="button" onclick="window._copyAlertMsg(${gi})"
                style="display:inline-flex;align-items:center;gap:0.3rem;background:var(--surface);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:0.3rem 0.6rem;font-size:0.78rem;font-weight:600;cursor:pointer">
                📋 Copiar
              </button>
              <a href="${waLink}" target="_blank" rel="noopener"
                style="display:inline-flex;align-items:center;gap:0.3rem;background:#25D366;color:#fff;text-decoration:none;border-radius:6px;padding:0.3rem 0.7rem;font-size:0.78rem;font-weight:600">
                📱 WhatsApp
              </a>
            </div>
          </div>
          ${cardsHtml}
        </div>`;
      }).join('') : '';

      list.innerHTML = scheduledHtml + selasticHtml + (overdue.length
        ? `<div style="font-weight:700;font-size:0.88rem;color:var(--text);background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:0.4rem 0.75rem;margin-bottom:0.3rem">
            ⏱ Clientes sem relatório <span style="font-weight:400;font-size:0.8rem;color:var(--muted)">(há mais de ${alertDays} dias)</span>
           </div>${overdueHtml}`
        : '');
    }

    // Notifica por push o vendedor (ou técnico) responsável pelo grupo de
    // clientes atrasados — resolve o nome pra um username de login olhando
    // sellerName/name/username na aba Usuarios (mesma lógica do Apps Script).
    window._notifySellerOverdue = async function(i) {
      if (currentUser?.role !== 'admin') return;
      const g = window._alertGroups?.[i];
      if (!g) return;
      const key = String(g.seller || '').trim().toLowerCase();
      const users = await dbGetAll_raw('users');
      const user = users.find(u => String(u.sellerName || '').trim().toLowerCase() === key)
                || users.find(u => String(u.name || '').trim().toLowerCase() === key)
                || users.find(u => String(u.username || '').trim().toLowerCase() === key);
      if (!user?.username) return toast(`Não encontrei um usuário de login para "${g.seller}".`, 'warning', 5000);

      const names = g.items.map(it => it.client.name).slice(0, 6).join(', ') + (g.items.length > 6 ? '…' : '');
      const btn = document.querySelector(`[data-notify-gi="${i}"]`);
      if (btn) { btn.disabled = true; btn.dataset.orig = btn.innerHTML; btn.innerHTML = '⏳'; }
      const res = await sendPushToUser(user.username, {
        title: '📋 Relatórios pendentes',
        body: `${g.items.length} cliente(s) sem relatório: ${names}`,
        data: { screen: 'screen-alerts' },
      });
      if (btn) { btn.disabled = false; btn.innerHTML = btn.dataset.orig; }

      const who = user.name || user.username;
      if (res && res.sent > 0) toast(`🔔 ${who} notificado (${res.sent} dispositivo${res.sent!==1?'s':''}).`, 'success');
      else if (res && res.sent === 0) toast(`${who} ainda não ativou notificações em nenhum dispositivo.`, 'warning', 5000);
      else toast('Falha ao enviar notificação — confira a configuração do servidor.', 'error');
    };

    window._copyAlertMsg = (i) => {
      const msg = window._alertWaMsgs?.[i];
      if (!msg) return;
      const done = () => toast('Mensagem copiada — cole no WhatsApp 📲', 'success');
      const fail = () => toast('Não foi possível copiar automaticamente.', 'error');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(msg).then(done).catch(fail);
      } else {
        const ta = document.createElement('textarea');
        ta.value = msg;
        ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { fail(); }
        ta.remove();
      }
    };

    window.renderAlertsScreen    = renderAlertsScreen;
    window.initPdfReportsScreen  = initPdfReportsScreen;
    window.initEquipmentScreen   = initEquipmentScreen;
    window.initPdfConfigScreen   = initPdfConfigScreen;

    // =====================================================
    // TELA VAZÃO
    // =====================================================
    async function syncVazaoData() {
      const pull = async (sheet, store) => {
        try {
          const r = await fetch(`${gasApiUrl()}?sheet=${sheet}`, { cache: 'no-store' });
          if (r.ok) {
            const items = (await r.json()).data || [];
            // Upsert (sem clearStore): registros salvos localmente mas ainda não
            // no Sheets (offline ou delay) não são perdidos pelo refetch
            for (const v of items) { if (v.id) await dbPut(store, normalizeItem(v)); }
          }
        } catch(e) {}
      };
      // Máquinas e clientes são necessários para os dropdowns da tela
      await pull(SHEETS.CLIENTS,       'clients');
      await pull(SHEETS.MACHINES,      'machines');
      await pull(SHEETS.VAZOES,        'vazoes');
      await pull(SHEETS.VAZAO_RECORDS, 'vazao_records');
    }

    // =====================================================
    // TELA HISTÓRICO DE CLIENTES
    // =====================================================
    const DEFAULT_NOTE_TYPES = [
      { key: 'manutencao', icon: '🔧', label: 'Manutenção', color: '#2563eb', bg: '#eff6ff' },
      { key: 'aviso',      icon: '⚠️', label: 'Aviso',      color: '#b45309', bg: '#fffbeb' },
      { key: 'instalacao', icon: '🔌', label: 'Instalação', color: '#7c3aed', bg: '#f5f3ff' },
      { key: 'lembrete',   icon: '📌', label: 'Lembrete',   color: '#15803d', bg: '#f0fdf4' },
    ];
    function getNoteTypes() {
      try {
        const s = JSON.parse(localStorage.getItem('hygicare_note_types') || '[]');
        return Array.isArray(s) && s.length ? s : DEFAULT_NOTE_TYPES;
      } catch { return DEFAULT_NOTE_TYPES; }
    }
    function getNoteTypesMap() {
      return Object.fromEntries(getNoteTypes().map(t => [t.key, t]));
    }
    const NOTE_TYPES = getNoteTypesMap();

    async function renderClientNotesList() {
      const list = document.getElementById('notes-list');
      if (!list) return;

      document.getElementById('btn-new-note')?.classList.toggle('hidden', !canDo('create_note'));

      const [allNotes, clients] = await Promise.all([
        dbGetAll_raw('client_notes'),
        window.getAll('clients'),
      ]);
      const allowedIds = new Set(clients.map(c => String(c.id)));
      const notes = allNotes.filter(n => allowedIds.has(String(n.client_id)));

      // Popular filtro de clientes
      const filterClient = document.getElementById('note-filter-client');
      if (filterClient) {
        const cur = filterClient.value;
        filterClient.innerHTML = '<option value="">👤 Todos os clientes</option>';
        [...clients].sort((a,b) => (a.name||'').localeCompare(b.name||''))
          .forEach(c => { filterClient.innerHTML += `<option value="${c.id}">${escHtml(c.name)}</option>`; });
        if (cur) filterClient.value = cur;
        _makeSearchable(filterClient);
      }
      // Popular filtro de tipos dinamicamente
      const filterType = document.getElementById('note-filter-type');
      if (filterType) {
        const curType = filterType.value;
        filterType.innerHTML = '<option value="">🗂️ Todos os tipos</option>';
        getNoteTypes().forEach(t => { filterType.innerHTML += `<option value="${t.key}">${t.icon} ${escHtml(t.label)}</option>`; });
        if (curType) filterType.value = curType;
      }

      const clientFilter = filterClient?.value || '';
      const typeFilter   = document.getElementById('note-filter-type')?.value || '';
      const filtered = notes
        .filter(n => !clientFilter || String(n.client_id) === clientFilter)
        .filter(n => !typeFilter   || n.type === typeFilter)
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created_at || '').localeCompare(a.created_at || ''));

      // Atualizar badge de contagem
      const badge = document.getElementById('notes-count-badge');
      if (badge) badge.textContent = filtered.length;

      if (!filtered.length) {
        list.innerHTML = `<div class="empty-state"><div style="font-size:2rem;margin-bottom:0.5rem">📋</div><div style="font-weight:600;margin-bottom:0.25rem">Nenhuma nota encontrada</div><div style="font-size:0.85rem">Crie uma nota para registrar manutenções, avisos e lembretes.</div></div>`;
        return;
      }

      const _todayNotes = new Date(); _todayNotes.setHours(0,0,0,0);
      const _todayStr   = _todayNotes.toISOString().split('T')[0];
      list.innerHTML = `<div class="items-list">${filtered.map(n => {
        const client = clients.find(c => String(c.id) === String(n.client_id));
        const t = NOTE_TYPES[n.type] || { icon: '📋', label: n.type || '—', color: '#64748b', bg: '#f8fafc' };
        const badgeClass = { manutencao: 'badge', aviso: 'badge-yellow', instalacao: 'badge', lembrete: 'badge-green' }[n.type] || 'badge-gray';
        let schedChip = '';
        if (n.scheduled_date) {
          const sd      = String(n.scheduled_date).substring(0, 10);
          const isPast  = sd < _todayStr;
          const isToday = sd === _todayStr;
          const clr     = isPast ? '#dc2626' : isToday ? '#d97706' : '#1d4ed8';
          const bg      = isPast ? '#fef2f2' : isToday ? '#fffbeb' : '#eff6ff';
          const [sy,sm,sday] = sd.split('-').map(Number);
          const diffMs  = new Date(sy, sm - 1, sday) - _todayNotes;
          const diff    = Number.isFinite(diffMs) ? Math.round(diffMs / 86400000) : null;
          const lbl     = diff === null ? (isPast ? 'Atrasado' : isToday ? 'Hoje!' : 'Agendado')
                        : diff < 0 ? `Atrasado ${Math.abs(diff)}d`
                        : diff === 0 ? 'Hoje!'
                        : `Em ${diff}d`;
          schedChip     = `<span class="detail-chip" style="background:${bg};color:${clr};font-weight:700;border:1px solid ${clr}33">📅 Agendado: ${fmtDate(sd)} — ${lbl}</span>`;
        }
        return `
          <div class="list-item" style="border-left-color:${t.color}">
            <div class="list-item-content">
              <div class="list-item-name">
                <span class="${badgeClass}" style="background:${t.bg};color:${t.color}">${t.icon} ${t.label}</span>
                ${escHtml(n.title)}
              </div>
              <div class="list-item-details">
                <span class="detail-chip">👤 ${escHtml(client?.name || '—')}</span>
                <span class="detail-chip">📅 ${fmtDate(n.date)}</span>
                <span class="detail-chip">✍️ ${escHtml(n.created_by || '—')}</span>
                ${schedChip}
                ${n.content ? `<span class="detail-chip" style="width:100%;white-space:pre-wrap;line-height:1.5">💬 ${escHtml(n.content)}</span>` : ''}
              </div>
            </div>
            <div class="list-item-actions">
              ${canDo('edit_note')   ? `<button class="btn-edit btn-sm" onclick="window._editNote(${n.id})">✏️ Editar</button>` : ''}
              ${canDo('delete_note') ? `<button class="btn-danger btn-sm" onclick="window._deleteNote(${n.id}, this)">🗑️</button>` : ''}
            </div>
          </div>`;
      }).join('')}</div>`;
    }

    // Filtros disparam re-render
    document.getElementById('note-filter-client')?.addEventListener('change', renderClientNotesList);
    document.getElementById('note-filter-type')?.addEventListener('change', renderClientNotesList);

    // Abrir modal de nova nota
    document.getElementById('btn-new-note')?.addEventListener('click', () => _openNoteForm(null));

    document.getElementById('modal-note-close')?.addEventListener('click',  () => document.getElementById('modal-note').classList.add('hidden'));
    document.getElementById('modal-note-cancel')?.addEventListener('click', () => document.getElementById('modal-note').classList.add('hidden'));

    async function _openNoteForm(note) {
      const clients = await window.getAll('clients');
      const sel = document.getElementById('note-client');
      if (sel) {
        sel.innerHTML = '<option value="">-- Selecione --</option>';
        [...clients].sort((a,b) => (a.name||'').localeCompare(b.name||''))
          .forEach(c => { sel.innerHTML += `<option value="${c.id}">${escHtml(c.name)}</option>`; });
        _makeSearchable(sel);
      }
      const typeSel = document.getElementById('note-type');
      if (typeSel) {
        typeSel.innerHTML = '';
        getNoteTypes().forEach(t => { typeSel.innerHTML += `<option value="${t.key}">${t.icon} ${escHtml(t.label)}</option>`; });
      }
      document.getElementById('note-edit-id').value         = note?.id || '';
      // Cliente: setar o select E atualizar o texto do ss-input customizado
      if (sel && note?.client_id) {
        sel.value = String(note.client_id);
        const ssInput = sel.closest('.ss-wrap')?.querySelector('.ss-input');
        if (ssInput) {
          const opt = Array.from(sel.options).find(o => String(o.value) === String(note.client_id));
          ssInput.value = opt ? opt.text : '';
        }
      }
      document.getElementById('note-type').value            = note?.type || getNoteTypes()[0]?.key || 'manutencao';
      // Normalizar data — remove timestamp se vier do GAS ("2026-07-20T00:00:00")
      const noteDate = (note?.date || '').substring(0, 10) || new Date().toISOString().slice(0, 10);
      document.getElementById('note-date').value            = noteDate;
      document.getElementById('note-title').value           = note?.title || '';
      document.getElementById('note-content').value         = note?.content || '';
      document.getElementById('note-scheduled-date').value  = (note?.scheduled_date || '').substring(0, 10);
      document.getElementById('modal-note-title').textContent = note ? '✏️ Editar Nota' : '📋 Nova Nota';
      document.getElementById('modal-note').classList.remove('hidden');
    }

    window._editNote = async function(id) {
      if (!canDo('edit_note')) return toast('Sem permissão para editar notas.', 'error');
      const notes = await dbGetAll_raw('client_notes');
      const note  = notes.find(n => Number(n.id) === Number(id));
      if (note) _openNoteForm(note);
    };

    window._deleteNote = async function(id, el) {
      if (!canDo('delete_note')) return toast('Sem permissão para excluir notas.', 'error');
      if (!await confirmAction('Excluir esta nota? Ação irreversível.', '🗑️ Excluir')) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo nota...');
      try {
        await dbDelete('client_notes', id);
        const ok = await deleteSheetDB(SHEETS.CLIENT_NOTES, id);
        toast(ok ? 'Nota excluída!' : 'Nota excluída localmente', ok ? 'success' : 'warning');
        await renderClientNotesList();
      } finally { hideOverlay(); }
    };

    window._concludeScheduled = async function(id, el) {
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      try {
        const notes = await dbGetAll_raw('client_notes');
        const note  = notes.find(n => Number(n.id) === Number(id));
        if (!note) return;
        const updated = { ...note, scheduled_date: '', synced_at: new Date().toISOString() };
        await dbPut('client_notes', updated);
        const ok = await patchSheetDB(SHEETS.CLIENT_NOTES, updated.id, updated);
        toast(ok ? 'Agendamento concluído!' : 'Concluído localmente (sync pendente)', ok ? 'success' : 'warning');
        await Promise.all([renderAlertsScreen(), refreshAlertsBadge()]);
      } finally { if (el) { el.disabled = false; el.textContent = '✅ Concluir'; } }
    };

    // Salvar nota
    document.getElementById('form-note')?.addEventListener('submit', async e => {
      e.preventDefault();
      const editId        = document.getElementById('note-edit-id').value;
      const clientId      = Number(document.getElementById('note-client').value);
      const type          = document.getElementById('note-type').value;
      const date          = document.getElementById('note-date').value;
      const title         = document.getElementById('note-title').value.trim();
      const content       = document.getElementById('note-content').value.trim();
      const scheduledDate = document.getElementById('note-scheduled-date').value || '';

      if (!clientId || !type || !date || !title) return toast('Preencha os campos obrigatórios.', 'warning');

      const btn = document.getElementById('btn-save-note');
      setSaving(true, btn);
      try {
        let saved;
        if (editId) {
          const allNotes = await dbGetAll_raw('client_notes');
          const existing = allNotes.find(n => Number(n.id) === Number(editId));
          saved = { ...existing, client_id: clientId, type, date, title, content, scheduled_date: scheduledDate, synced_at: new Date().toISOString() };
          await dbPut('client_notes', saved);
          const ok = await patchSheetDB(SHEETS.CLIENT_NOTES, saved.id, saved);
          toast(ok ? 'Nota atualizada!' : 'Nota atualizada localmente', ok ? 'success' : 'warning');
        } else {
          saved = { client_id: clientId, type, date, title, content, scheduled_date: scheduledDate,
            created_by: currentUser?.name || currentUser?.username || '',
            created_at: new Date().toISOString(), synced_at: new Date().toISOString() };
          const newId = await dbAdd('client_notes', saved);
          saved.id = newId;
          const okNew = await postToSheetDB(SHEETS.CLIENT_NOTES, saved);
          toast(okNew ? 'Nota criada e sincronizada!' : 'Nota salva localmente (verifique o GAS)', okNew ? 'success' : 'warning');
        }
        document.getElementById('modal-note').classList.add('hidden');
        await renderClientNotesList();
        await refreshAlertsBadge();

        // Oferecer compartilhamento no WhatsApp
        const clients = await window.getAll('clients');
        const client  = clients.find(c => Number(c.id) === Number(clientId));
        const t = NOTE_TYPES[type] || { icon: '📋', label: type };
        const msgLines = [
          `*Hygicare — ${t.icon} ${t.label}*`,
          `*Cliente:* ${client?.name || '—'}`,
          `*Data:* ${fmtDate(date)}`,
          `*Título:* ${title}`,
        ];
        if (scheduledDate) msgLines.push(`*Agendado para:* ${fmtDate(scheduledDate)}`);
        if (content) msgLines.push(`*Detalhe:* ${content}`);
        const waMsg = msgLines.join('\n');
        document.getElementById('whatsapp-preview').textContent = waMsg;
        document.getElementById('modal-whatsapp').classList.remove('hidden');
        document.getElementById('whatsapp-share').onclick = () => {
          window.open('https://wa.me/?text=' + encodeURIComponent(waMsg), '_blank');
          document.getElementById('modal-whatsapp').classList.add('hidden');
        };
        document.getElementById('whatsapp-skip').onclick = () => {
          document.getElementById('modal-whatsapp').classList.add('hidden');
        };
      } catch(err) {
        toast('Erro ao salvar nota: ' + err.message, 'error');
      } finally {
        setSaving(false, btn);
      }
    });

    async function initClientNotesScreen() {
      const clients = await window.getAll('clients');
      const sel = document.getElementById('note-filter-client');
      if (sel) {
        const cur = sel.value;
        sel.innerHTML = '<option value="">Todos os clientes</option>';
        [...clients].sort((a,b) => (a.name||'').localeCompare(b.name||''))
          .forEach(c => { sel.innerHTML += `<option value="${c.id}">${escHtml(c.name)}</option>`; });
        if (cur) sel.value = cur;
      }
      // filtro de cliente da lista de Visitas
      const vSel = document.getElementById('visit-filter-client');
      if (vSel) {
        const cur = vSel.value;
        vSel.innerHTML = '<option value="">👤 Todos os clientes</option>' +
          [...clients].sort((a,b) => (a.name||'').localeCompare(b.name||''))
            .map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('');
        if (cur) vSel.value = cur;
        _makeSearchable(vSel);
      }
      // pull visitas em background
      if (navigator.onLine && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        (async () => {
          try {
            const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.VISITS}`);
            if (r.ok) { await saveToStore('visits', (await r.json()).data || []); await renderVisitsList(); }
          } catch (e) {}
        })();
      }
      await renderVisitsList();
      await renderClientNotesList();
    }

    // =====================================================
    // VISITAS
    // =====================================================
    function _todayYMD() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    }
    function _visitIsConcluded(v) { return v && v.status === 'concluido'; }
    function _visitDefaultChecklist() {
      try {
        const raw = localStorage.getItem('hygicare_visit_checklist');
        const arr = raw ? JSON.parse(raw) : null;
        if (Array.isArray(arr) && arr.length) return arr;
      } catch (e) {}
      return [
        'Conferência de dosagem',
        'Verificação de bombas / vazão',
        'Inspeção das máquinas',
        'Orientação ao operador',
        'Ajustes de programa',
        'Coleta de amostras',
      ];
    }

    // Serializa os saves de visita p/ evitar corrida no nextId do Apps Script
    let _visitSaveChain = Promise.resolve();
    function _saveVisit(visit) {
      const run = () => _saveVisitInner(visit);
      _visitSaveChain = _visitSaveChain.then(run, run);
      return _visitSaveChain;
    }

    // Grava a visita: local + GAS (insert na 1ª vez pega o id do GAS)
    async function _saveVisitInner(visit) {
      visit.gas_synced = false;
      await dbPut('visits', visit);
      if (!navigator.onLine || !CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return visit;
      try {
        const isNew = String(visit.id).startsWith('tmp_');
        // photos: manda pro Sheets só quando são URLs (pequeno); base64 pendente fica local
        const _stripPhotos = p => {
          const q = { ...p }; delete q.gas_synced;
          if (/"data:/.test(q.photos || '') || (q.photos || '').length > 40000) q.photos = '';
          return q;
        };
        if (isNew) {
          const payload = _stripPhotos(visit); delete payload.id;
          const res = await callGAS('insert', SHEETS.VISITS, payload);
          const newId = res && (res.id || (Array.isArray(res.inserted) && res.inserted[0]));
          if (newId) {
            // se o id que o GAS deu já pertence a OUTRA visita local, é colisão — não sobrescreve
            const clash = (await dbGetAll_raw('visits')).find(x =>
              String(x.id) === String(newId) && String(x.id) !== String(visit.id) &&
              (Number(x.client_id) !== Number(visit.client_id) || String(x.date).slice(0,10) !== String(visit.date).slice(0,10)));
            if (!clash) {
              await dbDelete('visits', visit.id);
              visit.id = newId; visit.gas_synced = true;
              await dbPut('visits', visit);
            } else {
              console.warn('colisão de id de visita evitada', newId);
            }
          }
        } else {
          const ok = await callGAS('update', SHEETS.VISITS, _stripPhotos(visit), visit.id);
          if (ok) { visit.gas_synced = true; await dbPut('visits', visit); }
        }
      } catch (e) { console.warn('visita sync falhou', e); }
      return visit;
    }

    // Garante que existe UMA visita para o cliente naquele dia (sem duplicar)
    const _ensureVisitLocks = new Map();
    async function _ensureVisit(clientId, ymd) {
      if (!clientId) return null;
      ymd = (ymd || _todayYMD()).slice(0, 10);
      const key = clientId + '|' + ymd;
      // trava anti-corrida: espera uma criação em andamento p/ o mesmo cliente+dia
      while (_ensureVisitLocks.get(key)) { try { await _ensureVisitLocks.get(key); } catch (e) {} }
      let _resolveLock;
      _ensureVisitLocks.set(key, new Promise(r => { _resolveLock = r; }));
      try {
        const all = await dbGetAll_raw('visits');
        const same = all.filter(v => Number(v.client_id) === Number(clientId) && String(v.date).slice(0, 10) === ymd);
        if (same.length) {
          // se por algum motivo já houver mais de uma, remove as extras
          if (same.length > 1) { for (const extra of _pickVisitDupes(same)) await _removeVisit(extra); }
          return same[0];
        }
        return await _createVisit(clientId, ymd);
      } finally {
        _resolveLock(); _ensureVisitLocks.delete(key);
      }
    }

    // ranking: mantém a "melhor" e devolve as que devem ser apagadas
    function _pickVisitDupes(list) {
      const score = v => (v.status === 'concluido' ? 1000 : 0)
        + (v.snapshot ? 50 : 0) + ((v.obs || '').length ? 40 : 0)
        + (_visitPhotos(v).length ? 30 : 0)
        + ((() => { try { return JSON.parse(v.checklist || '[]').length ? 20 : 0; } catch (e) { return 0; } })())
        + (String(v.id).startsWith('tmp_') ? 0 : 5);
      const sorted = [...list].sort((a, b) => score(b) - score(a) ||
        String(a.created_at || '').localeCompare(String(b.created_at || '')));
      return sorted.slice(1); // todas menos a melhor
    }
    async function _removeVisit(v) {
      try {
        await dbDelete('visits', v.id);
        if (!String(v.id).startsWith('tmp_')) await callGAS('delete', SHEETS.VISITS, null, v.id);
      } catch (e) { console.warn('remove visita dup', e); }
    }

    async function _createVisit(clientId, ymd) {
      const now = new Date().toISOString();
      const visit = {
        id: 'tmp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10),
        client_id: Number(clientId),
        date: ymd,
        status: 'rascunho',
        tech: currentUser?.name || currentUser?.username || '',
        checklist: '[]',
        obs: '',
        next_visit: '',
        snapshot: '',
        signed: false,
        signature_name: '',
        signature_img: '',
        tech_signature_name: currentUser?.name || currentUser?.username || '',
        tech_signature_img: localStorage.getItem('hygicare_tech_sig_' + (currentUser?.username || '')) || '',
        photos: '[]',
        concluded_at: '', concluded_by: '',
        created_at: now,
        created_by: currentUser?.name || currentUser?.username || '',
      };
      await _saveVisit(visit);
      return visit;
    }

    // Fotos da visita
    // filter(Boolean) pra descartar entradas vazias/corrompidas (ex.: uma
    // foto removida que deixou um slot "" no array) — sem isso virava um
    // <img src=""> quebrado no card e no PDF.
    function _visitPhotos(v) { try { return (JSON.parse(v.photos || '[]') || []).filter(Boolean); } catch (e) { return []; } }
    // Normaliza URL do Drive para uma que funciona em <img> (uc?export=view não funciona mais)
    function _photoSrc(u) {
      if (typeof u !== 'string') return '';
      const m = u.match(/drive\.google\.com\/(?:uc\?[^]*?id=|file\/d\/)([-\w]{20,})/);
      if (m) return 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w1600';
      return u;
    }
    function _compressPhotoJpeg(file, maxDim = 1000, quality = 0.58) {
      return new Promise((resolve, reject) => {
        const rd = new FileReader();
        rd.onerror = reject;
        rd.onload = ev => {
          const img = new Image();
          img.onerror = reject;
          img.onload = () => {
            const sc = Math.min(1, maxDim / img.width, maxDim / img.height);
            const w = Math.round(img.width * sc), h = Math.round(img.height * sc);
            const cv = document.createElement('canvas');
            cv.width = w; cv.height = h;
            const ctx = cv.getContext('2d');
            ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            resolve(cv.toDataURL('image/jpeg', quality));
          };
          img.src = ev.target.result;
        };
        rd.readAsDataURL(file);
      });
    }

    // Resumo do que foi feito no cliente naquele dia (para card e conclusão)
    async function _visitDayData(clientId, ymd, pre) {
      const [vzRecs, records, machines, processes, notes] = pre || await Promise.all([
        dbGetAll_raw('vazao_records'), dbGetAll_raw('records'),
        dbGetAll_raw('machines'), dbGetAll_raw('processes'), dbGetAll_raw('client_notes'),
      ]);
      const mName = id => machines.find(m => Number(m.id) === Number(id))?.name || ('Máq. ' + id);
      const pName = id => processes.find(p => Number(p.id) === Number(id))?.name || ('Proc. ' + id);
      // normaliza qualquer formato de data p/ YYYY-MM-DD (ISO, Date serializada pelo Sheets, DD/MM/YYYY)
      const _ymd = x => {
        if (!x) return '';
        const s = String(x).trim();
        let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (m) return `${m[1]}-${m[2]}-${m[3]}`;
        m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
        if (m) return `${m[3]}-${m[2]}-${m[1]}`;
        const d = new Date(s);
        return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      };
      ymd = _ymd(ymd) || ymd;
      // um registro de produção "cobre" o dia se o dia cai no período dele (início..fim)
      const _covers = r => {
        const a = _ymd(r.date_start), b = _ymd(r.date_end) || a, c = _ymd(r.created_at);
        if (a) return ymd >= a && ymd <= (b || a);
        return (b || c) === ymd;
      };
      const vz = vzRecs.filter(r => Number(r.client_id) === Number(clientId) && _ymd(r.date) === ymd)
        .map(r => ({ machine: mName(r.machine_id), bomba: r.vazao_name || '', value: r.value, unit: r.vazao_unit || '', maint: r.vazao_name === '__manutencao__', selastic: Number(r.selastic_changed) === 1 }));
      const dayRecs = records.filter(r => Number(r.client_id) === Number(clientId) && _covers(r));
      const recs = dayRecs.filter(r => !r.maintenance);
      const prod = recs.map(r => ({ machine: mName(r.machine_id), proc: pName(r.process_id), exec: r.executed||0, canc: r.canceled||0, total: parseFloat(r.total)||0 }));
      const prodTotal = prod.reduce((s,p) => s + p.total, 0);
      // resumo por máquina (o detalhe por processo fica de fora do relatório de visita)
      const _pm = {};
      for (const p of prod) { if (!_pm[p.machine]) _pm[p.machine] = { machine: p.machine, kg: 0, lines: 0 }; _pm[p.machine].kg += p.total; _pm[p.machine].lines++; }
      const prodByMachine = Object.values(_pm).sort((a,b) => b.kg - a.kg);
      // houve um relatório de fechamento nesse dia? (mesmo que 0 kg ou só manutenção)
      const prodHasReport = dayRecs.length > 0;
      const prodMaintMachines = [...new Set(dayRecs.filter(r => r.maintenance).map(r => mName(r.machine_id)))];
      const prodMaintOnly = prodHasReport && recs.length === 0;
      const dayNotes = notes.filter(n => Number(n.client_id) === Number(clientId) && _ymd(n.date || n.created_at) === ymd)
        .map(n => ({ type: n.type || 'Nota', title: n.title || '', content: n.content || '' }));
      return { vz, prod, prodByMachine, prodTotal, prodHasReport, prodMaintMachines, prodMaintOnly, notes: dayNotes };
    }

    // Remove visitas duplicadas (mesmo cliente + mesma data), mantendo a mais completa
    async function _dedupAllVisits() {
      const all = await dbGetAll_raw('visits');
      const groups = {};
      for (const v of all) (groups[Number(v.client_id) + '|' + String(v.date).slice(0, 10)] ||= []).push(v);
      let removed = 0;
      for (const g of Object.values(groups)) {
        if (g.length < 2) continue;
        for (const dup of _pickVisitDupes(g)) { await _removeVisit(dup); removed++; }
      }
      return removed;
    }

    // ── Tela "Finalizar relatório" (a visita abre em tela cheia) ──
    let _visitFocusId = null, _visitFocusDraft = false;
    function _openVisitFocus(id) {
      const card = document.querySelector(`.visit-card[data-visit-id="${CSS.escape(String(id))}"]`);
      if (!card) return;
      document.querySelectorAll('.visit-card--focus').forEach(c => { if (c !== card) c.classList.remove('visit-card--focus'); });
      const b = document.getElementById('vbody-' + id); if (b) b.hidden = false;
      const arr = card.querySelector('.v-arr'); if (arr) arr.textContent = '▼';
      const wasOpen = card.classList.contains('visit-card--focus');
      card.classList.add('visit-card--focus');
      document.body.classList.add('visit-focus-open');
      if (_visitFocusId !== id) {
        card.scrollTop = 0;
        try { history.pushState({ visitFocus: String(id) }, ''); } catch (e) {}
      } else if (!wasOpen) {
        card.scrollTop = card._vfScroll || 0;
      }
      _visitFocusId = id;
      _visitFocusDraft = !card.classList.contains('visit-card--done');
    }
    window._visitHeadTap = function(id, head) {
      if (head.closest('.visit-card')?.classList.contains('visit-card--focus')) return;
      _openVisitFocus(id);
    };
    window._closeVisitFocus = function(fromPop) {
      _visitFocusId = null;
      document.querySelectorAll('.visit-card--focus').forEach(c => {
        c.classList.remove('visit-card--focus');
        const b = c.querySelector('.visit-body'); if (b) b.hidden = true;
        const a = c.querySelector('.v-arr'); if (a) a.textContent = '▶';
      });
      document.body.classList.remove('visit-focus-open');
      if (!fromPop && history.state && history.state.visitFocus) { try { history.back(); } catch (e) {} }
    };
    // Botão "voltar" do celular fecha a tela de finalizar em vez de sair do app
    window.addEventListener('popstate', () => { if (_visitFocusId || document.body.classList.contains('visit-focus-open')) window._closeVisitFocus(true); });

    async function renderVisitsList() {
      const list = document.getElementById('visits-list');
      if (!list) return;
      // preserva o que o usuário já tem na tela (cards abertos, rascunho não salvo, checkboxes)
      const _openBodies = new Set([...list.querySelectorAll('.visit-body')].filter(b => !b.hidden).map(b => b.id));
      const _fieldVals = {};
      list.querySelectorAll('textarea[id^="vobs-"], input[id^="vnext-"]').forEach(el => { _fieldVals[el.id] = el.value; });
      const _ckVals = {};
      list.querySelectorAll('[id^="vck-"]').forEach(g => { _ckVals[g.id] = {}; g.querySelectorAll('input[data-vck]').forEach(cb => { _ckVals[g.id][cb.dataset.vck] = cb.checked; }); });
      const _scrollY = window.scrollY;
      const _vfCard = list.querySelector('.visit-card--focus');
      const _vfScroll = _vfCard ? _vfCard.scrollTop : 0;
      const _restoreVisitUi = () => {
        _openBodies.forEach(id => {
          const b = document.getElementById(id); if (!b) return;
          b.hidden = false;
          const arr = b.closest('.visit-card')?.querySelector('.v-arr'); if (arr) arr.textContent = '▼';
        });
        Object.entries(_fieldVals).forEach(([id, val]) => { const el = document.getElementById(id); if (el && val != null && el.value !== val) el.value = val; });
        Object.entries(_ckVals).forEach(([gid, m]) => { const g = document.getElementById(gid); if (g) g.querySelectorAll('input[data-vck]').forEach(cb => { if (cb.dataset.vck in m) cb.checked = m[cb.dataset.vck]; }); });
        if (Math.abs(window.scrollY - _scrollY) > 4) window.scrollTo(0, _scrollY);
        // Tela "Finalizar relatório": continua aberta após salvar rascunho;
        // fecha sozinha quando o rascunho foi concluído/encerrado.
        if (_visitFocusId) {
          const c = document.querySelector(`.visit-card[data-visit-id="${CSS.escape(String(_visitFocusId))}"]`);
          if (c && !(_visitFocusDraft && c.classList.contains('visit-card--done'))) { c._vfScroll = _vfScroll; _openVisitFocus(_visitFocusId); }
          else window._closeVisitFocus();
        }
      };
      await _dedupAllVisits();
      const fClient = document.getElementById('visit-filter-client')?.value || '';
      const fStatus = document.getElementById('visit-filter-status')?.value || '';
      let [visits, clients] = await Promise.all([dbGetAll_raw('visits'), dbGetAll_raw('clients')]);

      // filtro por papel
      if (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'diretor') {
        const allowed = new Set((await window.getAll('clients')).map(c => Number(c.id)));
        visits = visits.filter(v => allowed.has(Number(v.client_id)));
      }
      if (fClient) visits = visits.filter(v => Number(v.client_id) === Number(fClient));
      if (fStatus) visits = visits.filter(v => (v.status || 'rascunho') === fStatus);
      visits.sort((a,b) => String(b.date).localeCompare(String(a.date)) ||
        String(b.created_at||'').localeCompare(String(a.created_at||'')));

      const badge = document.getElementById('visits-count-badge');
      if (badge) badge.textContent = visits.length;

      if (!visits.length) {
        list.innerHTML = `<div class="empty-state">📋 Nenhuma visita.<p>Uma visita é aberta ao registrar vazão ou fechamento, ou clique em <strong>+ Nova visita hoje</strong>.</p></div>`;
        return;
      }

      const cName = id => clients.find(c => Number(c.id) === Number(id))?.name || ('Cliente #' + id);
      const CKITEMS = _visitDefaultChecklist();
      const pre = await Promise.all([
        dbGetAll_raw('vazao_records'), dbGetAll_raw('records'),
        dbGetAll_raw('machines'), dbGetAll_raw('processes'), dbGetAll_raw('client_notes'),
      ]);
      const rows = await Promise.all(visits.map(async v => {
        const concl = _visitIsConcluded(v);
        let d = await _visitDayData(v.client_id, String(v.date).slice(0,10), pre);
        if (concl && v.snapshot) { try { d = { prodTotal: 0, vz: [], prod: [], notes: [], ...JSON.parse(v.snapshot) }; } catch (e) {} }
        const _selasticCount = d.vz.filter(x => x.selastic).length;
        const chips = [
          d.vz.length ? `💧 ${d.vz.filter(x=>!x.maint).length} leitura(s)` : '',
          _selasticCount ? `🔧 ${_selasticCount} selastic` : '',
          d.prod.length ? `📋 ${(d.prodTotal).toLocaleString('pt-BR',{maximumFractionDigits:0})} kg` : (d.prodHasReport ? '📋 fechamento' : ''),
          d.notes.length ? `📝 ${d.notes.length} nota(s)` : '',
        ].filter(Boolean).join(' · ') || 'sem registros ainda';
        const bid = 'vbody-' + v.id;
        let ckDone = []; try { ckDone = JSON.parse(v.checklist || '[]'); } catch (e) {}
        const ckSet = new Set(ckDone);
        const ckEditHtml = CKITEMS.map(it => `
          <label><input type="checkbox" data-vck="${escHtml(it)}" ${ckSet.has(it) ? 'checked' : ''}> ${escHtml(it)}</label>`).join('');
        const ckViewHtml = ckDone.length
          ? `<div class="visit-panel"><h4>✅ Checklist realizado</h4><div class="visit-ck-view">${ckDone.map(it => `<div>✔️ ${escHtml(it)}</div>`).join('')}</div></div>`
          : '';
        const admBtns = currentUser?.role === 'admin'
          ? `<button class="btn-secondary btn-sm" onclick="window._reopenVisit('${v.id}')">↩️ Reabrir</button>
             <button class="btn-danger btn-sm" onclick="window._deleteVisit('${v.id}')">🗑️</button>` : '';
        const photos = _visitPhotos(v);
        const photoThumbs = photos.map((src, pi) => `
          <div class="visit-photo">
            <img src="${_photoSrc(src)}" loading="lazy" onclick="window._visitViewPhoto(this.src)">
            ${concl ? '' : `<button class="visit-photo-x" onclick="window._visitRemovePhoto('${v.id}',${pi})" title="Remover">✕</button>`}
          </div>`).join('');
        const photosPanel = (photos.length || !concl) ? `
          <div class="visit-panel"><h4>📷 Fotos${photos.length ? ' (' + photos.length + ')' : ''}</h4>
            <div class="visit-photos">${photoThumbs}
              ${concl ? '' : `<label class="visit-photo-add">＋<input type="file" accept="image/*" multiple style="display:none" onchange="window._visitAddPhotos('${v.id}',this)"></label>`}
            </div>
            ${(!photos.length && concl) ? '<div class="visit-empty">Sem fotos.</div>' : ''}
          </div>` : '';
        return `
        <div class="visit-card${concl ? ' visit-card--done' : ''}" data-visit-id="${v.id}">
          <div class="vf-bar">
            <button type="button" class="vf-back" onclick="window._closeVisitFocus()">← Voltar</button>
            <span class="vf-title">${concl ? 'Relatório da visita' : 'Finalizar relatório'}</span>
          </div>
          <div class="visit-head" onclick="window._visitHeadTap('${v.id}', this)">
            <span class="vh-ico">${concl ? '🟢' : '📋'}</span>
            <div class="vh-main">
              <div class="vh-name">${escHtml(cName(v.client_id))}</div>
              <div class="vh-meta"><span>📅 ${fmtDate(v.date)}</span>${v.tech ? `<span>👷 ${escHtml(v.tech)}</span>` : ''}<span>${chips}</span></div>
            </div>
            <span class="visit-pill ${concl ? 'visit-pill--done' : 'visit-pill--draft'}">${concl ? 'Concluído' : 'Rascunho'}</span>
            ${concl ? '' : `<button class="btn-primary btn-sm" style="flex-shrink:0;white-space:nowrap" onclick="event.stopPropagation();window._concludeVisit('${v.id}', true)" title="Concluir sem precisar abrir o card — não pede assinatura">✅ Concluir</button>`}
            ${currentUser?.role === 'admin'
              ? `<button class="btn-danger btn-sm" style="flex-shrink:0" onclick="event.stopPropagation();window._deleteVisit('${v.id}')" title="Excluir visita">🗑️</button>`
              : `<button class="btn-danger btn-sm" style="flex-shrink:0;opacity:.4;cursor:not-allowed" onclick="event.stopPropagation();toast('🔒 Apenas o admin pode excluir relatórios. Solicite a exclusão ao administrador.', 'warning')" title="Apenas o admin pode excluir">🗑️</button>`}
            <span class="v-arr" style="font-size:0.7rem;color:#94a3b8;flex-shrink:0">▶</span>
          </div>
          <div id="${bid}" hidden class="visit-body">
            <div class="visit-panel"><h4>🗓️ Resumo do dia</h4>${_visitDayDataHtml(d)}</div>
            ${concl ? `
              ${ckViewHtml}
              ${v.obs ? `<div class="visit-panel"><h4>📝 Observações</h4><div class="visit-obs-view">${escHtml(v.obs)}</div></div>` : ''}
              ${photosPanel}
              <div class="visit-conclmeta">Concluído por <strong>${escHtml(v.concluded_by||v.tech||'')}</strong> em ${v.concluded_at ? fmtDate(v.concluded_at) : '—'} · ${v.signed ? '✍️ cliente assinou' : 'cliente não assinou'}${v.tech_signature_img ? ' · 👷 técnico assinou' : ''}</div>
              <div class="visit-actions">
                <button class="btn-primary btn-sm" onclick="window._visitPdf('${v.id}')">📄 PDF</button>
                <button class="btn-secondary btn-sm" onclick="window._visitSign('${v.id}')">✍️ Assinatura</button>
                ${admBtns}
              </div>
            ` : `
              <div class="visit-panel">
                <h4>✅ Checklist da visita</h4>
                <div id="vck-${v.id}" class="visit-ck-grid">${ckEditHtml}</div>
              </div>
              ${photosPanel}
              <label class="visit-field-label">📝 Observações / serviços realizados</label>
              <textarea id="vobs-${v.id}" class="form-input" placeholder="Ex: troca da bomba 2, ajuste de dosagem do detergente, treinamento do operador…">${escHtml(v.obs||'')}</textarea>
              <label class="visit-field-label" style="margin-top:0.7rem">📅 Próxima visita (opcional)</label>
              <input type="date" id="vnext-${v.id}" class="form-input" value="${v.next_visit||''}" style="max-width:200px">
              <div class="visit-actions">
                <button class="btn-secondary btn-sm" onclick="window._saveVisitDraft('${v.id}')">💾 Salvar rascunho</button>
                <button class="btn-primary btn-sm" onclick="window._concludeVisit('${v.id}')">✅ Concluir visita</button>
                ${currentUser?.role === 'admin' ? `<button class="btn-secondary btn-sm" onclick="window._closeVisitAdmin('${v.id}')" title="Encerra sem exigir informações completas nem pedir assinatura">🔒 Encerrar</button><button class="btn-danger btn-sm" onclick="window._deleteVisit('${v.id}')">🗑️</button>` : ''}
              </div>
            `}
          </div>
        </div>`;
      }));
      list.innerHTML = rows.join('');
      _restoreVisitUi();
    }

    function _visitDayDataHtml(d) {
      const fmtN = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
      const pumps = d.vz.filter(x => !x.maint);
      const maint = d.vz.filter(x => x.maint);
      const sub = (n, txt) => `<div style="font-weight:800;font-size:0.8rem;margin:0.55rem 0 0.3rem;color:var(--text)"><span style="color:var(--primary,#2563eb)">${n}.</span> ${txt}</div>`;

      let h = sub(1, '💧 Vazão');
      if (maint.length) h += `<div class="visit-maint">🔧 Máquina(s) em manutenção: ${maint.map(x => escHtml(x.machine)).join(', ')}</div>`;
      if (pumps.length) {
        const pm = [...new Set(pumps.map(x => x.machine))];
        const selasticPumps = pumps.filter(x => x.selastic);
        h += `<div style="font-size:0.82rem">✔️ Aferição de vazão realizada — ${pumps.length} leitura(s) em ${pm.length} máquina(s)${pm.length ? ': ' + pm.map(escHtml).join(', ') : ''}.</div>
          ${selasticPumps.length ? `<div style="font-size:0.8rem;color:#92400e;font-weight:700;margin-top:0.25rem">🔧 Selastic trocado: ${selasticPumps.map(x => escHtml(x.bomba)).join(', ')}</div>` : ''}
          <details style="margin-top:0.3rem"><summary style="font-size:0.75rem;color:var(--primary,#2563eb);cursor:pointer">ver leituras</summary>
          <table><thead><tr><th>Máquina</th><th>Bomba</th><th style="text-align:right">Leitura</th></tr></thead>
          <tbody>${pumps.map(x => `<tr><td>${escHtml(x.machine)}</td><td>${escHtml(x.bomba)}${x.selastic ? ' <span style="font-size:0.65rem;background:#fef3c7;color:#92400e;border-radius:4px;padding:1px 4px;font-weight:700">🔧</span>' : ''}</td><td style="text-align:right;font-weight:600">${fmtN(x.value)} ${escHtml(x.unit)}</td></tr>`).join('')}</tbody></table></details>`;
      } else if (!maint.length) {
        h += '<div class="visit-empty">Sem leituras de vazão neste dia.</div>';
      }

      h += sub(2, '📋 Fechamento dos dados da Lavanderia');
      const pbm = d.prodByMachine || (d.prod && d.prod.length ? (() => {
        const m = {}; d.prod.forEach(p => { (m[p.machine] ||= { machine: p.machine, kg: 0 }).kg += p.total; });
        return Object.values(m).sort((a, b) => b.kg - a.kg);
      })() : []);
      if (pbm.length) {
        h += `<div style="font-size:0.82rem;font-weight:800;color:#16a34a;margin-bottom:0.25rem">Total processado: ${fmtN(d.prodTotal)} kg</div>
          <table><tbody>${pbm.map(m => `<tr><td>${escHtml(m.machine)}</td><td style="text-align:right;font-weight:600">${fmtN(m.kg)} kg</td></tr>`).join('')}</tbody></table>`;
      } else if (d.prodMaintOnly) {
        h += `<div class="visit-empty">🔧 Fechamento emitido neste dia — máquina(s) em manutenção${d.prodMaintMachines && d.prodMaintMachines.length ? ': ' + d.prodMaintMachines.map(escHtml).join(', ') : ''}. Sem quilos processados.</div>`;
      } else if (d.prodHasReport) {
        h += '<div class="visit-empty">📋 Relatório de fechamento emitido neste dia (sem quilos processados).</div>';
      } else {
        h += '<div class="visit-empty">Sem fechamento de produção neste dia.</div>';
      }

      if (d.notes.length) {
        h += sub(3, '📝 Notas do dia');
        h += d.notes.map(n => `<div style="font-size:0.8rem;margin-bottom:0.2rem"><strong>${escHtml(n.type)}${n.title ? ' — ' + escHtml(n.title) : ''}:</strong> ${escHtml(n.content)}</div>`).join('');
      }
      return h;
    }

    async function _getVisit(id) {
      return (await dbGetAll_raw('visits')).find(v => String(v.id) === String(id));
    }

    function _readVisitChecklist(id) {
      return [...document.querySelectorAll(`#vck-${id} input[data-vck]`)]
        .filter(c => c.checked).map(c => c.dataset.vck);
    }

    const _isDataUri = s => typeof s === 'string' && s.startsWith('data:');

    // Sobe pro Drive (em segundo plano) as fotos ainda em base64; troca por URL
    let _flushingPhotos = new Set();
    async function _flushVisitPhotos(v) {
      if (!navigator.onLine || !CONFIG.GAS_URL || CONFIG.GAS_URL.includes('YOUR_GAS_URL')) return v;
      if (_flushingPhotos.has(String(v.id))) return v;
      const cur = await _getVisit(v.id); if (!cur) return v;
      let arr = _visitPhotos(cur);
      const pend = arr.map((s, i) => ({ s, i })).filter(x => _isDataUri(x.s));
      if (!pend.length) return cur;
      _flushingPhotos.add(String(v.id));
      try {
        const res = await callGAS('uploadVisitPhotos', null,
          pend.map(x => ({ base64: x.s, filename: 'visita_' + v.id + '_' + x.i + '.jpg' })));
        const results = res && res.results;
        if (Array.isArray(results)) {
          const latest = await _getVisit(v.id) || cur;
          const lArr = _visitPhotos(latest);
          results.forEach((r, k) => { const i = pend[k].i; if (r && r.ok && r.url && lArr[i] === pend[k].s) lArr[i] = r.url; });
          latest.photos = JSON.stringify(lArr);
          await _saveVisit(latest);
          if (!document.getElementById('screen-client-notes')?.classList.contains('hidden')) renderVisitsList();
        }
      } catch (e) { console.warn('upload fotos visita', e); }
      finally { _flushingPhotos.delete(String(v.id)); }
      return v;
    }

    window._visitAddPhotos = async function(id, input) {
      const files = [...(input.files || [])].filter(f => f.type.startsWith('image/'));
      input.value = '';
      if (!files.length) return;
      const v = await _getVisit(id); if (!v) return;
      const arr = _visitPhotos(v);
      if (arr.length + files.length > 8) return toast('Máximo de 8 fotos por visita.', 'warning');
      showOverlay('Processando foto(s)…');
      try {
        const compressed = await Promise.all(files.map(f => _compressPhotoJpeg(f).catch(() => null)));
        compressed.forEach(c => { if (c) arr.push(c); });
        v.photos = JSON.stringify(arr);
        await dbPut('visits', v);          // grava local na hora, sem esperar rede
      } catch (e) { toast('Erro ao processar foto.', 'error'); }
      finally { hideOverlay(); }
      await renderVisitsList();
      document.getElementById('vbody-' + id)?.removeAttribute('hidden');
      _flushVisitPhotos(v);               // sobe pro Drive em segundo plano
    };
    window._visitRemovePhoto = async function(id, idx) {
      const v = await _getVisit(id); if (!v) return;
      const arr = _visitPhotos(v);
      arr.splice(idx, 1);
      v.photos = JSON.stringify(arr);
      await dbPut('visits', v);
      await renderVisitsList();
      document.getElementById('vbody-' + id)?.removeAttribute('hidden');
      _saveVisit(v);   // sincroniza em segundo plano
    };
    window._visitViewPhoto = function(src) {
      const o = document.createElement('div');
      o.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;padding:12px';
      o.innerHTML = `<img src="${src}" style="max-width:100%;max-height:100%;object-fit:contain">`;
      o.onclick = () => o.remove();
      document.body.appendChild(o);
    };

    window._saveVisitDraft = async function(id) {
      const v = await _getVisit(id); if (!v) return;
      v.obs = document.getElementById('vobs-' + id)?.value || '';
      v.next_visit = document.getElementById('vnext-' + id)?.value || '';
      v.checklist = JSON.stringify(_readVisitChecklist(id));
      await _saveVisit(v);
      await _flushVisitPhotos(v);
      if (v.next_visit) await _scheduleNextVisitNote(v);
      toast('Rascunho salvo.', 'success');
      await renderVisitsList();
    };

    // skipSignPrompt: true quando vem do botão rápido no card da lista (sem
    // abrir o card) — aí não faz sentido empurrar a tela de assinatura logo
    // em seguida, só encerra o relatório mesmo.
    window._concludeVisit = async function(id, skipSignPrompt) {
      const v = await _getVisit(id); if (!v) return;
      v.obs = document.getElementById('vobs-' + id)?.value || v.obs || '';
      v.next_visit = document.getElementById('vnext-' + id)?.value || v.next_visit || '';
      if (document.getElementById('vck-' + id)) v.checklist = JSON.stringify(_readVisitChecklist(id));
      if (!await confirmAction('Concluir o relatório desta visita?\n\nDepois de concluído, o conteúdo fica congelado e o PDF é liberado.', '✅ Concluir')) return;
      showOverlay('Concluindo…');
      try {
        const d = await _visitDayData(v.client_id, String(v.date).slice(0,10));
        v.snapshot = JSON.stringify(d);
        v.status = 'concluido';
        v.concluded_at = new Date().toISOString();
        v.concluded_by = currentUser?.name || currentUser?.username || '';
        await _saveVisit(v);
        await _flushVisitPhotos(v);
        if (v.next_visit) await _scheduleNextVisitNote(v);
        toast('✅ Visita concluída! PDF liberado.', 'success', 5000);
        await renderVisitsList();
      } finally { hideOverlay(); }
      // Oferece a coleta de assinatura logo após concluir (só no fluxo completo)
      if (!skipSignPrompt) setTimeout(() => window._visitSign(id), 300);
    };

    // Encerrar (admin): mesma coisa que concluir, mas sem exigir dados
    // completos nem abrir a assinatura automaticamente — pra relatórios que
    // não precisam de todo o detalhe (ex.: visita rápida, sem muito a
    // registrar). O admin ainda pode abrir a assinatura depois, manualmente,
    // se quiser.
    window._closeVisitAdmin = async function(id) {
      if (currentUser?.role !== 'admin') return toast('Apenas admin.', 'error');
      const v = await _getVisit(id); if (!v) return;
      v.obs = document.getElementById('vobs-' + id)?.value || v.obs || '';
      v.next_visit = document.getElementById('vnext-' + id)?.value || v.next_visit || '';
      if (document.getElementById('vck-' + id)) v.checklist = JSON.stringify(_readVisitChecklist(id));
      if (!await confirmAction('Encerrar esta visita sem exigir informações completas?\n\nO relatório é marcado como concluído direto — sem pedir assinatura na hora.', '🔒 Encerrar')) return;
      showOverlay('Encerrando…');
      try {
        const d = await _visitDayData(v.client_id, String(v.date).slice(0,10));
        v.snapshot = JSON.stringify(d);
        v.status = 'concluido';
        v.concluded_at = new Date().toISOString();
        v.concluded_by = currentUser?.name || currentUser?.username || '';
        await _saveVisit(v);
        await _flushVisitPhotos(v);
        if (v.next_visit) await _scheduleNextVisitNote(v);
        toast('🔒 Visita encerrada.', 'success', 4000);
        await renderVisitsList();
      } finally { hideOverlay(); }
    };

    window._reopenVisit = async function(id) {
      if (currentUser?.role !== 'admin') return;
      const v = await _getVisit(id); if (!v) return;
      if (!await confirmAction('Reabrir esta visita para edição?', '↩️ Reabrir')) return;
      v.status = 'rascunho'; v.concluded_at = ''; v.concluded_by = '';
      await _saveVisit(v);
      toast('Visita reaberta.', 'info');
      await renderVisitsList();
    };

    window._deleteVisit = async function(id) {
      if (currentUser?.role !== 'admin') return toast('Apenas admin.', 'error');
      const v = await _getVisit(id); if (!v) return;
      if (!await confirmAction('Excluir esta visita?\n\nOs registros de vazão/produção não são apagados, só o relatório de visita.', '🗑️ Excluir', true)) return;
      await dbDelete('visits', v.id);
      if (!String(v.id).startsWith('tmp_')) { try { await callGAS('delete', SHEETS.VISITS, null, v.id); } catch (e) {} }
      toast('Visita excluída.', 'success');
      await renderVisitsList();
    };

    // ---- PDF do relatório de visita ----
    async function _visitReportHtml(v) {
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(x => Number(x.id) === Number(v.client_id)) || {};
      let d = { vz: [], prod: [], prodTotal: 0, notes: [] };
      if (v.snapshot) { try { d = { ...d, ...JSON.parse(v.snapshot) }; } catch (e) {} }
      else d = await _visitDayData(v.client_id, String(v.date).slice(0, 10));
      let ck = []; try { ck = JSON.parse(v.checklist || '[]'); } catch (e) {}
      const fmtN = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 1 });
      const C = getPdfColor();

      const pumps = d.vz.filter(x => !x.maint);
      const maint = d.vz.filter(x => x.maint);
      const pumpMachines = [...new Set(pumps.map(x => x.machine))];
      let vzHtml = '';
      if (pumps.length) {
        vzHtml = `<p>✔️ Foi realizada a <strong>aferição de vazão das bombas</strong> nesta visita — ${pumps.length} leitura(s) em ${pumpMachines.length} máquina(s)${pumpMachines.length ? ': ' + pumpMachines.map(escHtml).join(', ') : ''}.</p>
        <p class="muted" style="font-size:9px">Os valores medidos ficam registrados no histórico de vazão do cliente.</p>`;
      }
      const selasticPumps = pumps.filter(x => x.selastic);
      if (selasticPumps.length) vzHtml += `<p style="color:#92400e;font-size:11px;font-weight:700;margin-top:6px">🔧 Selastic trocado nesta visita: ${selasticPumps.map(x=>escHtml(x.bomba)).join(', ')}</p>`;
      if (maint.length) vzHtml += `<p style="color:#b45309;font-size:11px;margin-top:6px">🔧 Máquina(s) em manutenção no dia: ${maint.map(x=>escHtml(x.machine)).join(', ')}</p>`;
      if (!vzHtml) vzHtml = '<p class="muted">Sem leituras de vazão neste dia.</p>';

      let prodHtml = '';
      const pbm = d.prodByMachine || (d.prod && d.prod.length ? (() => {
        const m = {}; d.prod.forEach(p => { (m[p.machine] ||= { machine: p.machine, kg: 0 }).kg += p.total; });
        return Object.values(m).sort((a, b) => b.kg - a.kg);
      })() : []);
      if (pbm.length) {
        prodHtml = `<p style="font-size:11px;font-weight:800;color:#16a34a;margin:2px 0 5px">Total processado no dia: ${fmtN(d.prodTotal)} kg</p>
          <table><thead><tr><th>Máquina</th><th style="text-align:right">Total processado</th></tr></thead><tbody>${
          pbm.map((m,i) => `<tr style="${i%2?'background:#f8fafc':''}"><td>${escHtml(m.machine)}</td><td style="text-align:right;font-weight:700;color:#16a34a">${fmtN(m.kg)} kg</td></tr>`).join('')
        }</tbody></table>
        <p class="muted" style="font-size:9px">O detalhamento por processo consta no relatório de produção do período.</p>`;
      } else if (d.prodMaintOnly) {
        prodHtml = `<p class="muted">🔧 Fechamento emitido neste dia com máquina(s) em manutenção${d.prodMaintMachines && d.prodMaintMachines.length ? ': ' + d.prodMaintMachines.map(escHtml).join(', ') : ''}. Sem quilos processados.</p>`;
      } else if (d.prodHasReport) {
        prodHtml = '<p class="muted">Relatório de fechamento emitido neste dia (sem quilos processados).</p>';
      } else prodHtml = '<p class="muted">Não houve fechamento de produção neste dia.</p>';

      const ckHtml = ck.length
        ? `<ul style="margin:4px 0 0;padding-left:18px">${ck.map(i => `<li style="margin:2px 0">${escHtml(i)}</li>`).join('')}</ul>`
        : '<p class="muted">Nenhum item marcado.</p>';

      const notesHtml = d.notes.length
        ? d.notes.map(n => `<p style="margin:3px 0"><strong>${escHtml(n.type)}${n.title?' — '+escHtml(n.title):''}:</strong> ${escHtml(n.content)}</p>`).join('')
        : '';

      const photos = _visitPhotos(v);
      // fotos vão para a página 2 quando há mais de 2 fotos OU a observação é longa;
      // caso contrário entram no rodapé da página 1
      const _obs = v.obs || '';
      const bigObs = _obs.length > 260 || _obs.split('\n').length > 4;
      const photosPage2 = photos.length > 2 || bigObs;
      // max-height inline (não depende da especificidade do CSS) + sem
      // largura fixa — uma foto estreita/retrato não deixa um box vazio do
      // lado, o tamanho acompanha a proporção real da imagem
      const _photoMaxH = photosPage2 ? 340 : 150;
      const photosSection = photos.length
        ? `<div class="photoblock${photosPage2 ? ' photopage' : ''}"><h2>📷 Registro Fotográfico</h2><div class="photos">${photos.map(src => `<img src="${_photoSrc(src)}" style="max-height:${_photoMaxH}px">`).join('')}</div></div>`
        : '';

      const sigCol = (title, name, img, when) => `
        <td class="sigcell">
          <div class="sigline">${img ? `<img src="${img}">` : ''}</div>
          <div class="signame">${escHtml(name || '—')}</div>
          <div class="sigrole">${title}${when ? ' · ' + when : ''}</div>
        </td>`;
      const whenStr = v.concluded_at ? new Date(v.concluded_at).toLocaleDateString('pt-BR') : fmtDate(v.date);
      let sigRow = sigCol('Técnico responsável', v.tech_signature_name || v.tech, v.tech_signature_img, whenStr);
      if (v.signed) sigRow += sigCol('Cliente', v.signature_name, v.signature_img, whenStr);
      else sigRow += `<td class="sigcell"><div class="sigline"></div><div class="sigrole" style="margin-top:6px">Cliente — não assinado na visita</div></td>`;

      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#1e293b;padding:14mm 15mm;line-height:1.45}
.abar{display:flex;gap:8px;margin-bottom:14px}.btn-p{padding:7px 14px;background:${C};color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:11px;font-weight:700}
.hdr{background:${C};color:#fff;padding:18px 22px;border-radius:10px;display:flex;justify-content:space-between;align-items:center;gap:14px}
.hdr .ttl{font-size:17px;font-weight:800;letter-spacing:.3px}
.hdr .sub{font-size:9.5px;color:rgba(255,255,255,.78);margin-top:3px}
.info{display:flex;flex-wrap:wrap;gap:6px 26px;margin:14px 0 4px;padding:11px 14px;background:#f8fafc;border:1px solid #e5e7eb;border-radius:9px;font-size:10.5px}
.info b{display:block;font-size:8.5px;color:#64748b;text-transform:uppercase;letter-spacing:.6px;font-weight:700;margin-bottom:1px}
.lead{font-size:10.5px;color:#64748b;margin:9px 0 2px}
h2{font-size:12px;color:${C};padding:5px 0 3px;margin:12px 0 5px;border-bottom:2px solid ${C};text-transform:uppercase;letter-spacing:.6px}
p{font-size:10.5px;margin:3px 0}
table{width:100%;border-collapse:collapse;font-size:10.5px;margin-top:4px}
th{background:${C};color:#fff;padding:5px 8px;text-align:left;font-size:8.5px;text-transform:uppercase;letter-spacing:.4px}
td{padding:5px 8px;border-bottom:1px solid #eef2f7}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
.muted{color:#94a3b8;font-size:10.5px;padding:5px 2px}
.obs{white-space:pre-wrap;background:#f8fafc;border:1px solid #e5e7eb;border-radius:8px;padding:11px 13px;font-size:11px;line-height:1.6}
ul{margin:4px 0 0;padding-left:20px}li{margin:2px 0;font-size:11px}
.photoblock{page-break-inside:avoid}
.photopage{page-break-before:always}
.photos{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}
.photos img{max-width:48%;width:auto;height:auto;object-fit:contain;border-radius:8px;border:1px solid #e5e7eb;background:#f8fafc}
.photoblock:not(.photopage){margin-top:14px}
.sigs{margin-top:22px;page-break-inside:avoid}
.sigs table{border:none}.sigcell{width:50%;padding:0 14px;vertical-align:bottom;border:none}
.sigline{height:70px;border-bottom:1.5px solid #111;display:flex;align-items:flex-end}
.sigline img{max-height:66px;max-width:100%}
.signame{font-size:11px;font-weight:600;margin-top:5px}
.sigrole{font-size:8.5px;color:#9ca3af}
.footer{margin-top:24px;padding-top:9px;border-top:1px solid #e5e7eb;font-size:8.5px;color:#9ca3af;text-align:center}
@media print{.abar{display:none}body{padding:9mm}@page{size:A4 portrait;margin:11mm}}`;

      return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Visita — ${escHtml(c.name||'')} - ${fmtDate(v.date).replace(/\//g,'-')}</title><style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:7px 14px;border:1px solid #d1d5db;border-radius:6px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr">
  <div>${getPdfLogoHtml(true)}</div>
  <div style="text-align:right">
    <div class="ttl">RELATÓRIO DE VISITA</div>
    <div class="sub">Documento de atendimento técnico</div>
  </div>
</div>
<div class="info">
  <div><b>Cliente</b>${escHtml(c.name||'—')}</div>
  <div><b>Cidade</b>${escHtml(c.city||'—')}</div>
  <div><b>Data da visita</b>${fmtDate(v.date)}</div>
  <div><b>Técnico</b>${escHtml(v.tech||v.tech_signature_name||'—')}</div>
</div>
<p class="lead">Este documento resume o que foi realizado na visita técnica ao cliente na data acima.</p>
<h2>1 · 💧 Vazão</h2>${vzHtml}
<h2>2 · 📋 Fechamento dos Dados da Lavanderia</h2>${prodHtml}
<h2>3 · ✅ Checklist Realizado</h2>${ckHtml}
${photosPage2 ? '' : photosSection}
${v.obs ? `<h2>4 · 📝 Observações / Serviços Realizados</h2><div class="obs">${escHtml(v.obs)}</div>` : ''}
${notesHtml ? `<h2>🗒️ Notas do Dia</h2>${notesHtml}` : ''}
<div class="sigs"><table><tr>${sigRow}</tr></table></div>
<div class="footer">${getPdfFooterHtml('Relatório de Visita')}</div>
${photosPage2 ? photosSection : ''}
</body></html>`;
    }

    // Overlay em tela cheia com o relatório num <iframe> — não depende de pop-up (mobile)
    function _openReportOverlay(html, filename) {
      document.getElementById('_report-overlay')?.remove();
      const wrap = document.createElement('div');
      wrap.id = '_report-overlay';
      wrap.style.cssText = 'position:fixed;inset:0;z-index:100000;background:#fff;display:flex;flex-direction:column';
      const bar = document.createElement('div');
      bar.style.cssText = 'display:flex;gap:8px;padding:8px 10px;background:#0f172a;flex-shrink:0';
      bar.innerHTML = `<button id="_ro-print" style="flex:1;padding:10px;border:none;border-radius:8px;background:#2563eb;color:#fff;font-weight:700;font-size:14px;cursor:pointer">🖨️ Salvar / Imprimir PDF</button>
        <button id="_ro-close" style="padding:10px 18px;border:none;border-radius:8px;background:#374151;color:#fff;font-weight:700;font-size:14px;cursor:pointer">✕ Fechar</button>`;
      const frame = document.createElement('iframe');
      frame.style.cssText = 'flex:1;width:100%;border:none;background:#fff';
      frame.setAttribute('title', filename || 'Relatório');
      wrap.appendChild(bar); wrap.appendChild(frame);
      document.body.appendChild(wrap);
      frame.srcdoc = html.replace(/<div class="abar">[\s\S]*?<\/div>/, ''); // remove a barra interna
      wrap.querySelector('#_ro-close').onclick = () => wrap.remove();
      wrap.querySelector('#_ro-print').onclick = () => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); }
        catch (e) { window.print(); }
      };
    }

    window._visitPdf = async function(id) {
      // abre a janela ANTES do await pra não perder o gesto do usuário (mobile bloqueia)
      const w = window.open('', '_blank');
      if (w) w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando…</p></body></html>');
      const v = await _getVisit(id);
      if (!v) { if (w) w.close(); return; }
      const html = await _visitReportHtml(v);
      if (w && !w.closed) { w.document.open(); w.document.write(html); w.document.close(); }
      else _openReportOverlay(html, 'Relatorio_Visita');   // pop-up bloqueado → mostra na própria tela
    };

    window._visitShare = async function(id) {
      const v = await _getVisit(id); if (!v) return;
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(x => Number(x.id) === Number(v.client_id)) || {};
      let d = { vz: [], prod: [], prodTotal: 0 }; try { d = { ...d, ...JSON.parse(v.snapshot || '{}') }; } catch (e) {}
      let ck = []; try { ck = JSON.parse(v.checklist || '[]'); } catch (e) {}
      const linhas = [
        `*Hygicare — Relatório de Visita*`, ``,
        `👥 Cliente: ${c.name || ''}`,
        `📅 Data: ${fmtDate(v.date)}`,
        v.tech ? `👷 Técnico: ${v.tech}` : '',
        ``,
        d.vz.filter(x=>!x.maint).length ? `💧 ${d.vz.filter(x=>!x.maint).length} leitura(s) de vazão` : '',
        d.vz.filter(x=>x.selastic).length ? `🔧 Selastic trocado: ${d.vz.filter(x=>x.selastic).map(x=>x.bomba).join(', ')}` : '',
        d.prod.length ? `📋 Fechamento: ${Number(d.prodTotal).toLocaleString('pt-BR',{maximumFractionDigits:0})} kg` : '',
        ck.length ? `✅ Checklist: ${ck.join(', ')}` : '',
        v.obs ? `📝 ${v.obs}` : '',
      ].filter(Boolean);

      let link = '';
      if (navigator.onLine && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        showOverlay('Gerando PDF…');
        try {
          const html = await _visitReportHtml(v);
          const name = 'Visita_' + (c.name||'cliente').replace(/[^a-zA-Z0-9]/g,'_') + '_' + String(v.date).slice(0,10);
          const res = await callGAS('savePdfHtml', null, { html, name });
          if (res && (res.viewUrl || res.downloadUrl)) link = res.viewUrl || res.downloadUrl;
        } catch (e) {}
        hideOverlay();
      }
      if (link) linhas.push('', `📄 PDF: ${link}`);
      const msg = linhas.join('\n');
      if (navigator.share) {
        try { await navigator.share({ title: 'Relatório de Visita', text: msg }); return; } catch (e) {}
      }
      const w = window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank');
      if (!w) {
        try { await navigator.clipboard.writeText(msg); toast('Mensagem copiada — cole no WhatsApp.', 'success', 5000); }
        catch (e) { toast('Não foi possível abrir o WhatsApp.', 'warning'); }
      }
      if (!link) {
        try { _openReportOverlay(await _visitReportHtml(v), 'Relatorio_Visita'); } catch (e) {}
      }
    };

    // ---- Assinaturas (técnico + cliente) ----
    let _vsCtx = null;
    function _vsWirePad(cv) {
      if (!cv) return;
      cv._ink = false;
      if (cv.dataset.wired) return;
      cv.dataset.wired = '1';
      const ctx = cv.getContext('2d');
      ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
      let drawing = false;
      const pos = e => {
        const r = cv.getBoundingClientRect();
        const t = e.touches ? e.touches[0] : e;
        return { x: (t.clientX - r.left) * (cv.width / r.width), y: (t.clientY - r.top) * (cv.height / r.height) };
      };
      const down = e => { e.preventDefault(); drawing = true; const p = pos(e); ctx.beginPath(); ctx.moveTo(p.x, p.y); };
      const move = e => { if (!drawing) return; e.preventDefault(); const p = pos(e); ctx.lineTo(p.x, p.y); ctx.stroke(); cv._ink = true; };
      const up = () => { drawing = false; };
      cv.addEventListener('pointerdown', down); cv.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      cv.addEventListener('touchstart', down, { passive: false });
      cv.addEventListener('touchmove', move, { passive: false });
      cv.addEventListener('touchend', up);
    }
    function _vsClearPad(cv) { if (!cv) return; cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); cv._ink = false; }
    function _vsDrawInto(cv, dataUrl) {
      _vsClearPad(cv);
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      img.src = dataUrl;
      cv._ink = true;
    }

    window._visitSign = async function(id) {
      const v = await _getVisit(id); if (!v) return;
      _vsCtx = { id };
      const tc = document.getElementById('vs-tech-canvas'), cc = document.getElementById('vs-canvas');
      _vsWirePad(tc); _vsWirePad(cc);
      const savedTech = localStorage.getItem('hygicare_tech_sig_' + (currentUser?.username || '')) || '';
      _vsDrawInto(tc, v.tech_signature_img || savedTech);
      _vsDrawInto(cc, v.signature_img || '');
      document.getElementById('vs-tech-name').value = v.tech_signature_name || currentUser?.name || currentUser?.username || '';
      document.getElementById('vs-signed').checked = v.signed !== false;
      document.getElementById('vs-name').value = v.signature_name || '';
      document.getElementById('modal-visit-sign').classList.remove('hidden');
    };
    document.getElementById('vs-tech-clear')?.addEventListener('click', () => _vsClearPad(document.getElementById('vs-tech-canvas')));
    document.getElementById('vs-clear')?.addEventListener('click', () => _vsClearPad(document.getElementById('vs-canvas')));
    document.getElementById('vs-cancel')?.addEventListener('click', () =>
      document.getElementById('modal-visit-sign').classList.add('hidden'));
    document.getElementById('vs-confirm')?.addEventListener('click', async () => {
      if (!_vsCtx) return;
      const v = await _getVisit(_vsCtx.id); if (!v) return;
      const tc = document.getElementById('vs-tech-canvas'), cc = document.getElementById('vs-canvas');
      const techName = document.getElementById('vs-tech-name').value.trim();
      v.tech_signature_name = techName;
      if (tc._ink) {
        v.tech_signature_img = tc.toDataURL('image/png');
        if (document.getElementById('vs-tech-remember').checked && currentUser?.username)
          localStorage.setItem('hygicare_tech_sig_' + currentUser.username, v.tech_signature_img);
      }
      const signed = document.getElementById('vs-signed').checked;
      const name = document.getElementById('vs-name').value.trim();
      if (signed) {
        if (!name) return toast('Informe o nome de quem assinou pelo cliente.', 'warning');
        if (!cc._ink) return toast('Peça a assinatura do cliente, ou desmarque "Cliente assinou".', 'warning');
        v.signed = true; v.signature_name = name; v.signature_img = cc.toDataURL('image/png');
      } else {
        v.signed = false; v.signature_name = name; v.signature_img = '';
      }
      await _saveVisit(v);
      document.getElementById('modal-visit-sign').classList.add('hidden');
      toast('✍️ Assinaturas salvas.', 'success');
      await renderVisitsList();
    });

    // Cria/atualiza uma nota de agendamento (mantém o alerta de "agendamento pendente")
    async function _scheduleNextVisitNote(v) {
      if (!v.next_visit) return;
      try {
        const notes = await dbGetAll_raw('client_notes');
        const exists = notes.find(n => Number(n.client_id) === Number(v.client_id) &&
          (n.scheduled_date || '') === v.next_visit);
        if (exists) return;
        const now = new Date().toISOString();
        const note = {
          id: genId(), client_id: Number(v.client_id), type: 'Agendamento',
          title: 'Próxima visita', content: 'Agendado no relatório de visita de ' + fmtDate(v.date),
          date: _todayYMD(), created_by: currentUser?.name || '', created_at: now,
          synced_at: now, scheduled_date: v.next_visit,
        };
        await dbPut('client_notes', note);
        await callGAS('insert', SHEETS.CLIENT_NOTES, note);
      } catch (e) { console.warn('agendamento', e); }
    }

    // + Nova visita hoje
    document.getElementById('btn-new-visit')?.addEventListener('click', async () => {
      const clients = [...(await window.getAll('clients'))]
        .filter(c => c.active !== false && c.active !== 0 && c.active !== 'false')
        .sort((a,b) => (a.name||'').localeCompare(b.name||''));
      if (!clients.length) return toast('Nenhum cliente ativo.', 'warning');
      const sel = document.getElementById('nv-client');
      sel.innerHTML = '<option value="">Selecionar cliente…</option>' +
        clients.map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('');
      _makeSearchable(sel);
      document.getElementById('nv-date').value = _todayYMD();
      document.getElementById('modal-new-visit').classList.remove('hidden');
    });
    document.getElementById('nv-cancel')?.addEventListener('click', () =>
      document.getElementById('modal-new-visit').classList.add('hidden'));
    document.getElementById('nv-create')?.addEventListener('click', async () => {
      const cid = Number(document.getElementById('nv-client')?.value || 0);
      const ymd = document.getElementById('nv-date')?.value || _todayYMD();
      if (!cid) return toast('Selecione um cliente.', 'warning');
      document.getElementById('modal-new-visit').classList.add('hidden');
      await _ensureVisit(cid, ymd);
      toast('Visita aberta.', 'success');
      await renderVisitsList();
    });
    document.getElementById('visit-filter-client')?.addEventListener('change', renderVisitsList);
    document.getElementById('visit-filter-status')?.addEventListener('change', renderVisitsList);

    async function initPdfReportsScreen() {
      // Sincronizar dados em background para garantir dados frescos nos PDFs
      if (navigator.onLine && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
        syncVazaoData().catch(() => {});
        // Sincroniza records e client_notes (usados nos PDFs de produção)
        const _pullStore = async (sheet, store) => {
          try {
            const r = await fetch(`${gasApiUrl()}?sheet=${sheet}`);
            if (r.ok) { const items = (await r.json()).data || []; if (items.length) await saveToStore(store, items); }
          } catch(e) {}
        };
        _pullStore(SHEETS.RECORDS, 'records').catch(() => {});
        _pullStore(SHEETS.CLIENT_NOTES, 'client_notes').catch(() => {});
      }

      const clients = await window.getAll('clients');
      const sorted = [...clients].sort((a,b) => (a.name||'').localeCompare(b.name||''));
      const clientOpts = '<option value="">Selecionar cliente...</option>' +
        sorted.map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('');

      // Campos internos (ocultos) lidos pelos geradores — recebem as mesmas opções
      ['pdf-client-select','pdf-vazao-client','pdf-mach-client','pdf-summary-client','pdf-cancel-client','pdf-selastic-client'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const cur = el.value;
        el.innerHTML = clientOpts;
        if (cur) el.value = cur;
      });

      // Filtro único do topo
      const gClient = document.getElementById('pdf-global-client');
      const gStart  = document.getElementById('pdf-global-start');
      const gEnd    = document.getElementById('pdf-global-end');
      if (gClient) {
        const cur = gClient.value;
        gClient.innerHTML = '<option value="">👥 Todos os clientes</option>' +
          sorted.map(c => `<option value="${c.id}">${escHtml(c.name)}</option>`).join('');
        if (cur) gClient.value = cur;
        _makeSearchable(gClient);
      }

      // Datas padrão: mês atual (só na primeira vez — mantém o que o usuário escolheu)
      const _ymd = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const _presetRange = p => {
        const d = new Date();
        const end = _ymd(d);
        if (p === '30d') { const x = new Date(d); x.setDate(x.getDate()-29); return [_ymd(x), end]; }
        if (p === '3m')  { const x = new Date(d.getFullYear(), d.getMonth()-2, 1); return [_ymd(x), end]; }
        if (p === 'year') return [`${d.getFullYear()}-01-01`, end];
        return [_ymd(new Date(d.getFullYear(), d.getMonth(), 1)), end];
      };
      const _markPreset = () => {
        document.querySelectorAll('#rpt-filter .pdf-preset').forEach(b => {
          const [s, e] = _presetRange(b.dataset.p);
          b.classList.toggle('active', gStart?.value === s && gEnd?.value === e);
        });
      };
      // Copia o filtro do topo para os campos de cada relatório
      const _syncPdfFilters = () => {
        const c = gClient?.value || '';
        const s = gStart?.value || '';
        const e = gEnd?.value || '';
        ['pdf-client-select','pdf-vazao-client','pdf-mach-client','pdf-summary-client','pdf-cancel-client','pdf-selastic-client'].forEach(id => {
          const el = document.getElementById(id); if (el) el.value = c;
        });
        ['summary','client','vazao','group','cancel','operator','selastic'].forEach(k => {
          const st = document.getElementById(`pdf-${k}-start`); if (st) st.value = s;
          const en = document.getElementById(`pdf-${k}-end`);   if (en) en.value = e;
        });
        document.querySelectorAll('#screen-pdf-reports .rpt-card[data-needs-client]').forEach(card => {
          card.classList.toggle('rpt-disabled', !c);
          card.querySelectorAll('.rpt-btns button').forEach(b => { b.disabled = !c; });
        });
        _markPreset();
      };
      if (gStart && gEnd && !gStart.value && !gEnd.value) {
        [gStart.value, gEnd.value] = _presetRange('month');
      }

      const opCard = document.getElementById('pdf-operator-card');
      const showOp = currentUser?.role === 'admin' || currentUser?.role === 'gerente';
      if (opCard) opCard.style.display = showOp ? '' : 'none';

      // Clientes por Vendedor — somente admin
      const cbsCard = document.getElementById('pdf-cbs-card');
      const showCbs = currentUser?.role === 'admin';
      if (cbsCard) {
        cbsCard.style.display = showCbs ? '' : 'none';
        const cbsSel = document.getElementById('pdf-cbs-seller');
        if (cbsSel) {
          const sellers = [...new Set(clients.map(c => (c.seller || '').trim()).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b));
          const cur = cbsSel.value;
          cbsSel.innerHTML = '<option value="">👥 Todos os vendedores</option>' +
            sellers.map(s => `<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('');
          if (cur) cbsSel.value = cur;
          _makeSearchable(cbsSel);
        }
      }
      const adminSec = document.getElementById('pdf-admin-section');
      if (adminSec) adminSec.style.display = (showOp || showCbs) ? '' : 'none';

      // Eventos do filtro (uma única vez por tela)
      const screen = document.getElementById('screen-pdf-reports');
      if (!screen.dataset.presetsWired) {
        screen.dataset.presetsWired = '1';
        gClient?.addEventListener('change', _syncPdfFilters);
        gStart?.addEventListener('change', _syncPdfFilters);
        gEnd?.addEventListener('change', _syncPdfFilters);
        screen.addEventListener('click', e => {
          const btn = e.target.closest('#rpt-filter .pdf-preset');
          if (!btn) return;
          [gStart.value, gEnd.value] = _presetRange(btn.dataset.p);
          _syncPdfFilters();
        });
      }
      _syncPdfFilters();

      // Filtro fica fixo logo abaixo do cabeçalho (que também é fixo) ao rolar
      const hdr = document.querySelector('header');
      screen.style.setProperty('--rpt-sticky-top', `${hdr ? Math.round(hdr.getBoundingClientRect().height) : 0}px`);
    }

    // Comprime imagem antes de salvar no localStorage / GAS
    function _compressImage(file, maxW, maxH, quality) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = reject;
        reader.onload = ev => {
          const img = new Image();
          img.onerror = reject;
          img.onload = () => {
            const scale = Math.min(1, maxW / img.width, maxH / img.height);
            const w = Math.round(img.width * scale);
            const h = Math.round(img.height * scale);
            const canvas = document.createElement('canvas');
            canvas.width = w; canvas.height = h;
            canvas.getContext('2d').drawImage(img, 0, 0, w, h);
            resolve(canvas.toDataURL('image/png'));
          };
          img.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    // Tela de configurações de layout dos PDFs
    async function initPdfConfigScreen() {
      const b64 = localStorage.getItem('hygicare_logo_b64');
      const prev = document.getElementById('pdf-cfg-logo-preview');
      if (prev) prev.innerHTML = b64
        ? `<img src="${b64}" style="max-width:100%;max-height:100%;object-fit:contain">`
        : '<span style="color:var(--text-muted,#9ca3af);font-size:.82rem">Sem logo</span>';

      const colorEl  = document.getElementById('pdf-cfg-color');
      const nameEl   = document.getElementById('pdf-cfg-company-name');
      const subEl    = document.getElementById('pdf-cfg-company-sub');
      const footerEl = document.getElementById('pdf-cfg-footer-text');
      if (colorEl)  colorEl.value  = localStorage.getItem('pdf_color') || '#1a3f5c';
      if (nameEl)   nameEl.value   = localStorage.getItem('pdf_company_name') || 'HYGICARE';
      if (subEl)    subEl.value    = localStorage.getItem('pdf_company_subtitle') || 'Lavanderia Industrial';
      if (footerEl) footerEl.value = localStorage.getItem('pdf_footer_text') || '';

      const screen = document.getElementById('screen-pdf-config');
      if (!screen || screen.dataset.cfgWired) return;
      screen.dataset.cfgWired = '1';

      document.getElementById('pdf-cfg-logo-input')?.addEventListener('change', async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const compressed = await _compressImage(file, 400, 160, 0.9);
          localStorage.setItem('hygicare_logo_b64', compressed);
          callGAS('upsert', 'Config', { chave: 'hygicare_logo_b64', valor: compressed });
          const prev = document.getElementById('pdf-cfg-logo-preview');
          if (prev) prev.innerHTML = `<img src="${compressed}" style="max-width:100%;max-height:100%;object-fit:contain">`;
          toast('Logo salvo e sincronizado com todos os usuários!', 'success');
        } catch { toast('Erro ao processar imagem.', 'error'); }
      });

      document.getElementById('pdf-cfg-logo-clear')?.addEventListener('click', () => {
        localStorage.removeItem('hygicare_logo_b64');
        callGAS('upsert', 'Config', { chave: 'hygicare_logo_b64', valor: '' });
        const prev = document.getElementById('pdf-cfg-logo-preview');
        if (prev) prev.innerHTML = '<span style="color:var(--text-muted,#9ca3af);font-size:.82rem">Sem logo</span>';
        const inp = document.getElementById('pdf-cfg-logo-input');
        if (inp) inp.value = '';
        toast('Logo removido.', 'info', 2000);
      });

      document.getElementById('pdf-cfg-save')?.addEventListener('click', () => {
        const color  = document.getElementById('pdf-cfg-color')?.value  || '#1a3f5c';
        const name   = (document.getElementById('pdf-cfg-company-name')?.value  || '').trim() || 'HYGICARE';
        const sub    = (document.getElementById('pdf-cfg-company-sub')?.value   || '').trim() || 'Lavanderia Industrial';
        const footer = (document.getElementById('pdf-cfg-footer-text')?.value   || '').trim();

        localStorage.setItem('pdf_color', color);
        localStorage.setItem('pdf_company_name', name);
        localStorage.setItem('pdf_company_subtitle', sub);
        localStorage.setItem('pdf_footer_text', footer);

        callGAS('upsert', 'Config', { chave: 'pdf_color',            valor: color  });
        callGAS('upsert', 'Config', { chave: 'pdf_company_name',     valor: name   });
        callGAS('upsert', 'Config', { chave: 'pdf_company_subtitle', valor: sub    });
        callGAS('upsert', 'Config', { chave: 'pdf_footer_text',      valor: footer });

        toast('Configurações de PDF salvas e sincronizadas!', 'success');
      });
    }

    document.getElementById('btn-pdf-client')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const clientId = document.getElementById('pdf-client-select')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const startDate = document.getElementById('pdf-client-start')?.value || '';
      const endDate   = document.getElementById('pdf-client-end')?.value   || '';

      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc"><p style="color:#546e7a;font-size:1rem">⏳ Gerando ficha...</p></body></html>');

      const [clients, records, machines, processes, notes] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('records'),
        dbGetAll_raw('machines'), dbGetAll_raw('processes'),
        dbGetAll_raw('client_notes'),
      ]);

      const client = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) { w.close(); return toast('Cliente não encontrado.', 'error'); }

      let cRecords = records.filter(r => Number(r.client_id) === Number(clientId));
      if (startDate) cRecords = cRecords.filter(r => (r.date_start||r.created_at||'').slice(0,10) >= startDate);
      if (endDate)   cRecords = cRecords.filter(r => (r.date_start||r.created_at||'').slice(0,10) <= endDate);
      cRecords.sort((a,b) => (a.date_start||'').localeCompare(b.date_start||''));

      let cNotes = notes.filter(n => Number(n.client_id) === Number(clientId));
      if (startDate) cNotes = cNotes.filter(n => (n.date||'').slice(0,10) >= startDate);
      if (endDate)   cNotes = cNotes.filter(n => (n.date||'').slice(0,10) <= endDate);
      cNotes.sort((a,b) => (a.date||'').localeCompare(b.date||''));

      const machineMap  = Object.fromEntries(machines.map(m => [m.id, m.name]));
      const processMap  = Object.fromEntries(processes.map(p => [p.id, p.name]));
      const totalKg  = cRecords.reduce((s, r) => s + (Number(r.total) || 0), 0);
      const totalPcs = cRecords.reduce((s, r) => s + (Number(r.capacity) || 0), 0);

      const fmtDate = d => { if (!d) return '-'; const p = new Date(d.length <= 10 ? d + 'T00:00:00' : d); return isNaN(p) ? '-' : p.toLocaleDateString('pt-BR'); };
      const fmtKg   = n => Number(n).toLocaleString('pt-BR', {minimumFractionDigits:1, maximumFractionDigits:1}) + ' kg';
      const periodStr = (startDate || endDate)
        ? `${startDate ? fmtDate(startDate) : 'início'} a ${endDate ? fmtDate(endDate) : 'hoje'}`
        : 'Todo o período';

      const noteTypeLabel = Object.fromEntries(getNoteTypes().map(t => [t.key, `${t.icon} ${t.label}`]));

      const recGroups = {};
      for (const r of cRecords) {
        const key = `${r.date_start||r.created_at||''}|||${r.machine_id}`;
        if (!recGroups[key]) recGroups[key] = { date: r.date_start||r.created_at||'', machName: machineMap[r.machine_id]||'-', rows: [], totalKg: 0 };
        recGroups[key].rows.push(r);
        recGroups[key].totalKg += Number(r.total || 0);
      }
      const recordRows = Object.values(recGroups)
        .sort((a,b) => (a.date||'').localeCompare(b.date||''))
        .map(g => {
          const sub = g.rows
            .sort((a,b) => (Number(b.total)||0) - (Number(a.total)||0))
            .map(r => `<tr style="background:#f9fafb"><td></td><td></td><td style="padding-left:12px;color:#374151">↳ ${escHtml(processMap[r.process_id]||'-')}</td><td style="text-align:right">${(Number(r.capacity)||0).toLocaleString('pt-BR')}</td><td style="text-align:right">${fmtKg(r.total)}</td><td>${r.executed?'✅ Exec.':r.canceled?'❌ Canc.':'⏳ Pend.'}</td></tr>`).join('');
          return `<tr style="background:#dbeafe;font-weight:700"><td style="color:#1e3a8a">${fmtDate(g.date)}</td><td style="color:#1e3a8a">${escHtml(g.machName)}</td><td></td><td style="text-align:right"></td><td style="text-align:right;color:#1e3a8a">${fmtKg(g.totalKg)}</td><td></td></tr>${sub}`;
        }).join('') || '<tr><td colspan="6" style="text-align:center;color:#94a3b8;padding:12px">Nenhum lançamento no período</td></tr>';

      const noteRows = cNotes.map(n =>
        `<tr><td>${fmtDate(n.date)}</td><td>${noteTypeLabel[n.type]||n.type||'-'}</td><td><strong>${escHtml(n.title||'-')}</strong></td><td style="max-width:220px">${escHtml(n.content||'-')}</td><td>${escHtml(n.created_by||'-')}</td></tr>`
      ).join('');

      const infoItems = [
        client.cnpj    ? `<div class="ii"><strong>CNPJ/CPF</strong>${escHtml(client.cnpj)}</div>` : '',
        client.phone   ? `<div class="ii"><strong>Telefone</strong>${escHtml(client.phone)}</div>` : '',
        client.address ? `<div class="ii"><strong>Endereço</strong>${escHtml(client.address)}</div>` : '',
        client.city    ? `<div class="ii"><strong>Cidade</strong>${escHtml(client.city)}</div>` : '',
        client.seller  ? `<div class="ii"><strong>Consultor</strong>${escHtml(client.seller)}</div>` : '',
        client.email   ? `<div class="ii"><strong>E-mail</strong>${escHtml(client.email)}</div>` : '',
      ].filter(Boolean).join('');

      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8">
<title>Ficha — ${escHtml(client.name)}</title>
<style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:12px;color:#1e293b;padding:16mm 18mm}
h1{font-size:17px;color:#111827;margin-bottom:2px}h2{font-size:12px;color:#1a3f5c;margin:14px 0 6px;border-bottom:1.5px solid #d1d5db;padding-bottom:3px}
.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:12px}
.logo{font-weight:900;font-size:15px;color:#111827;letter-spacing:.03em}.logo-sub{font-size:9px;color:#6b7280;font-weight:400;letter-spacing:.05em;text-transform:uppercase}
.info-grid{display:grid;grid-template-columns:1fr 1fr;gap:3px 16px;margin-bottom:10px}
.ii{font-size:10px}.ii strong{color:#6b7280;text-transform:uppercase;font-size:9px;display:block}
.kpis{display:flex;gap:8px;margin:10px 0 12px}.kpi{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 12px;text-align:center;flex:1}
.kv{font-size:17px;font-weight:800;color:#111827}.kl{font-size:9px;color:#6b7280;margin-top:1px;text-transform:uppercase}.kd{font-size:8px;color:#9ca3af;margin-top:2px;font-style:italic}
.period{font-size:10px;color:#6b7280;margin-bottom:10px}
table{width:100%;border-collapse:collapse;font-size:10.5px}th{background:#1a3f5c;color:#fff;padding:5px 7px;text-align:left;font-size:9.5px;text-transform:uppercase}
td{padding:4px 7px;border-bottom:1px solid #f1f5f9}tr:nth-child(even) td{background:#f8fafc}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:7px 14px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.footer{margin-top:16px;padding-top:8px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:7px 14px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(false)}<h1 style="margin-top:6px;font-size:17px;color:#111827">${escHtml(client.name)}</h1></div>
<div style="text-align:right;font-size:10px;color:#6b7280">Gerado em ${new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})}</div></div>
<div class="info-grid">${infoItems}</div>
<p class="period">📅 Período: <strong>${periodStr}</strong></p>
<div class="kpis">
<div class="kpi"><div class="kv">${cRecords.length}</div><div class="kl">Lançamentos</div><div class="kd">linhas de máquina/processo</div></div>
<div class="kpi"><div class="kv">${fmtKg(totalKg)}</div><div class="kl">Total kg</div><div class="kd">peso total processado</div></div>
<div class="kpi"><div class="kv">${totalPcs.toLocaleString('pt-BR')}</div><div class="kl">Peças</div><div class="kd">itens/enxovais processados</div></div>
<div class="kpi"><div class="kv">${cNotes.length}</div><div class="kl">Notas</div><div class="kd">ocorrências e manutenções</div></div>
</div>
<h2>📋 Histórico de Produção</h2>
<table><thead><tr><th>Data</th><th>Máquina</th><th>Processo</th><th style="text-align:right">Peças</th><th style="text-align:right">Total kg</th><th>Status</th></tr></thead>
<tbody>${recordRows}</tbody></table>
${cNotes.length > 0
  ? `<h2>🔧 Manutenção / Notas</h2><table><thead><tr><th>Data</th><th>Tipo</th><th>Título</th><th>Descrição</th><th>Por</th></tr></thead><tbody>${noteRows}</tbody></table>`
  : `<p style="color:#9ca3af;font-size:10px;margin-top:12px;padding:6px 0;border-top:1px solid #f1f5f9">🔧 Manutenção / Notas — nenhuma ocorrência no período</p>`}
<div class="footer">${getPdfFooterHtml('Ficha do Cliente')}</div>
</body></html>`;

      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF VAZÃO POR CLIENTE (Item 5)
    // =====================================================
    document.getElementById('btn-pdf-vazao')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const clientId  = document.getElementById('pdf-vazao-client')?.value;
      const startDate = document.getElementById('pdf-vazao-start')?.value || '';
      const endDate   = document.getElementById('pdf-vazao-end')?.value   || '';
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      const [clients, vazoes, vazaoRecs, machines] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('vazoes'),
        dbGetAll_raw('vazao_records'), dbGetAll_raw('machines'),
      ]);
      const client = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) { w.close(); return toast('Cliente não encontrado.', 'error'); }
      // vazoes são ligadas a machines, não a clients — percorrer a cadeia
      const cMachines   = machines.filter(m => Number(m.client_id) === Number(clientId));
      const cMachineIds = new Set(cMachines.map(m => Number(m.id)));
      const machMap     = Object.fromEntries(cMachines.map(m => [m.id, m.name]));
      const cVazoes     = vazoes.filter(v => cMachineIds.has(Number(v.machine_id)));
      // Pré-filtra todos os registros do cliente para evitar varrer a lista completa N vezes
      const clientRecs  = vazaoRecs.filter(r => Number(r.client_id) === Number(clientId));
      const fmtD = d => { if (!d) return '-'; const p = new Date(d.length<=10?d+'T00:00:00':d); return isNaN(p)?'-':p.toLocaleDateString('pt-BR'); };
      const periodLabel = startDate && endDate
        ? `${fmtD(startDate)} a ${fmtD(endDate)}`
        : startDate ? `A partir de ${fmtD(startDate)}`
        : endDate   ? `Até ${fmtD(endDate)}`
        : 'Todo o período';
      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
h1{font-size:15px;color:#111827;margin:6px 0 2px}
h2{font-size:11px;color:#1a3f5c;margin:14px 0 5px;border-bottom:1px solid #d1d5db;padding-bottom:3px;text-transform:uppercase;letter-spacing:.04em}
h3{font-size:10px;color:#374151;margin:10px 0 4px;font-weight:700}
.period{font-size:10px;color:#6b7280;margin-bottom:10px}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#1a3f5c;color:#fff;padding:4px 7px;text-align:left;font-size:9px;text-transform:uppercase}
td{padding:3px 7px;border-bottom:1px solid #f1f5f9}tr:nth-child(even) td{background:#f8fafc}
.pump-block{margin:6px 0 12px 0;page-break-inside:avoid;break-inside:avoid}
.pump-title{font-size:10px;font-weight:700;color:#1a3f5c;padding:5px 7px;background:#eff6ff;border-left:3px solid #1a3f5c;display:flex;justify-content:space-between;align-items:center}
.pump-count{font-weight:400;color:#6b7280;font-size:9px}
.no-recs{color:#94a3b8;font-style:italic;padding:4px 7px;font-size:9px}
.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;

      const fmtVal = val => val != null ? Number(val).toLocaleString('pt-BR',{maximumFractionDigits:2}) : '-';

      // Agrupar vazões por máquina, com histórico completo por bomba
      const bodyHtml = cMachines.length === 0
        ? '<p style="color:#94a3b8;text-align:center;padding:16px">Nenhuma máquina cadastrada para este cliente.</p>'
        : cMachines.map(m => {
            const mv = cVazoes.filter(v => Number(v.machine_id) === Number(m.id));
            if (!mv.length) return '';
            const recDateStr = r => ((r.date || r.created_at || '').substring(0, 10));
            const pumpSections = mv.map(v => {
              const vNameNorm = (v.name || '').trim().toLowerCase();
              let vRecs = clientRecs.filter(r =>
                Number(r.machine_id) === Number(m.id) &&
                (r.vazao_name || '').trim().toLowerCase() === vNameNorm);
              if (startDate) vRecs = vRecs.filter(r => recDateStr(r) >= startDate);
              if (endDate)   vRecs = vRecs.filter(r => recDateStr(r) <= endDate);
              const sorted = vRecs.sort((a,b) => recDateStr(b).localeCompare(recDateStr(a)));
              const unit = escHtml(v.unit || '-');
              // Variação % de cada leitura vs a anterior (mesma lógica/cores do
              // histórico no app: aumento em vermelho, queda em verde)
              const pctVsPrev = (idx) => {
                const prev = sorted[idx + 1];
                if (!prev || Number(prev.value) === 0) return null;
                return ((Number(sorted[idx].value) - Number(prev.value)) / Math.abs(Number(prev.value))) * 100;
              };
              const detailRows = sorted.length
                ? sorted.map((r, idx) => {
                    const pct = pctVsPrev(idx);
                    const varCell = pct === null
                      ? `<span style="color:#9ca3af">—</span>`
                      : `<span style="color:${pct >= 0 ? '#dc2626' : '#16a34a'};font-weight:700">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}%</span>`;
                    return `<tr>
                    <td>${fmtD(r.date || r.created_at)}</td>
                    <td style="text-align:right;font-weight:600">${fmtVal(r.value)}</td>
                    <td style="color:#6b7280">${unit}</td>
                    <td style="text-align:right">${varCell}</td>
                  </tr>`;
                  }).join('')
                : `<tr><td colspan="4" class="no-recs">Sem leituras no período</td></tr>`;
              return `<div class="pump-block">
  <div class="pump-title">${escHtml(v.name||'-')} <span class="pump-count">${sorted.length} leitura${sorted.length!==1?'s':''}</span></div>
  <table><thead><tr><th>Data</th><th style="text-align:right">Leitura</th><th>Unidade</th><th style="text-align:right">Variação</th></tr></thead>
  <tbody>${detailRows}</tbody></table>
</div>`;
            }).join('');
            // Registros de manutenção desta máquina
            let maintRecs = clientRecs.filter(r =>
              Number(r.machine_id) === Number(m.id) && r.vazao_name === '__manutencao__');
            if (startDate) maintRecs = maintRecs.filter(r => recDateStr(r) >= startDate);
            if (endDate)   maintRecs = maintRecs.filter(r => recDateStr(r) <= endDate);
            maintRecs.sort((a,b) => recDateStr(b).localeCompare(recDateStr(a)));
            const maintSection = maintRecs.length ? `
<div class="pump-block" style="margin-top:8px">
  <div class="pump-title" style="background:#fff7ed;border-left-color:#d97706;color:#92400e">
    🔧 Manutenção <span class="pump-count" style="color:#b45309">${maintRecs.length} registro${maintRecs.length!==1?'s':''}</span>
  </div>
  <table><thead><tr><th style="background:#d97706">Data</th><th style="background:#d97706" colspan="2">Observação</th></tr></thead>
  <tbody>${maintRecs.map(r => `<tr><td>${fmtD(r.date || r.created_at)}</td><td colspan="2" style="color:#92400e;font-style:italic">Em manutenção</td></tr>`).join('')}</tbody></table>
</div>` : '';
            return `<h3>⚙️ ${escHtml(m.name)}</h3>${pumpSections}${maintSection}`;
          }).join('') || '<p style="color:#94a3b8;text-align:center;padding:16px">Nenhuma vazão cadastrada para este cliente.</p>';

      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Vazão — ${escHtml(client.name)}</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(false)}<h1 style="margin-top:5px">${escHtml(client.name)}</h1></div>
<div style="text-align:right;font-size:10px;color:#6b7280">Gerado em ${new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric'})}</div></div>
<p class="period">📅 Período: <strong>${periodLabel}</strong></p>
<h2>💧 Relatório de Vazão</h2>
${bodyHtml}
<div class="footer">${getPdfFooterHtml('Relatório de Vazão')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF TROCAS DE SELASTIC (mangueira que succiona o produto)
    // =====================================================
    document.getElementById('btn-pdf-selastic')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const clientId  = document.getElementById('pdf-selastic-client')?.value;
      const startDate = document.getElementById('pdf-selastic-start')?.value || '';
      const endDate   = document.getElementById('pdf-selastic-end')?.value   || '';
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      const [clients, vazoes, vazaoRecs, machines] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('vazoes'),
        dbGetAll_raw('vazao_records'), dbGetAll_raw('machines'),
      ]);
      const client = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) { w.close(); return toast('Cliente não encontrado.', 'error'); }
      const cMachines   = machines.filter(m => Number(m.client_id) === Number(clientId));
      const cMachineIds = new Set(cMachines.map(m => Number(m.id)));
      const cVazoes     = vazoes.filter(v => cMachineIds.has(Number(v.machine_id)));
      // Todas as trocas já registradas (sem filtro de período — usado pra
      // calcular "última troca" de verdade, independente do período escolhido)
      const allSwaps = vazaoRecs.filter(r =>
        Number(r.client_id) === Number(clientId) && Number(r.selastic_changed));
      const recDateStr = r => ((r.date || r.created_at || '').substring(0, 10));
      const fmtD = d => { if (!d) return '-'; const p = new Date(d.length<=10?d+'T00:00:00':d); return isNaN(p)?'-':p.toLocaleDateString('pt-BR'); };
      const periodLabel = startDate && endDate
        ? `${fmtD(startDate)} a ${fmtD(endDate)}`
        : startDate ? `A partir de ${fmtD(startDate)}`
        : endDate   ? `Até ${fmtD(endDate)}`
        : 'Todo o período';
      const today = new Date().toISOString().slice(0, 10);
      const daysBetween = (a, b) => Math.round((new Date(b+'T00:00:00') - new Date(a+'T00:00:00')) / 86400000);

      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
h1{font-size:15px;color:#111827;margin:6px 0 2px}
h2{font-size:11px;color:#1a3f5c;margin:14px 0 5px;border-bottom:1px solid #d1d5db;padding-bottom:3px;text-transform:uppercase;letter-spacing:.04em}
h3{font-size:10px;color:#374151;margin:10px 0 4px;font-weight:700}
.period{font-size:10px;color:#6b7280;margin-bottom:10px}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#1a3f5c;color:#fff;padding:4px 7px;text-align:left;font-size:9px;text-transform:uppercase}
td{padding:3px 7px;border-bottom:1px solid #f1f5f9}tr:nth-child(even) td{background:#f8fafc}
.pump-block{margin:6px 0 12px 0;page-break-inside:avoid;break-inside:avoid}
.pump-title{font-size:10px;font-weight:700;color:#1a3f5c;padding:5px 7px;background:#eff6ff;border-left:3px solid #1a3f5c;display:flex;justify-content:space-between;align-items:center}
.pump-count{font-weight:400;color:#6b7280;font-size:9px}
.last-swap{font-size:10px;font-weight:700;padding:4px 7px}
.no-recs{color:#94a3b8;font-style:italic;padding:4px 7px;font-size:9px}
.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;

      // Agrupar por máquina → bomba, com a última troca (sempre, sem filtro
      // de período) e o histórico de trocas dentro do período escolhido
      const bodyHtml = cMachines.length === 0
        ? '<p style="color:#94a3b8;text-align:center;padding:16px">Nenhuma máquina cadastrada para este cliente.</p>'
        : cMachines.map(m => {
            const mv = cVazoes.filter(v => Number(v.machine_id) === Number(m.id));
            if (!mv.length) return '';
            const pumpSections = mv.map(v => {
              const vNameNorm = (v.name || '').trim().toLowerCase();
              const pumpSwaps = allSwaps.filter(r =>
                Number(r.machine_id) === Number(m.id) &&
                (r.vazao_name || '').trim().toLowerCase() === vNameNorm
              ).sort((a,b) => recDateStr(b).localeCompare(recDateStr(a)));
              const last = pumpSwaps[0];
              let lastHtml;
              if (!last) {
                lastHtml = `<div class="last-swap" style="color:#dc2626">⚠️ Nenhuma troca registrada ainda</div>`;
              } else {
                const d = daysBetween(recDateStr(last), today);
                const color = d > 180 ? '#dc2626' : d > 90 ? '#b45309' : '#16a34a';
                lastHtml = `<div class="last-swap" style="color:${color}">Última troca: ${fmtD(last.date || last.created_at)} (${d} dia${d!==1?'s':''} atrás)</div>`;
              }
              let periodSwaps = pumpSwaps;
              if (startDate) periodSwaps = periodSwaps.filter(r => recDateStr(r) >= startDate);
              if (endDate)   periodSwaps = periodSwaps.filter(r => recDateStr(r) <= endDate);
              const detailRows = periodSwaps.length
                ? periodSwaps.map(r => `<tr><td>${fmtD(r.date || r.created_at)}</td><td>${escHtml(r.user || '-')}</td></tr>`).join('')
                : `<tr><td colspan="2" class="no-recs">Nenhuma troca no período selecionado</td></tr>`;
              return `<div class="pump-block">
  <div class="pump-title">${escHtml(v.name||'-')} <span class="pump-count">${periodSwaps.length} troca${periodSwaps.length!==1?'s':''} no período</span></div>
  ${lastHtml}
  <table><thead><tr><th>Data da troca</th><th>Registrado por</th></tr></thead>
  <tbody>${detailRows}</tbody></table>
</div>`;
            }).join('');
            return pumpSections ? `<h3>⚙️ ${escHtml(m.name)}</h3>${pumpSections}` : '';
          }).join('') || '<p style="color:#94a3b8;text-align:center;padding:16px">Nenhuma vazão cadastrada para este cliente.</p>';

      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Trocas de Selastic — ${escHtml(client.name)}</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(false)}<h1 style="margin-top:5px">${escHtml(client.name)}</h1></div>
<div style="text-align:right;font-size:10px;color:#6b7280">Gerado em ${new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric'})}</div></div>
<p class="period">📅 Período do histórico: <strong>${periodLabel}</strong> &nbsp;·&nbsp; "Última troca" considera todo o histórico, não só o período acima.</p>
<h2>🔧 Trocas de Selastic</h2>
${bodyHtml}
<div class="footer">${getPdfFooterHtml('Trocas de Selastic')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF AGRUPADO POR CIDADE / VENDEDOR (Item 6)
    // =====================================================
    document.getElementById('btn-pdf-grouped')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const groupBy  = document.getElementById('pdf-group-by')?.value || 'city';
      const startDate = document.getElementById('pdf-group-start')?.value || '';
      const endDate   = document.getElementById('pdf-group-end')?.value   || '';
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      let [records, clients] = await Promise.all([dbGetAll_raw('records'), dbGetAll_raw('clients')]);
      // filtro por papel
      if (currentUser?.role === 'gerente' || currentUser?.role === 'consultor') {
        const managed = getManagedSellerNames();
        const myIds = new Set(clients.filter(c => managed.has((c.seller||'').toLowerCase())).map(c => Number(c.id)));
        clients = clients.filter(c => myIds.has(Number(c.id)));
        records = records.filter(r => myIds.has(Number(r.client_id)));
      } else if (currentUser?.role === 'vendedor') {
        const sn = (currentUser.sellerName||'').toLowerCase();
        const myIds = new Set(clients.filter(c => (c.seller||'').toLowerCase()===sn).map(c => Number(c.id)));
        clients = clients.filter(c => myIds.has(Number(c.id)));
        records = records.filter(r => myIds.has(Number(r.client_id)));
      }
      if (startDate) records = records.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   records = records.filter(r => (r.date_start||'').slice(0,10) <= endDate);

      const fmtKg = v => Number(v).toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})+' kg';
      const fmtD = d => { if(!d) return '-'; const p=new Date(d.length<=10?d+'T00:00:00':d); return isNaN(p)?'-':p.toLocaleDateString('pt-BR'); };
      const groupLabel = groupBy === 'city' ? 'Cidade' : 'Vendedor';
      const getKey = cid => { const c=clients.find(cl=>Number(cl.id)===Number(cid)); return groupBy==='city' ? (c?.city||'(Sem cidade)') : (c?.seller||'(Sem vendedor)'); };
      const groups = {};
      for (const r of records) {
        const k = getKey(r.client_id);
        if (!groups[k]) groups[k] = { kg:0, count:0, clientSet:new Set() };
        groups[k].kg    += parseFloat(r.total)||0;
        groups[k].count += 1;
        groups[k].clientSet.add(String(r.client_id));
      }
      const totalKg = Object.values(groups).reduce((s,v)=>s+v.kg,0);
      const rows = Object.entries(groups).sort((a,b)=>b[1].kg-a[1].kg).map(([k,v],i) => {
        const pct = totalKg>0?(v.kg/totalKg*100).toFixed(1):'0.0';
        return `<tr style="${i%2===0?'':'background:#f8fafc'}">
          <td style="font-weight:600">${escHtml(k)}</td>
          <td style="text-align:center">${v.clientSet.size}</td>
          <td style="text-align:center">${v.count}</td>
          <td style="text-align:right;font-weight:700;color:#16a34a">${fmtKg(v.kg)}</td>
          <td style="text-align:center">${pct}%</td>
        </tr>`;
      }).join('') || '<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:10px">Nenhum dado no período</td></tr>';
      const periodStr = startDate||endDate ? `${fmtD(startDate)} a ${fmtD(endDate)}` : 'Todo o período';
      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{background:#1a3f5c;color:#fff;padding:16px 20px;border-radius:8px;margin-bottom:14px}
.hdr h1{font-size:16px;margin-bottom:4px}.hdr p{font-size:9px;opacity:.75}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#1a3f5c;color:#fff;padding:5px 8px;text-align:left;font-size:9px;text-transform:uppercase}
td{padding:4px 8px;border-bottom:1px solid #f1f5f9}.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório por ${groupLabel}</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr" style="display:flex;align-items:center;justify-content:space-between;gap:12px">
  <div>${getPdfLogoHtml(true)}</div>
  <div style="text-align:right"><div style="font-size:14px;font-weight:700;color:#fff">Relatório por ${escHtml(groupLabel)}</div>
  <div style="font-size:9px;color:rgba(255,255,255,.7);margin-top:2px">Período: ${escHtml(periodStr)} · Gerado em ${new Date().toLocaleDateString('pt-BR')}</div></div>
</div>
<table><thead><tr><th>${groupLabel}</th><th style="text-align:center">Clientes</th><th style="text-align:center">Registros</th><th style="text-align:right">Total kg</th><th style="text-align:center">%</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot><tr style="background:#f3f4f6;font-weight:700"><td>TOTAL</td><td></td><td style="text-align:center">${records.length}</td><td style="text-align:right">${fmtKg(totalKg)}</td><td></td></tr></tfoot>
</table>
<div class="footer">${getPdfFooterHtml('Relatório Agrupado')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF CLIENTES POR VENDEDOR (somente admin)
    // =====================================================
    document.getElementById('btn-pdf-cbs')?.addEventListener('click', async () => {
      if (currentUser?.role !== 'admin') return toast('Sem permissão.', 'error');
      const fSeller    = document.getElementById('pdf-cbs-seller')?.value || '';
      const activeOnly = !!document.getElementById('pdf-cbs-active-only')?.checked;
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      let clients = await dbGetAll_raw('clients');
      const isActive = c => c.active !== false && c.active !== 0 && c.active !== 'false';
      if (activeOnly) clients = clients.filter(isActive);
      if (fSeller)    clients = clients.filter(c => (c.seller || '').trim() === fSeller);

      const groups = {};
      for (const c of clients) {
        const k = (c.seller || '').trim() || '(Sem vendedor)';
        (groups[k] = groups[k] || []).push(c);
      }
      const entries = Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0]));
      const sections = entries.map(([seller, cs]) => {
        cs.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        const rows = cs.map((c, i) => `<tr style="${i % 2 ? 'background:#f8fafc' : ''}">
          <td style="font-weight:600">${escHtml(c.name || '-')}</td>
          <td>${escHtml(c.city || '-')}</td>
          <td style="text-align:center">${escHtml(String(c.cod_financeiro || '-'))}</td>
          <td style="text-align:center">${c.no_reports ? '🚫 Sem rel./vazão' : c.vazao_only ? '💧 Vazão' : '—'}</td>
          <td style="text-align:center;font-weight:700;color:${isActive(c) ? '#16a34a' : '#dc2626'}">${isActive(c) ? 'Ativo' : 'Inativo'}</td>
        </tr>`).join('');
        return `<div style="margin-bottom:16px;break-inside:avoid">
          <div style="background:#1a3f5c;color:#fff;padding:6px 10px;border-radius:6px 6px 0 0;font-weight:700;font-size:11px">👨‍💼 ${escHtml(seller)} <span style="opacity:.7;font-weight:400">· ${cs.length} cliente(s)</span></div>
          <table style="border-radius:0 0 6px 6px;overflow:hidden"><thead><tr><th>Cliente</th><th>Cidade</th><th style="text-align:center">Cód.</th><th style="text-align:center">Tipo</th><th style="text-align:center">Status</th></tr></thead><tbody>${rows}</tbody></table>
        </div>`;
      }).join('') || '<p style="color:#94a3b8;text-align:center;padding:14px">Nenhum cliente encontrado.</p>';

      const filtroStr = (fSeller ? `Vendedor: ${fSeller}` : 'Todos os vendedores') + (activeOnly ? ' · somente ativos' : ' · ativos e inativos');
      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{background:#1a3f5c;color:#fff;padding:16px 20px;border-radius:8px;margin-bottom:14px}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#1a3f5c;color:#fff;padding:5px 8px;text-align:left;font-size:9px;text-transform:uppercase}
td{padding:4px 8px;border-bottom:1px solid #f1f5f9}.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Clientes por Vendedor</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr" style="display:flex;align-items:center;justify-content:space-between;gap:12px">
  <div>${getPdfLogoHtml(true)}</div>
  <div style="text-align:right"><div style="font-size:14px;font-weight:700;color:#fff">Clientes por Vendedor</div>
  <div style="font-size:9px;color:rgba(255,255,255,.7);margin-top:2px">${escHtml(filtroStr)} · ${clients.length} cliente(s) · ${entries.length} vendedor(es) · Gerado em ${new Date().toLocaleDateString('pt-BR')}</div></div>
</div>
${sections}
<div class="footer">${getPdfFooterHtml('Clientes por Vendedor')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF PROCESSOS E MÁQUINAS POR CLIENTE (Item 7)
    // =====================================================
    document.getElementById('btn-pdf-machines')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const clientId = document.getElementById('pdf-mach-client')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      const [clients, machines, processes] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes'),
      ]);
      const client = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) { w.close(); return toast('Cliente não encontrado.', 'error'); }
      const cMachines = machines.filter(m => Number(m.client_id) === Number(clientId));
      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
.logo{font-weight:900;font-size:15px;color:#111827}.logo-sub{font-size:9px;color:#6b7280;text-transform:uppercase}
h1{font-size:15px;color:#111827;margin:6px 0 2px}
.mach-block{margin-bottom:14px;border:1px solid #e5e7eb;border-radius:6px;overflow:hidden;page-break-inside:avoid;break-inside:avoid}
.mach-hdr{background:#1a3f5c;color:#fff;padding:6px 10px;font-weight:700;font-size:11px}
.mach-sub{font-size:9px;opacity:.75;font-weight:400}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#f3f4f6;color:#1a3f5c;padding:4px 8px;text-align:left;font-size:9px;text-transform:uppercase;border-bottom:1px solid #d1d5db}
td{padding:4px 8px;border-bottom:1px solid #f1f5f9}
.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;
      const machSections = cMachines.map(m => {
        const mProcs = processes.filter(p => Number(p.machine_id) === Number(m.id));
        const procRows = mProcs.map(p => `<tr><td>${escHtml(p.name||'-')}</td><td style="text-align:right">${p.capacity ? Number(p.capacity).toLocaleString('pt-BR')+' kg' : '—'}</td></tr>`).join('')
          || '<tr><td colspan="2" style="color:#94a3b8;text-align:center;padding:6px">Nenhum processo cadastrado</td></tr>';
        return `<div class="mach-block">
          <div class="mach-hdr">⚙️ ${escHtml(m.name||'-')} <span class="mach-sub">· ${m.capacity?Number(m.capacity).toLocaleString('pt-BR')+' kg cap.':''}</span></div>
          <table><thead><tr><th>Processo</th><th style="text-align:right">Capacidade</th></tr></thead><tbody>${procRows}</tbody></table>
        </div>`;
      }).join('') || '<p style="color:#94a3b8;text-align:center;padding:14px">Nenhuma máquina cadastrada para este cliente.</p>';
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Máquinas — ${escHtml(client.name)}</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(false)}<h1 style="margin-top:5px">${escHtml(client.name)}</h1>
${client.city?`<div style="font-size:10px;color:#6b7280;margin-top:2px">📍 ${escHtml(client.city)}${client.seller?' · 👨‍💼 '+escHtml(client.seller):''}</div>`:''}
</div><div style="text-align:right;font-size:10px;color:#6b7280">Gerado em ${new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric'})}</div></div>
<h2 style="font-size:11px;color:#1a3f5c;border-bottom:1px solid #d1d5db;padding-bottom:3px;margin-bottom:10px;text-transform:uppercase">⚙️ Máquinas e Processos (${cMachines.length})</h2>
${machSections}
<div class="footer">${getPdfFooterHtml('Máquinas e Processos')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF CANCELAMENTOS (Feature 4)
    // =====================================================
    document.getElementById('btn-pdf-cancel')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const clientId  = document.getElementById('pdf-cancel-client')?.value || '';
      const startDate = document.getElementById('pdf-cancel-start')?.value  || '';
      const endDate   = document.getElementById('pdf-cancel-end')?.value    || '';
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      let [records, clients, machines, processes] = await Promise.all([
        dbGetAll_raw('records'), dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes'),
      ]);
      if (currentUser?.role === 'gerente' || currentUser?.role === 'consultor') {
        const managed = getManagedSellerNames();
        const myIds = new Set(clients.filter(c => managed.has((c.seller||'').toLowerCase())).map(c => Number(c.id)));
        clients = clients.filter(c => myIds.has(Number(c.id)));
        records = records.filter(r => myIds.has(Number(r.client_id)));
      } else if (currentUser?.role === 'vendedor') {
        const sn = (currentUser.sellerName||'').toLowerCase();
        const myIds = new Set(clients.filter(c => (c.seller||'').toLowerCase() === sn).map(c => Number(c.id)));
        clients = clients.filter(c => myIds.has(Number(c.id)));
        records = records.filter(r => myIds.has(Number(r.client_id)));
      }
      if (clientId) records = records.filter(r => String(r.client_id) === String(clientId));
      if (startDate) records = records.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   records = records.filter(r => (r.date_start||'').slice(0,10) <= endDate);

      const clientMap  = Object.fromEntries(clients.map(c => [c.id, c.name]));
      const machineMap = Object.fromEntries(machines.map(m => [m.id, m.name]));
      const processMap = Object.fromEntries(processes.map(p => [p.id, p.name]));

      const fmtKg  = v => Number(v).toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})+' kg';
      const fmtNum = v => Number(v).toLocaleString('pt-BR');
      const fmtD   = d => { if (!d) return '-'; const p = new Date(d.length<=10?d+'T00:00:00':d); return isNaN(p)?'-':p.toLocaleDateString('pt-BR'); };
      const periodStr = startDate||endDate ? `${fmtD(startDate)} a ${fmtD(endDate)}` : 'Todo o período';
      const clientName = clientId ? (clients.find(c=>String(c.id)===String(clientId))?.name || '—') : 'Todos os clientes';

      const totalExec = records.reduce((s,r) => s + (parseFloat(r.executed)||0), 0);
      const totalCanc = records.reduce((s,r) => s + (parseFloat(r.canceled)||0), 0);
      const totalKg   = records.reduce((s,r) => s + (parseFloat(r.total)||0), 0);
      const taxaCanc  = (totalExec + totalCanc) > 0 ? (totalCanc / (totalExec + totalCanc) * 100).toFixed(1) : '0.0';

      // Group by client → process
      const byClient = {};
      for (const r of records) {
        const cid = String(r.client_id);
        if (!byClient[cid]) byClient[cid] = { name: clientMap[r.client_id]||'—', rows: [] };
        byClient[cid].rows.push(r);
      }

      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{background:#1a3f5c;color:#fff;padding:14px 18px;border-radius:8px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between}
.hdr-title{font-size:14px;font-weight:700;color:#fff}.hdr-sub{font-size:9px;color:rgba(255,255,255,.7);margin-top:2px}
.kpis{display:flex;gap:8px;margin:0 0 12px}.kpi{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 12px;flex:1;text-align:center}
.kv{font-size:18px;font-weight:800;color:#111827}.kl{font-size:9px;color:#6b7280;text-transform:uppercase;margin-top:1px}.kv-red{color:#dc2626}.kv-green{color:#16a34a}
.client-block{margin-bottom:14px;page-break-inside:avoid;break-inside:avoid}.client-hdr{background:#f1f5f9;border-left:3px solid #1a3f5c;padding:5px 10px;font-weight:700;font-size:11px;color:#1a3f5c;margin-bottom:2px;display:flex;justify-content:space-between}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#1a3f5c;color:#fff;padding:4px 7px;font-size:9px;text-transform:uppercase;text-align:left}
td{padding:3px 7px;border-bottom:1px solid #f1f5f9}tr:nth-child(even) td{background:#f8fafc}
.badge-canc{display:inline-block;background:#fee2e2;color:#dc2626;border-radius:3px;padding:1px 5px;font-size:9px;font-weight:700}
.badge-exec{display:inline-block;background:#dcfce7;color:#16a34a;border-radius:3px;padding:1px 5px;font-size:9px;font-weight:700}
.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;

      const clientSections = Object.values(byClient).sort((a,b)=>a.name.localeCompare(b.name)).map(cl => {
        const clExec = cl.rows.reduce((s,r)=>s+(parseFloat(r.executed)||0),0);
        const clCanc = cl.rows.reduce((s,r)=>s+(parseFloat(r.canceled)||0),0);
        const clKg   = cl.rows.reduce((s,r)=>s+(parseFloat(r.total)||0),0);
        const rowsHtml = cl.rows.sort((a,b)=>(a.date_start||'').localeCompare(b.date_start||'')).map(r =>
          `<tr><td>${fmtD(r.date_start)}</td>
          <td>${escHtml(machineMap[r.machine_id]||'—')}</td>
          <td>${escHtml(processMap[r.process_id]||'—')}</td>
          <td style="text-align:right"><span class="badge-exec">${fmtNum(r.executed||0)}</span></td>
          <td style="text-align:right"><span class="${(parseFloat(r.canceled)||0)>0?'badge-canc':'badge-exec'}">${fmtNum(r.canceled||0)}</span></td>
          <td style="text-align:right;font-weight:600">${fmtKg(r.total||0)}</td></tr>`
        ).join('');
        return `<div class="client-block">
<div class="client-hdr"><span>🏥 ${escHtml(cl.name)}</span><span style="font-size:9px;color:#6b7280;font-weight:400">${cl.rows.length} registro${cl.rows.length!==1?'s':''} · ${fmtKg(clKg)}</span></div>
<table><thead><tr><th>Data</th><th>Máquina</th><th>Processo</th><th style="text-align:right">Executadas</th><th style="text-align:right">Canceladas</th><th style="text-align:right">Total kg</th></tr></thead>
<tbody>${rowsHtml}</tbody>
<tfoot><tr style="background:#fef9f9;font-weight:700"><td colspan="3" style="text-align:right;color:#374151">Subtotal</td>
<td style="text-align:right"><span class="badge-exec">${fmtNum(clExec)}</span></td>
<td style="text-align:right"><span class="${clCanc>0?'badge-canc':'badge-exec'}">${fmtNum(clCanc)}</span></td>
<td style="text-align:right">${fmtKg(clKg)}</td></tr></tfoot></table></div>`;
      }).join('') || '<p style="color:#94a3b8;text-align:center;padding:14px">Nenhum registro encontrado.</p>';

      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório de Cancelamentos</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(true)}</div>
<div style="text-align:right"><div class="hdr-title">❌ Relatório de Cancelamentos</div>
<div class="hdr-sub">${escHtml(clientName)} · ${escHtml(periodStr)} · Gerado em ${new Date().toLocaleDateString('pt-BR')}</div></div></div>
<div class="kpis">
<div class="kpi"><div class="kv kv-green">${fmtNum(totalExec)}</div><div class="kl">Peças Executadas</div></div>
<div class="kpi"><div class="kv kv-red">${fmtNum(totalCanc)}</div><div class="kl">Peças Canceladas</div></div>
<div class="kpi"><div class="kv ${parseFloat(taxaCanc)>10?'kv-red':''}">${taxaCanc}%</div><div class="kl">Taxa de Cancelamento</div></div>
<div class="kpi"><div class="kv">${fmtKg(totalKg)}</div><div class="kl">Total kg Processados</div></div>
</div>
${clientSections}
<div class="footer">${getPdfFooterHtml('Relatório de Cancelamentos')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // PDF POR OPERADOR (Feature 5)
    // =====================================================
    document.getElementById('btn-pdf-operator')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      if (currentUser?.role !== 'admin' && currentUser?.role !== 'gerente') return toast('Sem permissão.', 'error');
      const startDate = document.getElementById('pdf-operator-start')?.value || '';
      const endDate   = document.getElementById('pdf-operator-end')?.value   || '';
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><p>⏳ Gerando...</p></body></html>');

      let [records, clients, machines, processes] = await Promise.all([
        dbGetAll_raw('records'), dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes'),
      ]);
      if (currentUser?.role === 'gerente') {
        const managed = getManagedSellerNames();
        const myIds = new Set(clients.filter(c => managed.has((c.seller||'').toLowerCase())).map(c => Number(c.id)));
        clients = clients.filter(c => myIds.has(Number(c.id)));
        records = records.filter(r => myIds.has(Number(r.client_id)));
      }
      if (startDate) records = records.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   records = records.filter(r => (r.date_start||'').slice(0,10) <= endDate);

      const clientMap  = Object.fromEntries(clients.map(c => [c.id, c.name]));
      const machineMap = Object.fromEntries(machines.map(m => [m.id, m.name]));
      const processMap = Object.fromEntries(processes.map(p => [p.id, p.name]));

      const fmtKg  = v => Number(v).toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})+' kg';
      const fmtNum = v => Number(v).toLocaleString('pt-BR');
      const fmtD   = d => { if (!d) return '-'; const p = new Date(d.length<=10?d+'T00:00:00':d); return isNaN(p)?'-':p.toLocaleDateString('pt-BR'); };
      const periodStr = startDate||endDate ? `${fmtD(startDate)} a ${fmtD(endDate)}` : 'Todo o período';

      // Group by operator
      const byOp = {};
      for (const r of records) {
        const op = r.created_by || '(não identificado)';
        if (!byOp[op]) byOp[op] = { rows: [], kg: 0, exec: 0, canc: 0, clients: new Set() };
        byOp[op].rows.push(r);
        byOp[op].kg   += parseFloat(r.total)||0;
        byOp[op].exec += parseFloat(r.executed)||0;
        byOp[op].canc += parseFloat(r.canceled)||0;
        byOp[op].clients.add(String(r.client_id));
      }

      const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{font-family:Arial,sans-serif;font-size:11px;color:#1e293b;padding:14mm 16mm}
.abar{display:flex;gap:8px;margin-bottom:12px}.btn-p{padding:6px 12px;background:#1a3f5c;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:11px}
.hdr{background:#1a3f5c;color:#fff;padding:14px 18px;border-radius:8px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between}
.hdr-title{font-size:14px;font-weight:700;color:#fff}.hdr-sub{font-size:9px;color:rgba(255,255,255,.7);margin-top:2px}
.kpis{display:flex;gap:8px;margin:0 0 12px}.kpi{background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 12px;flex:1;text-align:center}
.kv{font-size:18px;font-weight:800;color:#111827}.kl{font-size:9px;color:#6b7280;text-transform:uppercase;margin-top:1px}
.op-block{margin-bottom:16px;page-break-inside:avoid;break-inside:avoid}.op-hdr{background:#1a3f5c;color:#fff;padding:7px 10px;font-weight:700;font-size:11px;border-radius:5px 5px 0 0;display:flex;justify-content:space-between;align-items:center}
.op-stats{display:flex;gap:6px;margin:4px 0 4px}
.op-stat{background:#f1f5f9;border-radius:4px;padding:4px 8px;font-size:9px;color:#374151}
.op-stat strong{display:block;font-size:11px;color:#111827;font-weight:800}
table{width:100%;border-collapse:collapse;font-size:10px}th{background:#374151;color:#fff;padding:4px 7px;font-size:9px;text-transform:uppercase;text-align:left}
td{padding:3px 7px;border-bottom:1px solid #f1f5f9}tr:nth-child(even) td{background:#f8fafc}
.footer{margin-top:14px;padding-top:7px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;text-align:center}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media print{.abar{display:none}body{padding:8mm}@page{size:A4 portrait;margin:10mm}}`;

      const totalKg = Object.values(byOp).reduce((s,v)=>s+v.kg,0);
      const totalRec = records.length;

      const opSections = Object.entries(byOp).sort((a,b)=>b[1].kg-a[1].kg).map(([op, data]) => {
        const pct = totalKg > 0 ? (data.kg / totalKg * 100).toFixed(1) : '0.0';
        const lastRows = data.rows.sort((a,b)=>(b.date_start||'').localeCompare(a.date_start||'')).slice(0, 10);
        const detailRows = lastRows.map(r =>
          `<tr><td>${fmtD(r.date_start)}</td>
          <td>${escHtml(clientMap[r.client_id]||'—')}</td>
          <td>${escHtml(machineMap[r.machine_id]||'—')}</td>
          <td>${escHtml(processMap[r.process_id]||'—')}</td>
          <td style="text-align:right">${fmtNum(r.executed||0)}</td>
          <td style="text-align:right">${fmtNum(r.canceled||0)}</td>
          <td style="text-align:right;font-weight:600">${fmtKg(r.total||0)}</td></tr>`
        ).join('');
        return `<div class="op-block">
<div class="op-hdr"><span>👤 ${escHtml(op)}</span><span style="font-size:9px;color:rgba(255,255,255,.75)">${pct}% do total</span></div>
<div class="op-stats">
  <div class="op-stat"><strong>${data.rows.length}</strong>Registros</div>
  <div class="op-stat"><strong>${data.clients.size}</strong>Clientes</div>
  <div class="op-stat"><strong>${fmtKg(data.kg)}</strong>Total kg</div>
  <div class="op-stat"><strong>${fmtNum(data.exec)}</strong>Executadas</div>
  <div class="op-stat"><strong>${fmtNum(data.canc)}</strong>Canceladas</div>
</div>
<table><thead><tr><th>Data</th><th>Cliente</th><th>Máquina</th><th>Processo</th><th style="text-align:right">Exec.</th><th style="text-align:right">Canc.</th><th style="text-align:right">kg</th></tr></thead>
<tbody>${detailRows}${data.rows.length>10?`<tr><td colspan="7" style="text-align:center;color:#6b7280;font-style:italic;padding:4px">... mais ${data.rows.length-10} registro(s) não exibidos</td></tr>`:''}</tbody></table></div>`;
      }).join('') || '<p style="color:#94a3b8;text-align:center;padding:14px">Nenhum registro encontrado.</p>';

      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório por Operador</title>
<style>${CSS}</style></head><body>
<div class="abar"><button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
<button onclick="window.close()" style="padding:6px 12px;border:1px solid #d1d5db;border-radius:5px;cursor:pointer;background:#fff;font-size:11px">✕ Fechar</button></div>
<div class="hdr"><div>${getPdfLogoHtml(true)}</div>
<div style="text-align:right"><div class="hdr-title">👤 Relatório por Operador</div>
<div class="hdr-sub">${escHtml(periodStr)} · Gerado em ${new Date().toLocaleDateString('pt-BR')}</div></div></div>
<div class="kpis">
<div class="kpi"><div class="kv">${Object.keys(byOp).length}</div><div class="kl">Operadores</div></div>
<div class="kpi"><div class="kv">${totalRec}</div><div class="kl">Total de Registros</div></div>
<div class="kpi"><div class="kv">${fmtKg(totalKg)}</div><div class="kl">Total kg</div></div>
</div>
${opSections}
<div class="footer">${getPdfFooterHtml('Relatório por Operador')}</div>
</body></html>`;
      w.document.open(); w.document.write(html.replaceAll('#1a3f5c', getPdfColor())); w.document.close();
    });

    // =====================================================
    // EXCEL (CSV) — exports individuais por relatório
    // =====================================================
    function _downloadCsv(rows, filename) {
      const csv = rows.map(r => r.map(v => {
        const s = String(v ?? '');
        return (s.includes(';') || s.includes('"') || s.includes('\n'))
          ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(';')).join('\r\n');
      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
      toast(`Excel gerado — ${rows.length - 1} linha(s).`, 'success');
    }

    function _csvRoleFilter(records, clients) {
      if (currentUser?.role === 'gerente' || currentUser?.role === 'consultor') {
        const managed = getManagedSellerNames();
        const myIds = new Set(clients.filter(c => managed.has((c.seller||'').toLowerCase())).map(c => Number(c.id)));
        return { clients: clients.filter(c => myIds.has(Number(c.id))), records: records.filter(r => myIds.has(Number(r.client_id))) };
      } else if (currentUser?.role === 'vendedor') {
        const sn = (currentUser.sellerName||'').toLowerCase();
        const myIds = new Set(clients.filter(c => (c.seller||'').toLowerCase() === sn).map(c => Number(c.id)));
        return { clients: clients.filter(c => myIds.has(Number(c.id))), records: records.filter(r => myIds.has(Number(r.client_id))) };
      }
      return { clients, records };
    }

    // --- Excel: Produção ---
    document.getElementById('btn-csv-summary')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const startDate    = document.getElementById('pdf-summary-start')?.value || '';
      const endDate      = document.getElementById('pdf-summary-end')?.value   || '';
      const filterClient = document.getElementById('pdf-summary-client')?.value || '';
      let [recs, cls, machs, procs] = await Promise.all([dbGetAll_raw('records'), dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes')]);
      ({ records: recs, clients: cls } = _csvRoleFilter(recs, cls));
      if (filterClient) recs = recs.filter(r => String(r.client_id) === String(filterClient));
      if (startDate) recs = recs.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   recs = recs.filter(r => (r.date_start||'').slice(0,10) <= endDate);
      if (!recs.length) return toast('Nenhum dado no período.', 'warning');
      const cMap = Object.fromEntries(cls.map(c => [c.id, c]));
      const mMap = Object.fromEntries(machs.map(m => [m.id, m.name]));
      const pMap = Object.fromEntries(procs.map(p => [p.id, p.name]));
      const rows = [['Data','Cliente','Cidade','Vendedor','Máquina','Processo','Executadas','Canceladas','Total kg','Operador']];
      recs.sort((a,b) => (a.date_start||'').localeCompare(b.date_start||'')).forEach(r => {
        const cl = cMap[r.client_id] || {};
        rows.push([(r.date_start||'').slice(0,10), cl.name||'', cl.city||'', cl.seller||'', mMap[r.machine_id]||'', pMap[r.process_id]||'', r.executed||0, r.canceled||0, String(Number(r.total||0).toFixed(1)).replace('.',','), r.created_by||'']);
      });
      _downloadCsv(rows, `producao-${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Ficha do Cliente ---
    document.getElementById('btn-csv-client')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const clientId  = document.getElementById('pdf-client-select')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const startDate = document.getElementById('pdf-client-start')?.value || '';
      const endDate   = document.getElementById('pdf-client-end')?.value   || '';
      const [clients, records, machines, processes, notes] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('records'), dbGetAll_raw('machines'), dbGetAll_raw('processes'), dbGetAll_raw('client_notes'),
      ]);
      const client = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) return toast('Cliente não encontrado.', 'error');
      let cRecs = records.filter(r => Number(r.client_id) === Number(clientId));
      if (startDate) cRecs = cRecs.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   cRecs = cRecs.filter(r => (r.date_start||'').slice(0,10) <= endDate);
      let cNotes = notes.filter(n => Number(n.client_id) === Number(clientId));
      if (startDate) cNotes = cNotes.filter(n => (n.date||'').slice(0,10) >= startDate);
      if (endDate)   cNotes = cNotes.filter(n => (n.date||'').slice(0,10) <= endDate);
      const mMap = Object.fromEntries(machines.map(m => [m.id, m.name]));
      const pMap = Object.fromEntries(processes.map(p => [p.id, p.name]));
      const noteTypeLabel = Object.fromEntries(getNoteTypes().map(t => [t.key, t.label]));
      const rows = [['Seção','Data','Máquina / Tipo','Processo / Título','Executadas / Conteúdo','Canceladas','Total kg','Status / Autor']];
      cRecs.sort((a,b) => (a.date_start||'').localeCompare(b.date_start||'')).forEach(r => {
        rows.push(['Produção',(r.date_start||'').slice(0,10), mMap[r.machine_id]||'', pMap[r.process_id]||'', r.executed||0, r.canceled||0, String(Number(r.total||0).toFixed(1)).replace('.',','), r.executed?'Executado':r.canceled?'Cancelado':'Pendente']);
      });
      cNotes.sort((a,b) => (a.date||'').localeCompare(b.date||'')).forEach(n => {
        rows.push(['Nota',(n.date||'').slice(0,10), noteTypeLabel[n.type]||n.type||'', n.title||'', n.content||'', '', '', n.created_by||'']);
      });
      if (rows.length <= 1) return toast('Nenhum dado no período.', 'warning');
      _downloadCsv(rows, `ficha-${(client.name||'cliente').replace(/\s+/g,'-')}_${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Vazão ---
    document.getElementById('btn-csv-vazao')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const clientId  = document.getElementById('pdf-vazao-client')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const startDate = document.getElementById('pdf-vazao-start')?.value || '';
      const endDate   = document.getElementById('pdf-vazao-end')?.value   || '';
      const [clients, vazoes, vazaoRecs, machines] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('vazoes'), dbGetAll_raw('vazao_records'), dbGetAll_raw('machines'),
      ]);
      const client   = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) return toast('Cliente não encontrado.', 'error');
      const cMachs   = machines.filter(m => Number(m.client_id) === Number(clientId));
      const cMachIds = new Set(cMachs.map(m => Number(m.id)));
      const mMap     = Object.fromEntries(cMachs.map(m => [m.id, m.name]));
      const cVazoes  = vazoes.filter(v => cMachIds.has(Number(v.machine_id)));
      let clientRecs = vazaoRecs.filter(r => Number(r.client_id) === Number(clientId));
      if (startDate) clientRecs = clientRecs.filter(r => (r.date||'') >= startDate);
      if (endDate)   clientRecs = clientRecs.filter(r => (r.date||'') <= endDate);
      const rows = [['Máquina','Bomba / Sensor','Data','Leitura','Unidade']];
      cMachs.forEach(m => {
        const mv = cVazoes.filter(v => Number(v.machine_id) === Number(m.id));
        mv.forEach(v => {
          const vNameNorm = (v.name||'').trim().toLowerCase();
          let vRecs = clientRecs.filter(r => Number(r.machine_id) === Number(m.id) && (r.vazao_name||'').trim().toLowerCase() === vNameNorm);
          vRecs.sort((a,b) => (a.date||'').localeCompare(b.date||'')).forEach(r => {
            rows.push([mMap[m.id]||'', v.name||'', r.date||'', String(Number(r.value||0).toFixed(2)).replace('.',','), v.unit||'']);
          });
        });
      });
      if (rows.length <= 1) return toast('Nenhuma leitura no período.', 'warning');
      _downloadCsv(rows, `vazao-${(client.name||'cliente').replace(/\s+/g,'-')}_${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Trocas de Selastic ---
    document.getElementById('btn-csv-selastic')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const clientId  = document.getElementById('pdf-selastic-client')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const startDate = document.getElementById('pdf-selastic-start')?.value || '';
      const endDate   = document.getElementById('pdf-selastic-end')?.value   || '';
      const [clients, vazoes, vazaoRecs, machines] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('vazoes'), dbGetAll_raw('vazao_records'), dbGetAll_raw('machines'),
      ]);
      const client   = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) return toast('Cliente não encontrado.', 'error');
      const cMachs   = machines.filter(m => Number(m.client_id) === Number(clientId));
      const cMachIds = new Set(cMachs.map(m => Number(m.id)));
      const mMap     = Object.fromEntries(cMachs.map(m => [m.id, m.name]));
      const cVazoes  = vazoes.filter(v => cMachIds.has(Number(v.machine_id)));
      let swaps = vazaoRecs.filter(r => Number(r.client_id) === Number(clientId) && Number(r.selastic_changed));
      if (startDate) swaps = swaps.filter(r => (r.date||'') >= startDate);
      if (endDate)   swaps = swaps.filter(r => (r.date||'') <= endDate);
      const rows = [['Máquina','Bomba','Data da troca','Registrado por']];
      cMachs.forEach(m => {
        const mv = cVazoes.filter(v => Number(v.machine_id) === Number(m.id));
        mv.forEach(v => {
          const vNameNorm = (v.name||'').trim().toLowerCase();
          let vSwaps = swaps.filter(r => Number(r.machine_id) === Number(m.id) && (r.vazao_name||'').trim().toLowerCase() === vNameNorm);
          vSwaps.sort((a,b) => (a.date||'').localeCompare(b.date||'')).forEach(r => {
            rows.push([mMap[m.id]||'', v.name||'', r.date||'', r.user||'']);
          });
        });
      });
      if (rows.length <= 1) return toast('Nenhuma troca de selastic no período.', 'warning');
      _downloadCsv(rows, `trocas-selastic-${(client.name||'cliente').replace(/\s+/g,'-')}_${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Monitoramento Variação x Selastic (todos os clientes) ---
    // Lista TODA leitura de vazão (não só as trocas) com a variação % vs a
    // leitura anterior da mesma bomba, mais se a troca foi marcada naquela
    // leitura — pra acompanhar ao longo do tempo, com mais casos reais, se
    // variação grande realmente antecede a troca ou não (ver conversa:
    // o primeiro caso real conferido foi inconclusivo).
    document.getElementById('btn-csv-selastic-monitor')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      let [clients, vazaoRecs, machines] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('vazao_records'), dbGetAll_raw('machines'),
      ]);
      ({ clients, records: vazaoRecs } = _csvRoleFilter(vazaoRecs, clients));
      const clientMap  = Object.fromEntries(clients.map(c => [Number(c.id), c.name]));
      const machineMap = Object.fromEntries(machines.map(m => [Number(m.id), m.name]));
      const recDateStr = r => ((r.date || r.created_at || '').substring(0, 10));

      // Agrupa por cliente+máquina+bomba pra calcular a variação em sequência
      const groups = {};
      for (const r of vazaoRecs) {
        if (r.vazao_name === '__manutencao__' || !clientMap[Number(r.client_id)]) continue;
        const key = `${r.client_id}|||${r.machine_id}|||${(r.vazao_name||'').trim().toLowerCase()}`;
        (groups[key] ||= []).push(r);
      }

      const rows = [['Cliente','Máquina','Bomba','Data','Valor','Unidade','Variação % vs anterior','Selastic trocado?','Registrado por']];
      for (const recs of Object.values(groups)) {
        const sorted = recs.sort((a,b) => recDateStr(a).localeCompare(recDateStr(b)));
        sorted.forEach((r, idx) => {
          const prev = sorted[idx - 1];
          let pctStr = '';
          if (prev && Number(prev.value) !== 0) {
            const pct = ((Number(r.value) - Number(prev.value)) / Math.abs(Number(prev.value))) * 100;
            pctStr = String(pct.toFixed(1)).replace('.', ',');
          }
          rows.push([
            clientMap[Number(r.client_id)] || '', machineMap[Number(r.machine_id)] || '', r.vazao_name || '',
            recDateStr(r), String(Number(r.value||0)).replace('.', ','), r.vazao_unit || '',
            pctStr, Number(r.selastic_changed) ? 'Sim' : 'Não', r.user || '',
          ]);
        });
      }
      if (rows.length <= 1) return toast('Nenhuma leitura de vazão encontrada.', 'warning');
      _downloadCsv(rows, `monitoramento-variacao-selastic_${new Date().toISOString().slice(0,10)}.csv`);
    });

    // --- Excel: Agrupado ---
    document.getElementById('btn-csv-grouped')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const groupBy   = document.getElementById('pdf-group-by')?.value || 'city';
      const startDate = document.getElementById('pdf-group-start')?.value || '';
      const endDate   = document.getElementById('pdf-group-end')?.value   || '';
      let [recs, cls] = await Promise.all([dbGetAll_raw('records'), dbGetAll_raw('clients')]);
      ({ records: recs, clients: cls } = _csvRoleFilter(recs, cls));
      if (startDate) recs = recs.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   recs = recs.filter(r => (r.date_start||'').slice(0,10) <= endDate);
      if (!recs.length) return toast('Nenhum dado no período.', 'warning');
      const groupLabel = groupBy === 'city' ? 'Cidade' : 'Vendedor';
      const getKey = cid => { const c = cls.find(cl => Number(cl.id) === Number(cid)); return groupBy === 'city' ? (c?.city||'Sem cidade') : (c?.seller||'Sem vendedor'); };
      const groups = {};
      for (const r of recs) {
        const k = getKey(r.client_id);
        if (!groups[k]) groups[k] = { kg: 0, count: 0, clientSet: new Set() };
        groups[k].kg    += parseFloat(r.total)||0;
        groups[k].count += 1;
        groups[k].clientSet.add(String(r.client_id));
      }
      const totalKg = Object.values(groups).reduce((s,v) => s + v.kg, 0);
      const rows = [[groupLabel,'Clientes','Registros','Total kg','%']];
      Object.entries(groups).sort((a,b) => b[1].kg - a[1].kg).forEach(([k, v]) => {
        rows.push([k, v.clientSet.size, v.count, String(Number(v.kg).toFixed(1)).replace('.',','), String((totalKg > 0 ? v.kg/totalKg*100 : 0).toFixed(1)).replace('.',',')]);
      });
      _downloadCsv(rows, `agrupado-${groupBy}_${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Clientes por Vendedor (somente admin) ---
    document.getElementById('btn-csv-cbs')?.addEventListener('click', async () => {
      if (currentUser?.role !== 'admin') return toast('Sem permissão.', 'error');
      const fSeller    = document.getElementById('pdf-cbs-seller')?.value || '';
      const activeOnly = !!document.getElementById('pdf-cbs-active-only')?.checked;
      let clients = await dbGetAll_raw('clients');
      const isActive = c => c.active !== false && c.active !== 0 && c.active !== 'false';
      if (activeOnly) clients = clients.filter(isActive);
      if (fSeller)    clients = clients.filter(c => (c.seller || '').trim() === fSeller);
      clients.sort((a, b) => ((a.seller || '').localeCompare(b.seller || '')) || (a.name || '').localeCompare(b.name || ''));
      if (!clients.length) return toast('Nenhum cliente encontrado.', 'warning');
      const rows = [['Vendedor','Cliente','Cidade','Código Financeiro','Tipo','Status','E-mail','Envia Cliente','Envia Vendedor']];
      clients.forEach(c => {
        rows.push([
          (c.seller || '').trim() || 'Sem vendedor',
          c.name || '', c.city || '', String(c.cod_financeiro || ''),
          c.no_reports ? 'Não emite relatório nem vazão' : c.vazao_only ? 'Apenas Vazão' : 'Completo',
          isActive(c) ? 'Ativo' : 'Inativo',
          c.email_client || '',
          c.send_client ? 'Sim' : 'Não',
          c.send_seller ? 'Sim' : 'Não',
        ]);
      });
      _downloadCsv(rows, `clientes-por-vendedor${fSeller ? '-' + fSeller.replace(/\s+/g,'-') : ''}.csv`);
    });

    // --- Excel: Processos e Máquinas ---
    document.getElementById('btn-csv-machines')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const clientId = document.getElementById('pdf-mach-client')?.value;
      if (!clientId) return toast('Selecione um cliente.', 'warning');
      const [clients, machines, processes] = await Promise.all([dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes')]);
      const client   = clients.find(c => Number(c.id) === Number(clientId));
      if (!client) return toast('Cliente não encontrado.', 'error');
      const cMachs   = machines.filter(m => Number(m.client_id) === Number(clientId));
      const rows     = [['Máquina','Capacidade Máquina (kg)','Processo','Capacidade Processo (kg)']];
      cMachs.forEach(m => {
        const mProcs = processes.filter(p => Number(p.machine_id) === Number(m.id));
        if (!mProcs.length) {
          rows.push([m.name||'', m.capacity ? String(Number(m.capacity)).replace('.',',') : '', '', '']);
        } else {
          mProcs.forEach(p => {
            rows.push([m.name||'', m.capacity ? String(Number(m.capacity)).replace('.',',') : '', p.name||'', p.capacity ? String(Number(p.capacity)).replace('.',',') : '']);
          });
        }
      });
      if (rows.length <= 1) return toast('Nenhuma máquina cadastrada.', 'warning');
      _downloadCsv(rows, `maquinas-${(client.name||'cliente').replace(/\s+/g,'-')}.csv`);
    });

    // --- Excel: Cancelamentos ---
    document.getElementById('btn-csv-cancel')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      const clientId  = document.getElementById('pdf-cancel-client')?.value  || '';
      const startDate = document.getElementById('pdf-cancel-start')?.value   || '';
      const endDate   = document.getElementById('pdf-cancel-end')?.value     || '';
      let [recs, cls, machs, procs] = await Promise.all([dbGetAll_raw('records'), dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes')]);
      ({ records: recs, clients: cls } = _csvRoleFilter(recs, cls));
      if (clientId) recs = recs.filter(r => String(r.client_id) === String(clientId));
      if (startDate) recs = recs.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   recs = recs.filter(r => (r.date_start||'').slice(0,10) <= endDate);
      if (!recs.length) return toast('Nenhum dado no período.', 'warning');
      const cMap = Object.fromEntries(cls.map(c => [c.id, c.name]));
      const mMap = Object.fromEntries(machs.map(m => [m.id, m.name]));
      const pMap = Object.fromEntries(procs.map(p => [p.id, p.name]));
      const rows = [['Data','Cliente','Máquina','Processo','Executadas','Canceladas','Total kg']];
      recs.sort((a,b) => (a.date_start||'').localeCompare(b.date_start||'')).forEach(r => {
        rows.push([(r.date_start||'').slice(0,10), cMap[r.client_id]||'', mMap[r.machine_id]||'', pMap[r.process_id]||'', r.executed||0, r.canceled||0, String(Number(r.total||0).toFixed(1)).replace('.',',')]);
      });
      _downloadCsv(rows, `cancelamentos-${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    // --- Excel: Por Operador ---
    document.getElementById('btn-csv-operator')?.addEventListener('click', async () => {
      if (!canDo('pdf_report')) return toast('Sem permissão.', 'error');
      if (currentUser?.role !== 'admin' && currentUser?.role !== 'gerente') return toast('Sem permissão.', 'error');
      const startDate = document.getElementById('pdf-operator-start')?.value || '';
      const endDate   = document.getElementById('pdf-operator-end')?.value   || '';
      let [recs, cls, machs, procs] = await Promise.all([dbGetAll_raw('records'), dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes')]);
      if (currentUser?.role === 'gerente') {
        const managed = getManagedSellerNames();
        const myIds   = new Set(cls.filter(c => managed.has((c.seller||'').toLowerCase())).map(c => Number(c.id)));
        cls  = cls.filter(c => myIds.has(Number(c.id)));
        recs = recs.filter(r => myIds.has(Number(r.client_id)));
      }
      if (startDate) recs = recs.filter(r => (r.date_start||'').slice(0,10) >= startDate);
      if (endDate)   recs = recs.filter(r => (r.date_start||'').slice(0,10) <= endDate);
      if (!recs.length) return toast('Nenhum dado no período.', 'warning');
      const cMap = Object.fromEntries(cls.map(c => [c.id, c.name]));
      const mMap = Object.fromEntries(machs.map(m => [m.id, m.name]));
      const pMap = Object.fromEntries(procs.map(p => [p.id, p.name]));
      // Resumo por operador primeiro
      const byOp = {};
      for (const r of recs) {
        const op = r.created_by || '(não identificado)';
        if (!byOp[op]) byOp[op] = { kg: 0, exec: 0, canc: 0, clients: new Set(), rows: [] };
        byOp[op].kg   += parseFloat(r.total)||0;
        byOp[op].exec += parseFloat(r.executed)||0;
        byOp[op].canc += parseFloat(r.canceled)||0;
        byOp[op].clients.add(String(r.client_id));
        byOp[op].rows.push(r);
      }
      const rows = [['Operador','Registros','Clientes','Total kg','Executadas','Canceladas']];
      Object.entries(byOp).sort((a,b) => b[1].kg - a[1].kg).forEach(([op, d]) => {
        rows.push([op, d.rows.length, d.clients.size, String(Number(d.kg).toFixed(1)).replace('.',','), d.exec, d.canc]);
      });
      // Linha separadora + detalhe
      rows.push(['--- DETALHE POR REGISTRO ---','','','','','']);
      rows.push(['Operador','Data','Cliente','Máquina','Processo','Executadas','Canceladas','Total kg']);
      Object.entries(byOp).sort((a,b) => b[1].kg - a[1].kg).forEach(([op, d]) => {
        d.rows.sort((a,b) => (a.date_start||'').localeCompare(b.date_start||'')).forEach(r => {
          rows.push([op, (r.date_start||'').slice(0,10), cMap[r.client_id]||'', mMap[r.machine_id]||'', pMap[r.process_id]||'', r.executed||0, r.canceled||0, String(Number(r.total||0).toFixed(1)).replace('.',',')]);
        });
      });
      _downloadCsv(rows, `operador-${startDate||'inicio'}_${endDate||'hoje'}.csv`);
    });

    async function initHomeScreen() {
      // Saudação
      const now = new Date();
      const h = now.getHours();
      const greeting = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
      const firstName = (currentUser?.name || currentUser?.username || '').split(' ')[0];
      const greetEl = document.getElementById('home-greeting');
      if (greetEl) greetEl.textContent = `${greeting}${firstName ? ', ' + firstName : ''}! 👋`;
      const dateEl = document.getElementById('home-date');
      if (dateEl) dateEl.textContent = now.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

      // Atalhos de navegação — filtrados por permissão, mesmo estilo home-action-btn
      const shortcutsEl = document.getElementById('home-shortcuts');
      if (shortcutsEl) {
        const ALL_NAV = [
          { perm: 'clients',      screen: 'screen-clients',      fn: async () => { await renderClientsList(); await refreshSellerSelect(); }, icon: '👥', label: 'Clientes' },
          { perm: 'machines',     screen: 'screen-machines',     fn: renderMachinesList,    icon: '⚙️', label: 'Máquinas' },
          { perm: 'processes',    screen: 'screen-processes',    fn: renderProcessesList,   icon: '🔄', label: 'Processos' },
          { perm: 'form',         screen: 'screen-form',         fn: _initFormScreen,       icon: '➕', label: 'Enviar dados (Lavagens)' },
          { perm: 'reports',      screen: 'screen-reports',      fn: async () => { await refreshReportClientFilter(); await refreshMonthYearFilter(); await renderRecordsList(); }, icon: '📄', label: 'Relatórios' },
          { perm: 'charts',       screen: 'screen-charts',       fn: async () => { await refreshChartsFilters(); await renderCharts(); }, icon: '📊', label: 'Gráficos' },
          { perm: 'vazao',        screen: 'screen-vazao',        fn: initVazaoScreen,       icon: '💧', label: 'Vazão' },
          { perm: 'recipes',      screen: 'screen-recipes',      fn: initRecipesScreen,     icon: '🗂️', label: 'Receitas' },
          { perm: 'client_notes', screen: 'screen-client-notes', fn: initClientNotesScreen,  icon: '📋', label: 'Visitas' },
          { perm: 'pdf_reports',  screen: 'screen-pdf-reports',  fn: initPdfReportsScreen,   icon: '📄', label: 'Rel. PDF' },
          { perm: 'users',        screen: 'screen-users',        fn: renderUsersList,         icon: '👤', label: 'Usuários' },
          { perm: 'admin',        screen: 'screen-admin',        fn: refreshAdminPanel,        icon: '⚙️', label: 'Admin', adminOnly: true },
          { perm: 'financeiro',   screen: 'screen-financeiro',   fn: initFinanceiroScreen,     icon: '💰', label: 'Financeiro' },
          { perm: 'alerts',       screen: 'screen-alerts',       fn: renderAlertsScreen,       icon: '🔔', label: 'Avisos' },
        ];
        const permsStr = (currentUser?.permissions || '').trim();
        const allowed  = permsStr ? new Set(permsStr.split(',').map(s => s.trim())) : null;
        const isAdmin  = !currentUser || currentUser.role === 'admin';
        const visible  = ALL_NAV.filter(item => {
          if (item.adminOnly && !isAdmin) return false;
          if (!allowed) return true;
          return allowed.has(item.perm);
        });
        // Ação principal "Registrar lavagem" — mesma regra de permissão e mesmo fluxo do atalho de Registrar
        const registerItem = visible.find(v => v.screen === 'screen-form');
        const registerBtn  = document.getElementById('home-register-btn');
        if (registerBtn) {
          registerBtn.hidden = !registerItem;
          document.getElementById('home-top')?.classList.toggle('no-register', !registerItem);
          if (!registerBtn.dataset.bound) {
            registerBtn.dataset.bound = '1';
            registerBtn.addEventListener('click', async () => { show('screen-form'); await _initFormScreen(); });
          }
        }
        // Registrar já está em destaque no topo — não duplica na grade de atalhos
        const gridItems = registerItem && registerBtn ? visible.filter(v => v !== registerItem) : visible;
        shortcutsEl.innerHTML = gridItems.map(item =>
          `<button class="home-action-btn" data-screen="${item.screen}"${item.screen === 'screen-client-notes' ? ' style="position:relative"' : ''}>
            <span class="home-action-icon">${item.icon}${item.screen === 'screen-client-notes' ? '<span id="home-visits-badge" style="display:none;position:absolute;top:-4px;right:-8px;background:#f59e0b;color:#fff;font-size:0.55rem;font-weight:700;border-radius:10px;padding:1px 4px;line-height:1.4;min-width:14px;text-align:center"></span>' : ''}</span>
            <span>${item.label}</span>
          </button>`
        ).join('');
        shortcutsEl.querySelectorAll('.home-action-btn').forEach(btn => {
          const item = visible.find(v => v.screen === btn.dataset.screen);
          if (!item) return;
          btn.addEventListener('click', async () => { show(item.screen); if (item.fn) await item.fn(); });
        });

        // Badge de rascunhos de visita no atalho "Visitas"
        (async () => {
          try {
            let visits = await dbGetAll_raw('visits');
            if (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'diretor') {
              const allowed = new Set((await window.getAll('clients')).map(c => Number(c.id)));
              visits = visits.filter(v => allowed.has(Number(v.client_id)));
            }
            const n = visits.filter(v => (v.status || 'rascunho') === 'rascunho').length;
            const b = document.getElementById('home-visits-badge');
            if (b) { b.textContent = n; b.style.display = n > 0 ? '' : 'none'; }
          } catch (e) {}
        })();

        // Botão Novidades na home (visível em mobile onde o sino do header fica oculto)
        const novBtn = document.createElement('button');
        novBtn.className = 'home-action-btn';
        novBtn.id = 'home-novidades-btn';
        novBtn.style.position = 'relative';
        novBtn.innerHTML = `<span class="home-action-icon">🔔<span id="home-nov-badge" style="display:none;position:absolute;top:-4px;right:-6px;background:#ef4444;color:#fff;font-size:0.55rem;font-weight:700;border-radius:10px;padding:1px 4px;line-height:1.4;min-width:14px;text-align:center"></span></span><span>Novidades</span>`;
        shortcutsEl.appendChild(novBtn);
        novBtn.addEventListener('click', showNovidades);

        // Preenche badge com contagem
        _countNovidades().then(count => {
          const badge = document.getElementById('home-nov-badge');
          if (badge) { badge.textContent = count; badge.style.display = count > 0 ? '' : 'none'; }
          const dot = document.getElementById('novidades-dot');
          if (dot) dot.style.display = count > 0 ? '' : 'none';
        });
      }

      // Card de vistorias pendentes de equipamentos
      if (_hasEquipPerm()) _checkEquipAlerts(false).catch(() => {});

      // Card de agendamentos próximos
      const agCard = document.getElementById('home-agendamentos-card');
      if (agCard) {
        try {
          const { alerts } = await _computeScheduledAlerts();
          const upcoming = alerts.filter(a => a.daysUntil >= 0 && a.daysUntil <= 30);
          if (upcoming.length > 0) {
            const rows = upcoming.slice(0, 5).map(a => {
              const label = a.daysUntil === 0 ? '<span style="color:#dc2626;font-weight:700">Hoje</span>'
                          : a.daysUntil === 1 ? '<span style="color:#d97706;font-weight:700">Amanhã</span>'
                          : `em <strong>${a.daysUntil} dias</strong>`;
              const _sd = String(a.note.scheduled_date || '').substring(0, 10).split('-').map(Number);
              const _dtObj = _sd[0] && _sd[1] && _sd[2] ? new Date(_sd[0], _sd[1] - 1, _sd[2]) : null;
              const dt = _dtObj ? _dtObj.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : '';
              return `<div style="display:flex;align-items:center;gap:0.5rem;padding:0.2rem 0;border-bottom:1px solid var(--border);font-size:0.8rem">
                <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                  <strong>${a.client.name}</strong>${a.note.note ? ' · ' + a.note.note.slice(0, 40) : ''}
                </span>
                <span style="flex-shrink:0;color:var(--muted);font-size:0.75rem">${dt} · ${label}</span>
              </div>`;
            }).join('');
            agCard.style.display = '';
            agCard.innerHTML = `<div class="card home-alert-card" style="border-left:4px solid #2563eb;background:var(--card-bg);cursor:pointer" onclick="show('screen-alerts');renderAlertsScreen()">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.2rem">
                <div style="font-weight:700;color:#1e40af;font-size:0.86rem">📅 ${upcoming.length} agendamento${upcoming.length > 1 ? 's' : ''} próximo${upcoming.length > 1 ? 's' : ''}</div>
                <span style="font-size:1.1rem;color:#2563eb">›</span>
              </div>
              ${rows}
            </div>`;
          } else {
            agCard.style.display = 'none';
          }
        } catch(e) { agCard.style.display = 'none'; }
      }

      // Relatórios de visita em aberto (rascunho)
      const vOpenCard = document.getElementById('home-visits-open');
      if (vOpenCard) {
        try {
          let [visits, clis] = await Promise.all([dbGetAll_raw('visits'), dbGetAll_raw('clients')]);
          if (currentUser && currentUser.role !== 'admin' && currentUser.role !== 'diretor') {
            const allowed = new Set((await window.getAll('clients')).map(c => Number(c.id)));
            visits = visits.filter(v => allowed.has(Number(v.client_id)));
          }
          const drafts = visits.filter(v => (v.status || 'rascunho') === 'rascunho')
            .sort((a,b) => String(a.date).localeCompare(String(b.date)));
          if (drafts.length) {
            const cNm = id => clis.find(c => Number(c.id) === Number(id))?.name || ('#' + id);
            const today = _todayYMD();
            const rows = drafts.slice(0, 6).map(v => {
              const old = String(v.date).slice(0,10) < today;
              return `<div style="display:flex;align-items:center;gap:0.5rem;padding:0.2rem 0;border-bottom:1px solid var(--border);font-size:0.8rem">
                <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><strong>${escHtml(cNm(v.client_id))}</strong></span>
                <span style="flex-shrink:0;font-size:0.75rem;color:${old ? '#dc2626' : 'var(--muted)'};font-weight:${old ? '700' : '400'}">${fmtDate(v.date)}</span>
              </div>`;
            }).join('');
            vOpenCard.style.display = '';
            vOpenCard.innerHTML = `<div class="card home-alert-card" style="border-left:4px solid #f59e0b;background:#fffbeb;cursor:pointer" onclick="show('screen-client-notes');initClientNotesScreen()">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.2rem">
                <div style="font-weight:700;color:#92400e;font-size:0.86rem">📋 ${drafts.length} relatório(s) de visita em aberto</div>
                <span style="font-size:1.1rem;color:#d97706">›</span>
              </div>
              ${rows}
              <div style="font-size:0.74rem;color:#b45309;margin-top:0.2rem">Toque para revisar e concluir</div>
            </div>`;
          } else {
            vOpenCard.style.display = 'none';
          }
        } catch(e) { vOpenCard.style.display = 'none'; }
      }

      // KPIs — usar window.getAll para respeitar filtro de vendedor/consultor
      const [allRecordsRaw, clients, machines] = await Promise.all([
        dbGetAll_raw('records'),
        window.getAll('clients'),
        dbGetAll_raw('machines'),
      ]);
      const allowedClientIds = new Set(clients.map(c => String(c.id)));
      const records = allRecordsRaw.filter(r => allowedClientIds.has(String(r.client_id)));

      const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      const filterMonthEl = document.getElementById('home-filter-month');
      // Pré-preenche com mês atual se ainda vazio
      if (filterMonthEl && !filterMonthEl.value) filterMonthEl.value = currentYm;
      const ym = filterMonthEl?.value || currentYm;

      // Botão "Mês atual" — só aparece quando filtro ≠ mês corrente
      const todayBtn = document.getElementById('home-filter-today-btn');
      if (todayBtn) todayBtn.style.display = ym !== currentYm ? '' : 'none';

      const thisMonth = records.filter(r => (r.date_start || '').startsWith(ym));
      const kgMes = thisMonth.reduce((s, r) => s + parseFloat(r.total || 0), 0);

      // Label com nome do mês selecionado
      const [fy, fm] = ym.split('-');
      const monthName = new Date(Number(fy), Number(fm) - 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      const kgLabel = document.getElementById('home-kg-mes-label');
      const recLabel = document.getElementById('home-records-label');
      if (kgLabel) kgLabel.textContent = `kg em ${monthName}`;
      if (recLabel) recLabel.textContent = `registros em ${monthName}`;

      const kgEl = document.getElementById('home-kg-mes');
      if (kgEl) kgEl.textContent = Math.round(kgMes).toLocaleString('pt-BR') + ' kg';
      const recEl = document.getElementById('home-records-mes');
      if (recEl) recEl.textContent = thisMonth.length;
      const cliEl = document.getElementById('home-clients-count');
      if (cliEl) cliEl.textContent = clients.length;

      // Comparativo mês anterior ▲▼
      const prevDate = new Date(Number(fy), Number(fm) - 2);
      const prevYm   = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
      const prevMonth = records.filter(r => (r.date_start || '').startsWith(prevYm));
      const prevKg    = prevMonth.reduce((s, r) => s + parseFloat(r.total || 0), 0);
      // Mês selecionado ainda não terminou → comparação é parcial (só rótulo; cálculo inalterado)
      const _homePartial = ym >= currentYm;
      function _homeDelta(curr, prev) {
        if (prev === 0 && curr === 0) return '';
        if (prev === 0) return '<span style="color:#16a34a;font-size:0.7rem;font-weight:600">✦ novo</span>';
        const pct = (curr - prev) / prev * 100;
        const col = pct >= 0 ? '#16a34a' : '#dc2626';
        const partial = _homePartial ? '<span class="home-kpi-partial">mês parcial</span>' : '';
        return `<span style="color:${col};font-size:0.7rem;font-weight:600">${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(0)}% vs mês ant.</span>${partial}`;
      }
      const kgDeltaEl  = document.getElementById('home-kg-delta');
      const recDeltaEl = document.getElementById('home-records-delta');
      if (kgDeltaEl)  kgDeltaEl.innerHTML  = _homeDelta(kgMes, prevKg);
      if (recDeltaEl) recDeltaEl.innerHTML = _homeDelta(thisMonth.length, prevMonth.length);

      const pending = (await dbGetAll_raw('recipes')).filter(r => r.status === 'pending').length;
      const kpiPend = document.getElementById('home-kpi-pending');
      if (kpiPend) kpiPend.style.display = pending ? '' : 'none';
      const pendEl = document.getElementById('home-pending-count');
      if (pendEl) pendEl.textContent = pending;

      // Títulos dinâmicos dos cards
      const titleRecords = document.getElementById('home-title-records');
      const titleVazao   = document.getElementById('home-title-vazao');
      const titleNotes   = document.getElementById('home-title-notes');
      if (titleRecords) titleRecords.textContent = `📋 Produção — ${monthName}`;
      if (titleVazao)   titleVazao.textContent   = `💧 Vazão — ${monthName}`;
      if (titleNotes)   titleNotes.textContent   = `📋 Histórico — ${monthName}`;

      // Registros de produção do mês selecionado, agrupados por cliente
      const recentEl = document.getElementById('home-recent-records');
      if (!recentEl) return;
      const monthRecords = records.filter(r => (r.date_start || '').startsWith(ym));
      if (!monthRecords.length) {
        recentEl.innerHTML = '<div style="color:var(--muted);font-size:0.85rem;text-align:center;padding:0.75rem">Nenhum registro neste mês.</div>';
      } else {
        const groupMap = {};
        for (const r of monthRecords) {
          const cId = Number(r.client_id);
          const key = String(cId);
          if (!groupMap[key]) groupMap[key] = { clientId: cId, total: 0, lastDate: r.date_start || '', count: 0 };
          groupMap[key].total += parseFloat(r.total || 0);
          groupMap[key].count++;
          if ((r.date_start || '') > groupMap[key].lastDate) groupMap[key].lastDate = r.date_start;
        }
        const groups = Object.values(groupMap).sort((a, b) => b.total - a.total).slice(0, 8);
        recentEl.innerHTML = groups.map(g => {
          const c = clients.find(cl => Number(cl.id) === g.clientId);
          return `
            <div class="home-prod-row">
              <span class="home-prod-name">${c?.name || '—'}</span>
              <span class="home-prod-count">${g.count} registro${g.count > 1 ? 's' : ''}</span>
              <span class="home-prod-kg">${Math.round(g.total).toLocaleString('pt-BR')} kg</span>
            </div>`;
        }).join('');
      }

      refreshAlertsBadge();

      // Leituras de vazão do mês selecionado
      const vazaoCard = document.getElementById('home-recent-vazao-card');
      const vazaoEl   = document.getElementById('home-recent-vazao');
      if (vazaoEl && canDo('vazao')) {
        const vcIds = new Set(clients.map(c => String(c.id)));
        let vRecs = (await dbGetAll_raw('vazao_records'))
          .filter(r => (r.date || '').startsWith(ym) && vcIds.has(String(r.client_id)));
        if (vRecs.length) {
          if (vazaoCard) vazaoCard.style.display = '';
          const vg = {};
          for (const r of vRecs) {
            const key = `${r.date}|${r.client_id}`;
            if (!vg[key]) vg[key] = { date: r.date, clientId: r.client_id, count: 0 };
            vg[key].count++;
          }
          const vSorted = Object.values(vg).sort((a,b) => b.date.localeCompare(a.date)).slice(0, 5);
          vazaoEl.innerHTML = vSorted.map(g => {
            const c = clients.find(cl => String(cl.id) === String(g.clientId));
            return `<div style="display:flex;align-items:center;justify-content:space-between;padding:0.35rem 0;border-bottom:1px solid var(--border)">
              <div>
                <div style="font-size:0.88rem;font-weight:600">${c?.name || '—'}</div>
                <div style="font-size:0.73rem;color:var(--muted)">${fmtDate(g.date)} · ${g.count} leitura${g.count>1?'s':''}</div>
              </div>
              <span style="font-size:0.8rem;color:#0ea5e9;font-weight:700">💧</span>
            </div>`;
          }).join('');
        } else {
          if (vazaoCard) vazaoCard.style.display = 'none';
        }
      }

      // Notas do histórico do mês selecionado
      const notesCard = document.getElementById('home-recent-notes-card');
      const notesEl   = document.getElementById('home-recent-notes');
      if (notesEl && canDo('client_notes')) {
        const ncIds = new Set(clients.map(c => String(c.id)));
        let notes = (await dbGetAll_raw('client_notes'))
          .filter(n => (n.date || n.created_at || '').slice(0,7) === ym && ncIds.has(String(n.client_id)));
        if (notes.length) {
          if (notesCard) notesCard.style.display = '';
          const nSorted = notes.sort((a,b) => {
            const da = (a.date||a.created_at||''); const db = (b.date||b.created_at||'');
            return db.localeCompare(da);
          }).slice(0, 5);
          notesEl.innerHTML = nSorted.map(n => {
            const c = clients.find(cl => String(cl.id) === String(n.client_id));
            const d = (n.date || n.created_at || '').slice(0,10);
            const preview = (n.text || n.note || n.content || '').slice(0, 60);
            return `<div style="padding:0.35rem 0;border-bottom:1px solid var(--border)">
              <div style="display:flex;justify-content:space-between;align-items:baseline">
                <div style="font-size:0.88rem;font-weight:600">${c?.name || '—'}</div>
                <div style="font-size:0.72rem;color:var(--muted);flex-shrink:0;margin-left:0.5rem">${fmtDate(d)}</div>
              </div>
              ${preview ? `<div style="font-size:0.78rem;color:var(--muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(preview)}…</div>` : ''}
            </div>`;
          }).join('');
        } else {
          if (notesCard) notesCard.style.display = 'none';
        }
      }

      // Atualiza ponto vermelho no botão 🔔
      _refreshNovidadesDot();
    }

    window._reloadHomeKpis = function(action) {
      if (action === 'today') {
        const el = document.getElementById('home-filter-month');
        if (el) {
          const n = new Date();
          el.value = `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}`;
        }
      }
      initHomeScreen();
    };

    // =====================================================
    // NOVIDADES — painel de atividade recente (48h)
    // =====================================================
    function _novidadesCutoff() {
      const d = new Date(); d.setHours(d.getHours() - 48); return d.toISOString();
    }

    async function _countNovidades() {
      const cutoff = _novidadesCutoff();
      const [records, vazaoRecs, notes, machines, processes, recipes] = await Promise.all([
        dbGetAll_raw('records'), dbGetAll_raw('vazao_records'), dbGetAll_raw('client_notes'),
        dbGetAll_raw('machines'), dbGetAll_raw('processes'), dbGetAll_raw('recipes'),
      ]);
      const allowedClients = await window.getAll('clients');
      const allowed = new Set(allowedClients.map(c => String(c.id)));
      const since = x => (x.created_at || x.date_start || x.date || '') >= cutoff;
      const machineClient = {};
      machines.forEach(m => { machineClient[String(m.id)] = String(m.client_id); });
      const vazaoCount = vazaoRecs.filter(since).filter(r => allowed.has(machineClient[String(r.machine_id)])).length;
      return records.filter(since).filter(r => allowed.has(String(r.client_id))).length +
             vazaoCount +
             notes.filter(since).filter(n => allowed.has(String(n.client_id))).length +
             allowedClients.filter(since).length +
             machines.filter(since).filter(m => allowed.has(String(m.client_id))).length +
             processes.filter(since).filter(p => allowed.has(String(machineClient[String(p.machine_id)]))).length +
             recipes.filter(since).length;
    }

    async function _refreshNovidadesDot() {
      const dot = document.getElementById('novidades-dot');
      if (!dot) return;
      const count = await _countNovidades();
      dot.style.display = count > 0 ? '' : 'none';
    }

    async function showNovidades() {
      const cutoff = _novidadesCutoff();
      const since = x => (x.created_at || x.date_start || x.date || '') >= cutoff;
      const fmtD = d => { if (!d) return ''; const s = d.slice(0,10); const p = new Date(s+'T00:00:00'); return isNaN(p)?s:p.toLocaleDateString('pt-BR',{day:'2-digit',month:'2-digit'}); };

      const [records, vazaoRecs, notes, clientsAll, machines, processes, recipes] = await Promise.all([
        dbGetAll_raw('records'), dbGetAll_raw('vazao_records'), dbGetAll_raw('client_notes'),
        dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('processes'), dbGetAll_raw('recipes'),
      ]);
      const allowedIds = new Set((await window.getAll('clients')).map(c => String(c.id)));
      const cName = id => clientsAll.find(c => String(c.id) === String(id))?.name || `#${id}`;

      // Agrupa eventos por cliente+tipo; uma linha por grupo
      const machineClientMap = {};
      machines.forEach(m => { machineClientMap[String(m.id)] = String(m.client_id); });

      const grouped = {}; // key = clientId|tipo
      const addGroup = (clientId, tipo, cor, date, extra) => {
        const key = `${clientId}|${tipo}`;
        if (!grouped[key]) grouped[key] = { name: cName(clientId), tipo, cor, date, count: 0, extras: [] };
        const g = grouped[key];
        if (date > g.date) g.date = date;
        g.count++;
        if (extra && !g.extras.includes(extra)) g.extras.push(extra);
      };

      records.filter(since).filter(r => allowedIds.has(String(r.client_id))).forEach(r =>
        addGroup(String(r.client_id), '📋 Relatório de Produção', '#2563eb', r.date_start||r.created_at||'', null));

      vazaoRecs.filter(since).forEach(r => {
        const clientId = machineClientMap[String(r.machine_id)];
        if (!clientId || !allowedIds.has(clientId)) return;
        addGroup(clientId, '💧 Leitura de Vazão', '#0ea5e9', r.date||r.created_at||'', r.vazao_name||null);
      });

      notes.filter(since).filter(n => allowedIds.has(String(n.client_id))).forEach(n =>
        addGroup(String(n.client_id), '📝 Nota do Histórico', '#7c3aed', n.date||n.created_at||'', null));

      clientsAll.filter(since).filter(c => allowedIds.has(String(c.id))).forEach(c =>
        addGroup(String(c.id), '👥 Novo Cliente', '#16a34a', c.created_at||'', null));

      // Itens sem cliente: máquina e processo filtrados por cliente permitido; receitas são globais
      const standaloneItems = [
        ...machines.filter(since).filter(m => allowedIds.has(String(m.client_id))).map(m => ({ name: m.name||'—', tipo: '⚙️ Nova Máquina', cor: '#ea580c', date: m.created_at||'', count: 1, extras: [] })),
        ...processes.filter(since).filter(p => allowedIds.has(String(machineClientMap[String(p.machine_id)]))).map(p => ({ name: p.name||'—', tipo: '🔄 Novo Processo', cor: '#d97706', date: p.created_at||'', count: 1, extras: [] })),
        ...recipes.filter(since).map(r => ({ name: r.name||'—', tipo: '🗂️ Nova Receita', cor: '#be185d', date: r.created_at||'', count: 1, extras: [] })),
      ];

      const items = [...Object.values(grouped), ...standaloneItems]
        .sort((a, b) => b.date.localeCompare(a.date));

      const body = items.length === 0
        ? `<div style="text-align:center;color:#9ca3af;padding:1.5rem 0;font-size:0.9rem">Nenhuma novidade nas últimas 48h 😴</div>`
        : items.map(it => {
            const countTag = it.count > 1 ? `<span style="background:${it.cor}22;color:${it.cor};font-size:0.68rem;font-weight:700;border-radius:8px;padding:1px 6px;margin-left:4px">${it.count}x</span>` : '';
            const extrasTag = it.extras.length ? `<span style="color:#64748b;font-weight:400"> · ${escHtml([...new Set(it.extras)].slice(0,4).join(', '))}</span>` : '';
            return `<div style="display:flex;align-items:center;gap:0.6rem;padding:0.5rem 0;border-bottom:1px solid #f1f5f9">
              <div style="flex:1;min-width:0">
                <div style="font-size:0.87rem;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(it.name)}</div>
                <div style="font-size:0.75rem;color:${it.cor};margin-top:1px">${it.tipo}${countTag}${extrasTag}</div>
              </div>
              <div style="font-size:0.75rem;color:#9ca3af;flex-shrink:0">${fmtD(it.date)}</div>
            </div>`;
          }).join('');

      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
      overlay.innerHTML = `
        <div style="background:#fff;border-radius:12px;padding:1.1rem 1rem;max-width:360px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25);max-height:80vh;display:flex;flex-direction:column">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.85rem">
            <div style="font-size:1rem;font-weight:700;color:#111827">🔔 Novidades — últimas 48h</div>
            <button id="_nov-close" style="background:none;border:none;font-size:1.2rem;cursor:pointer;color:#6b7280;padding:0 4px">✕</button>
          </div>
          <div style="overflow-y:auto;flex:1">${body}</div>
        </div>`;
      document.body.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.querySelector('#_nov-close').addEventListener('click', close);
      overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    }

    document.getElementById('btn-novidades')?.addEventListener('click', showNovidades);

    async function initVazaoScreen() {
      const dateEl   = document.getElementById('vazao-date');
      const clientSel = document.getElementById('vazao-client');

      // 1. Data padrão = hoje (imediato, sem esperar rede)
      if (dateEl && !dateEl.value) dateEl.value = new Date().toISOString().slice(0, 10);

      // 2. Popular clientes do cache local imediatamente
      const fillClients = async () => {
        const clients = await window.getAll('clients');
        const cur = clientSel.value;
        clientSel.innerHTML = '<option value="">-- Selecione --</option>';
        clients.sort((a,b) => (a.name||'').localeCompare(b.name||''))
               .forEach(c => { clientSel.innerHTML += `<option value="${c.id}">${c.name}</option>`; });
        if (cur) { clientSel.value = cur; }
        _makeSearchable(clientSel);
      };
      await fillClients();

      // Restaurar seleção anterior (ou mostrar msg de orientação)
      await loadVazaoMachines(clientSel.value || 0);

      // 3. Sincronizar em background e atualizar lista + histórico silenciosamente
      syncVazaoData().then(async () => {
        fillClients();
        const _cId = Number(document.getElementById('vazao-client')?.value || 0);
        if (_cId) await renderVazaoLocalHistory(_cId);
        await renderVazaoClientsOverview();
      }).catch(() => {});
    }

    async function loadVazaoMachines(clientId) {
      const area     = document.getElementById('vazao-machines-area');
      const emptyMsg = document.getElementById('vazao-empty-msg');

      area.style.display = 'none';
      area.innerHTML = '';

      const _backBtn = document.getElementById('vazao-clear-client');
      if (_backBtn) _backBtn.style.display = clientId ? '' : 'none';

      renderVazaoClientsOverview().catch(() => {});

      if (!clientId) {
        emptyMsg.innerHTML = 'Selecione um cliente para ver as máquinas e registrar leituras de vazão.<br><span style="font-size:0.82rem">Para consultar o histórico de leituras, selecione o cliente acima.</span>';
        emptyMsg.style.display = '';
        await renderVazaoLocalHistory(0);
        return;
      }
      emptyMsg.style.display = 'none';

      const allMachines = await window.getAll('machines');
      const machines    = allMachines.filter(m => Number(m.client_id) === Number(clientId));

      if (!machines.length) {
        emptyMsg.textContent = 'Este cliente não possui máquinas cadastradas.';
        emptyMsg.style.display = '';
        await renderVazaoLocalHistory(clientId);
        return;
      }

      const allVazoes = await dbGetAll_raw('vazoes');

      area.innerHTML = machines.map(m => {
        const mv  = allVazoes.filter(v => Number(v.machine_id) === Number(m.id));
        const has = mv.length > 0;
        const rows = has ? mv.map(v => `
          <tr>
            <td style="padding:0.45rem 0.5rem;font-weight:600">${v.name}</td>
            <td style="padding:0.45rem 0.5rem;color:var(--muted);font-size:0.82rem">${v.unit || '—'}</td>
            <td style="padding:0.3rem 0.5rem">
              <input type="number" step="any" min="0"
                class="form-input vazao-result-input"
                data-machine-id="${m.id}"
                data-vazao-id="${v.id}"
                data-vazao-name="${v.name}"
                data-vazao-unit="${v.unit || ''}"
                placeholder="0"
                style="width:100%;max-width:160px;padding:0.4rem 0.7rem" />
            </td>
            <td style="padding:0.3rem 0.5rem;text-align:center">
              <label style="display:inline-flex;align-items:center;gap:5px;cursor:pointer;user-select:none;white-space:nowrap">
                <input type="checkbox" class="vazao-selastic-cb" data-machine-id="${m.id}" data-vazao-id="${v.id}" style="width:17px;height:17px;accent-color:#d97706;cursor:pointer">
                <span style="font-size:0.72rem;color:#92400e;font-weight:600">🔧 Selastic trocado?</span>
              </label>
            </td>
          </tr>`).join('') : '';

        return `
          <div class="vazao-mach-block${has ? '' : ' vazao-mach-block--empty'}" style="margin-bottom:0.75rem">
            <div class="vazao-mach-block-hdr">
              <span>⚙️ ${m.name}</span>
              ${has ? `<span style="font-size:0.75rem;color:var(--primary);font-weight:600">💧 ${mv.length} vazão(ões)</span>` : '<span style="font-size:0.75rem;color:#b45309;font-weight:600">⚠️ Sem vazões</span>'}
              <label onclick="window._toggleVazaoMaint(${m.id})" style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;margin-left:auto;user-select:none">
                <span style="font-size:0.75rem;font-weight:600;color:#6b7280">🔧 Manutenção</span>
                <span id="toggle-maint-${m.id}" data-maint-on="0"
                  style="display:inline-block;width:42px;height:24px;background:#d1d5db;border-radius:12px;position:relative;transition:background .25s;flex-shrink:0">
                  <span id="toggle-knob-${m.id}"
                    style="position:absolute;top:3px;left:3px;width:18px;height:18px;background:#fff;border-radius:50%;transition:left .25s;box-shadow:0 1px 3px rgba(0,0,0,.25)"></span>
                </span>
              </label>
            </div>
            <div id="vazao-mach-inputs-${m.id}">
            ${has
              ? `<table class="proc-table" style="width:100%">
                  <thead><tr>
                    <th style="text-align:left">Vazão</th>
                    <th style="text-align:left">Unidade</th>
                    <th style="text-align:left;min-width:130px">Resultado</th>
                    <th style="text-align:center">Selastic</th>
                  </tr></thead>
                  <tbody>${rows}</tbody>
                </table>`
              : `<div style="padding:0.6rem 0.5rem;color:#92400e;font-size:0.85rem">Configure as vazões desta máquina em <strong>⚙️ Máquinas</strong>.</div>`
            }
            </div>
          </div>`;
      }).join('');

      // Botão salvar ao final das máquinas
      area.innerHTML += `<div style="display:flex;justify-content:flex-end;margin-top:0.5rem">
        <button id="btn-save-vazao" class="btn-primary" style="min-width:160px">💾 Salvar Leituras</button>
      </div>`;
      area.style.display = '';

      // Re-bind do botão (foi recriado no innerHTML)
      document.getElementById('btn-save-vazao')?.addEventListener('click', saveVazaoReadings);

      await renderVazaoLocalHistory(clientId);
    }

    window._toggleVazaoMaint = function(machineId) {
      const toggle = document.getElementById(`toggle-maint-${machineId}`);
      const knob   = document.getElementById(`toggle-knob-${machineId}`);
      const inputs = document.getElementById(`vazao-mach-inputs-${machineId}`);
      if (!toggle) return;
      const active = toggle.dataset.maintOn === '1';
      if (active) {
        toggle.dataset.maintOn = '0';
        toggle.style.background = '#d1d5db';
        if (knob) knob.style.left = '3px';
        if (inputs) inputs.style.display = '';
      } else {
        toggle.dataset.maintOn = '1';
        toggle.style.background = '#d97706';
        if (knob) knob.style.left = '21px';
        if (inputs) inputs.style.display = 'none';
      }
    };

    function _showVazaoWhatsapp(clientName, date, rows, machineMap) {
      const fmtDateBR = d => { const clean = (d||'').slice(0,10); const p = new Date(clean + 'T00:00:00'); return isNaN(p) ? d : p.toLocaleDateString('pt-BR'); };
      // Agrupar por máquina
      const byMach = {};
      for (const r of rows) {
        const mId = String(r.machine_id || 'x');
        const mName = (machineMap && machineMap[mId]) || `Máquina #${mId}`;
        if (!byMach[mName]) byMach[mName] = { recs: [], maint: false };
        if (r.vazao_name === '__manutencao__') { byMach[mName].maint = true; }
        else { byMach[mName].recs.push(r); }
      }
      const sections = Object.entries(byMach).map(([mName, data]) => {
        const pumps = data.recs.map(r => `  • ${r.vazao_name}: ${r.value}${r.vazao_unit ? ' ' + r.vazao_unit : ''}${r.selastic_changed ? ' 🔧 selastic trocado' : ''}`).join('\n');
        const maintLine = data.maint ? '\n  🔧 Em manutenção' : '';
        return `⚙️ *${mName}*\n${pumps || ''}${maintLine}`;
      }).join('\n\n');
      const msg = `💧 *Leitura de Vazão*\n*Cliente:* ${clientName}\n*Data:* ${fmtDateBR(date)}\n\n${sections}\n\n_Hygicare Lavanderia_`;

      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
      overlay.innerHTML = `
        <div style="background:var(--surface,#fff);border-radius:14px;padding:1.4rem 1.2rem;max-width:340px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
          <div style="font-size:1rem;font-weight:700;margin-bottom:0.75rem;color:var(--text)">✅ Leituras salvas!</div>
          <pre style="font-size:0.8rem;background:#f8fafc;border:1px solid var(--border);border-radius:8px;padding:0.75rem;white-space:pre-wrap;word-break:break-word;margin-bottom:1rem;color:var(--text);font-family:inherit">${escHtml(msg)}</pre>
          <div style="display:flex;gap:0.5rem">
            <a id="_wz-share" href="https://wa.me/?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener"
               style="flex:1;display:flex;align-items:center;justify-content:center;gap:0.4rem;padding:9px;background:#25d366;color:#fff;border-radius:8px;font-size:0.9rem;font-weight:700;text-decoration:none">
              📲 Compartilhar no WhatsApp
            </a>
            <button id="_wz-close" style="padding:9px 14px;background:none;border:1px solid var(--border);border-radius:8px;font-size:0.9rem;cursor:pointer">Fechar</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      overlay.querySelector('#_wz-close').addEventListener('click', () => overlay.remove());
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    }

    async function saveVazaoReadings() {
      if (!canDo('edit_vazao')) return toast('Sem permissão para salvar leituras de vazão.', 'error');
      const date     = document.getElementById('vazao-date')?.value;
      const clientId = Number(document.getElementById('vazao-client')?.value);
      if (!date || !clientId) return toast('Preencha a data e selecione um cliente', 'warning');
      const _vzClient = (await dbGetAll_raw('clients')).find(c => Number(c.id) === clientId);
      if (_vzClient && (_vzClient.active === false || _vzClient.active === 0 || _vzClient.active === 'false'))
        return toast('Cliente inativo — não é possível registrar vazão.', 'error');

      const inputs = document.querySelectorAll('.vazao-result-input');
      const rows = [];
      inputs.forEach(inp => {
        const val = inp.value.trim();
        const selasticCb = inp.closest('tr')?.querySelector('.vazao-selastic-cb');
        const selasticChanged = !!selasticCb?.checked;
        // Linha entra se tem leitura OU se só marcou a troca de selastic (sem
        // leitura nesse dia) — a troca precisa ficar registrada de qualquer jeito
        if (val !== '' || selasticChanged) rows.push({
          machine_id: Number(inp.dataset.machineId),
          vazao_id:   Number(inp.dataset.vazaoId),
          vazao_name: inp.dataset.vazaoName,
          vazao_unit: inp.dataset.vazaoUnit,
          value:      val !== '' ? parseFloat(val) : null,
          selastic_changed: selasticChanged ? 1 : 0,
        });
      });

      const maintBtns = [...document.querySelectorAll('[id^="toggle-maint-"][data-maint-on="1"]')];
      if (!rows.length && !maintBtns.length) return toast('Informe pelo menos um resultado, marque uma troca de selastic ou uma manutenção', 'warning');
      if (_saving) return;

      const btn = document.getElementById('btn-save-vazao');
      setSaving(true, btn || null, '⏳ Salvando...');

      try {
        const userName = currentUser?.name || currentUser?.username || '';
        const createdAt = new Date().toISOString();

        // Salvar localmente e acumular para envio em lote ao GAS
        const allRecords = [];
        for (const r of rows) {
          const record = {
            date, client_id: clientId, machine_id: r.machine_id,
            vazao_id: r.vazao_id, vazao_name: r.vazao_name,
            vazao_unit: r.vazao_unit, value: r.value,
            selastic_changed: r.selastic_changed || 0,
            user: userName, created_at: createdAt
          };
          const id = await dbAdd('vazao_records', record);
          record.id = id;
          allRecords.push(record);
        }
        const maintBtnsArr = [...maintBtns];
        for (const btn of maintBtnsArr) {
          const mId = Number(btn.id.replace('toggle-maint-', ''));
          const mrec = {
            date, client_id: clientId, machine_id: mId,
            vazao_name: '__manutencao__', vazao_unit: '', value: null,
            user: userName, created_at: createdAt
          };
          const mid2 = await dbAdd('vazao_records', mrec);
          mrec.id = mid2;
          allRecords.push(mrec);
        }

        // Uma única chamada ao GAS com todos os registros — gera um só e-mail
        if (allRecords.length > 0) await callGAS('insert', SHEETS.VAZAO_RECORDS, allRecords);

        const saved = rows.length;
        const maintSaved = maintBtnsArr.length;
        const selasticSaved = rows.filter(r => r.selastic_changed).length;
        const maintMsg = maintSaved ? ` + ${maintSaved} manutenção(ões)` : '';
        const selasticMsg = selasticSaved ? ` + ${selasticSaved} troca(s) de selastic` : '';
        toast(`✅ ${saved} leitura(s)${selasticMsg}${maintMsg} salva(s)!`, 'success');

        // Abre (se necessário) o relatório de visita deste cliente/dia —
        // vale para leitura de vazão E/OU marcação de manutenção
        try { await _ensureVisit(clientId, String(date).slice(0, 10)); } catch (e) {}
        const _allClientsVz = await dbGetAll_raw('clients');
        const _clientVz = _allClientsVz.find(c => Number(c.id) === clientId);
        const _clientName = _clientVz?.name || `#${clientId}`;
        notifyEmail('nova_vazao', { clientName: _clientName, date, count: saved });

        // Botão de compartilhar via WhatsApp (inclui manutenções)
        const _allMachVz = await dbGetAll_raw('machines');
        const _machMapVz = Object.fromEntries(_allMachVz.map(m => [String(m.id), m.name]));
        const _rowsWz = [...rows, ...maintBtns.map(btn => ({
          machine_id: Number(btn.id.replace('toggle-maint-', '')),
          vazao_name: '__manutencao__', vazao_unit: '', value: null
        }))];
        _showVazaoWhatsapp(_clientName, date, _rowsWz, _machMapVz);

        // Fechar campos após salvar
        inputs.forEach(inp => inp.value = '');
        document.querySelectorAll('.vazao-selastic-cb').forEach(cb => cb.checked = false);
        document.querySelectorAll('[id^="toggle-maint-"]').forEach(t => {
          t.dataset.maintOn = '0'; t.style.background = '#d1d5db';
          const k = document.getElementById(t.id.replace('toggle-maint-','toggle-knob-'));
          if (k) k.style.left = '3px';
        });
        document.querySelectorAll('[id^="vazao-mach-inputs-"]').forEach(el => el.style.display = '');
        document.getElementById('vazao-machines-area').style.display = 'none';
        // Abre filtro para "Todos" para o usuário ver o que acabou de salvar (independente da data)
        const _periodSel = document.getElementById('vazao-hist-period');
        if (_periodSel) _periodSel.value = 'all';
        await renderVazaoHistory();
        await renderVazaoLocalHistory(clientId);
      } catch(e) {
        toast('Erro ao salvar leituras', 'error');
      } finally {
        setSaving(false, btn || null);
      }
    }

    document.getElementById('vazao-client')?.addEventListener('change', async e => {
      await loadVazaoMachines(e.target.value);
    });
    document.getElementById('vazao-hist-machine')?.addEventListener('change', async () => {
      const clientId = Number(document.getElementById('vazao-client')?.value || 0);
      await renderVazaoLocalHistory(clientId);
    });
    document.getElementById('vazao-hist-period')?.addEventListener('change', async () => {
      const clientId = Number(document.getElementById('vazao-client')?.value || 0);
      await renderVazaoLocalHistory(clientId);
    });

    function _getVazaoMainFilters() {
      const filterClient  = document.getElementById('chart-filter-client')?.value  || '';
      const filterSeller  = document.getElementById('chart-filter-seller')?.value  || '';
      const filterGerente = document.getElementById('chart-filter-gerente')?.value || '';
      const dateStart     = document.getElementById('chart-date-start')?.value || '';
      const dateEnd       = document.getElementById('chart-date-end')?.value   || '';
      const now  = new Date();
      const yyyy = now.getFullYear();
      const mm   = String(now.getMonth() + 1).padStart(2, '0');
      let filterStart = '', filterEnd = '';
      if (dateStart || dateEnd) {
        filterStart = dateStart; filterEnd = dateEnd;
      } else {
        const preset = document.querySelector('.chart-preset-btn.active')?.dataset?.preset || 'year';
        if      (preset === 'month') { filterStart = filterEnd = `${yyyy}-${mm}`; }
        else if (preset === '3m')    { const d = new Date(now); d.setMonth(d.getMonth()-2); filterStart = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; filterEnd = `${yyyy}-${mm}`; }
        else if (preset === '6m')    { const d = new Date(now); d.setMonth(d.getMonth()-5); filterStart = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`; filterEnd = `${yyyy}-${mm}`; }
        else if (preset === 'year')  { filterStart = `${yyyy}-01`; filterEnd = `${yyyy}-12`; }
      }
      return { filterClient, filterSeller, filterGerente, filterStart, filterEnd };
    }

    async function _getFilteredVazaoRecords() {
      const clients  = await dbGetAll_raw('clients');
      const machines = await dbGetAll_raw('machines');
      let records    = await dbGetAll_raw('vazao_records');

      // Filtrar por papel
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        const myClientIds = new Set(clients.filter(c => managed.has((c.seller||'').toLowerCase())).map(c=>Number(c.id)));
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName||'').toLowerCase();
        const myClientIds = new Set(clients.filter(c=>(c.seller||'').toLowerCase()===sellerName).map(c=>Number(c.id)));
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      }

      // Aplicar filtros principais da tela de gráficos
      const { filterClient, filterSeller, filterGerente, filterStart, filterEnd } = _getVazaoMainFilters();
      if (filterClient) records = records.filter(r => Number(r.client_id) === Number(filterClient));
      if (filterGerente) {
        const allUsers = await _originalGetAll('users');
        const gerente = allUsers.find(u => String(u.id) === filterGerente);
        if (gerente) {
          const gerenteName = (gerente.sellerName || gerente.name || '').toLowerCase();
          const gerenteSellers = new Set(allUsers.filter(u => (u.manager||'').toLowerCase() === gerenteName).map(u => (u.sellerName||u.name||'').toLowerCase()));
          records = records.filter(r => { const c = clients.find(c => Number(c.id) === Number(r.client_id)); return gerenteSellers.has((c?.seller||'').toLowerCase()); });
        }
      }
      if (filterSeller) records = records.filter(r => {
        const c = clients.find(c => Number(c.id) === Number(r.client_id));
        return (c?.seller || '') === filterSeller;
      });
      if (filterStart || filterEnd) {
        records = records.filter(r => {
          const m = (r.date || '').slice(0, 7);
          if (!m) return false;
          if (filterStart && m < filterStart) return false;
          if (filterEnd   && m > filterEnd)   return false;
          return true;
        });
      }

      return { records, clients, machines };
    }

    async function renderVazaoHistory() {
      const list = document.getElementById('vazao-history-list');
      if (!list) return;
      const { records, clients, machines } = await _getFilteredVazaoRecords();

      if (!records.length) {
        list.innerHTML = '<div class="empty-state">💧 Nenhuma leitura registrada.</div>';
        return;
      }

      const groups = {};
      for (const r of records) {
        const key = `${r.date}|${r.client_id}|${r.machine_id}`;
        if (!groups[key]) {
          const client  = clients.find(c => Number(c.id) === Number(r.client_id));
          const machine = machines.find(m => Number(m.id) === Number(r.machine_id));
          groups[key] = { date: r.date, clientName: client?.name || `#${r.client_id}`, machineName: machine?.name || `#${r.machine_id}`, readings: [] };
        }
        groups[key].readings.push(r);
      }

      const sorted = Object.values(groups).sort((a, b) => b.date.localeCompare(a.date));
      list.innerHTML = sorted.map(g => `
        <div class="list-item" style="flex-direction:column;align-items:stretch;gap:0.3rem;padding:0.65rem 0.9rem">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.3rem">
            <div style="font-weight:700;font-size:0.85rem">${g.clientName}</div>
            <div style="font-size:0.72rem;color:var(--muted)">${fmtDate(g.date)} · ⚙️ ${g.machineName}</div>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.3rem 0.6rem;margin-top:0.1rem">
            ${g.readings.map(r => `
              <span style="font-size:0.75rem;background:#f1f5f9;border-radius:5px;padding:2px 8px;border:1px solid var(--border)">
                <strong>${r.vazao_name}</strong>: ${r.value} ${r.vazao_unit || ''}
              </span>
            `).join('')}
          </div>
        </div>
      `).join('');
    }

    async function renderVazaoLocalHistory(clientId) {
      const card  = document.getElementById('vazao-history-card');
      const listEl = document.getElementById('vazao-local-history');
      if (!card || !listEl) return;

      if (!clientId) {
        card.style.display = 'none';
        await renderVazaoChart([]);
        return;
      }
      card.style.display = '';

      // Popular filtro de máquinas do cliente
      const machines = await dbGetAll_raw('machines');
      const clientMachines = machines.filter(m => Number(m.client_id) === Number(clientId));
      const machSel = document.getElementById('vazao-hist-machine');
      if (machSel) {
        const prev = machSel.value;
        machSel.innerHTML = '<option value="">⚙️ Todas as máquinas</option>' +
          clientMachines.map(m => `<option value="${m.id}">⚙️ ${m.name}</option>`).join('');
        if (prev) machSel.value = prev;
      }

      const allRecords = await dbGetAll_raw('vazao_records');
      let records = allRecords.filter(r => Number(r.client_id) === Number(clientId));

      const machFilter = Number(machSel?.value || 0);
      if (machFilter) records = records.filter(r => Number(r.machine_id) === machFilter);

      const periodFilter = document.getElementById('vazao-hist-period')?.value || '30';
      if (periodFilter !== 'all') {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - Number(periodFilter));
        const cutoffStr = cutoff.toISOString().slice(0, 10);
        records = records.filter(r => (r.date || '') >= cutoffStr);
      }

      // Gráfico de evolução acompanha os mesmos filtros do histórico
      await renderVazaoChart(records);

      if (!records.length) {
        listEl.innerHTML = '<div style="color:var(--muted);font-size:0.85rem;text-align:center;padding:1rem">Nenhuma leitura no período selecionado.</div>';
        return;
      }

      // Agrupar por máquina + tipo de vazão
      const byMachVazao = {};
      for (const r of records) {
        const m = machines.find(mm => Number(mm.id) === Number(r.machine_id));
        const mName = m?.name || `Máquina #${r.machine_id}`;
        const key = `${r.machine_id}|||${r.vazao_name}`;
        if (!byMachVazao[key]) byMachVazao[key] = { machineName: mName, machineId: Number(r.machine_id), vazaoName: r.vazao_name || '', unit: r.vazao_unit || '', readings: [] };
        byMachVazao[key].readings.push(r);
      }
      for (const item of Object.values(byMachVazao)) {
        item.readings.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      }

      // Agrupar por máquina
      const byMachine = {};
      for (const item of Object.values(byMachVazao)) {
        if (!byMachine[item.machineName]) byMachine[item.machineName] = [];
        byMachine[item.machineName].push(item);
      }

      const canEdit = canDo('edit_vazao');
      listEl.innerHTML = Object.entries(byMachine).map(([machineName, items]) => {
        const machineId = items[0]?.machineId || 0;
        return `
        <div class="vazao-hist-mach-label">⚙️ ${machineName}</div>
        ${(() => {
          const maintItem = items.find(i => i.vazaoName === '__manutencao__');
          const pumpItems = items.filter(i => i.vazaoName !== '__manutencao__');
          const maintDates = maintItem ? maintItem.readings : [];
          const maintBlock = maintDates.length ? `
            <div style="padding:4px 8px 4px 4px;display:flex;flex-wrap:wrap;gap:6px;align-items:center">
              ${maintDates.map(r => window._vazaoSelectMode ? `
                <label style="display:inline-flex;align-items:center;gap:7px;user-select:none">
                  <input type="checkbox" class="vazao-sel-cb" data-id="${r.id}" onchange="window._updateVazaoSelBar()" style="accent-color:var(--danger);flex-shrink:0;width:16px;height:16px">
                  <span style="font-size:0.75rem;color:#92400e;font-weight:600">🔧 Em manutenção — ${fmtDate(r.date)}</span>
                  <span style="display:inline-block;width:42px;height:24px;background:#d97706;border-radius:12px;position:relative;flex-shrink:0">
                    <span style="position:absolute;top:3px;right:3px;width:18px;height:18px;background:#fff;border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,.25)"></span>
                  </span>
                </label>` : `
                <label style="display:inline-flex;align-items:center;gap:7px;cursor:${canEdit?'pointer':'default'};user-select:none"
                       ${canEdit ? `onclick="window._deleteVazaoRecord(${r.id},this)" title="Clique para desligar manutenção"` : ''}>
                  <span style="font-size:0.75rem;color:#92400e;font-weight:600">🔧 Em manutenção — ${fmtDate(r.date)}</span>
                  <span style="display:inline-block;width:42px;height:24px;background:#d97706;border-radius:12px;position:relative;flex-shrink:0;transition:background .2s">
                    <span style="position:absolute;top:3px;right:3px;width:18px;height:18px;background:#fff;border-radius:50%;box-shadow:0 1px 3px rgba(0,0,0,.25)"></span>
                  </span>
                </label>`).join('')}
            </div>` : '';
          // Se a máquina tem apenas manutenção (sem bombas com leituras), mostra card simples
          if (!pumpItems.length) return maintBlock || '';
          const pumpsHtml = pumpItems.map(item => {
          const latest = item.readings[0];
          const prev   = item.readings[1];
          let delta = '';
          if (prev && Number(prev.value) !== 0) {
            const pct  = ((Number(latest.value) - Number(prev.value)) / Math.abs(Number(prev.value))) * 100;
            const sign = pct >= 0 ? '▲' : '▼';
            const col  = pct >= 0 ? '#ef4444' : '#10b981';
            delta = `<span style="font-size:0.72rem;color:${col};font-weight:700;white-space:nowrap">${sign} ${Math.abs(pct).toFixed(1)}% vs anterior</span>`;
          }
          // Linhas de todas as leituras com ações
          const readingRows = item.readings.map((r, idx) => `
            <div style="display:flex;align-items:center;gap:0.5rem;padding:3px 0;border-top:${idx > 0 ? '1px solid var(--border)' : 'none'}">
              ${window._vazaoSelectMode ? `<input type="checkbox" class="vazao-sel-cb" data-id="${r.id}" onchange="window._updateVazaoSelBar()" style="accent-color:var(--danger);flex-shrink:0;width:16px;height:16px">` : ''}
              <span style="font-size:0.75rem;color:var(--muted);min-width:60px">${fmtDate(r.date)}</span>
              <span style="font-size:0.82rem;font-weight:${idx===0?'700':'500'};flex:1">${r.value} <span style="font-weight:400;color:var(--muted)">${item.unit}</span></span>
              ${Number(r.selastic_changed) ? '<span style="font-size:0.68rem;background:#fef3c7;color:#92400e;border:1px solid #fcd34d;border-radius:5px;padding:1px 6px;font-weight:700;white-space:nowrap">🔧 selastic</span>' : ''}
              ${canEdit && !window._vazaoSelectMode ? `
                <button onclick="window._editVazaoRecord(${r.id})" style="background:none;border:1px solid var(--border);border-radius:5px;cursor:pointer;padding:2px 7px;font-size:0.75rem;color:var(--primary)" title="Editar">✏️</button>
                <button onclick="window._deleteVazaoRecord(${r.id},this)" style="background:none;border:1px solid #fca5a5;border-radius:5px;cursor:pointer;padding:2px 7px;font-size:0.75rem;color:var(--danger)" title="Excluir">🗑️</button>
              ` : ''}
            </div>`).join('');
          return `
            <div class="vazao-hist-item" style="flex-direction:column;align-items:stretch;gap:0.3rem">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <div style="font-size:0.88rem;font-weight:600">${item.vazaoName}</div>
                <div style="display:flex;align-items:center;gap:0.4rem">
                  <div style="font-size:1rem;font-weight:700">${latest.value} <span style="font-size:0.73rem;color:var(--muted);font-weight:500">${item.unit}</span></div>
                  ${delta}
                </div>
              </div>
              ${item.readings.length > 1 ? `
                <details style="margin-top:2px">
                  <summary style="font-size:0.73rem;color:var(--primary);cursor:pointer;list-style:none">📋 ${item.readings.length} leituras</summary>
                  <div style="padding:4px 0 0 4px">${readingRows}</div>
                </details>` : `<div style="padding:0 0 0 4px">${readingRows}</div>`}
            </div>`;
          }).join('');
          // maintBlock renderizado UMA VEZ fora do loop de bombas
          return pumpsHtml + maintBlock;
          })()}
      `;
      }).join('');
    }

    window._shareAllVazaoHistory = async function(clientId) {
      if (!clientId) return toast('Selecione um cliente primeiro', 'warning');
      const allClients = await dbGetAll_raw('clients');
      const client = allClients.find(c => Number(c.id) === Number(clientId));
      const clientName = client?.name || `#${clientId}`;
      const allMachines = await dbGetAll_raw('machines');
      const machMap = Object.fromEntries(
        allMachines.filter(m => Number(m.client_id) === Number(clientId)).map(m => [String(m.id), m.name])
      );
      const allRecords = await dbGetAll_raw('vazao_records');
      let recs = allRecords.filter(r => Number(r.client_id) === Number(clientId));
      const periodFilter = document.getElementById('vazao-hist-period')?.value || '30';
      if (periodFilter !== 'all') {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - Number(periodFilter));
        const cutoffStr = cutoff.toISOString().slice(0, 10);
        recs = recs.filter(r => (r.date||'').slice(0,10) >= cutoffStr);
      }
      if (!recs.length) return toast('Nenhuma leitura no período selecionado', 'warning');
      const dateMap = {};
      for (const r of recs) {
        const d = (r.date||'').slice(0,10);
        if (!dateMap[d]) dateMap[d] = [];
        dateMap[d].push(r);
      }
      const dates = Object.keys(dateMap).sort().reverse();
      const _doShare = d => _showVazaoWhatsapp(clientName, d, dateMap[d].map(r => ({
        machine_id: r.machine_id, vazao_name: r.vazao_name, vazao_unit: r.vazao_unit, value: r.value
      })), machMap);
      if (dates.length === 1) { _doShare(dates[0]); return; }
      const fmtD = d => { const p = new Date(d + 'T00:00:00'); return isNaN(p) ? d : p.toLocaleDateString('pt-BR'); };
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:1.25rem';
      ov.innerHTML = `
        <div style="background:var(--surface,#fff);border-radius:14px;padding:1.4rem 1.2rem;max-width:320px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
          <div style="font-size:0.95rem;font-weight:700;margin-bottom:0.5rem;color:var(--text)">📲 Escolha a data para compartilhar</div>
          <div style="font-size:0.8rem;color:var(--muted);margin-bottom:0.9rem">Todas as máquinas · ${escHtml(clientName)}</div>
          <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:260px;overflow-y:auto">
            ${dates.map(d => {
              const machCount = new Set(dateMap[d].map(r => String(r.machine_id))).size;
              const pumpCount = dateMap[d].filter(r => r.vazao_name !== '__manutencao__').length;
              const maintCount = new Set(dateMap[d].filter(r => r.vazao_name === '__manutencao__').map(r => String(r.machine_id))).size;
              const extra = maintCount ? ` · 🔧 ${maintCount} manutenção` : '';
              return `<button data-d="${d}" style="padding:9px 12px;border:1px solid var(--border);border-radius:8px;background:none;cursor:pointer;text-align:left;font-size:0.88rem;color:var(--text)">
                📅 <strong>${fmtD(d)}</strong> <span style="color:var(--muted);font-size:0.78rem">&nbsp;${machCount} máquina${machCount!==1?'s':''} · ${pumpCount} bomba${pumpCount!==1?'s':''}${extra}</span>
              </button>`;
            }).join('')}
          </div>
          <button id="_sdpa-close" style="margin-top:0.85rem;padding:8px 14px;background:none;border:1px solid var(--border);border-radius:8px;font-size:0.88rem;cursor:pointer;width:100%">Cancelar</button>
        </div>`;
      document.body.appendChild(ov);
      ov.querySelector('#_sdpa-close').addEventListener('click', () => ov.remove());
      ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
      ov.querySelectorAll('[data-d]').forEach(btn => {
        btn.addEventListener('click', () => { ov.remove(); _doShare(btn.dataset.d); });
      });
    };

    window._shareVazaoHistory = async function(clientId, machineId, machineName) {
      const allClients = await dbGetAll_raw('clients');
      const client = allClients.find(c => Number(c.id) === Number(clientId));
      const clientName = client?.name || `#${clientId}`;
      const allRecords = await dbGetAll_raw('vazao_records');
      let machRecs = allRecords.filter(r =>
        Number(r.client_id) === Number(clientId) && Number(r.machine_id) === Number(machineId));
      // Respeitar filtro de período ativo no histórico
      const periodFilter = document.getElementById('vazao-hist-period')?.value || '30';
      if (periodFilter !== 'all') {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - Number(periodFilter));
        const cutoffStr = cutoff.toISOString().slice(0, 10);
        machRecs = machRecs.filter(r => (r.date||'').slice(0,10) >= cutoffStr);
      }
      if (!machRecs.length) return toast('Nenhuma leitura no período selecionado', 'warning');

      // Agrupar por data
      const dateMap = {};
      for (const r of machRecs) {
        const d = (r.date||'').slice(0,10);
        if (!dateMap[d]) dateMap[d] = [];
        dateMap[d].push(r);
      }
      const dates = Object.keys(dateMap).sort().reverse(); // mais recente primeiro

      const _doShare = d => _showVazaoWhatsapp(clientName, d, dateMap[d].map(r => ({
        machine_id: r.machine_id, vazao_name: r.vazao_name, vazao_unit: r.vazao_unit, value: r.value
      })), { [String(machineId)]: machineName });

      // Se só uma data, compartilha direto
      if (dates.length === 1) { _doShare(dates[0]); return; }

      // Seletor de data
      const fmtD = d => { const p = new Date(d + 'T00:00:00'); return isNaN(p) ? d : p.toLocaleDateString('pt-BR'); };
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:1.25rem';
      ov.innerHTML = `
        <div style="background:var(--surface,#fff);border-radius:14px;padding:1.4rem 1.2rem;max-width:320px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
          <div style="font-size:0.95rem;font-weight:700;margin-bottom:0.5rem;color:var(--text)">📲 Escolha a data</div>
          <div style="font-size:0.8rem;color:var(--muted);margin-bottom:0.9rem">⚙️ ${escHtml(machineName)}</div>
          <div style="display:flex;flex-direction:column;gap:0.4rem;max-height:260px;overflow-y:auto">
            ${dates.map(d => {
              const pumps = dateMap[d].filter(r => r.vazao_name !== '__manutencao__').length;
              const hasMaint = dateMap[d].some(r => r.vazao_name === '__manutencao__');
              const extra = hasMaint ? ' · 🔧 manutenção' : '';
              return `<button data-d="${d}" style="padding:9px 12px;border:1px solid var(--border);border-radius:8px;background:none;cursor:pointer;text-align:left;font-size:0.88rem;color:var(--text)">
                📅 <strong>${fmtD(d)}</strong> <span style="color:var(--muted);font-size:0.78rem">&nbsp;${pumps} bomba${pumps!==1?'s':''}${extra}</span>
              </button>`;
            }).join('')}
          </div>
          <button id="_sdp-close" style="margin-top:0.85rem;padding:8px 14px;background:none;border:1px solid var(--border);border-radius:8px;font-size:0.88rem;cursor:pointer;width:100%">Cancelar</button>
        </div>`;
      document.body.appendChild(ov);
      ov.querySelector('#_sdp-close').addEventListener('click', () => ov.remove());
      ov.addEventListener('click', e => { if (e.target === ov) ov.remove(); });
      ov.querySelectorAll('[data-d]').forEach(btn => {
        btn.addEventListener('click', () => { ov.remove(); _doShare(btn.dataset.d); });
      });
    };

    window._deleteVazaoRecord = async function(id, el) {
      if (!canDo('edit_vazao')) return toast('Sem permissão para excluir leituras.', 'error');
      if (!await confirmAction('Excluir esta leitura de vazão?', 'Excluir', true)) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo leitura...');
      try {
        await dbDelete('vazao_records', id);
        const ok = await deleteSheetDB(SHEETS.VAZAO_RECORDS, id);
        toast(ok ? 'Leitura excluída!' : 'Leitura excluída localmente', ok ? 'success' : 'warning');
        const clientId = Number(document.getElementById('vazao-client')?.value || 0);
        await renderVazaoLocalHistory(clientId);
        await renderVazaoHistory();
      } finally { hideOverlay(); }
    };

    window._vazaoSelectMode = false;

    window._toggleVazaoSelectMode = function() {
      window._vazaoSelectMode = !window._vazaoSelectMode;
      const bar = document.getElementById('vazao-sel-bar');
      const btn = document.getElementById('btn-vazao-select-mode');
      if (bar) bar.style.display = window._vazaoSelectMode ? 'flex' : 'none';
      if (btn) { btn.textContent = window._vazaoSelectMode ? '✕ Cancelar' : '☑️ Selecionar'; btn.style.background = window._vazaoSelectMode ? '#6b7280' : ''; }
      if (!window._vazaoSelectMode) {
        const allCb = document.getElementById('vazao-sel-all'); if (allCb) allCb.checked = false;
      }
      const clientId = Number(document.getElementById('vazao-client')?.value || 0);
      renderVazaoLocalHistory(clientId);
    };

    window._updateVazaoSelBar = function() {
      const checked = document.querySelectorAll('.vazao-sel-cb:checked').length;
      const countEl = document.getElementById('vazao-sel-count');
      if (countEl) countEl.textContent = `${checked} selecionado${checked !== 1 ? 's' : ''}`;
      const allCbs = document.querySelectorAll('.vazao-sel-cb');
      const allCb = document.getElementById('vazao-sel-all');
      if (allCb) allCb.checked = allCbs.length > 0 && checked === allCbs.length;
      const delBtn = document.getElementById('btn-vazao-del-selected');
      if (delBtn) {
        delBtn.disabled = checked === 0;
        delBtn.style.background = checked > 0 ? 'var(--danger,#ef4444)' : '#d1d5db';
        delBtn.style.color = checked > 0 ? '#fff' : '#9ca3af';
        delBtn.style.cursor = checked > 0 ? 'pointer' : 'not-allowed';
      }
    };

    window._toggleSelectAllVazao = function(checked) {
      document.querySelectorAll('.vazao-sel-cb').forEach(cb => cb.checked = checked);
      window._updateVazaoSelBar();
    };

    window._deleteVazaoSelected = async function() {
      if (!canDo('edit_vazao')) return toast('Sem permissão para excluir leituras.', 'error');
      const checked = [...document.querySelectorAll('.vazao-sel-cb:checked')];
      if (!checked.length) return toast('Selecione pelo menos uma leitura', 'warning');
      // Deduplica IDs para evitar excluir o mesmo registro duas vezes
      const uniqueIds = [...new Set(checked.map(cb => Number(cb.dataset.id)).filter(id => id > 0))];
      if (!await confirmAction(`Excluir ${uniqueIds.length} leitura(s) selecionada(s)?`, 'Excluir', true)) return;
      showOverlay(`Excluindo ${uniqueIds.length} leitura(s)...`);
      let count = 0;
      try {
        for (const id of uniqueIds) {
          await dbDelete('vazao_records', id);
          await deleteSheetDB(SHEETS.VAZAO_RECORDS, id);
          count++;
        }
        toast(`${count} leitura(s) excluída(s)!`, 'success');
      } finally { hideOverlay(); }
      window._vazaoSelectMode = false;
      const bar = document.getElementById('vazao-sel-bar'); if (bar) bar.style.display = 'none';
      const btn = document.getElementById('btn-vazao-select-mode'); if (btn) { btn.textContent = '☑️ Selecionar'; btn.style.background = ''; }
      const clientId = Number(document.getElementById('vazao-client')?.value || 0);
      await renderVazaoLocalHistory(clientId);
      await renderVazaoHistory();
    };

    window._editVazaoRecord = async function(id) {
      if (!canDo('edit_vazao')) return toast('Sem permissão para editar leituras.', 'error');
      const all = await dbGetAll_raw('vazao_records');
      const rec = all.find(r => Number(r.id) === Number(id));
      if (!rec) return toast('Leitura não encontrada', 'error');

      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1.25rem';
      overlay.innerHTML = `
        <div style="background:var(--surface,#fff);border-radius:14px;padding:1.4rem 1.2rem;max-width:320px;width:100%;box-shadow:0 20px 40px rgba(0,0,0,0.25)">
          <div style="font-size:1rem;font-weight:700;margin-bottom:1rem;color:var(--text)">✏️ Editar Leitura — ${escHtml(rec.vazao_name||'')}</div>
          <label style="font-size:0.82rem;color:var(--muted);display:block;margin-bottom:4px">Data</label>
          <input id="_ev-date" type="date" value="${rec.date||''}" style="width:100%;padding:7px 10px;border:1px solid var(--border);border-radius:7px;font-size:0.9rem;margin-bottom:0.75rem">
          <label style="font-size:0.82rem;color:var(--muted);display:block;margin-bottom:4px">Valor ${rec.vazao_unit ? `(${rec.vazao_unit})` : ''}</label>
          <input id="_ev-value" type="number" step="0.01" value="${rec.value ?? ''}" style="width:100%;padding:7px 10px;border:1px solid var(--border);border-radius:7px;font-size:0.9rem;margin-bottom:0.9rem">
          <label style="display:flex;align-items:center;gap:7px;cursor:pointer;user-select:none;margin-bottom:1rem">
            <input id="_ev-selastic" type="checkbox" ${Number(rec.selastic_changed) ? 'checked' : ''} style="width:17px;height:17px;accent-color:#d97706;cursor:pointer">
            <span style="font-size:0.85rem;color:#92400e;font-weight:600">🔧 Selastic trocado nesta leitura</span>
          </label>
          <div style="display:flex;gap:0.5rem">
            <button id="_ev-save" style="flex:1;padding:8px;background:var(--primary,#2563eb);color:#fff;border:none;border-radius:8px;font-size:0.9rem;cursor:pointer;font-weight:600">Salvar</button>
            <button id="_ev-cancel" style="padding:8px 14px;background:none;border:1px solid var(--border);border-radius:8px;font-size:0.9rem;cursor:pointer">Cancelar</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);

      overlay.querySelector('#_ev-cancel').addEventListener('click', () => overlay.remove());
      overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
      overlay.querySelector('#_ev-save').addEventListener('click', async () => {
        const newDate   = overlay.querySelector('#_ev-date').value;
        const rawValue  = overlay.querySelector('#_ev-value').value.trim();
        const selastic  = overlay.querySelector('#_ev-selastic').checked;
        const newValue  = rawValue !== '' ? parseFloat(rawValue) : null;
        if (!newDate || (rawValue !== '' && isNaN(newValue))) return toast('Preencha a data e um valor válido (ou deixe em branco se for só marcar a troca de selastic)', 'warning');
        const btn = overlay.querySelector('#_ev-save');
        btn.disabled = true; btn.textContent = '⏳';
        const updated = { ...rec, date: newDate, value: newValue, selastic_changed: selastic ? 1 : 0 };
        await dbPut('vazao_records', updated);
        await patchSheetDB(SHEETS.VAZAO_RECORDS, id, updated);
        overlay.remove();
        toast('Leitura atualizada!', 'success');
        const clientId = Number(document.getElementById('vazao-client')?.value || 0);
        await renderVazaoLocalHistory(clientId);
        await renderVazaoHistory();
      });
    };

    // Desenha o gráfico de evolução de vazão na tela de Vazão, a partir de
    // registros já filtrados (por cliente/máquina/período).
    async function renderVazaoChart(records) {
      const card = document.getElementById('vazao-chart-card');
      const old  = document.getElementById('chart-vazao-evolucao');
      if (!old) return;
      if (_charts['chart-vazao-evolucao']) { try { _charts['chart-vazao-evolucao'].destroy(); } catch(e){} delete _charts['chart-vazao-evolucao']; }

      records = (records || []).filter(r => r.vazao_name && r.vazao_name !== '__manutencao__');
      if (!records.length) { if (card) card.style.display = 'none'; return; }
      if (card) card.style.display = '';

      try { await loadChartJs(); } catch (e) { console.error('Chart.js:', e); }
      if (typeof Chart === 'undefined') return;

      // Rebuild canvas para destruir chart anterior
      const nc = document.createElement('canvas');
      nc.id = 'chart-vazao-evolucao';
      nc.height = 180;
      old.replaceWith(nc);

      const dates      = [...new Set(records.map(r => r.date))].sort();
      const vazaoNames = [...new Set(records.map(r => r.vazao_name).filter(Boolean))].sort();

      const datasets = vazaoNames.map((name, i) => ({
        label: name,
        data: dates.map(d => {
          const recs = records.filter(r => r.date === d && r.vazao_name === name);
          if (!recs.length) return null;
          return Math.round(recs.reduce((s, r) => s + Number(r.value), 0) / recs.length * 100) / 100;
        }),
        borderColor: CHART_COLORS[i % CHART_COLORS.length],
        backgroundColor: CHART_COLORS[i % CHART_COLORS.length] + '22',
        tension: 0.3,
        fill: false,
        spanGaps: true,
        pointRadius: 4,
        pointHoverRadius: 6,
      }));

      _charts['chart-vazao-evolucao'] = new Chart(nc, {
        type: 'line',
        data: { labels: dates.map(d => fmtDate(d)), datasets },
        options: {
          responsive: true,
          plugins: {
            legend: { position: 'top' },
            tooltip: { mode: 'index', intersect: false }
          },
          scales: {
            y: { beginAtZero: false, grid: { color: '#e2e8f0' }, ticks: { font: { size: 11 } } },
            x: { grid: { color: '#e2e8f0' }, ticks: { font: { size: 11 } } }
          }
        }
      });
    }

    // Seleciona um cliente na tela de Vazão (usado pelos cards da visão geral)
    window._vazaoPickClient = function(id) {
      const sel = document.getElementById('vazao-client');
      if (!sel) return;
      sel.value = String(id);
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      document.getElementById('screen-vazao')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    // Visão geral: quais clientes já têm leituras de vazão
    async function renderVazaoClientsOverview() {
      const wrap = document.getElementById('vazao-clients-overview');
      const grid = document.getElementById('vazao-clients-grid');
      const cnt  = document.getElementById('vazao-clients-count');
      if (!wrap || !grid) return;

      // Esconde quando um cliente está selecionado
      const selected = Number(document.getElementById('vazao-client')?.value || 0);
      if (selected) { wrap.style.display = 'none'; return; }

      const [clients, machines, recordsAll] = await Promise.all([
        dbGetAll_raw('clients'), dbGetAll_raw('machines'), dbGetAll_raw('vazao_records'),
      ]);

      // Filtro por papel (mesma lógica das demais telas de vazão)
      let records = recordsAll;
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor' || currentUser.role === 'tecnico')) {
        const managed = getManagedSellerNames();
        const ids = new Set(clients.filter(c => managed.has((c.seller || '').toLowerCase())).map(c => Number(c.id)));
        records = records.filter(r => ids.has(Number(r.client_id)));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sn = (currentUser.sellerName || '').toLowerCase();
        const ids = new Set(clients.filter(c => (c.seller || '').toLowerCase() === sn).map(c => Number(c.id)));
        records = records.filter(r => ids.has(Number(r.client_id)));
      }
      const realRecs  = records.filter(r => r.vazao_name !== '__manutencao__');
      const maintRecs = records.filter(r => r.vazao_name === '__manutencao__');

      const byClient = {};
      for (const r of realRecs) {
        const cid = Number(r.client_id);
        if (!byClient[cid]) byClient[cid] = { count: 0, machs: new Set(), lastDate: '' };
        byClient[cid].count++;
        if (r.machine_id) byClient[cid].machs.add(Number(r.machine_id));
        if ((r.date || '') > byClient[cid].lastDate) byClient[cid].lastDate = r.date || '';
      }

      // clientes que só têm marcação de manutenção (sem leitura) — para não ficarem invisíveis
      const maintOnly = {};
      for (const r of maintRecs) {
        const cid = Number(r.client_id);
        if (byClient[cid]) continue;
        if (!maintOnly[cid]) maintOnly[cid] = { count: 0, machs: new Set(), lastDate: '', maintOnly: true };
        if (r.machine_id) maintOnly[cid].machs.add(Number(r.machine_id));
        if ((r.date || '') > maintOnly[cid].lastDate) maintOnly[cid].lastDate = r.date || '';
      }

      const rows = Object.entries({ ...byClient, ...maintOnly }).map(([cid, d]) => {
        const c = clients.find(cl => Number(cl.id) === Number(cid));
        return { cid: Number(cid), name: c?.name || `#${cid}`, city: c?.city || '', ...d };
      }).sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || '') || a.name.localeCompare(b.name));

      cnt.textContent = rows.length ? `${rows.length} cliente(s)` : '';
      if (!rows.length) {
        grid.innerHTML = '<div style="color:var(--muted);font-size:0.85rem;padding:0.5rem">Nenhuma leitura de vazão registrada ainda.</div>';
      } else {
        const now = Date.now();
        const canDel = currentUser?.role === 'admin';
        grid.innerHTML = rows.map(r => {
          const _ld = (r.lastDate || '').slice(0, 10);
          const _t  = _ld ? new Date(_ld + 'T00:00:00').getTime() : NaN;
          const dias = isNaN(_t) ? null : Math.floor((now - _t) / 86400000);
          const stale = dias !== null && dias > 45;
          const dateClr = stale ? '#dc2626' : 'var(--muted)';
          const barClr = r.maintOnly ? '#d97706' : '#0ea5e9';
          const stat = r.maintOnly
            ? `<span style="font-size:0.74rem;color:#b45309;font-weight:700;white-space:nowrap">🔧 só manutenção · ⚙️ ${r.machs.size}</span>`
            : `<span style="font-size:0.74rem;color:var(--muted);white-space:nowrap">💧 ${r.count} · ⚙️ ${r.machs.size}</span>`;
          return `
            <div class="vz-row${canDel ? ' vz-row--del' : ''}" style="--vz-bar:${barClr}">
              <button type="button" class="vz-pick" onclick="window._vazaoPickClient(${r.cid})">
                <span class="vz-client"><strong>${escHtml(r.name)}</strong>${r.city ? `<small>📍 ${escHtml(r.city)}</small>` : ''}</span>
                <span class="vz-num" data-label="Máquinas">${r.machs.size}</span>
                <span class="vz-num" data-label="Leituras">${r.maintOnly ? '<span class="cx-pill cx-pill--yellow">🔧 só manutenção</span>' : r.count}</span>
                <span class="vz-date" data-label="Última leitura" style="color:${dateClr};font-weight:${stale ? '700' : '400'}">${r.lastDate ? fmtDate(r.lastDate) : '—'}${dias !== null ? ` <small>(${dias}d)</small>` : ''}</span>
              </button>
              ${canDel ? `<button type="button" class="vz-del" title="${r.maintOnly ? 'Excluir as marcações de manutenção deste cliente' : 'Excluir todas as vazões deste cliente'}" aria-label="Excluir vazões do cliente"
                onclick="window._deleteClientVazoes(${r.cid}, ${r.count})">🗑️</button>` : ''}
            </div>`;
        }).join('');
        grid.innerHTML = `<div class="vz-row vz-head${canDel ? ' vz-row--del' : ''}"><span class="vz-pick"><span class="vz-client">Cliente</span><span class="vz-num">Máquinas</span><span class="vz-num">Leituras</span><span class="vz-date">Última leitura</span></span>${canDel ? '<span class="vz-del"></span>' : ''}</div>` + grid.innerHTML;
      }
      wrap.style.display = '';
    }

    window._deleteClientVazoes = async function(clientId, count) {
      if (currentUser?.role !== 'admin') return toast('Apenas administradores.', 'error');
      const clients = await dbGetAll_raw('clients');
      const name = clients.find(c => Number(c.id) === Number(clientId))?.name || ('#' + clientId);
      const all = await dbGetAll_raw('vazao_records');
      const victims = all.filter(r => Number(r.client_id) === Number(clientId));
      if (!victims.length) return toast('Nenhuma leitura para este cliente.', 'warning');
      const _real = victims.filter(r => r.vazao_name !== '__manutencao__').length;
      const _mnt  = victims.length - _real;
      const _desc = [_real ? `${_real} leitura(s)` : '', _mnt ? `${_mnt} marcação(ões) de manutenção` : ''].filter(Boolean).join(' + ');
      if (!await confirmAction(
        `Excluir de "${name}":\n${_desc}?\n\nEsta ação não pode ser desfeita.`,
        '🗑️ Excluir vazões', true)) return;
      showOverlay('Excluindo…');
      let remaining = null;   // quantas linhas ainda restam na planilha p/ este cliente
      try {
        // 1) apaga no app
        for (const r of victims) await dbDelete('vazao_records', r.id);

        if (navigator.onLine && CONFIG.GAS_URL && !CONFIG.GAS_URL.includes('YOUR_GAS_URL')) {
          const _fetchSheet = async () => {
            try {
              const r = await fetch(`${gasApiUrl()}?sheet=${SHEETS.VAZAO_RECORDS}`);
              return r.ok ? ((await r.json()).data || []) : null;
            } catch (e) { return null; }
          };
          // 2) tenta a ação id-independente (apaga por client_id de uma vez)
          try { await callGAS('deleteByField', SHEETS.VAZAO_RECORDS, { field: 'client_id', value: String(clientId) }); } catch (e) {}
          // 3) confere na planilha o que sobrou e apaga pelos ids REAIS dela
          //    (o id lido da planilha bate com o findRowById; o id local pode ter
          //     sido arredondado no Sheets e nunca casar)
          let sheetRows = await _fetchSheet();
          if (Array.isArray(sheetRows)) {
            const left = sheetRows.filter(x => Number(x.client_id) === Number(clientId));
            for (const x of left) { try { await callGAS('delete', SHEETS.VAZAO_RECORDS, null, x.id); } catch (e) {} }
            sheetRows = await _fetchSheet();
            remaining = Array.isArray(sheetRows)
              ? sheetRows.filter(x => Number(x.client_id) === Number(clientId)).length
              : null;
          }
        }
        hideOverlay();
        if (remaining === 0)        toast(`Vazões de "${name}" excluídas (app + planilha).`, 'success', 5000);
        else if (remaining == null) toast(`${victims.length} removidas no app. Rode Atualizar para confirmar na planilha.`, 'warning', 6000);
        else                        toast(`Removidas no app, mas ainda restam ${remaining} na planilha. Rode Atualizar e tente de novo.`, 'error', 8000);
      } finally { hideOverlay(); }
      await _syncStoreFromSheet(SHEETS.VAZAO_RECORDS).catch(() => {});
      await renderVazaoClientsOverview();
      const cur = Number(document.getElementById('vazao-client')?.value || 0);
      if (cur === Number(clientId)) await renderVazaoLocalHistory(cur);
    };

    // =====================================================
    // GERENCIAR VAZÕES POR MÁQUINA (painel inline)
    // =====================================================
    function _vazaoBatchRowHtml(idx) {
      return `
        <div class="vazao-batch-row" style="display:flex;gap:0.5rem;align-items:center">
          <input placeholder="Nome (ex: BOMBA ${idx})" class="form-input vazao-batch-name" style="flex:2;min-width:100px;padding:0.4rem 0.7rem" />
          <input placeholder="Unidade (ex: L/s)" class="form-input vazao-batch-unit" style="flex:1;min-width:70px;padding:0.4rem 0.7rem" />
          <button type="button" onclick="this.closest('.vazao-batch-row').remove()" style="background:none;border:none;cursor:pointer;color:var(--danger);font-size:1rem;padding:2px 6px;flex-shrink:0" title="Remover">✕</button>
        </div>`;
    }

    window._quickAddVazoes = async function(machineId, machineName) {
      if (!canDo('edit_bomba')) return toast('Sem permissão para gerenciar vazões.', 'error');
      const count = await _vazaoPrompt(1);
      if (!count) return;
      showOverlay(`Cadastrando ${count} bombas...`);
      try {
        const createdAt = new Date().toISOString();
        const records = [];
        for (let i = 1; i <= count; i++) {
          const vd = { machine_id: Number(machineId), name: `BOMBA ${i}`, unit: 'L/min', created_at: createdAt };
          const vid = await dbAdd('vazoes', vd);
          vd.id = vid;
          records.push(vd);
        }
        if (records.length) await callGAS('insert', SHEETS.VAZOES, records);
        toast(`${count} bombas cadastradas para "${machineName}"!`, 'success');
        await renderMachinesList();
      } catch(err) {
        toast('Erro ao cadastrar bombas: ' + err.message, 'error');
      } finally {
        hideOverlay();
      }
    };

    window._manageVazoes = async function(machineId, machineName) {
      if (!canDo('edit_bomba')) return toast('Sem permissão para gerenciar vazões.', 'error');
      const existing = document.getElementById(`vazao-mgr-${machineId}`);
      if (existing) { existing.remove(); return; }

      const vazoes = (await dbGetAll_raw('vazoes')).filter(v => Number(v.machine_id) === Number(machineId));
      const panel = document.createElement('div');
      panel.id = `vazao-mgr-${machineId}`;
      panel.className = 'vazao-mgr-panel';
      panel.innerHTML = `
        <div class="vazao-mgr-hdr">
          <span>💧 Vazões de "${machineName}"</span>
          <button class="btn-close" onclick="document.getElementById('vazao-mgr-${machineId}').remove()">✕</button>
        </div>
        <div id="vazao-mgr-list-${machineId}">
          ${vazoes.length ? vazoes.map(v => _vazaoItem(v)).join('') : '<p style="color:var(--muted);font-size:0.85rem;margin:0.5rem 0">Nenhuma vazão cadastrada.</p>'}
        </div>
        <div style="margin-top:0.75rem">
          <div style="font-size:0.75rem;font-weight:700;color:var(--muted);margin-bottom:0.4rem;text-transform:uppercase;letter-spacing:0.4px">Adicionar em lote</div>
          <div id="vazao-batch-rows-${machineId}" style="display:flex;flex-direction:column;gap:0.35rem">
            ${[1,2,3].map(i => _vazaoBatchRowHtml(i)).join('')}
          </div>
          <div style="display:flex;gap:0.5rem;margin-top:0.5rem;justify-content:space-between;align-items:center">
            <button type="button" id="vazao-add-row-${machineId}" class="btn-secondary" style="font-size:0.82rem;padding:0.35rem 0.8rem;min-height:0;width:auto">+ Linha</button>
            <button type="button" id="vazao-save-batch-${machineId}" class="btn-primary" style="font-size:0.85rem;padding:0.4rem 1.1rem;min-height:0;width:auto">💾 Salvar todos</button>
          </div>
        </div>
      `;

      const machCard = document.querySelector(`[data-machine-id="${machineId}"]`);
      if (machCard) machCard.after(panel);
      else document.getElementById('machines-list-cad').appendChild(panel);

      document.getElementById(`vazao-add-row-${machineId}`)?.addEventListener('click', () => {
        const rowsEl = document.getElementById(`vazao-batch-rows-${machineId}`);
        const n = rowsEl.querySelectorAll('.vazao-batch-row').length + 1;
        rowsEl.insertAdjacentHTML('beforeend', _vazaoBatchRowHtml(n));
        rowsEl.querySelector('.vazao-batch-row:last-child .vazao-batch-name')?.focus();
      });

      document.getElementById(`vazao-save-batch-${machineId}`)?.addEventListener('click', async () => {
        const rowsEl = document.getElementById(`vazao-batch-rows-${machineId}`);
        const rows = [...rowsEl.querySelectorAll('.vazao-batch-row')].map(row => ({
          name: row.querySelector('.vazao-batch-name')?.value.trim(),
          unit: row.querySelector('.vazao-batch-unit')?.value.trim() || ''
        })).filter(r => r.name);

        if (!rows.length) return toast('Informe ao menos um nome', 'warning');
        if (_saving) return;

        const btn = document.getElementById(`vazao-save-batch-${machineId}`);
        setSaving(true, btn, '⏳...');
        try {
          const listEl = document.getElementById(`vazao-mgr-list-${machineId}`);
          listEl.querySelectorAll('p').forEach(p => p.remove());

          for (const r of rows) {
            const data = { machine_id: Number(machineId), name: r.name, unit: r.unit, created_at: new Date().toISOString() };
            const id = await dbAdd('vazoes', data);
            data.id = id;
            await postToSheetDB(SHEETS.VAZOES, data);
            if (listEl) listEl.innerHTML += _vazaoItem(data);
          }

          rowsEl.innerHTML = _vazaoBatchRowHtml(1);
          toast(`${rows.length} vazão(ões) adicionada(s)!`, 'success');
          await renderMachinesList();
        } catch(err) {
          toast('Erro ao salvar', 'error');
        } finally {
          setSaving(false, btn);
        }
      });
    };

    function _vazaoItem(v) {
      return `
        <div id="vazao-item-${v.id}" style="display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0;border-bottom:1px solid var(--border)">
          <span style="flex:1;font-size:0.88rem"><strong>${v.name}</strong>${v.unit ? ` <span style="color:var(--muted);font-size:0.78rem">(${v.unit})</span>` : ''}</span>
          <button onclick="window._deleteVazao(${v.id})" style="background:none;border:none;cursor:pointer;color:var(--danger);font-size:1rem;padding:2px 6px" title="Excluir">🗑️</button>
        </div>`;
    }

    window._deleteVazao = async function(id) {
      if (!canDo('edit_bomba')) return toast('Sem permissão para excluir vazões.', 'error');
      if (!await confirmAction('Excluir esta vazão? Os registros históricos não serão apagados.', 'Excluir', true)) return;
      showOverlay('Excluindo vazão...');
      try {
        await dbDelete('vazoes', id);
        await deleteSheetDB(SHEETS.VAZOES, id);
        document.getElementById(`vazao-item-${id}`)?.remove();
        toast('Vazão removida', 'success');
      } finally { hideOverlay(); }
    };


    // =====================================================
    // TELA RECEITAS
    // =====================================================
    let _editingRecipeId = null; // null = novo, number = editando

    async function _checkDuplicateRecipeName(name, clientId, excludeId = null) {
      if (!name || !clientId) return null;
      const norm = s => (s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();
      const n = norm(name);
      const all = await dbGetAll_raw('recipes');
      const active = all.filter(r => r.status === 'active' && Number(r.client_id) === Number(clientId) && Number(r.id) !== Number(excludeId));
      return active.find(r => norm(r.name) === n) || active.find(r => norm(r.name).includes(n) || n.includes(norm(r.name))) || null;
    }

    const RECIPE_OPS = ['Enxágue','Pré Lavagem','Lavagem','Alvejamento','Neutralização','Amaciamento'];
    const RECIPE_LEVELS = ['Alto','Médio','Baixo'];

    function _stepRowHtml(step = {}, products = [], idx = 0) {
      const n = step.n || (idx + 1);
      const dlId    = `op-dl-${idx}`;
      const opOpts  = RECIPE_OPS.map(o => `<option value="${o}">`).join('');
      const lvlOpts = RECIPE_LEVELS.map(l => `<option${step.level===l?' selected':''}>${l}</option>`).join('');
      const temp = step.temp || 'Fria';
      const isCustom = temp !== 'Fria' && temp !== 'Quente';
      const stepProds = Array.isArray(step.products) ? step.products.filter(v => v) : [];

      // Normaliza products: string[] (antigo) → {name, dosage}[]
      const normalizedProds = stepProds.map(p =>
        typeof p === 'string' ? { name: p, dosage: step.dosage || '' } : p
      ).filter(p => p && p.name);

      const buildProdOpts = (selected = '') =>
        `<option value="">-- Produto --</option>` +
        products.map(p => `<option value="${p.name}"${p.name===selected?' selected':''}>${p.name}</option>`).join('');

      const buildProdLine = (name = '', dosage = '') =>
        `<div class="step-prod-line" style="display:flex;gap:3px;margin-bottom:3px;align-items:center">
          <select class="form-input step-prod-sel" style="flex:2;font-size:0.82rem;padding:0.25rem 0.35rem">${buildProdOpts(name)}</select>
          <input type="text" class="form-input step-prod-dosage" value="${dosage}" placeholder="Dose" style="flex:1;min-width:55px;max-width:75px;font-size:0.82rem;padding:0.25rem 0.35rem"/>
          <button type="button" class="step-prod-del" style="padding:0 7px;height:30px;background:#fee2e2;border:1px solid #fca5a5;border-radius:6px;cursor:pointer;color:#dc2626;font-size:0.82rem;flex-shrink:0">×</button>
        </div>`;

      const prodLinesHtml = normalizedProds.length
        ? normalizedProds.map(p => buildProdLine(p.name, p.dosage)).join('')
        : buildProdLine('');

      const prodsHtml = products.length
        ? `<div class="step-prods-wrap">
            <div class="step-prod-lines">${prodLinesHtml}</div>
            <button type="button" class="step-prod-add" style="font-size:0.75rem;padding:2px 8px;background:#f0fdf4;border:1px solid #86efac;border-radius:6px;cursor:pointer;color:#16a34a;margin-top:2px">+ Produto</button>
           </div>`
        : '<span style="font-size:0.82rem;color:#94a3b8">Sem produtos cadastrados</span>';

      return `
        <div class="step-card">
          <datalist id="${dlId}">${opOpts}</datalist>
          <div class="step-card-hdr">
            <span class="step-num">Etapa <strong class="step-num-val">${n}</strong></span>
            <button type="button" class="btn-danger btn-sm step-del-btn" style="padding:0.18rem 0.45rem;font-size:0.73rem">🗑️ Remover</button>
          </div>
          <div class="step-card-body">
            <div class="step-row-fields" style="gap:0.4rem">
              <div class="form-field" style="flex:2;min-width:100px">
                <label>Operação</label>
                <input list="${dlId}" class="form-input step-op" value="${step.operation||''}" placeholder="Selecione ou digite..." autocomplete="off"/>
              </div>
              <div class="form-field" style="flex:0 0 68px">
                <label>Tempo</label>
                <input type="number" class="form-input step-time" min="0" value="${step.time||''}" placeholder="min"/>
              </div>
              <div class="form-field" style="flex:1;min-width:68px">
                <label>Nível</label>
                <select class="form-input step-level">${lvlOpts}</select>
              </div>
            </div>
            <div class="step-row-fields" style="gap:0.4rem">
              <div class="form-field" style="flex:0 0 100px">
                <label>Temp.</label>
                <select class="form-input step-temp-sel">
                  <option ${!isCustom&&temp==='Fria'?'selected':''}>Fria</option>
                  <option ${!isCustom&&temp==='Quente'?'selected':''}>Quente</option>
                  <option value="__custom" ${isCustom?'selected':''}>Custom °C</option>
                </select>
                <input type="number" class="form-input step-temp-val" value="${isCustom?temp:''}" placeholder="°C" style="margin-top:3px;display:${isCustom?'':'none'}"/>
              </div>
              <div class="form-field" style="flex:1;min-width:140px">
                <label>Produto / Dose</label>
                ${prodsHtml}
              </div>
            </div>
          </div>
        </div>`;
    }

    function _collectSteps() {
      return [...document.querySelectorAll('#recipe-steps-body .step-card')].map((card, i) => {
        const tempSel = card.querySelector('.step-temp-sel')?.value;
        const tempVal = card.querySelector('.step-temp-val')?.value;
        const temp = tempSel === '__custom' ? (tempVal || 'Fria') : (tempSel || 'Fria');
        const products = [...card.querySelectorAll('.step-prod-line')].map(line => ({
          name:   line.querySelector('.step-prod-sel')?.value  || '',
          dosage: line.querySelector('.step-prod-dosage')?.value || '',
        })).filter(p => p.name);
        return {
          n: i + 1,
          operation: card.querySelector('.step-op')?.value || '',
          time: parseFloat(card.querySelector('.step-time')?.value) || 0,
          temp,
          level: card.querySelector('.step-level')?.value || 'Alto',
          products,
        };
      });
    }

    // Delegação de eventos para os cards de etapas
    document.getElementById('recipe-steps-body')?.addEventListener('click', e => {
      if (e.target.classList.contains('step-del-btn')) {
        e.target.closest('.step-card').remove();
        _renumberStepRows();
      }
      if (e.target.classList.contains('step-prod-del')) {
        e.target.closest('.step-prod-line').remove();
      }
      if (e.target.classList.contains('step-prod-add')) {
        const linesDiv = e.target.previousElementSibling;
        if (!linesDiv) return;
        const firstSel = linesDiv.querySelector('.step-prod-sel');
        const opts = firstSel ? firstSel.innerHTML : '<option value="">-- Produto --</option>';
        const line = document.createElement('div');
        line.className = 'step-prod-line';
        line.style.cssText = 'display:flex;gap:3px;margin-bottom:3px;align-items:center';
        line.innerHTML = `<select class="form-input step-prod-sel" style="flex:2;font-size:0.82rem;padding:0.25rem 0.35rem">${opts}</select><input type="text" class="form-input step-prod-dosage" placeholder="Dose" style="flex:1;min-width:55px;max-width:75px;font-size:0.82rem;padding:0.25rem 0.35rem"/><button type="button" class="step-prod-del" style="padding:0 7px;height:30px;background:#fee2e2;border:1px solid #fca5a5;border-radius:6px;cursor:pointer;color:#dc2626;font-size:0.82rem;flex-shrink:0">×</button>`;
        line.querySelector('.step-prod-sel').value = '';
        linesDiv.appendChild(line);
      }
    });
    document.getElementById('recipe-steps-body')?.addEventListener('change', e => {
      if (e.target.classList.contains('step-temp-sel')) {
        const valEl = e.target.nextElementSibling;
        if (valEl) valEl.style.display = e.target.value === '__custom' ? '' : 'none';
      }
    });

    function _renumberStepRows() {
      document.querySelectorAll('#recipe-steps-body .step-num-val').forEach((el, i) => {
        el.textContent = i + 1;
      });
    }

    function _setAllMachinesToggle(allMachines) {
      const yes = document.getElementById('recipe-allmach-yes');
      const no  = document.getElementById('recipe-allmach-no');
      const row = document.getElementById('recipe-machine-info-row');
      if (allMachines) {
        yes.style.cssText = 'flex:1;font-weight:700;background:var(--primary);color:#fff;border-color:var(--primary)';
        no.style.cssText  = 'flex:1';
        if (row) row.style.display = 'none';
      } else {
        yes.style.cssText = 'flex:1';
        no.style.cssText  = 'flex:1;font-weight:700;background:#dc2626;color:#fff;border-color:#dc2626';
        if (row) row.style.display = '';
      }
      document.getElementById('recipe-allmach-yes').dataset.active = allMachines ? '1' : '';
    }

    // ============================================================
    // IMPORTAR RECEITA DE PDF — modelo "PROCESSO DE LAVAGEM" (Hygicare/
    // Diversey): tabela Nº | OPERAÇÃO | TEMPO | TEMP.°C | NÍVEL | PRODUTO |
    // DOSAGEM ML. Extração por POSIÇÃO (x,y de cada palavra no PDF via
    // PDF.js), não por ordem de texto — assim não depende de como o PDF
    // serializa o conteúdo internamente, só da tabela estar no layout
    // padrão. Nada é salvo sozinho: só pré-preenche o formulário de Nova
    // Receita pro técnico conferir e salvar manualmente.
    async function _pdfPageRows(pdf) {
      const allRows = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const content = await page.getTextContent();
        const items = content.items
          .map(it => ({ text: it.str, x: it.transform[4], y: it.transform[5] }))
          .filter(it => it.text.trim());
        items.sort((a, b) => b.y - a.y || a.x - b.x); // topo→baixo, esquerda→direita
        const rows = [];
        let cur = null;
        for (const it of items) {
          if (!cur || Math.abs(it.y - cur.y) > 3) { cur = { y: it.y, items: [] }; rows.push(cur); }
          cur.items.push(it);
        }
        rows.forEach(r => r.items.sort((a, b) => a.x - b.x));
        allRows.push(...rows);
      }
      return allRows;
    }

    function _pdfMinutes(s) {
      const m = String(s || '').match(/(\d+[.,]?\d*)/);
      return m ? parseFloat(m[1].replace(',', '.')) : 0;
    }
    function _pdfTemp(s) {
      const t = String(s || '').toUpperCase();
      if (t.includes('FRIA'))   return 'Fria';
      if (t.includes('QUENTE')) return 'Quente';
      const m = t.match(/(\d+)/);
      return m ? m[1] : 'Fria';
    }
    function _pdfLevel(s) {
      const t = String(s || '').toUpperCase();
      if (t.includes('ALTO'))  return 'Alto';
      if (t.includes('BAIXO')) return 'Baixo';
      if (t.includes('M'))     return 'Médio'; // MÉDIO / MEDIO
      return 'Alto';
    }

    // Monta as etapas a partir das linhas já agrupadas por y — localiza o
    // cabeçalho da tabela, usa o x de cada coluna como referência e classifica
    // cada palavra das linhas seguintes na coluna mais próxima. Linha com "Nº"
    // numérico = etapa nova; linha sem número mas com produto = mais um
    // produto da etapa anterior (como nas linhas mescladas do PDF).
    function _parseRecipeSteps(rows) {
      const headerRow = rows.find(r => {
        const t = r.items.map(i => i.text.toUpperCase()).join(' ');
        return t.includes('OPERA') && t.includes('DOSAGEM');
      });
      if (!headerRow) return [];

      const HEADS = [
        { key: 'n',       match: /^N/ },
        { key: 'op',      match: /OPERA/ },
        { key: 'tempo',   match: /TEMPO/ },
        { key: 'temp',    match: /TEMP/ },
        { key: 'nivel',   match: /N[ÍI]VEL/ },
        { key: 'produto', match: /PRODUTO/ },
        { key: 'dose',    match: /DOSAGEM/ },
      ];
      const cols = [];
      for (const h of HEADS) {
        const it = headerRow.items.find(i => h.match.test(i.text.toUpperCase()) && !cols.some(c => c.it === i));
        if (it) cols.push({ key: h.key, x: it.x, it });
      }
      cols.sort((a, b) => a.x - b.x);
      if (cols.length < 4) return []; // não achou colunas suficientes — modelo diferente do esperado

      const colFor = x => {
        let best = cols[0].key;
        for (const c of cols) { if (x >= c.x - 8) best = c.key; }
        return best;
      };

      const dataRows = rows.filter(r => r.y < headerRow.y - 2);
      const steps = [];
      let cur = null;
      for (const row of dataRows) {
        const cells = {};
        for (const it of row.items) {
          const k = colFor(it.x);
          cells[k] = (cells[k] ? cells[k] + ' ' : '') + it.text;
        }
        const nNum = parseInt((cells.n || '').trim(), 10);
        const produto = (cells.produto || '').trim();
        const dose    = (cells.dose || '').trim();
        if (!isNaN(nNum)) {
          cur = {
            n: nNum,
            operation: (cells.op || '').trim(),
            time: _pdfMinutes(cells.tempo),
            temp: _pdfTemp(cells.temp),
            level: _pdfLevel(cells.nivel),
            products: [],
          };
          steps.push(cur);
          if (produto) cur.products.push({ name: produto, dosage: dose });
        } else if (cur && produto) {
          cur.products.push({ name: produto, dosage: dose });
        }
      }
      return steps;
    }

    function _parseRecipeHeader(rows) {
      const fullText = rows.map(r => r.items.map(i => i.text).join(' ')).join('\n');
      const clienteM = fullText.match(/Cliente:\s*([^\n]+)/i);
      const progM    = fullText.match(/PROGRAMA\s*N[ºO°]?\s*\d+[^\n]*/i);
      const capM     = fullText.match(/M[ÁA]QUINAS?\s*DE\s*(\d+)\s*KG/i);
      return {
        clientNameRaw: clienteM ? clienteM[1].trim() : '',
        programName:   progM ? progM[0].replace(/\s+/g, ' ').trim() : '',
        machineCapacity: capM ? capM[1] : '',
      };
    }

    async function _parseRecipePdfFile(file) {
      await loadPdfJs();
      const buf = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
      const rows = await _pdfPageRows(pdf);
      const header = _parseRecipeHeader(rows);
      const steps  = _parseRecipeSteps(rows);
      return { ...header, steps };
    }

    // Espelho do PDF ao lado do formulário — só faz sentido com tela larga
    // (computador); no celular não tem espaço, então nem mostra o botão.
    window._recipePdfBlobUrl = null;
    function _showRecipePdfMirror(file) {
      if (window.innerWidth < 900) return; // sem espaço — fica só o formulário
      _hideRecipePdfMirror(); // limpa um espelho anterior, se houver
      window._recipePdfBlobUrl = URL.createObjectURL(file);
      const frame = document.getElementById('recipe-pdf-frame');
      if (frame) frame.src = window._recipePdfBlobUrl;
      document.getElementById('recipe-pdf-pane')?.classList.remove('hidden');
    }
    function _hideRecipePdfMirror() {
      document.getElementById('recipe-pdf-pane')?.classList.add('hidden');
      const frame = document.getElementById('recipe-pdf-frame');
      if (frame) frame.src = 'about:blank';
      if (window._recipePdfBlobUrl) { URL.revokeObjectURL(window._recipePdfBlobUrl); window._recipePdfBlobUrl = null; }
    }
    document.getElementById('btn-close-pdf-pane')?.addEventListener('click', _hideRecipePdfMirror);

    async function _importRecipeFromPdf(file) {
      if (!canDo('create_recipe')) return toast('Sem permissão para criar receitas.', 'error');
      showOverlay('Lendo PDF…');
      let parsed;
      try {
        parsed = await _parseRecipePdfFile(file);
      } catch (e) {
        hideOverlay();
        return toast('Não consegui ler esse PDF: ' + e.message, 'error', 6000);
      }
      hideOverlay();
      if (!parsed.steps.length) {
        return toast('Não encontrei a tabela de etapas nesse PDF — confere se é o modelo "Processo de Lavagem".', 'warning', 7000);
      }

      await _openRecipeForm(null); // abre como "Nova Receita" já zerada

      // tenta casar o cliente pelo nome extraído do PDF — por sobreposição de
      // palavras (não substring): o PDF costuma ter palavras extras tipo
      // "LAVANDERIA"/"UNIDADE" que uma comparação direta não bate, e
      // substring pura confundiria clientes parecidos (ex.: "FRANGO RICO -
      // POLONI" vs "FRIGORÍFICO FRANGO RICO")
      const norm = s => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
      const target = norm(parsed.clientNameRaw);
      const targetWords = new Set(target.split(' ').filter(Boolean));
      const clients = await window.getAll('clients');
      let match = null;
      if (targetWords.size) {
        let bestScore = 0;
        for (const c of clients) {
          const cWords = norm(c.name).split(' ').filter(w => w.length > 2);
          if (!cWords.length) continue;
          const hits = cWords.filter(w => targetWords.has(w)).length;
          const score = hits / cWords.length;
          if (score > bestScore) { bestScore = score; match = c; }
        }
        if (bestScore < 0.9) match = null; // exige quase todas as palavras do nome batendo
      }

      const clientSel = document.getElementById('recipe-client');
      if (match) clientSel.value = match.id;
      if (parsed.programName) document.getElementById('recipe-name').value = parsed.programName;

      // a ficha é específica pra uma capacidade de máquina (ex.: "MAQUINAS DE
      // 60 kg") — isso não é "todas as máquinas da lavanderia", então já marca
      // "Não — Específica(s)" e preenche o campo com a capacidade lida
      if (parsed.machineCapacity) {
        _setAllMachinesToggle(false);
        document.getElementById('recipe-machine-info').value = `Máquinas de ${parsed.machineCapacity} kg`;
      }

      const products = await dbGetAll_raw('recipe_products');
      document.getElementById('recipe-steps-body').innerHTML =
        parsed.steps.map((s, i) => _stepRowHtml(s, products, i)).join('');

      _showRecipePdfMirror(file); // espelho ao lado, pra conferir visualmente contra o original

      const msg = [
        match ? `✅ Cliente identificado: ${match.name}.` : `⚠️ Não identifiquei o cliente ("${parsed.clientNameRaw || '—'}") — selecione manualmente.`,
        `${parsed.steps.length} etapa(s) lida(s) do PDF.`,
        parsed.machineCapacity ? `Ficha é para máquinas de ${parsed.machineCapacity}kg.` : '',
        'Confira tudo antes de salvar!',
      ].filter(Boolean).join(' ');
      toast(msg, match ? 'success' : 'warning', 8000);
    }

    document.getElementById('btn-import-recipe-pdf')?.addEventListener('click', () => {
      if (!canDo('create_recipe')) return toast('Sem permissão para criar receitas.', 'error');
      document.getElementById('input-recipe-pdf')?.click();
    });
    document.getElementById('input-recipe-pdf')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (file) await _importRecipeFromPdf(file);
    });

    async function _openRecipeForm(recipeId = null) {
      _hideRecipePdfMirror(); // reseta o espelho de uma importação anterior, se houver
      _editingRecipeId = recipeId;
      const isEdit = recipeId !== null;
      document.getElementById('modal-recipe-title').textContent = isEdit ? '✏️ Editar Receita' : '📝 Nova Receita';
      document.getElementById('recipe-edit-notes-row').style.display = isEdit ? '' : 'none';
      document.getElementById('recipe-edit-notes').value = '';
      document.getElementById('recipe-name-warn').style.display = 'none';

      const clients = await window.getAll('clients');
      const clientSel = document.getElementById('recipe-client');
      clientSel.innerHTML = '<option value="">-- Selecione --</option>';
      clients.sort((a,b) => (a.name||'').localeCompare(b.name||'')).forEach(c => {
        const opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.name;
        clientSel.appendChild(opt);
      });

      document.getElementById('recipe-date').value = new Date().toISOString().slice(0, 10);
      document.getElementById('recipe-name').value = '';
      document.getElementById('recipe-machine-info').value = '';
      document.getElementById('recipe-steps-body').innerHTML = '';
      _setAllMachinesToggle(true);

      if (isEdit) {
        const recipe = (await dbGetAll_raw('recipes')).find(r => Number(r.id) === Number(recipeId));
        if (!recipe) return toast('Receita não encontrada', 'error');
        clientSel.value = recipe.client_id;
        document.getElementById('recipe-name').value = recipe.name || '';
        document.getElementById('recipe-date').value = recipe.date || new Date().toISOString().slice(0, 10);
        const allMach = recipe.all_machines === true || recipe.all_machines === 'true' || recipe.all_machines === '1' || recipe.all_machines === 1 || recipe.all_machines === undefined || recipe.all_machines === '';
        _setAllMachinesToggle(allMach);
        if (!allMach) document.getElementById('recipe-machine-info').value = recipe.machine_info || '';
        const steps = JSON.parse(recipe.steps || '[]');
        const products = await dbGetAll_raw('recipe_products');
        steps.forEach((s, i) => document.getElementById('recipe-steps-body').insertAdjacentHTML('beforeend', _stepRowHtml(s, products, i)));
      } else {
        const products = await dbGetAll_raw('recipe_products');
        document.getElementById('recipe-steps-body').innerHTML = _stepRowHtml({}, products, 0);
      }

      document.getElementById('modal-recipe').classList.remove('hidden');
    }

    document.getElementById('recipe-allmach-yes')?.addEventListener('click', () => _setAllMachinesToggle(true));
    document.getElementById('recipe-allmach-no')?.addEventListener('click',  () => _setAllMachinesToggle(false));

    document.getElementById('recipe-name')?.addEventListener('blur', async () => {
      const name = document.getElementById('recipe-name').value.trim();
      const clientId = document.getElementById('recipe-client').value;
      const warn = document.getElementById('recipe-name-warn');
      if (!name || !clientId) { warn.style.display = 'none'; return; }
      const dup = await _checkDuplicateRecipeName(name, clientId, _editingRecipeId);
      if (dup) {
        warn.textContent = `⚠️ Já existe uma receita chamada "${dup.name}" para este cliente.`;
        warn.style.display = '';
      } else {
        warn.style.display = 'none';
      }
    });

    async function _addStep() {
      const products = await dbGetAll_raw('recipe_products');
      const container = document.getElementById('recipe-steps-body');
      const count = container.querySelectorAll('.step-card').length;
      container.insertAdjacentHTML('beforeend', _stepRowHtml({}, products, count));
      const modalBox = document.querySelector('#modal-recipe .modal-box');
      if (modalBox) setTimeout(() => modalBox.scrollTo({ top: modalBox.scrollHeight, behavior: 'smooth' }), 50);
    }
    document.getElementById('btn-add-step')?.addEventListener('click', _addStep);
    document.getElementById('btn-add-step-bottom')?.addEventListener('click', _addStep);

    document.getElementById('btn-new-recipe')?.addEventListener('click', () => {
      if (!canDo('create_recipe')) return toast('Sem permissão para criar receitas.', 'error');
      _openRecipeForm(null);
    });
    document.getElementById('modal-recipe-close')?.addEventListener('click',  () => { document.getElementById('modal-recipe').classList.add('hidden'); _hideRecipePdfMirror(); });
    document.getElementById('modal-recipe-cancel')?.addEventListener('click', () => { document.getElementById('modal-recipe').classList.add('hidden'); _hideRecipePdfMirror(); });

    document.getElementById('btn-save-recipe')?.addEventListener('click', async () => {
      if (_saving) return;
      const _isEditingRecipe = !!document.getElementById('recipe-edit-id')?.value;
      if (_isEditingRecipe && !canDo('edit_recipe'))   return toast('Sem permissão para editar receitas.', 'error');
      if (!_isEditingRecipe && !canDo('create_recipe')) return toast('Sem permissão para criar receitas.', 'error');
      const clientId  = Number(document.getElementById('recipe-client')?.value);
      const name      = (document.getElementById('recipe-name')?.value || '').trim();
      const date      = document.getElementById('recipe-date')?.value;
      const allMach   = !!document.getElementById('recipe-allmach-yes')?.dataset?.active;
      const machInfo  = (document.getElementById('recipe-machine-info')?.value || '').trim();
      if (!clientId) return toast('Selecione o cliente', 'warning');
      if (!name)     return toast('Informe o nome da receita', 'warning');
      if (!date)     return toast('Informe a data', 'warning');
      if (!allMach && !machInfo) return toast('Informe qual(is) máquina(s)', 'warning');
      const steps = _collectSteps();
      if (!steps.length) return toast('Adicione pelo menos uma etapa', 'warning');

      // Verificar duplicata e pedir confirmação se necessário
      const dup = await _checkDuplicateRecipeName(name, clientId, _editingRecipeId);
      if (dup) {
        const ok = await confirmAction(`Já existe uma receita chamada "${dup.name}" para este cliente.\n\nDeseja continuar mesmo assim?`, 'Continuar');
        if (!ok) return;
      }

      const btn = document.getElementById('btn-save-recipe');
      setSaving(true, btn);
      try {
        const now = new Date().toISOString();
        const creator = currentUser?.name || currentUser?.username || '';

        if (_editingRecipeId === null) {
          const recipe = {
            client_id: clientId, name, date, version: 1,
            all_machines: allMach, machine_info: allMach ? '' : machInfo,
            created_by: creator, status: 'active',
            edit_notes: '', rejection_notes: '', approved_by: '', approved_at: '',
            steps: JSON.stringify(steps), created_at: now
          };
          const id = await dbAdd('recipes', recipe);
          recipe.id = id;
          await dbPut('recipes', recipe);
          await postToSheetDB(SHEETS.RECIPES, recipe);
          toast('✅ Receita criada!', 'success');
        } else {
          const current = (await dbGetAll_raw('recipes')).find(r => Number(r.id) === Number(_editingRecipeId));
          if (!current) return toast('Receita original não encontrada', 'error');
          const editNotes = document.getElementById('recipe-edit-notes')?.value.trim() || '';
          const pending = {
            client_id: clientId, name, date, version: (Number(current.version) || 1) + 1,
            all_machines: allMach, machine_info: allMach ? '' : machInfo,
            created_by: creator, status: 'pending',
            replaces_id: current.id,
            edit_notes: editNotes, rejection_notes: '', approved_by: '', approved_at: '',
            steps: JSON.stringify(steps), created_at: now
          };
          const pid = await dbAdd('recipes', pending);
          pending.id = pid;
          await postToSheetDB(SHEETS.RECIPES, pending);
          toast('⏳ Edição enviada para aprovação!', 'info', 5000);
        }

        document.getElementById('modal-recipe').classList.add('hidden');
        _hideRecipePdfMirror();
        await renderRecipesList();
      } catch(err) {
        toast('Erro ao salvar receita: ' + err.message, 'error');
      } finally {
        setSaving(false, btn);
      }
    });

    async function renderRecipesList() {
      const list = document.getElementById('recipes-list');
      if (!list) return;
      document.getElementById('btn-new-recipe')?.classList.toggle('hidden', !canDo('create_recipe'));
      document.getElementById('btn-import-recipe-pdf')?.classList.toggle('hidden', !canDo('create_recipe'));

      // Skeleton enquanto carrega
      if (!list.querySelector('.skeleton-card')) {
        list.innerHTML = [1,2,3].map(() => `
          <div class="skeleton-card">
            <div class="skeleton-line short"></div>
            <div class="skeleton-line"></div>
            <div class="skeleton-line xshort"></div>
          </div>`).join('');
      }

      const filterClientId = Number(document.getElementById('recipe-filter-client')?.value || 0);

      const [clients, allRecipesRaw] = await Promise.all([
        dbGetAll_raw('clients'),
        dbGetAll_raw('recipes'),
      ]);
      let allRecipes = allRecipesRaw;

      // Filtrar por papel (vendedor vê só clientes seus)
      if (currentUser?.role === 'vendedor') {
        const sn = (currentUser.sellerName||'').toLowerCase();
        const myIds = new Set(clients.filter(c=>(c.seller||'').toLowerCase()===sn).map(c=>Number(c.id)));
        allRecipes = allRecipes.filter(r => myIds.has(Number(r.client_id)));
      } else if (currentUser?.role === 'gerente' || currentUser?.role === 'consultor') {
        const managed = getManagedSellerNames();
        const myIds = new Set(clients.filter(c=>managed.has((c.seller||'').toLowerCase())).map(c=>Number(c.id)));
        allRecipes = allRecipes.filter(r => myIds.has(Number(r.client_id)));
      }

      // Mostrar aprovações pendentes (só admin)
      const isPendingAdmin = currentUser?.role === 'admin';
      const pendingSec = document.getElementById('recipes-pending-section');
      if (isPendingAdmin) {
        const pendings = allRecipes.filter(r => r.status === 'pending');
        pendingSec.style.display = pendings.length ? '' : 'none';
        document.getElementById('recipes-pending-count').textContent = pendings.length;
        document.getElementById('recipes-pending-list').innerHTML = pendings.map(r => {
          const c = clients.find(c => Number(c.id) === Number(r.client_id));
          const allMach = String(r.all_machines) === '1' || r.all_machines === true || r.all_machines === 'true';
          const machChip = allMach
            ? '<span style="font-size:0.75rem;background:#dcfce7;color:#15803d;padding:1px 7px;border-radius:999px;font-weight:600">✅ Todas as máquinas</span>'
            : (r.machine_info ? `<span style="font-size:0.75rem;background:#fef3c7;color:#b45309;padding:1px 7px;border-radius:999px;font-weight:600">⚙️ ${r.machine_info}</span>` : '');
          return `<div class="cx-row" style="flex-direction:column;align-items:stretch;gap:0.3rem">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.4rem">
              <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.3rem;font-size:0.86rem">
                <strong>${c?.name||'?'}</strong>
                <span style="color:var(--muted)">·</span>
                <span style="font-weight:600">📋 ${r.name||'—'}</span>
                ${machChip}
                <span style="font-size:0.78rem;color:var(--muted)">— por ${r.created_by}</span>
              </div>
              <div style="display:flex;gap:0.4rem">
                <button class="cx-btn" onclick="window._viewRecipe(${r.id})">👁️ Ver</button>
                <button class="cx-btn cx-btn--danger" onclick="window._rejectRecipe(${r.id})">✕ Recusar</button>
                <button class="btn-primary btn-sm" style="background:#16a34a" onclick="window._approveRecipe(${r.id})">✅ Aprovar</button>
              </div>
            </div>
            ${r.edit_notes ? `<div style="font-size:0.8rem;color:#64748b">📝 ${r.edit_notes}</div>` : ''}
          </div>`;
        }).join('') || '<div class="empty-state" style="padding:0.5rem">Nenhuma aprovação pendente.</div>';
      } else {
        if (pendingSec) pendingSec.style.display = 'none';
      }

      // Filtro de status via chips
      const activeStatusChip = document.querySelector('#recipes-status-filters .qf-btn.active')?.dataset?.rs || 'all';
      let displayed = allRecipes.filter(r => activeStatusChip === 'all' ? r.status === 'active' : r.status === activeStatusChip);
      if (filterClientId) displayed = displayed.filter(r => Number(r.client_id) === filterClientId);

      // Filtro de busca por texto
      const searchTerm = (document.getElementById('recipe-search')?.value || '').toLowerCase().trim();
      if (searchTerm) {
        displayed = displayed.filter(r => {
          const c = clients.find(c => Number(c.id) === Number(r.client_id));
          const text = [c?.name, r.name, r.machine_info].filter(Boolean).join(' ').toLowerCase();
          return text.includes(searchTerm);
        });
      }
      displayed.sort((a,b) => {
        const ca = clients.find(c => Number(c.id) === Number(a.client_id))?.name || '';
        const cb = clients.find(c => Number(c.id) === Number(b.client_id))?.name || '';
        if (ca !== cb) return ca.localeCompare(cb);
        return (a.name||'').localeCompare(b.name||'');
      });

      document.getElementById('recipes-count').textContent = displayed.length;

      if (!displayed.length) {
        const searchTerm2 = (document.getElementById('recipe-search')?.value || '').trim();
        list.innerHTML = searchTerm2
          ? `<div class="empty-state"><span class="empty-icon">🔍</span><strong>Nenhum resultado para "${searchTerm2}"</strong><p>Tente outro termo ou limpe a busca.</p></div>`
          : `<div class="empty-state"><span class="empty-icon">🗂️</span><strong>Nenhuma receita cadastrada</strong><p>Crie a primeira receita para este filtro.</p><button class="btn-primary btn-sm" onclick="document.getElementById('btn-new-recipe').click()">+ Nova Receita</button></div>`;
        return;
      }

      // Agrupar por cliente
      const byClient = new Map();
      for (const r of displayed) {
        const cKey = String(r.client_id);
        if (!byClient.has(cKey)) byClient.set(cKey, []);
        byClient.get(cKey).push(r);
      }

      const _allMachBool = r => String(r.all_machines) === '1' || r.all_machines === true || r.all_machines === 'true';

      const recipeCardHtml = r => {
        const hasPending = allRecipes.some(x => x.status === 'pending' && Number(x.replaces_id) === Number(r.id));
        const allMach = _allMachBool(r);
        const machChip = allMach
          ? '<span class="cx-pill cx-pill--green">✅ Todas as máquinas</span>'
          : (r.machine_info ? `<span class="cx-pill cx-pill--yellow">⚙️ ${r.machine_info}</span>` : '');
        const steps = (() => { try { return JSON.parse(r.steps||'[]'); } catch(e){ return []; } })();
        const dateStr = r.date ? fmtDate(r.date) : '';
        return `
          <div class="cx-row cx-row--recipe">
            <div class="cx-row-main">
              <div class="cx-row-title">
                <span class="cx-name">📋 ${r.name||'—'}</span>
                ${hasPending ? '<span class="cx-pill cx-pill--yellow">⏳ Pendente</span>' : ''}
                ${machChip}
              </div>
              <div class="cx-meta">
                ${dateStr ? `<span>📅 ${dateStr}</span>` : ''}
                ${r.version ? `<span class="cx-pill cx-pill--gray">v${r.version}</span>` : ''}
                <span>👤 ${r.created_by||'—'}</span>
              </div>
              <div class="cx-steps">
                ${steps.slice(0,5).map(s => `<span><strong>${s.n}.</strong> ${s.operation||'—'}</span>`).join('')}
                ${steps.length > 5 ? `<span class="cx-steps-more">+${steps.length-5} mais</span>` : ''}
                ${!steps.length ? `<span class="cx-steps-more">Sem etapas</span>` : ''}
              </div>
            </div>
            <div class="cx-row-actions">
              ${!hasPending && canDo('edit_recipe') ? `<button class="btn-edit" onclick="window._editRecipeOpen(${r.id})">✏️ Editar</button>` : ''}
              <button class="cx-btn" onclick="window._viewRecipe(${r.id})">👁️ Ver</button>
              <button class="cx-btn cx-btn--icon" onclick="window._toggleRecipeMore(${r.id})" title="Mais opções" aria-label="Mais opções">⋯</button>
            </div>
            <div class="recipe-more-panel" id="rmore-${r.id}">
              ${currentUser?.role === 'admin' ? `<button class="btn-danger btn-sm" onclick="window._deleteRecipe(${r.id})">🗑️ Excluir</button>` : ''}
            </div>
          </div>`;
      };

      list.innerHTML = [...byClient.entries()].map(([cKey, recs]) => {
        const c = clients.find(c => String(c.id) === cKey);
        const cBodyId = `cb-${cKey}`;
        return `
          <div class="cx-group">
            <div class="cx-group-hdr"
                 onclick="(function(h){const b=document.getElementById('${cBodyId}');const open=b.style.display!=='none';b.style.display=open?'none':'block';h.querySelector('.carr').textContent=open?'▶':'▼';})(this)">
              <span class="carr">▶</span>
              <span class="cx-group-name">👥 ${c?.name||'?'}</span>
              <span class="cx-count">${recs.length} receita${recs.length>1?'s':''}</span>
              <button class="cx-btn" onclick="event.stopPropagation();window._shareClientRecipesPdf('${cKey}')">📄 PDF</button>
            </div>
            <div id="${cBodyId}" class="cx-group-body" style="display:none">
              ${recs.map(r => recipeCardHtml(r)).join('')}
            </div>
          </div>`;
      }).join('');
    }

    window._editRecipeOpen = (id) => _openRecipeForm(id);

    window._toggleRecipeMore = function(id) {
      const panel = document.getElementById('rmore-' + id);
      if (!panel) return;
      document.querySelectorAll('.recipe-more-panel.open').forEach(p => { if (p !== panel) p.classList.remove('open'); });
      panel.classList.toggle('open');
    };

    window._deleteRecipe = async function(id) {
      const all = await dbGetAll_raw('recipes');
      const rec = all.find(r => Number(r.id) === Number(id));
      if (!rec) { toast('⚠️ Receita não encontrada', 'warning'); return; }
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(c => Number(c.id) === Number(rec.client_id));
      const nameHint = [c?.name, rec.name].filter(Boolean).join(' › ');
      const confirmMsg = nameHint
        ? `Excluir receita\n"${nameHint}"?\n\nTodas as versões (ativas, arquivadas, pendentes) serão removidas.`
        : 'Excluir esta receita e todas as suas versões?';
      if (!await confirmAction(confirmMsg, '🗑️ Excluir', true)) return;
      showOverlay('Excluindo receita...');
      try {
        const nId = Number(id);
        const toDelete = all.filter(r => Number(r.id) === nId || Number(r.replaces_id) === nId);
        let gasErr = 0;
        for (const r of toDelete) {
          await dbDelete('recipes', r.id);
          const ok = await deleteSheetDB(SHEETS.RECIPES, r.id);
          if (!ok) gasErr++;
        }
        if (gasErr > 0 && navigator.onLine) {
          toast('⚠️ Removido localmente, mas o servidor não confirmou. Clique Atualizar pode reaparecer.', 'warning', 7000);
        } else {
          toast('Receita excluída!', 'success');
        }
        await renderRecipesList();
        await updateRecipeBadge();
      } finally { hideOverlay(); }
    };

    window._viewRecipe = async function(recipeId) {
      const allRecipes = await dbGetAll_raw('recipes');
      const recipe = allRecipes.find(r => r.id === recipeId);
      if (!recipe) return;
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(c => Number(c.id) === Number(recipe.client_id));
      const steps = (() => { try { return JSON.parse(recipe.steps||'[]'); } catch(e){ return []; } })();

      const allMach = String(recipe.all_machines) === '1' || recipe.all_machines === true || recipe.all_machines === 'true';
      const machChip = allMach
        ? '<span style="background:#dcfce7;color:#15803d;border:1px solid #86efac;padding:2px 10px;border-radius:999px;font-size:0.78rem;font-weight:700">✅ Todas as máquinas</span>'
        : (recipe.machine_info ? `<span style="background:#fef3c7;color:#b45309;border:1px solid #fde68a;padding:2px 10px;border-radius:999px;font-size:0.78rem;font-weight:700">⚙️ ${recipe.machine_info}</span>` : '');

      const statusLabel = { active:'✅ Ativa', pending:'⏳ Pendente', archived:'📦 Arquivada', rejected:'❌ Recusada' }[recipe.status] || recipe.status;

      const stepsHtml = steps.length ? steps.map(s => {
        const prods = Array.isArray(s.products) ? s.products.filter(p => p && (typeof p==='string' ? p : p?.name)) : [];
        const prodsHtml = prods.length
          ? prods.map(p => {
              const name = typeof p==='string' ? p : (p?.name||'—');
              const dose = typeof p==='string' ? '—' : (p?.dosage||'—');
              return `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;padding:3px 0;border-top:1px solid #e2e8f0;font-size:0.8rem"><span>${name}</span><span style="color:var(--muted);white-space:nowrap">${dose}</span></div>`;
            }).join('')
          : '';
        const chips = [
          s.time  ? `<span style="background:#dbeafe;color:#1d4ed8;border-radius:5px;padding:2px 8px;font-size:0.75rem;font-weight:600">⏱ ${s.time} min</span>` : '',
          s.temp  ? `<span style="background:#fef3c7;color:#92400e;border-radius:5px;padding:2px 8px;font-size:0.75rem;font-weight:600">🌡 ${s.temp}°C</span>` : '',
          s.level ? `<span style="background:#dcfce7;color:#15803d;border-radius:5px;padding:2px 8px;font-size:0.75rem;font-weight:600">💧 ${s.level}</span>` : '',
        ].filter(Boolean).join('');
        return `<div style="border-left:3px solid var(--primary);background:#f8fafc;border-radius:0 8px 8px 0;padding:0.6rem 0.75rem;margin-bottom:0.5rem">
          <div style="display:flex;align-items:center;gap:0.5rem${(chips||prodsHtml)?';margin-bottom:0.4rem':''}">
            <span style="background:var(--primary);color:#fff;border-radius:50%;width:22px;height:22px;min-width:22px;display:inline-flex;align-items:center;justify-content:center;font-size:0.72rem;font-weight:800">${s.n}</span>
            <span style="font-weight:700;font-size:0.9rem;color:var(--text)">${s.operation||'—'}</span>
          </div>
          ${chips?`<div style="display:flex;flex-wrap:wrap;gap:0.3rem${prodsHtml?';margin-bottom:0.4rem':''}">${chips}</div>`:''}
          ${prodsHtml?`<div>${prodsHtml}</div>`:''}
        </div>`;
      }).join('') : `<p style="color:var(--muted);font-size:0.88rem;padding:0.5rem 0">Sem etapas cadastradas.</p>`;

      // Versão ativa relacionada (quando visualizando versão arquivada/recusada)
      const activeVersion = recipe.status !== 'active'
        ? allRecipes.find(r => r.status === 'active' && Number(r.id) === Number(recipe.replaces_id || -1))
          || allRecipes.find(r => r.status === 'active' && Number(r.replaces_id) === Number(recipe.id))
        : null;
      const activeVersionHtml = activeVersion
        ? `<div style="margin-top:0.75rem;padding:0.5rem 0.75rem;background:#f0fdf4;border:1px solid #86efac;border-radius:8px;display:flex;align-items:center;justify-content:space-between;gap:0.5rem">
            <span style="font-size:0.85rem;color:#15803d">📋 Existe uma versão ativa desta receita</span>
            <button class="btn-primary btn-sm" style="background:#16a34a" onclick="window._viewRecipe(${activeVersion.id})">Ver versão atual</button>
           </div>` : '';

      // Versões arquivadas (pendentes que foram substituídas)
      const archived = allRecipes.filter(r => r.status === 'archived' && Number(r.replaces_id) === Number(recipe.replaces_id || -1) && Number(r.id) !== Number(recipe.id))
        .concat(allRecipes.filter(r => r.status === 'archived' && Number(r.id) === Number(recipe.replaces_id || -1)));
      const archivedHtml = archived.length
        ? `<div style="margin-top:1rem"><strong style="font-size:0.85rem">📜 Versão anterior</strong>
           <div style="display:flex;flex-wrap:wrap;gap:0.4rem;margin-top:0.4rem">
             ${archived.map(v => `<button class="btn-secondary btn-sm" onclick="window._viewRecipe(${v.id})">${fmtDate(v.date||v.created_at?.slice(0,10))}</button>`).join('')}
           </div></div>` : '';

      document.getElementById('modal-recipe-view-title').textContent = `📝 ${c?.name||'?'} — ${recipe.name||'—'}`;
      document.getElementById('modal-recipe-view-body').innerHTML = `
        <div style="background:#f0f7ff;border:1px solid #bfdbfe;border-radius:10px;padding:0.75rem 1rem;margin-bottom:0.85rem">
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.3rem 0.5rem;margin-bottom:0.35rem">
            ${machChip}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.25rem 0.75rem;font-size:0.78rem;color:var(--muted)">
            <span>📅 ${fmtDate(recipe.date||recipe.created_at?.slice(0,10))}</span>
            ${recipe.version ? `<span>Versão <strong style="color:var(--text)">v${recipe.version}</strong></span>` : ''}
            <span>${statusLabel}</span>
            <span>Por <strong style="color:var(--text)">${recipe.created_by||'—'}</strong></span>
          </div>
          ${recipe.edit_notes?`<p style="margin-top:0.4rem;font-size:0.78rem;color:#b45309">📝 ${recipe.edit_notes}</p>`:''}
          ${recipe.rejection_notes?`<p style="margin-top:0.4rem;font-size:0.78rem;color:#dc2626">❌ Motivo: ${recipe.rejection_notes}</p>`:''}
        </div>
        <div style="font-size:0.72rem;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:0.45rem">Etapas (${steps.length})</div>
        ${stepsHtml}
        ${activeVersionHtml}
        ${archivedHtml}`;

      const isAdmin = currentUser?.role === 'admin';
      document.getElementById('btn-edit-recipe').style.display    = recipe.status === 'active' ? '' : 'none';
      document.getElementById('btn-approve-recipe').style.display  = isAdmin && recipe.status === 'pending' ? '' : 'none';
      document.getElementById('btn-reject-recipe').style.display   = isAdmin && recipe.status === 'pending' ? '' : 'none';
      document.getElementById('btn-edit-recipe').dataset.recipeId  = recipe.id;
      document.getElementById('btn-approve-recipe').dataset.recipeId = recipe.id;
      document.getElementById('btn-reject-recipe').dataset.recipeId  = recipe.id;
      const pdfBtn = document.getElementById('btn-recipe-pdf');
      if (pdfBtn) { pdfBtn.style.display = ''; pdfBtn.dataset.recipeId = recipe.id; }

      document.getElementById('modal-recipe-view').classList.remove('hidden');
    };

    document.getElementById('btn-edit-recipe')?.addEventListener('click', function() {
      document.getElementById('modal-recipe-view').classList.add('hidden');
      _openRecipeForm(Number(this.dataset.recipeId));
    });
    document.getElementById('btn-approve-recipe')?.addEventListener('click', async function() {
      await window._approveRecipe(Number(this.dataset.recipeId));
      document.getElementById('modal-recipe-view').classList.add('hidden');
    });
    document.getElementById('btn-reject-recipe')?.addEventListener('click', async function() {
      await window._rejectRecipe(Number(this.dataset.recipeId));
      document.getElementById('modal-recipe-view').classList.add('hidden');
    });
    document.getElementById('btn-recipe-pdf')?.addEventListener('click', function() {
      _shareRecipePdf(Number(this.dataset.recipeId));
    });
    document.getElementById('modal-recipe-view-close')?.addEventListener('click',  () => document.getElementById('modal-recipe-view').classList.add('hidden'));
    document.getElementById('modal-recipe-view-close2')?.addEventListener('click', () => document.getElementById('modal-recipe-view').classList.add('hidden'));

    async function _shareRecipePdf(recipeId) {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const win = window.open('', '_blank', 'width=900,height=700');
      if (!win) { toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error'); return; }
      const allRecipes = await dbGetAll_raw('recipes');
      const recipe = allRecipes.find(r => r.id === recipeId);
      if (!recipe) { win.close(); return toast('Receita não encontrada', 'error'); }
      const clients = await dbGetAll_raw('clients');
      const c = clients.find(c => Number(c.id) === Number(recipe.client_id));
      const steps = (() => { try { return JSON.parse(recipe.steps||'[]'); } catch(e){ return []; } })();
      const dateStr = fmtDate(recipe.date || recipe.created_at?.slice(0,10));
      const allMach = String(recipe.all_machines) === '1' || recipe.all_machines === true || recipe.all_machines === 'true';
      const machStr = allMach ? 'Todas as máquinas' : (recipe.machine_info || '—');
      const stepsRows = steps.map(s => {
        const prods = Array.isArray(s.products) ? s.products.filter(p => typeof p==='string' ? p : p?.name) : [];
        const prodNames = prods.map(p => typeof p==='string' ? p : p.name).join('<br>') || '—';
        const dosages   = prods.map(p => typeof p==='string' ? '—' : (p.dosage || '—')).join('<br>') || '—';
        return `<tr>
          <td style="text-align:center;font-weight:700;background:#f1f5f9">${s.n}</td>
          <td>${s.operation||'—'}</td>
          <td style="text-align:center">${s.time ? s.time+' min' : '—'}</td>
          <td style="text-align:center">${s.temp||'—'}</td>
          <td style="text-align:center">${s.level||'—'}</td>
          <td>${prodNames}</td>
          <td style="text-align:center">${dosages}</td>
        </tr>`;
      }).join('');
      const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<title>PROCESSOS DE LAVAGENS - ${c?.name||'?'} - ${recipe.name||''} - ${dateStr}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Arial,sans-serif;font-size:13px;color:#1e293b;padding:20px}
.hdr{background:#1d4ed8;color:#fff;padding:14px 18px;border-radius:8px 8px 0 0}
.hdr h1{font-size:1.1rem;margin-bottom:2px}
.hdr p{font-size:0.75rem;color:#93c5fd;margin:0}
.info-block{background:#f8fafc;border:1px solid #e2e8f0;border-top:none;border-radius:0 0 8px 8px;padding:14px 18px 16px;margin-bottom:16px}
.info-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px 16px;margin-top:10px}
.info-item label{font-size:0.68rem;color:#64748b;font-weight:700;text-transform:uppercase;display:block;margin-bottom:1px}
.info-item span{font-size:0.9rem;font-weight:600}
h2{font-size:0.88rem;font-weight:700;color:#1d4ed8;margin-bottom:8px;border-bottom:2px solid #dbeafe;padding-bottom:4px}
table{width:100%;border-collapse:collapse}
thead th{background:#1d4ed8;color:#fff;padding:7px 9px;text-align:left;font-size:0.75rem}
tbody tr:nth-child(even){background:#f8fafc}
tbody td{padding:6px 9px;border-bottom:1px solid #e2e8f0;font-size:12px;vertical-align:top}
.footer{margin-top:20px;font-size:0.7rem;color:#94a3b8;text-align:center;border-top:1px solid #e2e8f0;padding-top:10px}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media screen{
  .action-bar{position:sticky;top:0;z-index:999;background:#1d4ed8;padding:6px 10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
  .action-bar button{padding:5px 12px;border:none;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer}
  .btn-close-rcp{background:#fff;color:#1d4ed8}
  .btn-print-rcp{background:#4caf50;color:#fff}
  .action-bar-label{color:#bfdbfe;font-size:11px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
}
@media print{.action-bar{display:none}body{padding:10px}@page{size:A4 portrait;margin:10mm}}
</style></head><body>
<div class="action-bar">
  <button class="btn-close-rcp" onclick="window.close()">✕ Fechar</button>
  <button class="btn-print-rcp" onclick="window.print()">🖨️ Salvar PDF</button>
  <span class="action-bar-label">${c?.name||'?'} · ${recipe.name||'—'}</span>
</div>
<div class="hdr"><h1>📝 Receita de Lavagem</h1><p>Hygicare Lavanderia</p></div>
<div class="info-block">
  <div class="info-grid">
    <div class="info-item"><label>Cliente</label><span>${c?.name||'—'}</span></div>
    <div class="info-item" style="grid-column:span 2"><label>Nome da Receita</label><span>${recipe.name||'—'}</span></div>
    <div class="info-item" style="grid-column:span 2"><label>Máquinas</label><span>${machStr}</span></div>
    <div class="info-item"><label>Data</label><span>${dateStr}</span></div>
    <div class="info-item"><label>Versão</label><span>${recipe.version ? 'v'+recipe.version : 'v1'}</span></div>
    <div class="info-item"><label>Criado por</label><span>${recipe.created_by||'—'}</span></div>
  </div>
</div>
<h2>📋 Etapas (${steps.length})</h2>
<table>
  <thead><tr><th style="width:34px">N.</th><th>Operação</th><th style="text-align:center">Tempo</th><th style="text-align:center">Temp.</th><th style="text-align:center">Nível</th><th>Produto(s)</th><th>Dosagem</th></tr></thead>
  <tbody>${stepsRows}</tbody>
</table>
<div class="footer">Hygicare Lavanderia — Gerado em ${new Date().toLocaleDateString('pt-BR')}</div>
</body></html>`;
      win.document.write(html);
      win.document.close();
    }

    async function _shareClientRecipesPdf(clientId) {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      const win = window.open('', '_blank', 'width=950,height=750');
      if (!win) { toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error'); return; }
      clientId = Number(clientId);
      const [allRecipes, clients] = await Promise.all([dbGetAll_raw('recipes'), dbGetAll_raw('clients')]);
      const c = clients.find(cl => Number(cl.id) === clientId);
      if (!c) { win.close(); return toast('Cliente não encontrado', 'error'); }

      const activeRecipes = allRecipes
        .filter(r => r.status === 'active' && Number(r.client_id) === clientId)
        .sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      if (!activeRecipes.length) { win.close(); return toast('Nenhuma receita ativa para este cliente', 'warning'); }

      const lastIso = activeRecipes.reduce((best, r) => {
        const d = r.date || r.created_at?.slice(0, 10) || '';
        return d > best ? d : best;
      }, '');
      const lastDateStr = fmtDate(lastIso);

      const C = getPdfColor();
      const recipeSections = activeRecipes.map((r, idx) => {
        const allMach = String(r.all_machines) === '1' || r.all_machines === true || r.all_machines === 'true';
        const machStr = allMach ? 'Todas as máquinas' : (r.machine_info || '—');
        const steps = (() => { try { return JSON.parse(r.steps || '[]'); } catch(e) { return []; } })();
        const stepsRows = steps.map(s => {
          const prods = Array.isArray(s.products) ? s.products.filter(x => typeof x === 'string' ? x : x?.name) : [];
          const prodNames = prods.map(x => typeof x === 'string' ? x : x.name).join('<br>') || '—';
          const dosages   = prods.map(x => typeof x === 'string' ? '—' : (x.dosage || '—')).join('<br>') || '—';
          return `<tr>
            <td style="text-align:center;font-weight:700;background:#f1f5f9">${s.n}</td>
            <td>${s.operation || '—'}</td>
            <td style="text-align:center">${s.time ? s.time + ' min' : '—'}</td>
            <td style="text-align:center">${s.temp || '—'}</td>
            <td style="text-align:center">${s.level || '—'}</td>
            <td>${prodNames}</td>
            <td style="text-align:center">${dosages}</td>
          </tr>`;
        }).join('');
        return `
        <div class="rs"${idx > 0 ? ' style="page-break-before:always"' : ''}>
          <div class="rs-top">
            <div>${getPdfLogoHtml(true)}</div>
            <div class="rs-top-c">
              <div class="rs-ttl">PROCESSO DE LAVAGEM</div>
              <div class="rs-sub">${escHtml(c.name)}</div>
            </div>
          </div>
          <div class="rs-info">
            <div><b>Receita</b>${escHtml(r.name||'—')}</div>
            <div><b>Máquina(s)</b>${escHtml(machStr)}</div>
            <div><b>Data</b>${fmtDate(r.date||r.created_at?.slice(0,10))}</div>
            <div><b>Versão</b>v${r.version||1}</div>
          </div>
          ${steps.length
            ? `<table><thead><tr><th style="width:34px">N.</th><th>Operação</th><th>Tempo</th><th>Temp.</th><th>Nível</th><th>Produto(s)</th><th>Dosagem</th></tr></thead><tbody>${stepsRows}</tbody></table>`
            : '<p class="muted">Sem etapas cadastradas.</p>'}
        </div>`;
      }).join('');

      const titleStr = `PROCESSOS DE LAVAGENS - ${c.name} - ${lastDateStr}`;
      const htmlDoc = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">
<title>${escHtml(titleStr)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Arial,sans-serif;font-size:13px;color:#1e293b;padding:16px 20px}
.rs-top{display:flex;align-items:center;background:${C};color:#fff;padding:14px 20px;border-radius:9px;gap:14px;margin-bottom:12px}
.rs-top-c{flex:1;text-align:right}
.rs-ttl{font-size:16px;font-weight:800;letter-spacing:.3px}
.rs-sub{font-size:11px;color:rgba(255,255,255,.8);margin-top:2px}
.rs-info{display:flex;flex-wrap:wrap;gap:7px 26px;margin-bottom:12px;padding:10px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:9px;font-size:11px}
.rs-info b{display:block;font-size:8.5px;color:#64748b;text-transform:uppercase;letter-spacing:.5px;font-weight:700;margin-bottom:1px}
table{width:100%;border-collapse:collapse;font-size:12px}
thead th{background:${C};color:#fff;padding:7px 10px;text-align:left;font-size:0.72rem;font-weight:700;text-transform:uppercase;letter-spacing:.3px}
tbody tr:nth-child(even){background:#f8fafc}
tbody td{padding:6px 10px;border-bottom:1px solid #f1f5f9;vertical-align:top}
.muted{color:#94a3b8;font-size:0.82rem;padding:8px 14px}
.footer{margin-top:18px;font-size:0.7rem;color:#94a3b8;text-align:center;border-top:1px solid #e2e8f0;padding-top:10px}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
@media screen{
  .abar{position:sticky;top:0;z-index:999;background:${C};padding:6px 10px;display:flex;align-items:center;gap:8px;margin-bottom:10px}
  .abar button{padding:5px 12px;border:none;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer}
  .btn-x{background:#fff;color:${C}}
  .btn-p{background:#16a34a;color:#fff}
  .abar-lbl{color:#fff;opacity:.85;font-size:11px;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
}
@media print{.abar{display:none}body{padding:10px}@page{size:A4 portrait;margin:10mm}}
</style></head><body>
<div class="abar">
  <button class="btn-x" onclick="window.close()">✕ Fechar</button>
  <button class="btn-p" onclick="window.print()">🖨️ Salvar PDF</button>
  <span class="abar-lbl">${escHtml(c.name)} · ${activeRecipes.length} receita${activeRecipes.length > 1 ? 's' : ''}</span>
</div>
${recipeSections}
<div class="footer">${getPdfFooterHtml('Processos de Lavagens — ' + c.name)}</div>
</body></html>`;

      win.document.write(htmlDoc);
      win.document.close();
    }
    window._shareClientRecipesPdf = _shareClientRecipesPdf;

    window._approveRecipe = async function(pendingId) {
      const all = await dbGetAll_raw('recipes');
      const pending = all.find(r => Number(r.id) === Number(pendingId));
      if (!pending || pending.status !== 'pending') return toast('Receita não encontrada ou não está pendente', 'error');

      if (pending.replaces_id) {
        const currentActive = all.find(r => r.status === 'active' && Number(r.id) === Number(pending.replaces_id));
        if (currentActive) {
          const archived = { ...currentActive, status: 'archived' };
          await dbPut('recipes', archived);
          await patchSheetDB(SHEETS.RECIPES, archived.id, archived);
        }
      }

      const approved = { ...pending, status: 'active', approved_by: currentUser?.name||'', approved_at: new Date().toISOString() };
      await dbPut('recipes', approved);
      await patchSheetDB(SHEETS.RECIPES, approved.id, approved);

      toast('✅ Receita aprovada e publicada!', 'success');
      await renderRecipesList();
      await updateRecipeBadge();
    };

    window._rejectRecipe = async function(pendingId) {
      const notes = window.prompt('Motivo da recusa (opcional):') ?? null;
      if (notes === null) return; // usuário cancelou o prompt
      const all = await dbGetAll_raw('recipes');
      const pending = all.find(r => r.id === pendingId);
      if (!pending) return;
      const rejected = { ...pending, status: 'rejected', rejection_notes: notes || '' };
      await dbPut('recipes', rejected);
      await patchSheetDB(SHEETS.RECIPES, rejected.id, rejected);
      toast('Edição recusada.', 'info');
      await renderRecipesList();
      await updateRecipeBadge();
    };

    // Filtros da lista
    document.getElementById('recipe-filter-client')?.addEventListener('change', async () => await renderRecipesList());

    // Chips de status das receitas
    document.getElementById('recipes-status-filters')?.addEventListener('click', async e => {
      const btn = e.target.closest('.qf-btn');
      if (!btn) return;
      document.querySelectorAll('#recipes-status-filters .qf-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      await renderRecipesList();
    });

    // Produtos de receita
    document.getElementById('btn-recipe-products')?.addEventListener('click', async () => {
      await _renderRecipeProductsList();
      document.getElementById('modal-recipe-products').classList.remove('hidden');
    });
    document.getElementById('modal-recipe-products-close')?.addEventListener('click', () => document.getElementById('modal-recipe-products').classList.add('hidden'));

    async function _renderRecipeProductsList() {
      const products = await dbGetAll_raw('recipe_products');
      const listEl = document.getElementById('recipe-products-list');
      if (!products.length) {
        listEl.innerHTML = '<div class="empty-state" style="padding:0.5rem">Nenhum produto cadastrado ainda.</div>';
        return;
      }
      listEl.innerHTML = products.sort((a,b)=>(a.name||'').localeCompare(b.name||'')).map(p => `
        <div style="display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0;border-bottom:1px solid var(--border)">
          <span style="flex:1;font-size:0.88rem"><strong>${p.name}</strong>${p.category?` <span style="color:var(--muted);font-size:0.78rem">(${p.category})</span>`:''}</span>
          <button onclick="window._deleteRecipeProduct(${p.id})" style="background:none;border:none;cursor:pointer;color:var(--danger);font-size:1rem;padding:2px 6px" title="Excluir">🗑️</button>
        </div>`).join('');
    }

    document.getElementById('form-recipe-product')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const fd   = new FormData(e.target);
      const name = fd.get('name').trim();
      if (!name) return;
      const addBtn = e.target.querySelector('button[type="submit"]');
      setSaving(true, addBtn, '⏳...');
      try {
        const data = { name, category: fd.get('category').trim(), created_at: new Date().toISOString() };
        const id = await dbAdd('recipe_products', data);
        data.id = id;
        await postToSheetDB(SHEETS.RECIPE_PRODUCTS, data);
        e.target.reset();
        await _renderRecipeProductsList();
        toast('Produto adicionado!', 'success');
      } catch(err) {
        toast('Erro ao salvar produto', 'error');
      } finally {
        setSaving(false, addBtn);
      }
    });

    window._deleteRecipeProduct = async function(id) {
      if (!await confirmAction('Excluir este produto?', 'Excluir', true)) return;
      showOverlay('Excluindo produto...');
      try {
        await dbDelete('recipe_products', id);
        await deleteSheetDB(SHEETS.RECIPE_PRODUCTS, id);
        await _renderRecipeProductsList();
        toast('Produto removido', 'success');
      } finally { hideOverlay(); }
    };

    async function initRecipesScreen() {
      const clients = await window.getAll('clients');
      const sel = document.getElementById('recipe-filter-client');
      const cur = sel?.value;
      if (sel) {
        sel.innerHTML = '<option value="">👥 Todos os clientes</option>';
        clients.sort((a,b)=>(a.name||'').localeCompare(b.name||'')).forEach(c => sel.innerHTML += `<option value="${c.id}">${c.name}</option>`);
        if (cur) sel.value = cur;
        _makeSearchable(sel);
      }
      // Conectar campo de busca (idempotente)
      const searchInput = document.getElementById('recipe-search');
      if (searchInput && !searchInput.dataset.bound) {
        searchInput.dataset.bound = '1';
        let debounce;
        searchInput.addEventListener('input', () => { clearTimeout(debounce); debounce = setTimeout(() => renderRecipesList(), 200); });
      }
      await renderRecipesList();
      await updateRecipeBadge();
    }

    async function updateRecipeBadge() {
      const count = (await dbGetAll_raw('recipes')).filter(r => r.status === 'pending').length;
      ['recipe-pending-badge', 'drawer-recipe-badge', 'bnav-recipe-badge'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.classList.toggle('hidden', count === 0);
      });
    }

    // =====================================================
    // RELATÓRIO — FILTROS
    // =====================================================
    async function refreshMonthYearFilter() {
      const sel = document.getElementById('filter-month-year');
      if (!sel) return;
      const records = await dbGetAll_raw('records');
      const months = new Set();
      for (const r of records) {
        const d = (r.date_start || r.created_at || '').slice(0, 7);
        if (d && d.length === 7) months.add(d);
      }
      const sorted = [...months].sort().reverse();
      const current = sel.value;
      sel.innerHTML = '<option value="">📅 Mês/Ano</option>';
      for (const m of sorted) {
        const [y, mo] = m.split('-').map(Number);
        const label = new Date(y, mo - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = label.charAt(0).toUpperCase() + label.slice(1);
        if (m === current) opt.selected = true;
        sel.appendChild(opt);
      }
    }

    function getReportFilters() {
      const activeQf = document.querySelector('#records-quick-filters .qf-btn.active')?.dataset?.qf || 'all';
      const now = new Date();
      let dateStart = document.getElementById('filter-date-start')?.value || '';
      let dateEnd   = document.getElementById('filter-date-end')?.value   || '';
      if (activeQf !== 'all' && !dateStart && !dateEnd) {
        if (activeQf === 'week') {
          const d = new Date(now); d.setDate(d.getDate() - 7);
          dateStart = d.toISOString().slice(0, 10);
          dateEnd   = now.toISOString().slice(0, 10);
        } else if (activeQf === 'month') {
          dateStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
          dateEnd   = now.toISOString().slice(0, 10);
        } else if (activeQf === 'lastmonth') {
          const d1 = new Date(now.getFullYear(), now.getMonth() - 1, 1);
          const d2 = new Date(now.getFullYear(), now.getMonth(), 0);
          dateStart = d1.toISOString().slice(0, 10);
          dateEnd   = d2.toISOString().slice(0, 10);
        }
      }
      return {
        text:           (document.getElementById('search-records')?.value || '').toLowerCase(),
        clientId:       Number(document.getElementById('filter-client-records')?.value || 0),
        seller:         document.getElementById('filter-seller-records')?.value || '',
        dateStart,
        dateEnd,
        onlyDuplicates: activeQf === 'duplicates',
        onlyNew:        activeQf === 'new',
      };
    }

    function applyFilters() { renderRecordsList(getReportFilters()); }

    document.getElementById('search-records')     .addEventListener('input',  applyFilters);
    document.getElementById('filter-client-records').addEventListener('change', applyFilters);
    document.getElementById('filter-seller-records')?.addEventListener('change', applyFilters);
    document.getElementById('filter-date-start')  .addEventListener('change', applyFilters);
    document.getElementById('filter-date-end')    .addEventListener('change', applyFilters);

    document.getElementById('filter-month-year')?.addEventListener('change', function() {
      const val = this.value;
      if (val) {
        const [y, m] = val.split('-').map(Number);
        const first = `${val}-01`;
        const last  = new Date(y, m, 0).toISOString().slice(0, 10);
        document.getElementById('filter-date-start').value = first;
        document.getElementById('filter-date-end').value   = last;
        document.getElementById('records-quick-filters')?.querySelectorAll('.qf-btn').forEach(b => b.classList.remove('active'));
      } else {
        document.getElementById('filter-date-start').value = '';
        document.getElementById('filter-date-end').value   = '';
        document.querySelector('#records-quick-filters .qf-btn[data-qf="all"]')?.classList.add('active');
      }
      applyFilters();
    });

    document.getElementById('records-quick-filters')?.querySelectorAll('.qf-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        document.getElementById('records-quick-filters').querySelectorAll('.qf-btn').forEach(b => b.classList.remove('active'));
        this.classList.add('active');
        const mySelect = document.getElementById('filter-month-year');
        if (mySelect) { mySelect.value = ''; }
        document.getElementById('filter-date-start').value = '';
        document.getElementById('filter-date-end').value   = '';
        applyFilters();
      });
    });
    document.getElementById('btn-clear-filters').addEventListener('click', () => {
      document.getElementById('search-records').value = '';
      document.getElementById('filter-client-records').value = '';
      const sellerSel = document.getElementById('filter-seller-records');
      if (sellerSel) sellerSel.value = '';
      const mySelect = document.getElementById('filter-month-year');
      if (mySelect) mySelect.value = '';
      document.getElementById('filter-date-start').value = '';
      document.getElementById('filter-date-end').value = '';
      document.getElementById('records-quick-filters')?.querySelectorAll('.qf-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('#records-quick-filters .qf-btn[data-qf="all"]')?.classList.add('active');
      renderRecordsList({});
    });

    // Popular select de clientes nos filtros
    async function refreshReportClientFilter() {
      const clients = await window.getAll('clients');
      const sel = document.getElementById('filter-client-records');
      const val = sel.value;
      sel.innerHTML = '<option value="">Todos os clientes</option>';
      clients.forEach(c => {
        const o = document.createElement('option');
        o.value = c.id;
        o.textContent = `${c.name} (${c.city || ''})`;
        sel.appendChild(o);
      });
      if (val) sel.value = val;
    }

    // ---------- "Novo" nos relatórios de Emitir Relatório ----------
    // Marca (por usuário, neste dispositivo) quais relatórios (grupos
    // cliente+período) já foram abertos pelo "👁️ Ver". Quem nunca foi
    // aberto ganha um selo 🆕 Novo, que some assim que é visualizado.
    function _reportViewedKey(g) {
      return `${g.clientId}|${g.dateStartRaw}|${g.dateEndRaw}`;
    }
    function _viewedReportsStorageKey() {
      return 'hygicare_viewed_reports_' + (currentUser?.username || 'anon');
    }
    function _getViewedReports() {
      try { return new Set(JSON.parse(localStorage.getItem(_viewedReportsStorageKey()) || '[]')); }
      catch (e) { return new Set(); }
    }
    function _markReportViewed(key) {
      if (!key) return;
      const set = _getViewedReports();
      if (set.has(key)) return;
      set.add(key);
      try { localStorage.setItem(_viewedReportsStorageKey(), JSON.stringify([...set])); } catch (e) {}
    }
    function updateReportsNewBadge(count) {
      ['reports-new-badge', 'nav-reports-new-badge', 'bnav-reports-new-badge'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = count;
        el.classList.toggle('hidden', count === 0);
      });
    }

    // =====================================================
    // RENDER — HISTÓRICO DE REGISTROS
    // =====================================================
    async function renderRecordsList(filters) {
      if (filters === undefined) filters = getReportFilters();
      const { text = '', clientId = 0, seller = '', dateStart = '', dateEnd = '', onlyDuplicates = false, onlyNew = false } =
        typeof filters === 'string' ? { text: filters } : filters;

      const [recordsRaw, clients, machines, processes] = await Promise.all([
        dbGetAll_raw('records'),
        dbGetAll_raw('clients'),
        dbGetAll_raw('machines'),
        dbGetAll_raw('processes'),
      ]);
      let records = recordsRaw;

      // Filtrar registros por papel do usuário
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        const myClientIds = new Set(
          clients.filter(c => managed.has((c.seller || '').toLowerCase())).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName || '').toLowerCase();
        const myClientIds = new Set(
          clients.filter(c => (c.seller || '').toLowerCase() === sellerName).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      }

      // Popular dropdown de vendedores e aplicar filtro
      const sellerSel = document.getElementById('filter-seller-records');
      if (sellerSel) {
        const sellers = [...new Set(clients.map(c => c.seller).filter(Boolean))].sort();
        const prevSel = sellerSel.value;
        sellerSel.innerHTML = '<option value="">👤 Todos os vendedores</option>' +
          sellers.map(s => `<option value="${s}">${s}</option>`).join('');
        if (prevSel) sellerSel.value = prevSel;
      }
      if (seller) {
        const sellerClientIds = new Set(
          clients.filter(c => (c.seller || '') === seller).map(c => Number(c.id))
        );
        records = records.filter(r => sellerClientIds.has(Number(r.client_id)));
      }

      const list = document.getElementById('records-list');
      if (!list) return;

      if (!records.length) {
        list.innerHTML = `<div class="empty-state">📭 Nenhum registro encontrado.<p>Clique em <strong>🔄 Atualizar</strong> para buscar dados do Google Sheets, ou salve produções pelo formulário.</p></div>`;
        return;
      }

      // Agrupar por cliente + período
      const grouped = {};
      for (const r of records) {
        const client  = clients.find(c  => Number(c.id)  === Number(r.client_id));
        const machine = machines.find(m => Number(m.id)  === Number(r.machine_id));
        const process = processes.find(p => Number(p.id) === Number(r.process_id));

        const clientName  = client?.name  || `Cliente #${r.client_id}`;
        const machineName = machine?.name || `Máquina #${r.machine_id}`;
        const procName    = process?.name || '(Processo removido)';
        const period      = `${fmtDate(r.date_start)} → ${fmtDate(r.date_end)}`;

        // Agrupamento pelo mês do período do registro (date_start), não pela data de sync
        const rawDate = r.date_start || r.synced_at || r.created_at || '';
        let createdMonth = 'Sem data';
        if (rawDate) {
          const parts = rawDate.slice(0, 7).split('-');
          if (parts.length >= 2) {
            const d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
            if (!isNaN(d)) {
              createdMonth = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
              createdMonth = createdMonth.charAt(0).toUpperCase() + createdMonth.slice(1);
            }
          }
        }
        // Chave de ordenação para o mês
        const monthSortKey = rawDate ? rawDate.slice(0, 7) : '0000-00';

        const key = `${clientName}|||${period}`;
        if (!grouped[key]) grouped[key] = { clientName, clientId: Number(r.client_id), period, dateStartRaw: (r.date_start || '').slice(0, 10), dateEndRaw: (r.date_end || '').slice(0, 10), createdMonth, monthSortKey, rows: [], _ids: [], totalKg: 0, precoKg: parseFloat(r.price_kg || client?.price_kg || 0) || null, createdAt: '' };
        grouped[key]._ids.push(r.id);
        grouped[key].rows.push({ recordId: r.id, machineName, procName, procId: Number(r.process_id), machId: Number(r.machine_id), executed: r.executed || 0, canceled: r.canceled || 0, capacity: r.capacity || 0, total: r.total || 0, maintenance: Number(r.maintenance) || 0 });
        grouped[key].totalKg += parseFloat(r.total || 0);
        // Maior created_at/synced_at das linhas do grupo — usado como critério
        // de desempate (relatórios lançados por último aparecem primeiro
        // quando têm a mesma data de período, ex.: vários do mesmo dia)
        const _rCreated = r.created_at || r.synced_at || '';
        if (_rCreated > grouped[key].createdAt) grouped[key].createdAt = _rCreated;
      }

      // Enriquecer cada grupo com linhas zero para processos sem dados no período
      for (const g of Object.values(grouped)) {
        const machIds = [...new Set(g.rows.map(r => r.machId).filter(Boolean))];
        for (const machId of machIds) {
          const machine = machines.find(m => Number(m.id) === machId);
          if (!machine) continue;
          const existingProcIds = new Set(g.rows.filter(r => r.machId === machId && !r.maintenance).map(r => r.procId));
          const machProcs = processes.filter(p => Number(p.machine_id) === machId && p.active !== false);
          for (const proc of machProcs) {
            if (!existingProcIds.has(Number(proc.id))) {
              const cap = (proc.capacity && proc.capacity > 0) ? proc.capacity : machine.capacity;
              g.rows.push({ machineName: machine.name, procName: proc.name, procId: Number(proc.id), machId, executed: 0, canceled: 0, capacity: cap || 0, total: 0, maintenance: 0 });
            }
          }
        }
      }

      // Atualizar badge com número de grupos (não registros brutos)
      const countEl = document.getElementById('records-count');
      if (countEl) countEl.textContent = Object.keys(grouped).length;

      // "Novo": na primeira vez que este usuário carrega esta tela depois do
      // recurso existir, marca tudo que já existe hoje como "visto" — senão
      // todo o histórico apareceria como novo de uma vez. Só relatórios
      // criados a partir de agora entram na contagem de não vistos.
      const _seedFlag = 'hygicare_viewed_reports_seeded_' + (currentUser?.username || 'anon');
      if (!localStorage.getItem(_seedFlag)) {
        try {
          localStorage.setItem(_viewedReportsStorageKey(), JSON.stringify(Object.values(grouped).map(_reportViewedKey)));
          localStorage.setItem(_seedFlag, '1');
        } catch (e) {}
      }
      const _viewedReports = _getViewedReports();
      const unreadCount = Object.values(grouped).filter(g => !_viewedReports.has(_reportViewedKey(g))).length;
      updateReportsNewBadge(unreadCount);

      // Filtrar
      let entries = Object.entries(grouped);
      if (text) {
        entries = entries.filter(([key, g]) =>
          g.clientName.toLowerCase().includes(text) ||
          g.rows.some(row => row.machineName.toLowerCase().includes(text) || row.procName.toLowerCase().includes(text))
        );
      }
      if (clientId) {
        entries = entries.filter(([key, g]) => {
          const client = clients.find(c => Number(c.id) === clientId);
          return client && g.clientName === client.name;
        });
      }
      if (dateStart || dateEnd) {
        entries = entries.filter(([key, g]) => {
          const ds = g.dateStartRaw; // ISO YYYY-MM-DD
          const de = g.dateEndRaw;
          if (!ds) return false;
          if (dateStart && de && de < dateStart) return false;
          if (dateEnd   && ds > dateEnd)         return false;
          return true;
        });
      }
      if (onlyDuplicates) {
        entries = entries.filter(([key, g]) => {
          const kc = {};
          g.rows.forEach(r => { if (r.recordId) { const k = `${r.machId}_${r.procId}`; kc[k] = (kc[k] || 0) + 1; } });
          return Object.values(kc).some(c => c > 1);
        });
      }
      if (onlyNew) {
        entries = entries.filter(([key, g]) => !_viewedReports.has(_reportViewedKey(g)));
      }

      if (!entries.length) {
        list.innerHTML = `<div class="empty-state">🔍 Nenhum registro encontrado para este filtro.</div>`;
        return;
      }

      // Ordenar do mais recente para o mais antigo
      entries.sort((a, b) => b[1].monthSortKey.localeCompare(a[1].monthSortKey)
        || b[1].period.localeCompare(a[1].period)
        || b[1].createdAt.localeCompare(a[1].createdAt));

      // Guardar dados para uso nos botões PDF/Imprimir
      _recordGroups = {};

      // Agrupar entradas por mês de criação
      const byMonth = {};
      for (const entry of entries) {
        const m = entry[1].createdMonth || 'Sem data';
        if (!byMonth[m]) byMonth[m] = { sortKey: entry[1].monthSortKey, items: [] };
        byMonth[m].items.push(entry);
      }

      // Ordenar meses do mais recente para o mais antigo
      const monthEntries = Object.entries(byMonth).sort((a, b) => b[1].sortKey.localeCompare(a[1].sortKey));

      list.innerHTML = monthEntries.map(([month, { items }], mi) => {
        const groupsHtml = items.map(([key, g]) => {
          const safeKey = btoa(unescape(encodeURIComponent(key))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
          _recordGroups[safeKey] = g;

        // Detectar duplicatas: mesma machId+procId com recordId real aparece mais de uma vez
        const _keyCount = {};
        g.rows.forEach(r => { if (r.recordId) { const k = `${r.machId}_${r.procId}`; _keyCount[k] = (_keyCount[k] || 0) + 1; } });
        const _hasDups = Object.values(_keyCount).some(c => c > 1);

        const canDelRow = currentUser?.role === 'admin';
        const rowsHtml = g.rows.filter(r => r.maintenance || (r.executed > 0 || r.canceled > 0)).map(row => {
          const isDup = row.recordId && _keyCount[`${row.machId}_${row.procId}`] > 1;
          const dupBadge = isDup ? `<span title="Possível duplicata" style="color:#dc2626;font-size:0.7rem;margin-left:4px">⚠️ dup</span>` : '';
          const delBtn = (canDelRow && row.recordId) ? `<td style="text-align:center;padding:2px"><button onclick="window._deleteRowRecord(${row.recordId},this)" style="background:none;border:none;cursor:pointer;font-size:1rem;padding:2px 4px;color:#dc2626" title="Excluir linha">🗑️</button></td>` : (canDelRow ? '<td></td>' : '');
          if (row.maintenance) return `
          <tr style="background:#fef2f2;color:#dc2626;font-style:italic">
            <td>${row.machineName}</td>
            <td colspan="5">🔧 Em manutenção no período</td>
            ${delBtn}
          </tr>`;
          return `
          <tr style="${isDup ? 'background:#fff7ed' : ''}">
            <td>${row.machineName}</td>
            <td>${row.procName}${dupBadge}</td>
            <td style="text-align:center">${row.executed}</td>
            <td style="text-align:center">${row.canceled}</td>
            <td style="text-align:center">${row.capacity} kg</td>
            <td style="text-align:right">${parseFloat(row.total).toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2})} kg</td>
            ${delBtn}
          </tr>`;
        }).join('');

        const _isNew = !_viewedReports.has(_reportViewedKey(g));
        return `
          <div class="records-group">
            <div class="records-group-header" onclick="event.target.closest('.btn-record-action') || this.nextElementSibling.classList.toggle('open')">
              <div class="rgh-top">
                <div class="records-group-title">
                  <span class="cx-name">👤 ${g.clientName}</span>
                  <span class="cx-pill cx-pill--blue">${g.period}</span>
                  <span id="_rnew-${safeKey}" class="cx-pill cx-pill--red-solid" style="${_isNew ? '' : 'display:none'}">🆕 Novo</span>
                  ${_hasDups ? `<span class="cx-pill cx-pill--red-solid">⚠️ Duplicatas</span>` : ''}
                </div>
                <span class="rgh-kg" title="Total">${g.totalKg.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2})} kg</span>
                <span class="rgh-chevron">▼</span>
              </div>
              <div class="rgh-bottom">
                <div class="rgh-badges">
                  <span class="rgh-count">${g.rows.length} linha(s)</span>
                </div>
                <div class="rgh-actions">
                  <button class="btn-record-action rx-main" onclick="window._viewGroup('${safeKey}')">👁️ Ver</button>
                  <button class="btn-record-action rx-ghost" onclick="window._shareGroup('${safeKey}')">📤 Enviar</button>
                  <button class="btn-record-action rx-ghost" onclick="window._csvGroup('${safeKey}')">📊 Excel</button>
                  ${canDo('edit_record') ? `<button class="btn-record-action rx-ghost" onclick="window._editRecord('${safeKey}')">✏️ Editar</button>` : ''}
                  ${canDo('delete_record') ? `<button class="btn-record-action rx-ghost rx-del" onclick="window._deleteRecord('${safeKey}', this)">🗑️ Excluir</button>` : ''}
                </div>
              </div>
            </div>
            <div class="records-group-body">
              <table class="records-table">
                <thead>
                  <tr>
                    <th>Máquina</th>
                    <th>Processo</th>
                    <th style="text-align:center">Exec.</th>
                    <th style="text-align:center">Cancel.</th>
                    <th style="text-align:center">Cap.</th>
                    <th style="text-align:right">Total</th>
                    ${canDo('delete_record') ? '<th style="width:32px"></th>' : ''}
                  </tr>
                </thead>
                <tbody>${rowsHtml}</tbody>
              </table>
            </div>
          </div>
        `;
        }).join('');

        const mId = 'rmonth-' + mi;
        const mCollapsed = mi > 0; // mês mais recente aberto; demais recolhidos
        return `
          <div class="month-separator" style="cursor:pointer;user-select:none"
               onclick="(function(h){var b=document.getElementById('${mId}');var open=b.style.display!=='none';b.style.display=open?'none':'';var a=h.querySelector('.rmonth-arr');if(a)a.textContent=open?'▶':'▼';})(this)">
            <span><span class="rmonth-arr" style="font-size:0.8em">${mCollapsed ? '▶' : '▼'}</span> 📅 ${month} <span style="opacity:0.7;font-weight:600">· ${items.length}</span></span>
          </div>
          <div id="${mId}"${mCollapsed ? ' style="display:none"' : ''}>
            ${groupsHtml}
          </div>
        `;
      }).join('');

      refreshAlertsBadge();

      // ---- Excel individual de um grupo ----
      window._csvGroup = function(safeKey) {
        const g = _recordGroups[safeKey];
        if (!g) return;
        const fmtNum = v => String(Number(parseFloat(v)||0).toFixed(2)).replace('.',',');
        const cell   = v => { const s = String(v??''); return (s.includes(';')||s.includes('"')||s.includes('\n')) ? '"'+s.replace(/"/g,'""')+'"' : s; };
        const rows   = [
          ['Cliente', cell(g.clientName)],
          ['Período', cell(g.period)],
          [''],
          ['Máquina','Processo','Executadas','Canceladas','Capacidade (kg)','Total (kg)'],
        ];
        for (const row of (g.rows || [])) {
          rows.push([cell(row.machineName), cell(row.procName), row.executed||0, row.canceled||0, fmtNum(row.capacity), fmtNum(row.total)]);
        }
        rows.push(['','','','','TOTAL (kg)', fmtNum(g.totalKg)]);
        const csv  = rows.map(r => (Array.isArray(r) ? r : [r]).join(';')).join('\r\n');
        const blob = new Blob(['﻿'+csv], { type: 'text/csv;charset=utf-8;' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href = url;
        a.download = `${(g.clientName||'cliente').replace(/\s+/g,'-')}_${g.dateStartRaw||'data'}.csv`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
        toast('Excel gerado.', 'success');
      };

      // ---- Visualizar relatório (sem auto-print) ----
      window._viewGroup = function(safeKey) {
        const g = _recordGroups[safeKey];
        if (!g) return;
        const win = window.open('', '_blank', 'width=1000,height=750');
        if (!win) { toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error'); return; }
        win.document.write(buildReportHtml(g, false).replaceAll('#1a3f5c', getPdfColor()));
        win.document.close();
        // marca como visto — some o selo "🆕 Novo" na hora, sem recarregar a lista
        _markReportViewed(_reportViewedKey(g));
        document.getElementById('_rnew-' + safeKey)?.remove();
        const cur = document.getElementById('reports-new-badge');
        const n = Math.max(0, (parseInt(cur?.textContent, 10) || 0) - 1);
        updateReportsNewBadge(n);
      };

      // ---- Imprimir um grupo (auto-print) ----
      window._printGroup = function(safeKey) {
        const g = _recordGroups[safeKey];
        if (!g) return;
        const win = window.open('', '_blank', 'width=1000,height=750');
        if (!win) { toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error'); return; }
        win.document.write(buildReportHtml(g, true).replaceAll('#1a3f5c', getPdfColor()));
        win.document.close();
      };

      // ---- Gerar PDF de um grupo (abre janela de impressão) ----
      window._pdfGroup = function(safeKey) {
        const g = _recordGroups[safeKey];
        if (!g) return;
        const win = window.open('', '_blank', 'width=1000,height=750');
        if (!win) { toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error'); return; }
        win.document.write(buildReportHtml(g, true).replaceAll('#1a3f5c', getPdfColor()));
        win.document.close();
        toast('Abrindo relatório — use Imprimir → Salvar como PDF', 'info');
      };

      // ---- Compartilhar relatório ----
      window._shareGroup = async function(safeKey) {
        const g = _recordGroups?.[safeKey];
        if (!g) return toast('Relatório não encontrado', 'error');

        _shareCtx = { g, safeKey };

        // Preenche e-mail do vendedor (busca por id direto para tolerar nome gerado como "Cliente #22")
        const clients = await dbGetAll_raw('clients');
        const client  = clients.find(c => Number(c.id) === Number(g.clientId)) ||
                        clients.find(c => c.name === g.clientName);
        document.getElementById('share-meta').textContent =
          `${g.clientName} · ${g.period} · ${g.totalKg.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2})} kg`;
        document.getElementById('share-email-seller').value = client?.email_seller || '';
        document.getElementById('share-status').textContent = '';
        document.getElementById('modal-share').classList.remove('hidden');
      };

      // ---- Verificar PDFs (status dos relatórios locais) ----
      window._checkDrivePdfs = async function() {
        const btn = document.getElementById('btn-check-drive-pdfs');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Verificando...'; }
        try {
          const records  = await dbGetAll_raw('records');
          const clients  = await dbGetAll_raw('clients');
          const clientMap = {};
          clients.forEach(c => { clientMap[c.id] = c.name; });
          const byClient = {};
          records.forEach(r => {
            const name = clientMap[r.clientId] || `#${r.clientId}`;
            if (!byClient[name]) byClient[name] = { count: 0, last: '' };
            byClient[name].count++;
            if (!byClient[name].last || r.dateStart > byClient[name].last) byClient[name].last = r.dateStart;
          });
          const entries = Object.entries(byClient).sort((a, b) => a[0].localeCompare(b[0]));
          if (entries.length === 0) {
            toast('Nenhum registro encontrado no sistema', 'info');
          } else {
            const lines = entries.map(([name, d]) => `${name}: ${d.count} registro(s)`).join(' | ');
            toast(`📋 ${entries.length} cliente(s) com dados — ${records.length} registros no total`, 'success', 6000);
          }
        } catch(e) {
          toast('Erro ao verificar registros', 'error');
        }
        if (btn) { btn.disabled = false; btn.textContent = '📋 Verificar PDFs'; }
      };

      function buildGroupHtml(g) {
        const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
        const rows = g.rows.map(r => `
          <tr>
            <td>${esc(r.machineName)}</td>
            <td>${esc(r.procName)}</td>
            <td class="center">${esc(r.executed)}</td>
            <td class="center">${esc(r.canceled)}</td>
            <td class="center">${esc(r.capacity)} kg</td>
            <td class="right"><strong>${parseFloat(r.total).toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2})} kg</strong></td>
          </tr>
        `).join('');
        return `
          <h1>🧺 Hygicare Lavanderia — Relatório de Produção</h1>
          <div class="meta">
            <strong>Cliente:</strong> ${esc(g.clientName)} &nbsp;|&nbsp;
            <strong>Período:</strong> ${esc(g.period)} &nbsp;|&nbsp;
            <strong>Gerado em:</strong> ${new Date().toLocaleString('pt-BR')}
          </div>
          <table>
            <thead>
              <tr><th>Máquina</th><th>Processo</th><th class="center">Exec.</th><th class="center">Cancel.</th><th class="center">Cap.</th><th class="right">Total</th></tr>
            </thead>
            <tbody>${rows}</tbody>
            <tfoot>
              <tr class="total-row">
                <td colspan="5"><strong>TOTAL GERAL</strong></td>
                <td class="right"><strong>${g.totalKg.toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2})} kg</strong></td>
              </tr>
            </tfoot>
          </table>
        `;
      }
    }

    // =====================================================
    // EXPORTAR CSV / EXCEL — layout agrupado (Emitir Relatório)
    // =====================================================
    (function _setupCsvExport() {
      const btn = document.getElementById('btn-export-csv');
      if (!btn) return;
      btn.addEventListener('click', () => {
        const allGroups = Object.values(_recordGroups || {});
        if (!allGroups.length) return toast('Nenhum dado para exportar. Aplique um filtro primeiro.', 'warning');

        const fmtNum = v => String(Number(parseFloat(v) || 0).toFixed(2)).replace('.', ',');
        const cell   = v => { const s = String(v ?? ''); return (s.includes(';') || s.includes('"') || s.includes('\n')) ? '"' + s.replace(/"/g,'""') + '"' : s; };
        const sep    = (label) => [cell(label),'','','','','',''].join(';');

        // Reagrupar por mês (mesmo agrupamento da tela)
        const byMonth = {};
        for (const g of allGroups) {
          const m = g.createdMonth || 'Sem data';
          const sk = g.monthSortKey || '0000-00';
          if (!byMonth[m]) byMonth[m] = { sortKey: sk, items: [] };
          byMonth[m].items.push(g);
        }
        const monthEntries = Object.entries(byMonth).sort((a,b) => b[1].sortKey.localeCompare(a[1].sortKey));

        const header = ['Cliente / Máquina','Período','Processo','Executadas','Canceladas','Capacidade (kg)','Total (kg)'];
        const lines  = [header.map(cell).join(';')];
        let totalGeralKg = 0;

        for (const [month, { items }] of monthEntries) {
          // Cabeçalho do mês
          lines.push(sep(`=== ${month.toUpperCase()} ===`));

          // Ordenar grupos do mês
          const sorted = [...items].sort((a,b) => (b.dateStartRaw||'').localeCompare(a.dateStartRaw||'') || a.clientName.localeCompare(b.clientName));

          for (const g of sorted) {
            // Linha do cliente (destaque)
            lines.push([
              cell(`👤 ${g.clientName}`),
              cell(g.period),
              cell(`${g.rows.length} linha(s)`),
              '', '', '',
              cell(`TOTAL: ${fmtNum(g.totalKg)} kg`),
            ].join(';'));

            // Linhas de máquina/processo
            for (const row of (g.rows || [])) {
              lines.push([
                cell(`   • ${row.machineName}`),
                '',
                cell(row.procName),
                cell(row.executed || 0),
                cell(row.canceled || 0),
                fmtNum(row.capacity),
                fmtNum(row.total),
              ].join(';'));
            }
            totalGeralKg += parseFloat(g.totalKg) || 0;
            // Linha em branco entre grupos
            lines.push(';;;;;;');
          }
        }

        // Rodapé com total geral
        lines.push(sep(`TOTAL GERAL: ${fmtNum(totalGeralKg)} kg`));

        const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url  = URL.createObjectURL(blob);
        const a    = document.createElement('a');
        a.href     = url;
        a.download = `hygicare-relatorio-${new Date().toISOString().slice(0,10)}.csv`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
        toast(`Excel gerado — ${allGroups.length} grupo(s) exportado(s).`, 'success');
      });
    })();

    async function generatePdf(clientId, start, end) {
      const clients   = await dbGetAll_raw('clients');
      const machines  = await dbGetAll_raw('machines');
      const processes = await dbGetAll_raw('processes');
      let   records   = await dbGetAll_raw('records');

      const client = clients.find(c => c.id === clientId);
      if (!client) return toast('Cliente não encontrado', 'error');

      // Filtrar por período — usa date_start nos dois lados para evitar
      // duplicação quando períodos têm a mesma data de fim/início
      if (start) records = records.filter(r => r.date_start && r.date_start >= start);
      if (end)   records = records.filter(r => r.date_start && r.date_start <= end);
      records = records.filter(r => r.client_id === clientId);

      const clientMachines = machines.filter(m => Number(m.client_id) === Number(clientId));
      if (!clientMachines.length) return toast('Este cliente não possui máquinas cadastradas', 'warning');

      const doc = new jspdf.jsPDF('p', 'mm', 'a4');
      const W = 210, margin = 15;
      let firstPage = true;

      for (const machine of clientMachines) {
        if (!firstPage) doc.addPage();
        firstPage = false;

        const procs = processes.filter(p => Number(p.machine_id) === Number(machine.id));
        const recs  = records.filter(r => Number(r.machine_id) === Number(machine.id));
        const rows  = procs.map(p => {
          const recs2    = records.filter(r => Number(r.process_id) === Number(p.id));
          const executed = recs2.reduce((s, x) => s + (x.executed || 0), 0);
          const canceled = recs2.reduce((s, x) => s + (x.canceled || 0), 0);
          const capacity = (p.capacity && p.capacity > 0) ? p.capacity : machine.capacity;
          const total    = recs2.reduce((s, x) => s + (x.total || 0), 0);
          return { name: p.name, executed, canceled, capacity, total };
        });

        // Header PDF
        doc.setFillColor(37, 99, 235);
        doc.rect(0, 0, W, 20, 'F');
        doc.setTextColor(255, 255, 255);
        doc.setFontSize(14); doc.setFont(undefined, 'bold');
        doc.text('HYGICARE LAVANDERIA', margin, 13);
        doc.setFontSize(9); doc.setFont(undefined, 'normal');
        doc.text('Sistema de Gestão de Produção', W - margin, 13, { align: 'right' });

        doc.setTextColor(15, 23, 42);
        let y = 30;
        doc.setFontSize(11); doc.setFont(undefined, 'bold');
        doc.text(`Cliente: ${client.name}`, margin, y); y += 7;
        doc.setFontSize(9); doc.setFont(undefined, 'normal');
        doc.setTextColor(71, 85, 105);
        doc.text(`Cidade: ${client.city || '-'}  |  Vendedor: ${client.seller || '-'}`, margin, y); y += 5;
        doc.text(`Período: ${start || 'Todos'} a ${end || 'Todos'}`, margin, y); y += 5;
        doc.text(`Máquina: ${machine.name} — Capacidade: ${machine.capacity} kg`, margin, y); y += 8;

        // Tabela
        doc.setTextColor(15, 23, 42);
        const cols = [margin, 80, 105, 130, 160];
        doc.setFillColor(241, 245, 249);
        doc.rect(margin, y - 4, W - margin * 2, 8, 'F');
        doc.setFontSize(8); doc.setFont(undefined, 'bold');
        ['Processo', 'Exec.', 'Cancel.', 'Cap.(kg)', 'Total(kg)'].forEach((h, i) => doc.text(h, cols[i], y));
        y += 6;
        doc.setFont(undefined, 'normal');

        let totalGeral = 0;
        rows.forEach(r => {
          if (y > 270) { doc.addPage(); y = 20; }
          doc.text(String(r.name).substring(0, 30), cols[0], y);
          doc.text(String(r.executed), cols[1], y);
          doc.text(String(r.canceled), cols[2], y);
          doc.text(String(r.capacity), cols[3], y);
          doc.text(r.total.toFixed(2), cols[4], y);
          totalGeral += r.total;
          y += 6;
        });

        y += 2;
        doc.setFont(undefined, 'bold');
        doc.text(`TOTAL GERAL: ${totalGeral.toFixed(2)} kg`, W - margin, y, { align: 'right' });

        // Gráfico pizza
        if (rows.some(r => r.total > 0)) {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = 300; canvas.height = 300;
            const ctx = canvas.getContext('2d');
            const colors = ['#2563eb','#10b981','#f59e0b','#ef4444','#8b5cf6','#06b6d4','#f97316'];
            new Chart(ctx, {
              type: 'pie',
              data: {
                labels: rows.map(r => r.name),
                datasets: [{ data: rows.map(r => r.total || 0), backgroundColor: colors }]
              },
              options: { animation: false, plugins: { legend: { position: 'bottom' } } }
            });
            await new Promise(r => setTimeout(r, 600));
            const img = canvas.toDataURL('image/png');
            doc.addImage(img, 'PNG', W / 2, y + 5, 80, 60);
          } catch (e) { console.warn('Chart error:', e); }
        }
      }

      const _ffd = iso => iso ? fmtDate(iso).replace(/\//g, '-') : '';
      const _pStart = _ffd(start), _pEnd = _ffd(end);
      const _period = _pStart && _pEnd && _pStart !== _pEnd ? `${_pStart} a ${_pEnd}` : (_pStart || 'geral');
      const _safeName = client.name.replace(/[/\\:*?"<>|]/g, '').trim();
      doc.save(`RELATÓRIO DE LAVANDERIA - ${_safeName} - ${_period}.pdf`);
      toast('PDF gerado com sucesso!', 'success');
    }

    // =====================================================
    // RENDER INICIAL
    // =====================================================
    await initHomeScreen();
    await renderRecordsList();
    await updateRecipeBadge();

    // Botões de ação rápida na tela Home
    document.querySelectorAll('.home-action-btn[data-nav-to]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const screenId = btn.dataset.navTo;
        show(screenId);
        if (screenId === 'screen-home')      await initHomeScreen();
        if (screenId === 'screen-clients')   { await renderClientsList(); await refreshSellerSelect(); }
        if (screenId === 'screen-charts')    { await refreshChartsFilters(); await renderCharts(); }
        if (screenId === 'screen-vazao')     await initVazaoScreen();
        if (screenId === 'screen-recipes')   await initRecipesScreen();
        if (screenId === 'screen-reports')   await renderRecordsList(getReportFilters());
        if (screenId === 'screen-form') await _initFormScreen();
      });
    });

    // =====================================================
    // GRAFICOS
    // =====================================================
    let _charts = {};
    const CHART_IDS = ['chart-por-mes','chart-kg-cliente','chart-exec-cancel','chart-kg-maquina','chart-por-vendedor','chart-comparativo-mensal'];
    const CHART_COLORS = ['#2563eb','#16a34a','#f59e0b','#7c3aed','#0891b2','#be185d','#ea580c','#dc2626'];
    const _procGroupsFallback = ['#546e7a','#78909c','#90a4ae','#607d8b','#455a64','#37474f'];
    function colorForProcess(name, fi = 0) {
      const upper = (name || '').toUpperCase().trim();
      // Grupos são por cliente — só dá pra aplicar quando o gráfico está
      // filtrado num cliente só (com vários/todos misturados não tem como
      // saber de qual cliente usar os grupos, então cai no hash de sempre)
      const filterClientId = document.getElementById('chart-filter-client')?.value || '';
      const groups = filterClientId ? _procGroupsForClient(filterClientId) : [];
      for (const grp of groups) {
        if ((grp.processes || []).some(p => p.toUpperCase() === upper) || (grp.name||'').toUpperCase().trim() === upper) return grp.color;
      }
      let h = 0;
      for (let i = 0; i < upper.length; i++) h = (h * 31 + upper.charCodeAt(i)) & 0xffffffff;
      return CHART_COLORS[Math.abs(h) % CHART_COLORS.length];
    }

    function _applyChartPresetDates() {
      const preset = document.querySelector('.chart-preset-btn.active')?.dataset?.preset || 'year';
      const now = new Date();
      const yyyy = now.getFullYear();
      const mm   = String(now.getMonth() + 1).padStart(2, '0');
      const ds = document.getElementById('chart-date-start');
      const de = document.getElementById('chart-date-end');
      if (!ds || !de) return;
      // Só preenche se os inputs estiverem vazios (não sobrescreve filtro manual)
      if (ds.value || de.value) return;
      if (preset === 'month') {
        ds.value = de.value = `${yyyy}-${mm}`;
      } else if (preset === '3m') {
        const d = new Date(now); d.setMonth(d.getMonth() - 2);
        ds.value = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
        de.value = `${yyyy}-${mm}`;
      } else if (preset === '6m') {
        const d = new Date(now); d.setMonth(d.getMonth() - 5);
        ds.value = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
        de.value = `${yyyy}-${mm}`;
      } else if (preset === 'year') {
        ds.value = `${yyyy}-01`;
        de.value = `${yyyy}-12`;
      }
    }

    async function refreshChartsFilters() {
      _applyChartPresetDates();
      const clients = await window.getAll('clients');
      const sel = document.getElementById('chart-filter-client');
      if (sel) {
        const cur = sel.value;
        sel.innerHTML = '<option value="">👥 Todos os clientes</option>';
        clients.sort((a,b) => (a.name||'').localeCompare(b.name||''))
               .forEach(c => sel.innerHTML += `<option value="${c.id}">${c.name}</option>`);
        if (cur) sel.value = cur;
        _makeSearchable(sel);
      }
      const selS = document.getElementById('chart-filter-seller');
      if (selS) {
        if (currentUser && currentUser.role === 'vendedor') {
          const sWrap = selS.closest('.ss-wrap') || selS;
          sWrap.style.display = 'none';
        } else if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
          const managed = getManagedSellerNames();
          const cur = selS.value;
          selS.style.display = '';
          selS.innerHTML = '<option value="">👤 Todos os meus vendedores</option>';
          [...managed].sort().forEach(s => {
            const label = s.charAt(0).toUpperCase() + s.slice(1);
            selS.innerHTML += `<option value="${label}">${label}</option>`;
          });
          if (cur) selS.value = cur;
          _makeSearchable(selS);
        } else {
          const allClients = await dbGetAll_raw('clients');
          const cur = selS.value;
          const users = await _originalGetAll('users');
          const sellers = [...new Set([
            ...users.map(u => u.sellerName || u.name).filter(Boolean),
            ...allClients.map(c => c.seller).filter(Boolean)
          ])].sort();
          selS.innerHTML = '<option value="">👤 Todos os vendedores</option>';
          sellers.forEach(s => selS.innerHTML += `<option value="${s}">${s}</option>`);
          if (cur) selS.value = cur;
          _makeSearchable(selS);
        }
      }

      // Filtro por gerente — visível apenas para admin
      const selG = document.getElementById('chart-filter-gerente');
      if (selG) {
        if (!currentUser || currentUser.role !== 'admin') {
          const gWrap = selG.closest('.ss-wrap') || selG;
          gWrap.style.display = 'none';
        } else {
          const users = await _originalGetAll('users');
          const gerentes = users.filter(u => u.role === 'gerente');
          const cur = selG.value;
          selG.innerHTML = '<option value="">👨‍💼 Todos os gerentes</option>' +
            gerentes.sort((a, b) => (a.name||'').localeCompare(b.name||''))
              .map(g => `<option value="${g.id}">${g.name || g.sellerName || g.username}</option>`)
              .join('');
          if (cur) selG.value = cur;
          const gWrap = selG.closest('.ss-wrap') || selG;
          gWrap.style.display = '';
          _makeSearchable(selG);
        }
      }
    }

    function _resetChartCanvases(heights = {}) {
      Object.values(_charts).forEach(c => { try { c.destroy(); } catch(e) {} });
      _charts = {};
      CHART_IDS.forEach(id => {
        const old = document.getElementById(id);
        if (!old) return;
        // remove mensagem "sem dados" deixada por um render anterior sem
        // resultado — old.replaceWith troca só o canvas, não os irmãos, então
        // sem isso ela ficava pendurada mesmo depois do gráfico voltar a ter dados
        let sib = old.nextElementSibling;
        while (sib && sib.classList.contains('chart-empty-msg')) {
          const next = sib.nextElementSibling;
          sib.remove();
          sib = next;
        }
        const nc = document.createElement('canvas');
        nc.id = id;
        nc.height = heights[id] || 220;
        old.replaceWith(nc);
      });
    }

    function _setKpis(totalKg, totalRec, totalClients, cancelPct, mediaMensal) {
      const fmt = v => Math.round(v).toLocaleString('pt-BR'); // número completo (sem abreviar em 'k')
      const el = id => document.getElementById(id);
      if (el('kpi-total-kg'))     el('kpi-total-kg').textContent     = fmt(totalKg) + ' kg';
      if (el('kpi-registros'))    el('kpi-registros').textContent    = totalRec;
      if (el('kpi-clientes'))     el('kpi-clientes').textContent     = totalClients;
      if (el('kpi-cancelamento')) el('kpi-cancelamento').textContent = cancelPct.toFixed(1) + '%';
      if (el('kpi-media-mensal')) el('kpi-media-mensal').textContent = mediaMensal != null ? fmt(mediaMensal) + ' kg' : '—';
    }

    async function renderCharts() {
      await loadChartJs();
      let records  = await dbGetAll_raw('records');
      const clients   = await dbGetAll_raw('clients');
      const machines  = await dbGetAll_raw('machines');
      const processes = await dbGetAll_raw('processes');

      // Filtrar por papel do usuário
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        const myClientIds = new Set(
          clients.filter(c => managed.has((c.seller || '').toLowerCase())).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName || '').toLowerCase();
        const myClientIds = new Set(
          clients.filter(c => (c.seller || '').toLowerCase() === sellerName).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      }

      // Período — inputs de data têm prioridade sobre os presets
      const dateStart = document.getElementById('chart-date-start')?.value || '';
      const dateEnd   = document.getElementById('chart-date-end')?.value || '';
      const now = new Date();
      const yyyy = now.getFullYear();
      const mm   = String(now.getMonth() + 1).padStart(2, '0');
      let filterStart = '', filterEnd = '';
      if (dateStart || dateEnd) {
        filterStart = dateStart;
        filterEnd   = dateEnd;
      } else {
        const activePeriod = document.querySelector('.chart-preset-btn.active')?.dataset?.preset || 'year';
        if (activePeriod === 'month') {
          filterStart = filterEnd = `${yyyy}-${mm}`;
        } else if (activePeriod === '3m') {
          const d3 = new Date(now); d3.setMonth(d3.getMonth() - 2);
          filterStart = `${d3.getFullYear()}-${String(d3.getMonth()+1).padStart(2,'0')}`;
          filterEnd   = `${yyyy}-${mm}`;
        } else if (activePeriod === '6m') {
          const d6 = new Date(now); d6.setMonth(d6.getMonth() - 5);
          filterStart = `${d6.getFullYear()}-${String(d6.getMonth()+1).padStart(2,'0')}`;
          filterEnd   = `${yyyy}-${mm}`;
        } else if (activePeriod === 'year') {
          filterStart = `${yyyy}-01`;
          filterEnd   = `${yyyy}-12`;
        }
      }

      const filterClient  = document.getElementById('chart-filter-client')?.value  || '';
      const filterSeller  = document.getElementById('chart-filter-seller')?.value  || '';
      const filterGerente = document.getElementById('chart-filter-gerente')?.value || '';

      // Aplicar filtros
      if (filterClient) records = records.filter(r => Number(r.client_id) === Number(filterClient));
      if (filterGerente) {
        const allUsers = await _originalGetAll('users');
        const gerente  = allUsers.find(u => String(u.id) === filterGerente);
        if (gerente) {
          const gerenteName    = (gerente.sellerName || gerente.name || '').toLowerCase();
          const gerenteSellers = new Set(
            allUsers.filter(u => (u.manager || '').toLowerCase() === gerenteName)
              .map(u => (u.sellerName || u.name || '').toLowerCase())
          );
          records = records.filter(r => {
            const c = findClientById(r.client_id, clients);
            return gerenteSellers.has((c?.seller || '').toLowerCase());
          });
        }
      }
      if (filterSeller) records = records.filter(r => {
        const c = findClientById(r.client_id, clients);
        return (c?.seller || '') === filterSeller;
      });
      if (filterStart || filterEnd) {
        records = records.filter(r => {
          const m = (r.date_start || '').slice(0, 7);
          if (!m) return false; // sem date_start = excluir do período
          if (filterStart && m < filterStart) return false;
          if (filterEnd   && m > filterEnd)   return false;
          return true;
        });
      }

      // Destruir e recriar canvas
      _resetChartCanvases({ 'chart-por-mes': 160 });

      // KPIs
      const totalKg    = records.reduce((s, r) => s + parseFloat(r.total || 0), 0);
      const totalExec  = records.reduce((s, r) => s + parseFloat(r.executed || 0), 0);
      const totalCanc  = records.reduce((s, r) => s + parseFloat(r.canceled || 0), 0);
      const cancelPct  = (totalExec + totalCanc) > 0 ? (totalCanc / (totalExec + totalCanc)) * 100 : 0;
      const clientsSet = new Set(records.map(r => r.client_id));
      // Média calculada após agrupar por mês (feita abaixo e reutilizada aqui via closure)
      let _mediaMensal = null;
      _setKpis(totalKg, records.length, clientsSet.size, cancelPct, null);

      if (!records.length) {
        CHART_IDS.forEach(id => {
          const el = document.getElementById(id);
          if (el) el.insertAdjacentHTML('afterend',
            `<p class="chart-empty-msg" style="text-align:center;color:#94a3b8;padding:2rem 0;margin:0;font-size:0.85rem">📭 Sem dados para este período</p>`);
        });
        return;
      }

      // ── Gráfico 1: Evolução mensal (linha) ──────────────────
      const porMes = {};
      for (const r of records) {
        const raw = r.date_start || '';
        const key = raw.slice(0, 7);
        if (!key) continue;
        const [_ky, _km] = key.split('-');
        const label = new Date(Number(_ky), Number(_km) - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
        if (!porMes[key]) porMes[key] = { label, kg: 0 };
        porMes[key].kg += parseFloat(r.total || 0);
      }
      const mesSorted = Object.entries(porMes).sort((a,b) => a[0].localeCompare(b[0]));
      // Dividir pelo total de meses do período selecionado, limitado ao mês atual
      const _nowKey = `${yyyy}-${mm}`;
      let _chartPeriodMonths = 0;
      if (filterStart || filterEnd) {
        const _fs = filterStart || (mesSorted[0]?.[0] ?? _nowKey);
        const _fe = filterEnd && filterEnd <= _nowKey ? filterEnd : _nowKey;
        const [fsY, fsM] = _fs.split('-').map(Number);
        const [feY, feM] = _fe.split('-').map(Number);
        _chartPeriodMonths = (feY - fsY) * 12 + (feM - fsM) + 1;
      } else if (mesSorted.length > 0) {
        const [fy, fm] = mesSorted[0][0].split('-').map(Number);
        const [ly, lm] = mesSorted[mesSorted.length - 1][0].split('-').map(Number);
        _chartPeriodMonths = (ly - fy) * 12 + (lm - fm) + 1;
      }
      _mediaMensal = _chartPeriodMonths > 0 ? totalKg / _chartPeriodMonths : 0;
      const _mediaRecords = mesSorted.length > 0 ? totalKg / mesSorted.length : 0;
      // Guardar estado para o toggle de modo de média
      const _fmtM = v => Math.round(v).toLocaleString('pt-BR'); // número completo (sem abreviar em 'k')
      window._chartAvgState = { mediaPeriod: _mediaMensal, mediaRecords: _mediaRecords, mesSorted, fmtM: _fmtM };
      // Resetar toggle para modo padrão (÷ Meses) e atualizar KPI
      document.querySelectorAll('.avg-mode-btn').forEach(b => {
        const on = b.dataset.avg === 'period';
        b.style.background   = on ? '#2563eb' : '#f8fafc';
        b.style.color        = on ? '#fff'     : '#64748b';
        b.style.borderColor  = on ? '#bfdbfe'  : '#e2e8f0';
      });
      const _lblMedia = document.getElementById('kpi-media-label');
      if (_lblMedia) _lblMedia.textContent = 'Média kg/período';
      const _elMedia = document.getElementById('kpi-media-mensal');
      if (_elMedia) _elMedia.textContent = _fmtM(_mediaMensal) + ' kg';
      const ctxM = document.getElementById('chart-por-mes');
      if (ctxM) _charts.porMes = new Chart(ctxM, {
        type: 'line',
        data: {
          labels: mesSorted.map(e => e[1].label),
          datasets: [
            {
              label: 'kg processado',
              data: mesSorted.map(e => +e[1].kg.toFixed(2)),
              borderColor: '#2563eb',
              backgroundColor: 'rgba(37,99,235,0.1)',
              fill: true, tension: 0.4, pointRadius: 4, pointHoverRadius: 6
            },
            {
              label: `Média (${Math.round(_mediaMensal).toLocaleString('pt-BR')} kg/mês)`,
              data: mesSorted.map(() => +_mediaMensal.toFixed(2)),
              borderColor: '#f59e0b',
              borderDash: [6, 3],
              backgroundColor: 'transparent',
              fill: false, tension: 0, pointRadius: 0, pointHoverRadius: 0, borderWidth: 2
            }
          ]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: mesSorted.length > 1, labels: { font: { size: 11 } } },
            tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toLocaleString('pt-BR')} kg` } }
          },
          scales: { y: { beginAtZero: true, ticks: { callback: v => Number(v).toLocaleString('pt-BR') + ' kg' } } }
        }
      });

      // ── Gráfico 2: kg por cliente (barra horizontal) ────────
      const kgCliente = {};
      for (const r of records) {
        const c = findClientById(r.client_id, clients);
        const name = c?.name || `Cliente #${r.client_id}`;
        kgCliente[name] = (kgCliente[name] || 0) + parseFloat(r.total || 0);
      }
      const sortedCli = Object.entries(kgCliente).sort((a,b) => b[1]-a[1]).slice(0, 10);
      const ctxC = document.getElementById('chart-kg-cliente');
      if (ctxC) _charts.kgCliente = new Chart(ctxC, {
        type: 'bar',
        data: {
          labels: sortedCli.map(e => e[0]),
          datasets: [{ label: 'kg', data: sortedCli.map(e => +e[1].toFixed(2)), backgroundColor: CHART_COLORS }]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: ctx => `${Number(ctx.parsed.y).toLocaleString('pt-BR')} kg` } }
          },
          scales: {
            x: { ticks: { maxRotation: 40, minRotation: 40, font: { size: 11 } } },
            y: { beginAtZero: true, ticks: { callback: v => Number(v).toLocaleString('pt-BR') + ' kg' } }
          }
        }
      });

      // ── Gráfico 3: Execução vs Cancelamento por mês (barra agrupada) ──
      const execCancel = {};
      for (const r of records) {
        const key = (r.date_start || '').slice(0, 7);
        if (!key) continue;
        const [_ky, _km] = key.split('-');
        const label = new Date(Number(_ky), Number(_km) - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
        if (!execCancel[key]) execCancel[key] = { label, exec: 0, cancel: 0 };
        execCancel[key].exec   += parseFloat(r.executed || 0) * parseFloat(r.capacity || 0);
        execCancel[key].cancel += parseFloat(r.canceled || 0) * parseFloat(r.capacity || 0);
      }
      const ecSorted = Object.entries(execCancel).sort((a,b) => a[0].localeCompare(b[0]));
      const ctxEC = document.getElementById('chart-exec-cancel');
      if (ctxEC) _charts.execCancel = new Chart(ctxEC, {
        type: 'bar',
        data: {
          labels: ecSorted.map(e => e[1].label),
          datasets: [
            { label: 'Executado (kg)', data: ecSorted.map(e => +e[1].exec.toFixed(2)), backgroundColor: '#16a34a' },
            { label: 'Cancelado (kg)', data: ecSorted.map(e => +e[1].cancel.toFixed(2)), backgroundColor: '#dc2626' }
          ]
        },
        options: {
          responsive: true,
          plugins: { legend: { position: 'bottom' } },
          plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toLocaleString('pt-BR')} kg` } } },
          scales: { x: { stacked: false }, y: { beginAtZero: true, ticks: { callback: v => Number(v).toLocaleString('pt-BR') + ' kg' } } }
        }
      });

      // ── Gráfico 4: kg por processo (doughnut %) ─────────────
      const kgProc = {};
      for (const r of records) {
        const p = processes.find(p => Number(p.id) === Number(r.process_id));
        if (!p) continue;
        kgProc[p.name] = (kgProc[p.name] || 0) + parseFloat(r.total || 0);
      }
      const totalKgProc = Object.values(kgProc).reduce((s, v) => s + v, 0);
      const sortedProc = Object.entries(kgProc).sort((a,b) => b[1]-a[1]).slice(0, 10);
      const ctxMaq = document.getElementById('chart-kg-maquina');
      if (ctxMaq) _charts.kgMaquina = new Chart(ctxMaq, {
        type: 'doughnut',
        data: {
          labels: sortedProc.map(e => e[0]),
          datasets: [{ data: sortedProc.map(e => +e[1].toFixed(2)), backgroundColor: sortedProc.map(([name]) => colorForProcess(name)) }]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { position: 'bottom', labels: { font: { size: 11 } } },
            tooltip: {
              callbacks: {
                label: ctx => {
                  const val = ctx.parsed;
                  const pct = totalKgProc > 0 ? ((val / totalKgProc) * 100).toFixed(1) : 0;
                  return ` ${val.toFixed(2)} kg (${pct}%)`;
                }
              }
            }
          }
        }
      });

      // ── Gráfico 5: kg por máquina (pie) ────────────────────
      const kgMach = {};
      for (const r of records) {
        const m = machines.find(m => Number(m.id) === Number(r.machine_id));
        const name = m?.name || `Máq. #${r.machine_id}`;
        kgMach[name] = (kgMach[name] || 0) + parseFloat(r.total || 0);
      }
      const sortedMach = Object.entries(kgMach).sort((a, b) => b[1] - a[1]);
      const totalKgMach = sortedMach.reduce((s, [, v]) => s + v, 0);
      const ctxV = document.getElementById('chart-por-vendedor');
      if (ctxV) _charts.porVendedor = new Chart(ctxV, {
        type: 'pie',
        data: {
          labels: sortedMach.map(([k]) => k),
          datasets: [{ data: sortedMach.map(([, v]) => +v.toFixed(2)), backgroundColor: CHART_COLORS }]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { position: 'bottom', labels: { font: { size: 11 } } },
            tooltip: {
              callbacks: {
                label: ctx => {
                  const val = ctx.parsed;
                  const pct = totalKgMach > 0 ? ((val / totalKgMach) * 100).toFixed(1) : 0;
                  return ` ${val.toLocaleString('pt-BR', {minimumFractionDigits:2})} kg (${pct}%)`;
                }
              }
            }
          }
        }
      });

      // ── Gráfico 6: Comparativo Mensal por Cliente (barras empilhadas) ───
      const allMonths = [...new Set(records.map(r => (r.date_start || '').slice(0, 7)).filter(Boolean))].sort();
      const cliTotalMap = {};
      for (const r of records) cliTotalMap[r.client_id] = (cliTotalMap[r.client_id] || 0) + parseFloat(r.total || 0);
      const top8 = Object.entries(cliTotalMap).sort((a, b) => b[1] - a[1]).slice(0, 8).map(e => e[0]);
      const compDatasets = top8.map((cid, i) => {
        const c = findClientById(cid, clients);
        return {
          label: c?.name || `#${cid}`,
          data: allMonths.map(ym => records.filter(r => String(r.client_id) === String(cid) && (r.date_start || '').startsWith(ym))
                                            .reduce((s, r) => s + parseFloat(r.total || 0), 0)),
          backgroundColor: CHART_COLORS[i % CHART_COLORS.length] + 'cc',
        };
      });
      const ctxComp = document.getElementById('chart-comparativo-mensal');
      if (ctxComp) _charts.comparativo = new Chart(ctxComp, {
        type: 'bar',
        data: {
          labels: allMonths.map(ym => {
            const [y, m] = ym.split('-');
            return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
          }),
          datasets: compDatasets
        },
        options: { responsive: true, plugins: { legend: { position: 'bottom', labels: { font: { size: 10 }, boxWidth: 12 } } },
          scales: { x: { stacked: true }, y: { stacked: true, ticks: { callback: v => v.toLocaleString('pt-BR') } } } }
      });

    }

    // Preset buttons — aplicam o período e preenchem os inputs de data
    document.querySelectorAll('.chart-preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.chart-preset-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const ds = document.getElementById('chart-date-start');
        const de = document.getElementById('chart-date-end');
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm   = String(now.getMonth() + 1).padStart(2, '0');
        const preset = btn.dataset.preset;
        let start = '', end = '';
        if (preset === 'month') {
          start = end = `${yyyy}-${mm}`;
        } else if (preset === '3m') {
          const d = new Date(now); d.setMonth(d.getMonth() - 2);
          start = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
          end   = `${yyyy}-${mm}`;
        } else if (preset === '6m') {
          const d = new Date(now); d.setMonth(d.getMonth() - 5);
          start = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
          end   = `${yyyy}-${mm}`;
        } else if (preset === 'year') {
          start = `${yyyy}-01`;
          end   = `${yyyy}-12`;
        }
        // Preenche inputs sem disparar listener (value= não dispara change)
        if (ds) ds.value = start;
        if (de) de.value = end;
        renderCharts();
      });
    });

    // Inputs de data — desativam presets e re-renderizam
    ['chart-date-start','chart-date-end'].forEach(id => {
      document.getElementById(id)?.addEventListener('change', () => {
        document.querySelectorAll('.chart-preset-btn').forEach(b => b.classList.remove('active'));
        renderCharts();
      });
    });

    // Filtros de cliente, gerente e vendedor — auto-aplicam
    document.getElementById('chart-filter-client')?.addEventListener('change', () => renderCharts());
    document.getElementById('chart-filter-gerente')?.addEventListener('change', () => renderCharts());
    document.getElementById('chart-filter-seller')?.addEventListener('change', () => renderCharts());

    // Limpar filtros
    document.getElementById('btn-clear-charts')?.addEventListener('click', () => {
      ['chart-filter-client','chart-filter-gerente','chart-filter-seller','chart-date-start','chart-date-end'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        el.value = '';
        // dispara "change" pra sincronizar o campo de busca visível (select
        // vira texto digitável via _makeSearchable) — setar .value sozinho
        // não dispara change nativo, então o nome antigo ficava preso na tela
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
      document.querySelectorAll('.chart-preset-btn').forEach(b => b.classList.remove('active'));
      document.querySelector('[data-preset="year"]')?.classList.add('active');
      _applyChartPresetDates();
      renderCharts();
    });

    // Toggle modo de média (÷ Meses / ÷ Registros)
    document.querySelectorAll('.avg-mode-btn').forEach(btn => {
      btn.addEventListener('click', function() {
        const mode = this.dataset.avg;
        const s = window._chartAvgState;
        if (!s) return;
        const avg = mode === 'records' ? s.mediaRecords : s.mediaPeriod;
        // Atualizar visual dos botões
        document.querySelectorAll('.avg-mode-btn').forEach(b => {
          const on = b.dataset.avg === mode;
          b.style.background  = on ? '#2563eb' : '#f8fafc';
          b.style.color       = on ? '#fff'     : '#64748b';
          b.style.borderColor = on ? '#bfdbfe'  : '#e2e8f0';
        });
        // Atualizar KPI
        const valEl = document.getElementById('kpi-media-mensal');
        const lblEl = document.getElementById('kpi-media-label');
        if (valEl) valEl.textContent = s.fmtM(avg) + ' kg';
        if (lblEl) lblEl.textContent = mode === 'records' ? 'Média kg/mês c/ envio' : 'Média kg/período';
        // Atualizar linha de média no gráfico
        const ch = _charts?.porMes;
        if (ch && ch.data.datasets[1]) {
          ch.data.datasets[1].data  = s.mesSorted.map(() => +avg.toFixed(2));
          ch.data.datasets[1].label = `${mode === 'records' ? 'Média/mês c/ envio' : 'Média/mês'} (${s.fmtM(avg)} kg)`;
          ch.update();
        }
      });
    });

    // Botão Relatório Resumo (nova tela de relatórios PDF)
    document.getElementById('btn-pdf-summary')?.addEventListener('click', () => {
      const s = document.getElementById('pdf-summary-start')?.value || '';
      const e = document.getElementById('pdf-summary-end')?.value   || '';
      const c = document.getElementById('pdf-summary-client')?.value || '';
      _printSummaryReport(s, e, c);
    });

    async function _printSummaryReport(overrideStart, overrideEnd, overrideClient = '') {
      if (!canDo('pdf_report')) return toast('Sem permissão para gerar PDF.', 'error');
      // Abrir janela ANTES dos awaits — mobile bloqueia window.open após async
      const w = window.open('', '_blank');
      if (!w) return toast('Pop-up bloqueado! Permita pop-ups para este site.', 'error');
      w.document.write('<!DOCTYPE html><html><body style="font-family:Arial;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc"><p style="color:#546e7a;font-size:1rem">⏳ Gerando relatório...</p></body></html>');

      let records   = await dbGetAll_raw('records');
      const clients   = await dbGetAll_raw('clients');
      const processes = await dbGetAll_raw('processes');
      const machines  = await dbGetAll_raw('machines');

      // Filtro por papel do usuário
      if (currentUser && (currentUser.role === 'gerente' || currentUser.role === 'consultor')) {
        const managed = getManagedSellerNames();
        const myClientIds = new Set(
          clients.filter(c => managed.has((c.seller || '').toLowerCase())).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      } else if (currentUser && currentUser.role === 'vendedor') {
        const sellerName = (currentUser.sellerName || '').toLowerCase();
        const myClientIds = new Set(
          clients.filter(c => (c.seller || '').toLowerCase() === sellerName).map(c => Number(c.id))
        );
        records = records.filter(r => myClientIds.has(Number(r.client_id)));
      }

      // Período — usa override (tela PDF) ou fallback para filtros de gráficos
      const dateStart = overrideStart || document.getElementById('chart-date-start')?.value || '';
      const dateEnd   = overrideEnd   || document.getElementById('chart-date-end')?.value   || '';
      const now  = new Date();
      const yyyy = now.getFullYear();
      const mm   = String(now.getMonth() + 1).padStart(2, '0');
      let filterStart = '', filterEnd = '';
      if (dateStart || dateEnd) {
        filterStart = dateStart;
        filterEnd   = dateEnd;
      } else {
        const activePeriod = document.querySelector('.chart-preset-btn.active')?.dataset?.preset || 'year';
        if (activePeriod === 'month') {
          filterStart = filterEnd = `${yyyy}-${mm}`;
        } else if (activePeriod === '3m') {
          const d3 = new Date(now); d3.setMonth(d3.getMonth() - 2);
          filterStart = `${d3.getFullYear()}-${String(d3.getMonth()+1).padStart(2,'0')}`;
          filterEnd   = `${yyyy}-${mm}`;
        } else if (activePeriod === '6m') {
          const d6 = new Date(now); d6.setMonth(d6.getMonth() - 5);
          filterStart = `${d6.getFullYear()}-${String(d6.getMonth()+1).padStart(2,'0')}`;
          filterEnd   = `${yyyy}-${mm}`;
        } else if (activePeriod === 'year') {
          filterStart = `${yyyy}-01`;
          filterEnd   = `${yyyy}-12`;
        }
      }

      const filterClient  = overrideClient || document.getElementById('chart-filter-client')?.value  || '';
      const filterSeller  = document.getElementById('chart-filter-seller')?.value  || '';
      const filterGerente = document.getElementById('chart-filter-gerente')?.value || '';

      // Filtros por cliente / gerente / vendedor
      if (filterClient) records = records.filter(r => Number(r.client_id) === Number(filterClient));
      if (filterGerente) {
        const allUsers = await _originalGetAll('users');
        const gerente  = allUsers.find(u => String(u.id) === filterGerente);
        if (gerente) {
          const gerenteName    = (gerente.sellerName || gerente.name || '').toLowerCase();
          const gerenteSellers = new Set(
            allUsers.filter(u => (u.manager || '').toLowerCase() === gerenteName)
              .map(u => (u.sellerName || u.name || '').toLowerCase())
          );
          records = records.filter(r => {
            const c = findClientById(r.client_id, clients);
            return gerenteSellers.has((c?.seller || '').toLowerCase());
          });
        }
      }
      if (filterSeller) records = records.filter(r => {
        const c = findClientById(r.client_id, clients);
        return (c?.seller || '') === filterSeller;
      });

      if (filterStart || filterEnd) {
        // Normaliza para YYYY-MM para comparar com date_start (que é comparado em slice(0,7))
        const fsMonth = filterStart ? filterStart.slice(0, 7) : '';
        const feMonth = filterEnd   ? filterEnd.slice(0, 7)   : '';
        records = records.filter(r => {
          const m = (r.date_start || '').slice(0, 7);
          if (!m) return false;
          if (fsMonth && m < fsMonth) return false;
          if (feMonth && m > feMonth) return false;
          return true;
        });
      }

      // KPIs
      const totalKg    = records.reduce((s, r) => s + parseFloat(r.total    || 0), 0);
      const totalExec  = records.reduce((s, r) => s + parseFloat(r.executed || 0), 0);
      const totalCanc  = records.reduce((s, r) => s + parseFloat(r.canceled || 0), 0);
      const cancelPct  = (totalExec + totalCanc) > 0 ? (totalCanc / (totalExec + totalCanc)) * 100 : 0;
      const clientsSet = new Set(records.map(r => r.client_id));

      // Agregados
      const kgCliente = {};
      for (const r of records) {
        const c = clients.find(cl => Number(cl.id) === Number(r.client_id));
        const name = c?.name || `Cliente #${r.client_id}`;
        if (!kgCliente[name]) kgCliente[name] = { kg: 0, submissoes: new Set() };
        kgCliente[name].kg += parseFloat(r.total || 0);
        kgCliente[name].submissoes.add(`${r.date_start}|${r.date_end}`);
      }
      const byClient = Object.entries(kgCliente)
        .map(([name, c]) => [name, { kg: c.kg, recs: c.submissoes.size }])
        .sort((a, b) => b[1].kg - a[1].kg);

      const kgProcess = {};
      for (const r of records) {
        const p = processes.find(p => Number(p.id) === Number(r.process_id));
        if (!p) continue;
        kgProcess[p.name] = (kgProcess[p.name] || 0) + parseFloat(r.total || 0);
      }
      const byProcess = Object.entries(kgProcess).sort((a, b) => b[1] - a[1]);

      const kgMonth = {};
      for (const r of records) {
        const key = (r.date_start || '').slice(0, 7);
        if (!key) continue;
        const [_ky, _km] = key.split('-');
        const label = new Date(Number(_ky), Number(_km) - 1, 1)
          .toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
        if (!kgMonth[key]) kgMonth[key] = { label, kg: 0 };
        kgMonth[key].kg += parseFloat(r.total || 0);
      }
      const monthsSorted = Object.entries(kgMonth).sort((a, b) => a[0].localeCompare(b[0]));
      // Dividir pelo total de meses do período selecionado, limitado ao mês atual
      const _rptNowKey = `${yyyy}-${mm}`;
      let _periodMonths = 0;
      if (filterStart || filterEnd) {
        const _fs = filterStart || (monthsSorted[0]?.[0] ?? _rptNowKey);
        const _fe = filterEnd && filterEnd <= _rptNowKey ? filterEnd : _rptNowKey;
        const [fsY, fsM] = _fs.split('-').map(Number);
        const [feY, feM] = _fe.split('-').map(Number);
        _periodMonths = (feY - fsY) * 12 + (feM - fsM) + 1;
      } else if (monthsSorted.length > 0) {
        const [fy, fm] = monthsSorted[0][0].split('-').map(Number);
        const [ly, lm] = monthsSorted[monthsSorted.length - 1][0].split('-').map(Number);
        _periodMonths = (ly - fy) * 12 + (lm - fm) + 1;
      }
      const mediaMensal  = _periodMonths      > 0 ? totalKg / _periodMonths      : 0;
      const mediaByDados = monthsSorted.length > 0 ? totalKg / monthsSorted.length : 0;
      // Enumerar todos os meses do período (incluindo sem dados)
      const allMonthKeys = [];
      if (filterStart || filterEnd) {
        const _fs = filterStart || monthsSorted[0]?.[0] || _rptNowKey;
        const _feClamp = filterEnd && filterEnd <= _rptNowKey ? filterEnd : _rptNowKey;
        const [alY, alM] = _fs.split('-').map(Number);
        const [aeY, aeM] = _feClamp.split('-').map(Number);
        let ay = alY, am = alM;
        while (ay < aeY || (ay === aeY && am <= aeM)) {
          allMonthKeys.push(`${ay}-${String(am).padStart(2,'0')}`);
          am++; if (am > 12) { am = 1; ay++; }
        }
      } else {
        monthsSorted.forEach(([k]) => allMonthKeys.push(k));
      }

      const byMonthWithGrowth = allMonthKeys.map((key, i) => {
        const data  = kgMonth[key];
        const [_my, _mm2] = key.split('-');
        const label = new Date(Number(_my), Number(_mm2)-1, 1).toLocaleDateString('pt-BR', { month:'short', year:'numeric' });
        if (!data) return { label, kg: 0, growth: null, semEnvio: true };
        const prevKey = allMonthKeys.slice(0, i).reverse().find(k => kgMonth[k]);
        const prevKg  = prevKey ? kgMonth[prevKey].kg : null;
        const growth  = prevKg && prevKg > 0 ? ((data.kg - prevKg) / prevKg) * 100 : null;
        return { label, kg: data.kg, growth, semEnvio: false };
      });

      // Crescimento: variação do 1º ao último mês com dados no período
      let crescimento = null;
      if (monthsSorted.length >= 2) {
        const firstKg = monthsSorted[0][1].kg;
        const lastKg  = monthsSorted[monthsSorted.length - 1][1].kg;
        if (firstKg > 0) crescimento = ((lastKg - firstKg) / firstKg) * 100;
      }

      // Total de Peças e peso de processos CANCELADO
      const totalPecas = records.reduce((s, r) => s + (Number(r.executed||0) + Number(r.canceled||0)), 0);
      const totalKgCancelado = Object.entries(kgProcess)
        .filter(([name]) => name.toUpperCase().includes('CANCEL'))
        .reduce((s, [, kg]) => s + kg, 0);

      // Totais por máquina
      const kgMachine = {};
      for (const r of records) {
        const mach = machines.find(m => Number(m.id) === Number(r.machine_id));
        if (!mach) continue;
        kgMachine[mach.name] = (kgMachine[mach.name] || 0) + parseFloat(r.total || 0);
      }
      const byMachine = Object.entries(kgMachine).sort((a,b) => b[1]-a[1]);

      // Alertas automáticos
      const alertas = [];
      const _monthsWithData = new Set(monthsSorted.map(([k]) => k));
      const _missingMonths  = allMonthKeys.filter(k => !_monthsWithData.has(k));
      if (_missingMonths.length > 0) {
        const _ml = _missingMonths.map(k => { const [_ay, _am] = k.split('-'); return new Date(Number(_ay),Number(_am)-1,1).toLocaleDateString('pt-BR',{month:'short',year:'numeric'}); });
        alertas.push(`Meses sem envio: ${_ml.join(', ')}`);
      }
      if (cancelPct > 15) alertas.push(`Taxa de cancelamento elevada: ${cancelPct.toFixed(1)}% (acima de 15%)`);
      byMonthWithGrowth.forEach(m => {
        if (!m.semEnvio && m.growth !== null && m.growth < -10)
          alertas.push(`Queda de ${Math.abs(m.growth).toFixed(1)}% em ${m.label}`);
      });

      // Clientes sem atividade no período filtrado
      const activeClientIds = new Set(records.map(r => Number(r.client_id)));
      let allClientsInScope = clients;
      if (filterClient) allClientsInScope = clients.filter(c => Number(c.id) === Number(filterClient));
      else if (filterSeller) allClientsInScope = clients.filter(c => (c.seller || '') === filterSeller);
      const inactiveClients = allClientsInScope
        .filter(c => !activeClientIds.has(Number(c.id)))
        .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      // Labels legíveis para o cabeçalho
      const fmtMonth = m => {
        if (!m) return '';
        const [y, mo] = m.split('-');
        return new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      };
      const periodLabel = filterStart && filterEnd
        ? (filterStart === filterEnd ? fmtMonth(filterStart)
          : `${fmtMonth(filterStart)} a ${fmtMonth(filterEnd)}`)
        : filterStart ? `A partir de ${fmtMonth(filterStart)}`
        : filterEnd   ? `Até ${fmtMonth(filterEnd)}`
        : 'Todos os períodos';
      const clientLabel = filterClient
        ? (clients.find(c => Number(c.id) === Number(filterClient))?.name || 'Cliente selecionado')
        : null;
      const sellerLabel = filterSeller || null;

      const totalSubmissoes = new Set(
        records.map(r => `${r.client_id}|${r.date_start}|${r.date_end}`)
      ).size;

      // Resumo por cidade
      const _kgCity = {};
      for (const r of records) {
        const c = clients.find(cl => Number(cl.id) === Number(r.client_id));
        const city = c?.city?.trim() || '(Sem cidade)';
        if (!_kgCity[city]) _kgCity[city] = { kg: 0, count: 0, clientSet: new Set() };
        _kgCity[city].kg    += parseFloat(r.total) || 0;
        _kgCity[city].count += 1;
        _kgCity[city].clientSet.add(String(r.client_id));
      }
      const byCity = Object.entries(_kgCity)
        .map(([city, v]) => [city, { kg: v.kg, count: v.count, clients: v.clientSet.size }])
        .sort((a, b) => b[1].kg - a[1].kg);

      const html = _buildSummaryHtml({
        periodLabel, clientLabel, sellerLabel,
        totalKg, totalPecas, totalRecords: totalSubmissoes, activeClients: clientsSet.size,
        cancelPct, totalKgCancelado,
        mediaMensal, mediaByDados, crescimento,
        byClient, byProcess, byMachine, byMonthWithGrowth, inactiveClients, byCity,
        allMonths: allMonthKeys, alertas,
        today: new Date().toLocaleDateString('pt-BR')
      });

      w.document.open();
      w.document.write(html.replaceAll('#1a3f5c', getPdfColor()));
      w.document.close();
    }

    function _buildSummaryHtml(d) {
      const esc = s => String(s || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      const fmt = (v, dec = 2) => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: dec, maximumFractionDigits: dec });
      const fmtPct = v => (v >= 0 ? '+' : '') + fmt(v, 1) + '%';

      const mesesComEnvio = (d.byMonthWithGrowth||[]).filter(m => !m.semEnvio).length;
      const totalMeses    = (d.allMonths||[]).length;

      const kpiCards = [];
      kpiCards.push({ label: 'Total Processado', value: `${fmt(d.totalKg)} kg`, color: '#111827' });
      kpiCards.push({ label: 'Total de Peças', value: (d.totalPecas||0).toLocaleString('pt-BR'), color: '#111827' });
      kpiCards.push({
        label: 'Relatórios Enviados',
        html: `${d.totalRecords}${totalMeses > 0 ? ` <span style="font-size:0.62em;color:#6b7280;font-weight:400">(${mesesComEnvio} de ${totalMeses} mes${totalMeses !== 1 ? 'es' : ''})</span>` : ''}`,
        color: '#111827'
      });
      if (d.activeClients !== 1) {
        kpiCards.push({ label: 'Clientes Ativos', value: d.activeClients, color: '#111827' });
      }
      kpiCards.push({
        label: 'Média kg/mês',
        html: `<div style="line-height:1.5">${fmt(d.mediaByDados)} kg <span style="font-size:0.6em;color:#6b7280;font-weight:400">÷ meses c/ envio</span></div><div style="line-height:1.4;font-size:0.82em;color:#9ca3af;margin-top:2px">${fmt(d.mediaMensal)} kg <span style="font-size:0.85em">÷ período</span></div>`,
        color: '#111827'
      });
      kpiCards.push({
        label: 'Taxa de Cancelamento (pedidos)',
        html: `<div>${fmt(d.cancelPct, 1)}%</div>${(d.totalKgCancelado||0) > 0 ? `<div style="font-size:0.62em;color:#6b7280;font-weight:400;margin-top:2px">* process. CANCELADO: ${fmt(d.totalKgCancelado||0)} kg</div>` : ''}`,
        color: d.cancelPct > 10 ? '#c62828' : '#2e7d32'
      });
      if (d.crescimento !== null) {
        kpiCards.push({ label: 'Crescimento (1º→últ. mês)', value: fmtPct(d.crescimento), color: d.crescimento >= 0 ? '#2e7d32' : '#c62828' });
      } else {
        kpiCards.push({ label: 'Crescimento (1º→últ. mês)', value: '—', color: '#546e7a' });
      }

      const kpiHtml = kpiCards.map(k =>
        `<div class="kpi-card"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value" style="color:${k.color}">${k.html || esc(String(k.value))}</div></div>`
      ).join('');

      const clientRows = d.byClient.map(([name, c], i) => {
        const pctKg = d.totalKg > 0 ? (c.kg / d.totalKg * 100).toFixed(1) : '0.0';
        return `<tr><td class="tc">${i+1}</td><td class="tl">${esc(name)}</td><td class="tc">${fmt(c.kg)} kg</td><td class="tc">${c.recs}</td><td class="tc">${pctKg}%</td></tr>`;
      }).join('');

      const procRows = d.byProcess.map(([name, kg], i) => {
        const pctKg = d.totalKg > 0 ? (kg / d.totalKg * 100).toFixed(1) : '0.0';
        return `<tr><td class="tc">${i+1}</td><td class="tl">${esc(name)}</td><td class="tc">${fmt(kg)} kg</td><td class="tc">${pctKg}%</td></tr>`;
      }).join('');

      const machRows = (d.byMachine || []).map(([name, kg], i) => {
        const pctKg = d.totalKg > 0 ? (kg / d.totalKg * 100).toFixed(1) : '0.0';
        return `<tr><td class="tc">${i+1}</td><td class="tl">${esc(name)}</td><td class="tc">${fmt(kg)} kg</td><td class="tc">${pctKg}%</td></tr>`;
      }).join('');

      const monthRows = (d.byMonthWithGrowth||[]).map(m => {
        if (m.semEnvio) {
          return `<tr style="opacity:0.5"><td class="tl">${esc(m.label)}</td><td class="tc" style="color:#9e9e9e;font-style:italic">— sem envio</td><td class="tc">—</td></tr>`;
        }
        const gHtml = m.growth !== null
          ? `<span style="color:${m.growth >= 0 ? '#2e7d32' : '#c62828'};font-weight:bold">${m.growth >= 0 ? '+' : ''}${fmt(m.growth, 1)}%</span>`
          : '—';
        return `<tr><td class="tl">${esc(m.label)}</td><td class="tc">${fmt(m.kg)} kg</td><td class="tc">${gHtml}</td></tr>`;
      }).join('');
      const monthFooter = mesesComEnvio > 1
        ? `<tfoot>
            <tr><td class="tl" style="font-weight:bold;color:#b45309">Média ÷ meses c/ envio</td><td class="tc" style="font-weight:bold;color:#b45309">${fmt(d.mediaByDados)} kg/mês</td><td></td></tr>
            <tr><td class="tl" style="font-weight:bold;color:#374151">Média ÷ período completo</td><td class="tc" style="font-weight:bold;color:#374151">${fmt(d.mediaMensal)} kg/mês</td><td></td></tr>
           </tfoot>`
        : '';

      const cityRows = (d.byCity || []).map(([city, v], i) => {
        const pct = d.totalKg > 0 ? (v.kg / d.totalKg * 100).toFixed(1) : '0.0';
        return `<tr><td class="tc">${i+1}</td><td class="tl">${esc(city)}</td><td class="tc">${v.clients}</td><td class="tc">${fmt(v.kg)} kg</td><td class="tc">${pct}%</td></tr>`;
      }).join('');

      let inactiveSec = '';
      if (d.inactiveClients.length > 0) {
        const chips = d.inactiveClients.map(c =>
          `<span class="inactive-chip">${esc(c.name || '#'+c.id)}</span>`
        ).join('');
        inactiveSec = `<div class="sec"><div class="sec-hd" style="background:#78909c">CLIENTES SEM ATIVIDADE NO PERÍODO (${d.inactiveClients.length})</div><div style="padding:10px 12px;display:flex;flex-wrap:wrap;gap:6px">${chips}</div></div>`;
      }

      const alertasSec = (d.alertas || []).length > 0
        ? `<div class="sec" style="border-color:#fbbf24"><div class="sec-hd" style="background:#d97706">⚠️ ALERTAS AUTOMÁTICOS (${d.alertas.length})</div><ul style="list-style:none;padding:8px 12px;margin:0">${d.alertas.map(a => `<li style="padding:2px 0;font-size:9px;color:#92400e">⚠️ ${esc(a)}</li>`).join('')}</ul></div>`
        : '';

      let filterInfo = `Período: <strong>${esc(d.periodLabel)}</strong>`;
      if (d.clientLabel) filterInfo += ` · Cliente: <strong>${esc(d.clientLabel)}</strong>`;
      if (d.sellerLabel) filterInfo += ` · Vendedor: <strong>${esc(d.sellerLabel)}</strong>`;

      return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Relatório Resumo — ${esc(d.periodLabel)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Arial,sans-serif;font-size:10px;color:#212121;background:#fff}
.hdr{display:flex;align-items:center;background:#1a3f5c;color:#fff;min-height:60px;padding:0 12px;gap:10px;margin-bottom:8px}
.hdr-c{flex:1;text-align:center;line-height:1.4}
.hdr-c h1{font-size:16px;font-weight:bold;color:#fff}
.hdr-info{font-size:9px;color:#d1d5db;margin-top:3px}
.kpi-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px}
.kpi-card{border:1px solid #e5e7eb;border-radius:4px;padding:8px 10px;text-align:center;page-break-inside:avoid;background:#f9fafb}
.kpi-label{font-size:8px;color:#6b7280;text-transform:uppercase;letter-spacing:.4px;margin-bottom:4px}
.kpi-value{font-size:15px;font-weight:bold}
.sec{margin-bottom:8px;border:1px solid #e5e7eb;page-break-inside:avoid}
.sec-hd{background:#1a3f5c;color:#fff;text-align:center;padding:4px;font-size:11px;font-weight:bold;letter-spacing:.4px}
table{width:100%;border-collapse:collapse;font-size:9px}
thead th{background:#f3f4f6;color:#1a3f5c;font-size:9px;font-weight:bold;padding:4px 6px;border:1px solid #e5e7eb;white-space:nowrap}
th.tl,td.tl{text-align:left}
th.tc,td.tc{text-align:center}
tbody tr:nth-child(even) td{background:#f9fafb}
tbody td{padding:3px 6px;border:1px solid #e5e7eb;vertical-align:middle}
tfoot td{background:#f3f4f6;font-weight:bold;padding:3px 6px;border:1px solid #e5e7eb;font-size:9px}
tr{page-break-inside:avoid;break-inside:avoid}thead{display:table-header-group}
.inactive-chip{background:#f3f4f6;border:1px solid #e5e7eb;border-radius:20px;padding:3px 10px;font-size:9px;color:#1a3f5c}
.filter-info{background:#f9fafb;border:1px solid #e5e7eb;border-radius:4px;padding:6px 12px;font-size:9px;color:#6b7280;margin-bottom:8px}
.rpt-footer{margin-top:10px;border-top:2px solid #1a3f5c;padding:7px 0 0;text-align:center;font-size:8px;color:#6b7280;line-height:1.7}
.rpt-footer strong{color:#1a3f5c}
@media print{body{background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}@page{size:A4 portrait;margin:10mm}.sec{page-break-inside:avoid}.action-bar{display:none}}
@media screen{
  .action-bar{position:sticky;top:0;z-index:999;background:#1a3f5c;padding:6px 10px;display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap}
  .action-bar button{padding:5px 12px;border:none;border-radius:6px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}
  .btn-close-rpt{background:#fff;color:#1a3f5c}
  .btn-print-rpt{background:#4caf50;color:#fff}
  .action-bar-label{color:#d1d5db;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
  body{max-width:960px;margin:0 auto;padding:0 8px}
}
@media screen and (max-width:600px){
  .kpi-grid{grid-template-columns:repeat(2,1fr)}
  .kpi-value{font-size:12px}
}
</style>
</head>
<body>
<div class="action-bar">
  <button class="btn-close-rpt" onclick="window.close()">✕ Fechar</button>
  <button class="btn-print-rpt" onclick="window.print()">🖨️ Salvar PDF</button>
  <span class="action-bar-label">Relatório Resumo · ${esc(d.periodLabel)}</span>
</div>
<div class="hdr">
  <div style="flex-shrink:0">${getPdfLogoHtml(true)}</div>
  <div class="hdr-c">
    <h1>RELATÓRIO RESUMO DE LAVANDERIA</h1>
    <div class="hdr-info">${esc(d.periodLabel)} · Gerado em ${esc(d.today)}</div>
  </div>
</div>
<div class="filter-info">${filterInfo}</div>
${alertasSec}
<div class="kpi-grid">${kpiHtml}</div>
<div class="sec">
  <div class="sec-hd">TOTAIS POR CLIENTE</div>
  <table>
    <thead><tr><th class="tc" style="width:28px">#</th><th class="tl">Cliente</th><th class="tc">Total kg</th><th class="tc">Relatórios</th><th class="tc">% Total</th></tr></thead>
    <tbody>${clientRows || '<tr><td colspan="5" class="tc" style="color:#9e9e9e;padding:12px">Sem dados</td></tr>'}</tbody>
    <tfoot><tr><td colspan="2" style="text-align:right">Total:</td><td class="tc">${fmt(d.totalKg)} kg</td><td class="tc">${d.totalRecords}</td><td></td></tr></tfoot>
  </table>
</div>
${d.clientLabel ? `<div class="sec">
  <div class="sec-hd">TOTAIS POR PROCESSO</div>
  <table>
    <thead><tr><th class="tc" style="width:28px">#</th><th class="tl">Processo</th><th class="tc">Total kg</th><th class="tc">% Total</th></tr></thead>
    <tbody>${procRows || '<tr><td colspan="4" class="tc" style="color:#9e9e9e;padding:12px">Sem dados</td></tr>'}</tbody>
  </table>
</div>` : ''}
${(d.clientLabel && (d.byMachine||[]).length > 0) ? `<div class="sec"><div class="sec-hd">TOTAIS POR MÁQUINA</div><table><thead><tr><th class="tc" style="width:28px">#</th><th class="tl">Máquina</th><th class="tc">Total kg</th><th class="tc">% Total</th></tr></thead><tbody>${machRows}</tbody></table></div>` : ''}
<div class="sec">
  <div class="sec-hd">EVOLUÇÃO MENSAL</div>
  <table>
    <thead><tr><th class="tl">Mês</th><th class="tc">Total kg</th><th class="tc">Crescimento m/m</th></tr></thead>
    <tbody>${monthRows || '<tr><td colspan="3" class="tc" style="color:#9e9e9e;padding:12px">Sem dados</td></tr>'}</tbody>
    ${monthFooter}
  </table>
</div>
${(d.byCity || []).length > 1 ? `<div class="sec"><div class="sec-hd">TOTAIS POR CIDADE</div><table><thead><tr><th class="tc" style="width:28px">#</th><th class="tl">Cidade</th><th class="tc">Clientes</th><th class="tc">Total kg</th><th class="tc">% Total</th></tr></thead><tbody>${cityRows}</tbody></table></div>` : ''}
${inactiveSec}
<div class="rpt-footer">${getPdfFooterHtml('Relatório Resumo')}</div>
</body>
</html>`;
    }

    // =====================================================
    // GERENCIAR USUARIOS (admin)
    // =====================================================
    async function renderUsersList(filter) {
      if (filter === undefined) filter = document.getElementById('search-users')?.value || '';
      const users = await dbGetAll_raw('users');
      const countEl = document.getElementById('users-count');
      if (countEl) countEl.textContent = users.length;
      const list = document.getElementById('users-list');
      if (!list) return;

      const q = filter.toLowerCase();
      const filtered = q ? users.filter(u =>
        (u.name||'').toLowerCase().includes(q) ||
        (u.username||'').toLowerCase().includes(q) ||
        (u.role||'').toLowerCase().includes(q)
      ) : users;

      if (!filtered.length) {
        list.innerHTML = '<div class="empty-state">👤 Nenhum usuário encontrado.</div>';
        return;
      }
      const roleLabel = { admin: 'Admin', gerente: 'Gerente', vendedor: 'Vendedor', consultor: 'Consultor', tecnico: 'Técnico', diretor: 'Diretor' };
      const roleClass = { admin: 'role-admin', gerente: 'role-gerente', vendedor: 'role-vendedor', consultor: 'role-consultor', tecnico: 'role-consultor', diretor: 'role-diretor' };
      list.innerHTML = filtered.map(u => {
        const managedBy = u.role === 'vendedor' && u.manager ? `· 👔 ${u.manager}` : '';
        const managedCount = u.role === 'gerente'
          ? users.filter(x => (x.manager || '').toLowerCase() === (u.sellerName || u.name || '').toLowerCase()).length
          : 0;
        const managerInfo = u.role === 'gerente' && managedCount > 0 ? `· 👥 ${managedCount} vendedor(es)` : '';
        const consultorInfo = (u.role === 'consultor' || u.role === 'tecnico') && u.sellers_access
          ? `· 👁️ ${u.sellers_access.split(',').filter(Boolean).length} acesso(s)` : '';
        const _uActive = String(u.active ?? '').toUpperCase() !== 'FALSE' && u.active !== false;
        return `
        <div class="list-item">
          <div class="list-item-content">
            <div class="list-item-name">
              <span class="cx-name">${u.name || u.username}</span>
              <span class="user-chip-role ${roleClass[u.role] || 'role-vendedor'}">${roleLabel[u.role] || u.role}</span>
              <span class="cx-pill ${_uActive ? 'cx-pill--green' : 'cx-pill--gray'}">${_uActive ? '● Ativo' : '○ Inativo'}</span>
            </div>
            <div class="list-item-details cx-meta">
              <span>👤 ${u.username}</span>${u.email ? `<span>📧 ${u.email}</span>` : ''}${managedBy ? `<span>${managedBy.replace(/^· /,'')}</span>` : ''}${managerInfo ? `<span>${managerInfo.replace(/^· /,'')}</span>` : ''}${consultorInfo ? `<span>${consultorInfo.replace(/^· /,'')}</span>` : ''}
            </div>
          </div>
          <div class="list-item-actions">
            <button class="btn-edit" onclick="window._editUser(${u.id})">✏️ Editar</button>
            ${u.username !== currentUser?.username
              ? `<button class="btn-delete" title="Excluir usuário" aria-label="Excluir usuário" onclick="window._deleteUser(${u.id}, '${u.username}', this)">🗑️</button>`
              : '<span class="cx-you">(você)</span>'}
          </div>
        </div>`;
      }).join('');
    }

    document.getElementById('search-users')?.addEventListener('input', e =>
      renderUsersList(e.target.value));

    async function populateManagerSelect(selectedManager = '') {
      const sel = document.getElementById('user-manager');
      if (!sel) return;
      const allUsers = await dbGetAll_raw('users');
      const managers = allUsers.filter(u => u.role === 'gerente');
      sel.innerHTML = '<option value="">-- Sem gerente --</option>';
      managers.forEach(m => {
        sel.innerHTML += `<option value="${m.sellerName || m.name}" ${(m.sellerName || m.name) === selectedManager ? 'selected' : ''}>${m.name}</option>`;
      });
    }

    function toggleManagerRow(role) {
      const row = document.getElementById('user-manager-row');
      if (row) row.style.display = role === 'vendedor' ? '' : 'none';
      const sellersRow = document.getElementById('user-sellers-row');
      if (sellersRow) {
        const canScope = role === 'consultor' || role === 'tecnico';
        sellersRow.style.display = canScope ? '' : 'none';
        if (canScope) populateSellersCheckboxes();
      }
    }

    async function populateSellersCheckboxes(selectedAccess = '') {
      const container = document.getElementById('user-sellers-checkboxes');
      if (!container) return;
      const allUsers = await dbGetAll_raw('users');
      const sellers = allUsers.filter(u => u.role === 'vendedor' || u.role === 'gerente');
      const selectedSet = new Set(selectedAccess.split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
      if (!sellers.length) {
        container.innerHTML = '<span style="color:#94a3b8;font-size:0.84rem">Nenhum vendedor cadastrado</span>';
        return;
      }
      const gerentes  = sellers.filter(u => u.role === 'gerente');
      const vendedores = sellers.filter(u => u.role === 'vendedor');
      const mkChk = s => {
        const name = s.sellerName || s.name || '';
        const checked = selectedSet.has(name.toLowerCase()) ? 'checked' : '';
        const tag = s.role === 'gerente' ? ' <span style="font-size:0.7em;color:#1a3f5c;font-weight:700">(gerente)</span>' : '';
        return `<label class="perm-check"><input type="checkbox" name="seller_access" value="${name}" ${checked} /> ${name}${tag}</label>`;
      };
      container.innerHTML =
        (gerentes.length  ? `<div style="font-size:0.72rem;color:#6b7280;font-weight:600;margin:4px 0 2px;width:100%">GERENTES</div>${gerentes.map(mkChk).join('')}` : '') +
        (vendedores.length ? `<div style="font-size:0.72rem;color:#6b7280;font-weight:600;margin:4px 0 2px;width:100%">VENDEDORES</div>${vendedores.map(mkChk).join('')}` : '');
    }

    document.getElementById('user-role')?.addEventListener('change', e => toggleManagerRow(e.target.value));

    // Abrir modal novo usuário
    document.getElementById('btn-new-user')?.addEventListener('click', async () => {
      document.getElementById('edit-user-id').value = '';
      document.getElementById('modal-user-title').textContent = '👤 Novo Usuário';
      document.getElementById('form-user').reset();
      document.getElementById('user-password').required = true;
      toggleManagerRow(document.getElementById('user-role')?.value || 'vendedor');
      await populateManagerSelect();
      document.getElementById('modal-user').classList.remove('hidden');
    });
    document.getElementById('modal-user-close')?.addEventListener('click', () =>
      document.getElementById('modal-user').classList.add('hidden'));
    document.getElementById('modal-user-cancel')?.addEventListener('click', () =>
      document.getElementById('modal-user').classList.add('hidden'));

    // Editar usuário
    window._editUser = async function(id) {
      const users = await dbGetAll_raw('users');
      const u = users.find(u => Number(u.id) === Number(id));
      if (!u) return;
      document.getElementById('edit-user-id').value = u.id;
      document.getElementById('modal-user-title').textContent = '✏️ Editar Usuário';
      document.getElementById('user-name').value     = u.name || '';
      document.getElementById('user-username').value = u.username || '';
      document.getElementById('user-role').value     = u.role || 'vendedor';
      document.getElementById('user-email').value    = u.email || '';
      document.getElementById('user-password').value = '';
      document.getElementById('user-password').required = false;
      document.getElementById('user-pin').value = u.pin || '';
      toggleManagerRow(u.role || 'vendedor');
      await populateManagerSelect(u.manager || '');
      if (u.role === 'consultor' || u.role === 'tecnico') await populateSellersCheckboxes(u.sellers_access || '');
      // Restaurar checkboxes de permissão
      const savedPerms = new Set((u.permissions || '').split(',').map(s => s.trim()).filter(Boolean));
      SCREEN_PERM_KEYS.forEach(k => {
        const el = document.querySelector(`input[name="perm_${k}"]`);
        if (el) el.checked = !u.permissions || savedPerms.has(k);
      });
      const hasAnyAction = [...savedPerms].some(p => ACTION_KEYS.has(p));
      [...ACTION_KEYS].forEach(k => {
        const el = document.querySelector(`input[name="perm_${k}"]`);
        if (el) el.checked = !u.permissions || !hasAnyAction || savedPerms.has(k);
      });
      document.getElementById('modal-user').classList.remove('hidden');
    };

    // Excluir usuário
    window._deleteUser = async function(id, username, el) {
      const allUsers = await dbGetAll_raw('users');
      const allClients = await dbGetAll_raw('clients');
      const targetUser = allUsers.find(u => u.id === id);
      if (targetUser) {
        const tName = (targetUser.sellerName || targetUser.name || '').toLowerCase();
        const hasManaged = allUsers.some(u => (u.manager || '').toLowerCase() === tName);
        if (hasManaged) return toast('Não é possível excluir: este usuário gerencia vendedores no sistema.', 'error', 4000);
        const hasClients = allClients.some(c => (c.seller || '').toLowerCase() === tName);
        if (hasClients) return toast('Não é possível excluir: este usuário possui clientes vinculados.', 'error', 4000);
      }
      if (!confirm(`Excluir o usuário "${username}"? Esta ação não pode ser desfeita.`)) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      showOverlay('Excluindo usuário...');
      try {
        await dbDelete('users', id);
        const ok = await deleteSheetDB(SHEETS.USERS, id);
        toast(ok ? 'Usuário excluído!' : 'Usuário excluído localmente', ok ? 'success' : 'warning');
        await renderUsersList();
        refreshSellerSelect();
      } finally { hideOverlay(); }
    };

    // Salvar usuário (criar/editar)
    document.getElementById('form-user')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const editId = document.getElementById('edit-user-id').value;
      const name     = document.getElementById('user-name').value.trim();
      const username = document.getElementById('user-username').value.trim().toLowerCase();
      const role     = document.getElementById('user-role').value;
      const email    = document.getElementById('user-email').value.trim();
      const password = document.getElementById('user-password').value;
      const pin      = (document.getElementById('user-pin').value || '').trim();
      const manager  = role === 'vendedor' ? (document.getElementById('user-manager')?.value || '') : '';
      const sellers_access = (role === 'consultor' || role === 'tecnico')
        ? Array.from(document.querySelectorAll('input[name="seller_access"]:checked')).map(el => el.value).join(',')
        : '';
      const permissions = role === 'admin' ? '' :
        [...SCREEN_PERM_KEYS, ...ACTION_KEYS].filter(k => document.querySelector(`input[name="perm_${k}"]`)?.checked).join(',');

      if (!name || !username) return toast('Preencha nome e usuário', 'warning');
      if (pin && !/^\d{4}$/.test(pin)) return toast('O PIN deve ter exatamente 4 dígitos.', 'warning');

      // Verificar duplicata de username
      const allUsers = await dbGetAll_raw('users');
      const dup = allUsers.find(u => u.username === username && Number(u.id) !== Number(editId));
      if (dup) return toast(`Usuário "${username}" já existe`, 'error');
      if (pin) {
        const pinDup = allUsers.find(u => String(u.pin || '') === pin && Number(u.id) !== Number(editId));
        if (pinDup) return toast(`O PIN ${pin} já está em uso por "${pinDup.username}".`, 'error');
      }

      const submitBtnUser = document.getElementById('form-user')?.querySelector('button[type="submit"]');
      setSaving(true, submitBtnUser);
      try {
        if (editId) {
          const existing = allUsers.find(u => Number(u.id) === Number(editId));
          const updated = { ...existing, name, username, role, email, sellerName: name, manager, permissions, sellers_access, pin };
          if (password) updated.password = password;
          await dbPut('users', updated);
          const ok = await patchSheetDB(SHEETS.USERS, updated.id, updated);
          toast(ok ? 'Usuário atualizado e sincronizado!' : 'Usuário atualizado localmente', ok ? 'success' : 'warning');
        } else {
          if (!password) { setSaving(false, submitBtnUser); return toast('Informe uma senha', 'warning'); }
          const data = { name, username, password, pin, role, email, active: 'TRUE', sellerName: name, manager, permissions, sellers_access, created_at: new Date().toISOString() };
          const id = await dbAdd('users', data);
          data.id = id;
          await postToSheetDB(SHEETS.USERS, data);
          toast('Usuário criado!', 'success');
        }

        document.getElementById('modal-user').classList.add('hidden');
        await renderUsersList();
        refreshSellerSelect();
        const updatedList = await dbGetAll_raw('users');
        localStorage.setItem('hygicare_users', JSON.stringify(updatedList));
        updatedList.forEach(du => {
          if (!du.username) return;
          const idx = window.USERS.findIndex(u => u.username === du.username);
          const mapped = { username: du.username, password: du.password,
            role: du.role || 'vendedor', name: du.name, sellerName: du.name,
            manager: du.manager || '', permissions: du.permissions || '',
            sellers_access: du.sellers_access || '' };
          if (idx >= 0) window.USERS[idx] = mapped; else window.USERS.push(mapped);
        });
      } catch(err) {
        toast('Erro ao salvar usuário: ' + err.message, 'error');
      } finally {
        setSaving(false, submitBtnUser);
      }
    });

    // =====================================================
    // EDITAR / EXCLUIR REGISTROS
    // =====================================================
    window._editRecord = async function(safeKey) {
      if (!canDo('edit_record')) return toast('Sem permissão para editar registros.', 'error');
      const g = _recordGroups?.[safeKey];
      if (!g) return toast('Registro não encontrado', 'error');
      _editingRecord = { safeKey, ...g };
      show('screen-form');
      await _initFormScreen();
    };

    window._deleteRecord = async function(safeKey, el) {
      // Ação destrutiva: exige admin OU permissão explícita (sem backward compat)
      const _hasDeletePerm = currentUser?.role === 'admin' ||
        (currentUser?.permissions || '').split(',').map(s => s.trim()).includes('delete_record');
      if (!_hasDeletePerm) return toast('Sem permissão para excluir registros.', 'warning');
      const gPreview = _recordGroups?.[safeKey];
      const confirmMsg = gPreview
        ? `Excluir registros de\n"${gPreview.clientName}" — ${gPreview.period}?\n\nEsta ação não pode ser desfeita.`
        : 'Excluir este grupo de registros? Esta ação não pode ser desfeita.';
      if (!await confirmAction(confirmMsg, '🗑️ Excluir', true)) return;
      if (el) { el.disabled = true; el.textContent = '⏳ Excluindo...'; }
      const g = _recordGroups?.[safeKey];
      if (!g) return;
      const all = await dbGetAll_raw('records');
      const [ds, de] = (g.period || '').split(' → ');

      const toDelete = all.filter(r =>
        Number(r.client_id) === Number(g.clientId) &&
        fmtDate(r.date_start) === ds &&
        fmtDate(r.date_end)   === de
      );

      if (!toDelete.length) return toast('Nenhum registro encontrado para excluir', 'warning');

      let sheetOk = 0;
      for (const r of toDelete) {
        await dbDelete('records', r.id);
        const ok = await deleteSheetDB(SHEETS.RECORDS, r.id);
        if (ok) sheetOk++;
      }
      const syncMsg = sheetOk === toDelete.length ? '✅ excluídos localmente e na planilha' : `⚠️ ${sheetOk}/${toDelete.length} removidos da planilha (restantes só local)`;
      toast(`${toDelete.length} registro(s) ${syncMsg}`, sheetOk === toDelete.length ? 'success' : 'warning', 5000);
      await renderRecordsList();
    };

    // Excluir uma linha individual de registro
    window._deleteRowRecord = async function(recordId, el) {
      if (currentUser?.role !== 'admin') return toast('Apenas administradores podem excluir linhas.', 'warning');
      if (!await confirmAction('Excluir esta linha de registro?\n\nEsta ação não pode ser desfeita.', '🗑️ Excluir', true)) return;
      if (el) { el.disabled = true; el.textContent = '⏳'; }
      await dbDelete('records', recordId);
      const ok = await deleteSheetDB(SHEETS.RECORDS, recordId);
      toast(ok ? 'Linha excluída localmente e na planilha.' : 'Linha excluída localmente (falha na planilha).', ok ? 'success' : 'warning', 4000);
      await renderRecordsList();
    };

    // Fechar modal
    document.getElementById('modal-edit-record-close').addEventListener('click', () =>
      document.getElementById('modal-edit-record').classList.add('hidden'));
    document.getElementById('modal-edit-record-cancel').addEventListener('click', () =>
      document.getElementById('modal-edit-record').classList.add('hidden'));

    // Salvar edição
    document.getElementById('form-edit-record').addEventListener('submit', async e => {
      e.preventDefault();
      if (_saving) return;
      const safeKey = document.getElementById('edit-record-key').value;
      const g = _recordGroups?.[safeKey];
      if (!g) return;
      const newDs = document.getElementById('edit-record-date-start').value;
      const newDe = document.getElementById('edit-record-date-end').value;
      const all = await dbGetAll_raw('records');
      const [ds, de] = (g.period || '').split(' → ');

      const btn = document.getElementById('form-edit-record').querySelector('button[type="submit"]');
      setSaving(true, btn, '⏳ Salvando...');

      let i = 0;
      let patchOk = 0;
      const toEdit = all.filter(r =>
        Number(r.client_id) === Number(g.clientId) &&
        fmtDate(r.date_start) === ds &&
        fmtDate(r.date_end)   === de
      );

      try {
        for (const r of toEdit) {
          const exec  = parseFloat(document.getElementById(`edit-row-exec-${i}`)?.value ?? r.executed);
          const canc  = parseFloat(document.getElementById(`edit-row-canc-${i}`)?.value ?? r.canceled);
          const cap   = parseFloat(r.capacity || 0);
          const total = (exec + canc) * cap;
          const updated = { ...r, date_start: newDs, date_end: newDe, executed: exec, canceled: canc, total };
          await dbPut('records', updated);
          const ok = await patchSheetDB(SHEETS.RECORDS, r.id, updated);
          if (ok) patchOk++;
          i++;
        }

        const syncMsg = patchOk === toEdit.length
          ? '✅ Registro atualizado e sincronizado!'
          : `⚠️ Atualizado localmente (${patchOk}/${toEdit.length} sincronizados na planilha)`;
        document.getElementById('modal-edit-record').classList.add('hidden');
        toast(syncMsg, patchOk === toEdit.length ? 'success' : 'warning', 5000);
        await renderRecordsList();
        notifyEmail('edicao_registro', { clientName: g.clientName, period: `${newDs} → ${newDe}` });
      } catch(err) {
        toast('Erro ao salvar edição: ' + err.message, 'error');
      } finally {
        setSaving(false, btn);
      }
    });

    // =====================================================
    // NOTIFICAÇÃO POR E-MAIL (mailto)
    // =====================================================
    function notifyEmail(tipo, dados = {}) {
      const adminEmail = localStorage.getItem('hygicare_cfg_notify_email') || '';
      if (!adminEmail) return; // sem e-mail configurado, não exibe nada
      let subject = '', body = '';
      if (tipo === 'edicao_registro') {
        subject = `[Hygicare] Registro editado — ${dados.clientName}`;
        body = `Olá,\n\nUm registro foi editado no sistema.\n\nCliente: ${dados.clientName}\nPeríodo: ${dados.period}\nUsuário: ${currentUser?.name}\nData: ${new Date().toLocaleString('pt-BR')}\n\nAcesse o sistema para mais detalhes.`;
      } else if (tipo === 'novo_relatorio') {
        subject = `[Hygicare] Novo relatório gerado — ${dados.clientName}`;
        body = `Olá,\n\nUm novo relatório foi gerado.\n\nCliente: ${dados.clientName}\nPeríodo: ${dados.period}\nUsuário: ${currentUser?.name}\nData: ${new Date().toLocaleString('pt-BR')}`;
      } else if (tipo === 'nova_maquina') {
        subject = `[Hygicare] Nova máquina cadastrada — ${dados.name}`;
        body = `Olá,\n\nUma nova máquina foi cadastrada.\n\nMáquina: ${dados.name}\nCliente: ${dados.clientName}\nUsuário: ${currentUser?.name}\nData: ${new Date().toLocaleString('pt-BR')}`;
      } else if (tipo === 'novo_processo') {
        subject = `[Hygicare] Novo processo cadastrado — ${dados.name}`;
        body = `Olá,\n\nUm novo processo foi cadastrado.\n\nProcesso: ${dados.name}\nMáquina: ${dados.machineName}\nUsuário: ${currentUser?.name}\nData: ${new Date().toLocaleString('pt-BR')}`;
      } else if (tipo === 'nova_vazao') {
        subject = `[Hygicare] Leitura de vazão registrada — ${dados.clientName}`;
        body = `Olá,\n\nUma leitura de vazão foi salva no sistema.\n\nCliente: ${dados.clientName}\nData: ${dados.date}\nLeituras: ${dados.count} resultado(s)\nUsuário: ${currentUser?.name}\nRegistrado em: ${new Date().toLocaleString('pt-BR')}`;
      }
      if (!subject) return;
      // Mostrar toast com link mailto
      const mailto = `mailto:${adminEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      const id = 'email-toast-' + Date.now();
      const container = document.getElementById('toast-container');
      const el = document.createElement('div');
      el.className = 'toast toast-info';
      el.id = id;
      el.innerHTML = `📧 <strong>Notificar por e-mail?</strong> <a href="${mailto}" style="color:#fff;text-decoration:underline;margin-left:8px" target="_blank">Abrir e-mail</a> <button onclick="document.getElementById('${id}').remove()" style="margin-left:8px;background:none;border:none;color:#fff;cursor:pointer;font-size:1rem">✕</button>`;
      container.appendChild(el);
      setTimeout(() => el.remove(), 12000);
    }
    window.notifyEmail = notifyEmail;

    // Auto-sync no login: sincroniza users primeiro (permissões imediatas), depois tudo
    if (localStorage.getItem('_autoSync')) {
      localStorage.removeItem('_autoSync');
      setTimeout(async () => {
        toast('Atualizando permissões...', 'info', 2000);
        await doRefresh('users', true);   // permissões aplicadas em segundos
        doRefresh('all', true);           // resto dos dados em background
        // Pré-carrega filtros financeiros silenciosamente (sem navegar)
        setTimeout(() => refreshFinanceiroFilters().catch(() => {}), 3000);
        setTimeout(() => _maybeCheckEquipAlerts(), 4000);
        setTimeout(() => _syncPendingEquip().catch(() => {}), 5000);
      }, 400);
    } else {
      // App abrindo sem sync: pré-carrega filtros do financeiro do IDB local
      setTimeout(() => refreshFinanceiroFilters().catch(() => {}), 1500);
      setTimeout(() => _maybeCheckEquipAlerts(), 2000);
    }

    // ── Persistência de filtros entre navegações ──────────────────────────────
    // Salva o valor de cada campo de filtro no localStorage e restaura ao iniciar.
    // As render functions já leem do DOM, então basta ter o valor restaurado.
    const _FILTER_IDS = [
      'search-clients',
      'search-machines',        'filter-machine-client',
      'search-processes',       'filter-process-machine',
      'search-records',         'filter-month-year',     'filter-seller-records',
      'search-users',
      'recipe-filter-client',   'recipe-search',
      'note-filter-client',     'note-filter-type',
    ];
    _FILTER_IDS.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      const saved = localStorage.getItem(`hc_f_${id}`);
      if (saved !== null) el.value = saved;
      const _persist = () => localStorage.setItem(`hc_f_${id}`, el.value);
      el.addEventListener('input',  _persist);
      el.addEventListener('change', _persist);
    });

    // =====================================================
    // MÓDULO FINANCEIRO (admin)
    // =====================================================

    // Retorna registros financeiros filtrados pelo usuário logado (igual ao window.getAll para clientes)
    async function _getFinRows() {
      const all = await dbGetAll_raw('financeiro');
      if (!currentUser || currentUser.role === 'admin' || currentUser.role === 'diretor') return all;
      const allowed = new Set((await window.getAll('clients')).map(c => String(c.id)));
      return all.filter(r => allowed.has(String(r.client_id)));
    }

    let _finInitialized = false;

    async function initFinanceiroScreen() {
      if (!_finInitialized) {
        _finInitialized = true;

        // Delegação única no container — mais robusto que forEach em cada botão
        document.getElementById('fin-tabs').addEventListener('click', e => {
          const btn = e.target.closest('[data-fin-tab]');
          if (!btn) return;
          _switchFinTab(btn.dataset.finTab);
        });

        // Delegação no container da lista para collapse/expand sem inline onclick
        document.getElementById('fin-data-view').addEventListener('click', e => {
          const header = e.target.closest('[data-collapse-target]');
          if (!header) return;
          const el = document.getElementById(header.dataset.collapseTarget);
          if (!el) return;
          el.classList.toggle('fin-collapsed');
          const arrow = header.querySelector('.fv-arrow');
          if (arrow) arrow.textContent = el.classList.contains('fin-collapsed') ? '▶' : '▼';
        });

        const dropZone = document.getElementById('fin-drop-zone');
        const fileInput = document.getElementById('fin-file-input');
        dropZone.addEventListener('click', () => fileInput.click());
        dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.style.background = 'var(--hover,#f1f5f9)'; });
        dropZone.addEventListener('dragleave', () => { dropZone.style.background = ''; });
        dropZone.addEventListener('drop', e => { e.preventDefault(); dropZone.style.background = ''; if (e.dataTransfer.files.length) processFinanceiroFiles(Array.from(e.dataTransfer.files)); });
        fileInput.addEventListener('change', e => { if (e.target.files.length) processFinanceiroFiles(Array.from(e.target.files)); fileInput.value = ''; });

        document.getElementById('btn-fin-email').addEventListener('click', sendFinanceiroEmail);

        document.getElementById('btn-fin-cancel').addEventListener('click', () => {
          document.getElementById('fin-preview').classList.add('hidden');
          window._finPendingRows = null;
        });
        document.getElementById('btn-fin-save').addEventListener('click', saveFinanceiroRows);

        document.getElementById('fin-clear-filters')?.addEventListener('click', () => {
          ['fin-filter-month', 'fin-filter-client', 'fin-filter-subgrupo'].forEach(id => {
            const el = document.getElementById(id);
            if (el) { el.value = ''; el.dispatchEvent(new Event('change')); }
          });
          // Limpa também o campo de busca do _makeSearchable se existir
          const ssInput = document.querySelector('#fin-tab-view .ss-input');
          if (ssInput) ssInput.value = '';
          renderFinanceiroView();
        });
      }
      await refreshFinanceiroFilters();
      // Se há dados e usuário ainda está na aba Importar, vai direto para Dados
      const activeTab = document.querySelector('#fin-tabs .qf-btn.active')?.dataset?.finTab;
      const hasData = (await dbGetAll_raw('financeiro')).length > 0;
      if (hasData && activeTab === 'upload') {
        _switchFinTab('view');
      } else {
        if (activeTab === 'view')          await renderFinanceiroView();
        else if (activeTab === 'cross')    await renderFinanceiroCruzamento();
        else if (activeTab === 'evolucao') await renderFinanceiroEvolucao();
        else if (activeTab === 'ranking')  await renderFinanceiroRanking();
      }
    }

    function _switchFinTab(tab) {
      const FIN_TABS = ['upload', 'view', 'cross', 'evolucao', 'ranking'];
      document.querySelectorAll('#fin-tabs [data-fin-tab]').forEach(b => b.classList.toggle('active', b.dataset.finTab === tab));
      FIN_TABS.forEach(t => document.getElementById('fin-tab-' + t)?.classList.toggle('hidden', t !== tab));
      if (tab === 'view')          renderFinanceiroView().catch(e => console.error('fin-view:', e));
      else if (tab === 'cross')    renderFinanceiroCruzamento().catch(e => console.error('fin-cross:', e));
      else if (tab === 'evolucao') renderFinanceiroEvolucao().catch(e => console.error('fin-evol:', e));
      else if (tab === 'ranking')  renderFinanceiroRanking().catch(e => console.error('fin-rank:', e));
    }

    async function processFinanceiroFiles(files) {
      if (files.length === 1) { await processFinanceiroFile(files[0]); return; }
      // Múltiplos arquivos: processa sequencialmente e acumula resultado
      showOverlay('Lendo ' + files.length + ' arquivos...');
      const clients = await dbGetAll_raw('clients');
      const clientByCod = {};
      clients.forEach(c => { if (c.cod_financeiro) clientByCod[String(c.cod_financeiro).trim()] = c; });
      const allMatched = [], allUnmatched = new Set();
      for (const file of files) {
        try {
          const buf = await file.arrayBuffer();
          const wb  = XLSX.read(buf, { type: 'array' });
          const ws  = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
          if (!rows.length) continue;
          const keys = Object.keys(rows[0]);
          const colCod   = keys.find(k => /^cod[\.\s]*$/i.test(k.trim()));
          const colValor = keys.find(k => /r[s$][\s_]*total[\s_]*venda/i.test(k) || /total[\s_]*venda/i.test(k));
          const colSub   = keys.find(k => /sub[\s_]*grupo/i.test(k));
          const colDate  = keys.find(k => /^data|date|emis/i.test(k.trim()));
          if (!colCod || !colValor || !colSub) continue;
          let detectedMonth = null;
          if (colDate) {
            for (const r of rows) {
              const v = r[colDate];
              if (!v) continue;
              if (typeof v === 'number') { const d = XLSX.SSF.parse_date_code(v); if (d) { detectedMonth = d.y + '-' + String(d.m).padStart(2,'0'); break; } }
              else { const mt = String(v).match(/(\d{4})[\/\-](\d{2})|(\d{2})[\/\-](\d{2})[\/\-](\d{4})/); if (mt) { detectedMonth = mt[1] ? mt[1]+'-'+mt[2] : mt[5]+'-'+mt[4]; break; } }
            }
          }
          if (!detectedMonth) { const now = new Date(); detectedMonth = now.getFullYear()+'-'+String(now.getMonth()+1).padStart(2,'0'); }
          const grouped = {};
          for (const r of rows) {
            const cod = String(r[colCod]||'').trim();
            const sub = String(r[colSub]||'').trim();
            const val = parseFloat(String(r[colValor]).replace(',','.')) || 0;
            if (!cod || !sub || !val || !/lavanderia/i.test(sub)) continue;
            const key = cod+'|'+sub;
            if (!grouped[key]) grouped[key] = { cod_financeiro: cod, sub_grupo: sub, total_venda: 0 };
            grouped[key].total_venda += val;
          }
          for (const g of Object.values(grouped)) {
            const client = clientByCod[g.cod_financeiro];
            if (client) allMatched.push({ ...g, client_id: client.id, client_name: client.name, month: detectedMonth });
            else allUnmatched.add(g.cod_financeiro);
          }
        } catch(e) { console.warn('Erro ao ler arquivo:', file.name, e); }
      }
      hideOverlay();
      if (!allMatched.length) { toast('Nenhum dado válido encontrado nos ' + files.length + ' arquivos.', 'error'); return; }
      window._finPendingRows = allMatched;
      _renderFinanceiroPreview(allMatched, [...allUnmatched], files.length + ' arquivos');
    }

    async function processFinanceiroFile(file) {
      if (typeof XLSX === 'undefined') { toast('Biblioteca Excel não carregada.', 'error'); return; }
      showOverlay('Lendo arquivo...');
      try {
        const buf = await file.arrayBuffer();
        const wb  = XLSX.read(buf, { type: 'array' });
        const ws  = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
        if (!rows.length) { toast('Planilha vazia ou inválida.', 'error'); return; }

        const keys = Object.keys(rows[0]);
        const colCod    = keys.find(k => /^cod[\.\s]*$/i.test(k.trim()));
        const colValor  = keys.find(k => /r[s$][\s_]*total[\s_]*venda/i.test(k) || /total[\s_]*venda/i.test(k));
        const colSub    = keys.find(k => /sub[\s_]*grupo/i.test(k));
        const colDate   = keys.find(k => /^data|date|emis/i.test(k.trim()));

        if (!colCod || !colValor || !colSub) {
          toast('Colunas não encontradas. Encontradas: ' + keys.slice(0, 10).join(', '), 'error');
          return;
        }

        // Detecta mês da planilha
        let detectedMonth = null;
        if (colDate) {
          for (const r of rows) {
            const v = r[colDate];
            if (!v) continue;
            if (typeof v === 'number') {
              const d = XLSX.SSF.parse_date_code(v);
              if (d) { detectedMonth = d.y + '-' + String(d.m).padStart(2, '0'); break; }
            } else {
              const mt = String(v).match(/(\d{4})[\/\-](\d{2})|(\d{2})[\/\-](\d{2})[\/\-](\d{4})/);
              if (mt) { detectedMonth = mt[1] ? mt[1] + '-' + mt[2] : mt[5] + '-' + mt[4]; break; }
            }
          }
        }
        if (!detectedMonth) {
          const now = new Date();
          detectedMonth = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
        }

        // Agrupa cod + sub_grupo → soma total_venda
        const grouped = {};
        for (const r of rows) {
          const cod = String(r[colCod] || '').trim();
          const sub = String(r[colSub] || '').trim();
          const val = parseFloat(String(r[colValor]).replace(',', '.')) || 0;
          if (!cod || !sub || !val) continue;
          if (!/lavanderia/i.test(sub)) continue;
          const key = cod + '|' + sub;
          if (!grouped[key]) grouped[key] = { cod_financeiro: cod, sub_grupo: sub, total_venda: 0 };
          grouped[key].total_venda += val;
        }

        const aggregated = Object.values(grouped);
        if (!aggregated.length) { toast('Nenhum dado válido encontrado.', 'error'); return; }

        const clients = await dbGetAll_raw('clients');
        const clientByCod = {};
        clients.forEach(c => { if (c.cod_financeiro) clientByCod[String(c.cod_financeiro).trim()] = c; });

        const matched = [], unmatched = [];
        for (const g of aggregated) {
          const client = clientByCod[g.cod_financeiro];
          if (client) matched.push({ ...g, client_id: client.id, client_name: client.name, month: detectedMonth });
          else unmatched.push(g.cod_financeiro);
        }

        window._finPendingRows = matched;
        _renderFinanceiroPreview(matched, unmatched, detectedMonth);
      } catch (err) {
        console.error(err);
        toast('Erro ao ler arquivo: ' + err.message, 'error');
      } finally {
        hideOverlay();
      }
    }

    function _renderFinanceiroPreview(matched, unmatched, monthOrLabel) {
      const fmt = v => 'R$ ' + v.toFixed(2).replace('.', ',');
      let title = matched.length + ' registros';
      if (typeof monthOrLabel === 'string' && monthOrLabel.includes('-')) {
        const [y, mo] = monthOrLabel.split('-');
        title += ' — ' + new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
      } else {
        title += ' — ' + monthOrLabel;
      }
      document.getElementById('fin-preview-title').textContent = title;
      document.getElementById('fin-preview-table').innerHTML =
        `<thead><tr style="background:var(--primary,#2563eb);color:#fff">
          <th style="padding:6px 8px;text-align:left">Cliente</th>
          <th style="padding:6px 8px;text-align:left">Cód.</th>
          <th style="padding:6px 8px;text-align:left">Sub Grupo</th>
          <th style="padding:6px 8px;text-align:right">Total Venda</th>
        </tr></thead><tbody>` +
        matched.map((r, i) => `<tr style="background:${i%2?'var(--surface,#f8fafc)':''}">
          <td style="padding:5px 8px">${r.client_name}</td>
          <td style="padding:5px 8px;color:var(--muted)">${r.cod_financeiro}</td>
          <td style="padding:5px 8px">${r.sub_grupo}</td>
          <td style="padding:5px 8px;text-align:right;font-weight:600">${fmt(r.total_venda)}</td>
        </tr>`).join('') +
        `</tbody><tfoot><tr style="background:var(--hover,#f1f5f9);font-weight:700">
          <td colspan="3" style="padding:6px 8px">Total</td>
          <td style="padding:6px 8px;text-align:right">${fmt(matched.reduce((s,r)=>s+r.total_venda,0))}</td>
        </tr></tfoot>`;
      const unmEl = document.getElementById('fin-unmatched');
      if (unmatched.length) {
        unmEl.classList.remove('hidden');
        unmEl.innerHTML = '<strong>⚠️ ' + unmatched.length + ' código(s) sem cliente (ignorados):</strong> ' + unmatched.join(', ') +
          '<br><small>Configure "Código Financeiro" nos clientes para incluí-los.</small>';
      } else {
        unmEl.classList.add('hidden');
      }
      document.getElementById('fin-preview').classList.remove('hidden');
      document.getElementById('fin-preview').scrollIntoView({ behavior: 'smooth' });
    }

    function _finDedupKey(r) {
      return String(r.cod_financeiro || '') + '|' + (r.month || '') + '|' + String(r.sub_grupo || '').trim().toUpperCase();
    }

    // Popula o seletor "Limpar mês" com os meses presentes no financeiro
    function _refreshFinDelMonth(rows) {
      const sel = document.getElementById('fin-del-month');
      const btn = document.getElementById('btn-fin-del-month');
      if (!sel) return;
      const months = [...new Set((rows || []).map(r => _normFinMonth(r.month)).filter(Boolean))].sort().reverse();
      const cur = sel.value;
      sel.innerHTML = '<option value="">Selecione o mês…</option>' + months.map(m => {
        const [y, mo] = m.split('-');
        const lbl = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
        return `<option value="${m}"${m === cur ? ' selected' : ''}>${lbl}</option>`;
      }).join('');
      const on = !!sel.value && months.includes(sel.value);
      if (btn) { btn.disabled = !on; btn.style.opacity = on ? '1' : '0.5'; }
    }

    document.getElementById('fin-del-month')?.addEventListener('change', e => {
      const btn = document.getElementById('btn-fin-del-month');
      const on = !!e.target.value;
      if (btn) { btn.disabled = !on; btn.style.opacity = on ? '1' : '0.5'; }
    });
    document.getElementById('btn-fin-del-month')?.addEventListener('click', () => {
      const ym = document.getElementById('fin-del-month')?.value;
      if (ym) _deleteFinMonth(ym);
    });

    async function _deleteFinMonth(ym) {
      const all = await dbGetAll_raw('financeiro');
      const victims = all.filter(r => _normFinMonth(r.month) === ym);
      const [y, mo] = ym.split('-');
      const label = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
      if (!victims.length) return toast('Nenhum registro em ' + label + '.', 'warning');
      const totalR = victims.reduce((s, r) => s + (parseFloat(r.total_venda) || 0), 0);
      const fmtBR = v => 'R$ ' + (v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const ok = await confirmAction(
        `Excluir ${victims.length} registro(s) de ${label} (${fmtBR(totalR)})?\n\nUse isto para reimportar a planilha desse mês do zero.`,
        '🗑️ Excluir mês', true);
      if (!ok) return;
      showOverlay('Excluindo ' + label + '…');
      // 1. local
      for (const r of victims) await dbDelete('financeiro', r.id);
      // 2. planilha — apaga pelo mês (não pelo id: ids longos são arredondados no Sheets)
      let sheetRes = null;
      if (navigator.onLine) {
        try { sheetRes = await callGAS('deleteByMonth', SHEETS.FINANCEIRO, { month: ym }); }
        catch (e) { sheetRes = null; }
      }
      hideOverlay();
      const sheetMsg = sheetRes && typeof sheetRes === 'object' && 'deleted' in sheetRes
        ? ` e ${sheetRes.deleted} na planilha.`
        : ' (planilha não confirmou — rode Atualizar depois de conferir).';
      toast(`${victims.length} registro(s) de ${label} removidos localmente${sheetMsg}`,
        sheetRes ? 'success' : 'warning', 7000);
      await refreshFinanceiroFilters();
      await _updateFinSyncStatus();
    }

    async function _updateFinSyncStatus() {
      const el = document.getElementById('fin-sync-status');
      if (!el) return;
      const rows = await dbGetAll_raw('financeiro');
      _refreshFinDelMonth(rows);
      if (!rows.length) { el.classList.add('hidden'); return; }
      const total   = rows.length;
      // gas_synced=false → aguardando; undefined/true → sincronizado (registros antigos sem flag = OK)
      const pending = rows.filter(r => r.gas_synced === false).length;
      const synced  = total - pending;
      document.getElementById('fin-sync-total').textContent = total;
      document.getElementById('fin-sync-ok').textContent    = synced;
      const pendWrap = document.getElementById('fin-sync-pending-wrap');
      if (pending > 0) {
        pendWrap.style.color = '#d97706';
        pendWrap.innerHTML = '⏳ <strong>' + pending + '</strong> aguardando envio';
      } else {
        pendWrap.style.color = '#16a34a';
        pendWrap.innerHTML = '✅ tudo sincronizado';
      }
      el.classList.remove('hidden');
      // Botão rápido para ir aos dados
      let viewBtn = document.getElementById('fin-sync-view-btn');
      if (!viewBtn) {
        viewBtn = document.createElement('button');
        viewBtn.id = 'fin-sync-view-btn';
        viewBtn.className = 'btn-primary btn-sm';
        viewBtn.style.marginTop = '0.5rem';
        viewBtn.textContent = '📊 Ver dados';
        viewBtn.onclick = () => _switchFinTab('view');
        el.appendChild(viewBtn);
      }
    }

    async function saveFinanceiroRows() {
      const rows = window._finPendingRows;
      if (!rows || !rows.length) return;

      // 1. Salva no IDB imediatamente — dedup por cod_financeiro+month+sub_grupo (evita discrepâncias de client_id)
      const existing = await dbGetAll_raw('financeiro');
      const existingKeys = new Set(existing.map(r => _finDedupKey(r)));
      const toSave = [];
      let skipped = 0;
      for (const row of rows) {
        if (existingKeys.has(_finDedupKey(row))) { skipped++; continue; }
        toSave.push({
          id: genId(),
          client_id: row.client_id,
          cod_financeiro: row.cod_financeiro,
          sub_grupo: String(row.sub_grupo || '').trim().toUpperCase(),
          month: row.month,
          total_venda: row.total_venda,
          gas_synced: false,
          created_at: new Date().toISOString()
        });
      }

      for (const item of toSave) await dbPut('financeiro', item);

      window._finPendingRows = null;
      document.getElementById('fin-preview').classList.add('hidden');
      await refreshFinanceiroFilters();
      await _updateFinSyncStatus();

      const msg = skipped
        ? toSave.length + ' salvos' + (skipped ? ', ' + skipped + ' já existiam.' : '.')
        : toSave.length + ' registros salvos!';
      toast(msg + (navigator.onLine && toSave.length ? ' Sincronizando...' : ''), 'success');

      // 2. Sincroniza com GAS em background (não bloqueia o app)
      if (navigator.onLine && toSave.length) {
        (async () => {
          let synced = 0;
          for (const item of toSave) {
            const ok = await callGAS('insert', SHEETS.FINANCEIRO, item);
            if (ok) {
              synced++;
              await dbPut('financeiro', { ...item, gas_synced: true });
            }
          }
          await _updateFinSyncStatus();
          if (synced > 0) toast(synced + ' registros enviados para a planilha.', 'success');
        })();
      }
    }

    async function refreshFinanceiroFilters() {
      const rows = await _getFinRows();
      const clients = await dbGetAll_raw('clients');
      const clientMap = Object.fromEntries(clients.map(c => [c.id, c.name]));
      const months    = [...new Set(rows.map(r => _normFinMonth(r.month)).filter(Boolean))].sort().reverse();
      const clientIds = [...new Set(rows.map(r => r.client_id).filter(Boolean))];
      const subGrupos = [...new Set(rows.map(r => r.sub_grupo).filter(Boolean))].sort();

      const monthSel  = document.getElementById('fin-filter-month');
      const clientSel = document.getElementById('fin-filter-client');
      const subSel    = document.getElementById('fin-filter-subgrupo');
      const curMonth  = monthSel.value;
      const curClient = clientSel.value;
      const curSub    = subSel.value;

      monthSel.innerHTML = '<option value="">Todos os meses</option>' + months.map(m => {
        const [y, mo] = m.split('-');
        const label = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
        return `<option value="${m}"${m === curMonth ? ' selected' : ''}>${label}</option>`;
      }).join('');

      clientSel.innerHTML = '<option value="">Todos os clientes</option>' + clientIds.map(id => {
        const name = clientMap[id] || ('ID ' + id);
        return `<option value="${id}"${String(id) === curClient ? ' selected' : ''}>${name}</option>`;
      }).join('');

      subSel.innerHTML = '<option value="">Todos os subgrupos</option>' + subGrupos.map(s =>
        `<option value="${s}"${s === curSub ? ' selected' : ''}>${s}</option>`
      ).join('');

      [monthSel, clientSel, subSel].forEach(sel => { sel.onchange = renderFinanceiroView; });
      _makeSearchable(clientSel);
      _updateFinSyncStatus();
    }

    async function sendFinanceiroEmail() {
      const finAll = await dbGetAll_raw('financeiro');
      if (!finAll.length) { toast('Nenhum dado financeiro para enviar.', 'error'); return; }
      if (!navigator.onLine) { toast('Sem conexão.', 'error'); return; }
      showOverlay('Enviando relatório...');
      try {
        const r = await fetch(gasApiUrl(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ payload: JSON.stringify({ action: 'sendFinanceiroEmail' }) })
        });
        const res = await r.json();
        if (res.status === 'ok') toast('Relatório financeiro enviado por e-mail!', 'success');
        else toast('Erro: ' + (res.error || 'falha no envio'), 'error');
      } catch (e) {
        toast('Erro ao enviar: ' + e.message, 'error');
      } finally {
        hideOverlay();
      }
    }

    // ── helpers financeiros ──────────────────────────────────
    // Normaliza qualquer formato de mês para "YYYY-MM" (GAS pode devolver "2026-06-01T00:00:00")
    function _normFinMonth(m) {
      return m ? String(m).slice(0, 7) : null;
    }

    function _finMonthFromRecord(r) {
      // Prioriza date_end (fim do período de faturamento), depois date_start, depois created_at
      for (const d of [r.date_end, r.date_start, r.created_at]) {
        if (!d) continue;
        const s = String(d);
        if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);          // ISO: "2026-05-31"
        const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
        if (m) return m[3] + '-' + m[2];                            // BR: "31/05/2026"
      }
      return null;
    }

    async function _finBuildCrossData(filterMonth) {
      const finRows  = await _getFinRows();
      const records  = await dbGetAll_raw('records');
      const clients  = await dbGetAll_raw('clients');

      // Dois índices de clientes: por ID (exato, do IDB) e por cod_financeiro (estável, pequeno)
      const clientById     = Object.fromEntries(clients.map(c => [String(c.id), c]));
      const clientByCodFin = {};
      for (const c of clients) {
        if (c.cod_financeiro) clientByCodFin[String(c.cod_financeiro).trim()] = c;
      }

      // Agrupa kg de produção por client_id (IDB exact) + month
      const prodMap = {};
      for (const r of records) {
        if (r.maintenance) continue;
        const total = parseFloat(r.total) || 0;
        if (total <= 0) continue;
        const month = _finMonthFromRecord(r);
        if (!month) continue;
        const key = String(r.client_id) + '|' + month;
        prodMap[key] = (prodMap[key] || 0) + total;
      }

      const normFilter = filterMonth ? _normFinMonth(filterMonth) : '';

      // Agrupa financeiro por CLIENTE. Sem filtro → soma todos os meses.
      // Com filtro → só o mês selecionado (continua 1 linha por cliente).
      const result = {};
      for (const f of finRows) {
        const finMonth = _normFinMonth(f.month);
        if (!finMonth) continue;
        if (normFilter && finMonth !== normFilter) continue;
        const codKey = String(f.cod_financeiro || f.client_id);
        if (!result[codKey]) {
          const c = clientByCodFin[String(f.cod_financeiro || '').trim()] || clientById[String(f.client_id)] || {};
          result[codKey] = {
            clientName: c.name || ('Cód. ' + f.cod_financeiro),
            _clientId: c.id ? String(c.id) : null,
            months: new Set(),
            totalVenda: 0,
            kg: 0,
            priceKgContract: parseFloat(c.price_kg || 0) || null,
          };
        }
        result[codKey].months.add(finMonth);
        result[codKey].totalVenda += parseFloat(f.total_venda) || 0;
      }

      // Kg lavado = produção do cliente nos mesmos meses que têm financeiro
      for (const row of Object.values(result)) {
        row.monthList = [...row.months].sort();
        if (row._clientId) {
          row.kg = row.monthList.reduce((s, m) => s + (prodMap[row._clientId + '|' + m] || 0), 0);
        }
      }

      return Object.values(result).sort((a, b) => b.totalVenda - a.totalVenda);
    }

    async function renderFinanceiroCruzamento() {
      const filterMonth = document.getElementById('fin-cross-month')?.value || '';
      const rows = await _finBuildCrossData(filterMonth);
      const container = document.getElementById('fin-cross-view');

      // Preenche filtro de mês
      const finAll  = await _getFinRows();
      const months  = [...new Set(finAll.map(r => _normFinMonth(r.month)).filter(Boolean))].sort().reverse();
      const monthSel = document.getElementById('fin-cross-month');
      const cur = monthSel.value;
      monthSel.innerHTML = '<option value="">Todos os meses</option>' + months.map(m => {
        const [y, mo] = m.split('-');
        const label = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
        return `<option value="${m}"${m === cur ? ' selected' : ''}>${label}</option>`;
      }).join('');
      monthSel.onchange = renderFinanceiroCruzamento;

      if (!rows.length) { container.innerHTML = '<p style="color:var(--muted);padding:1rem 0">Nenhum dado encontrado.</p>'; return; }

      const fmtR  = v => 'R$ ' + (v||0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const fmtKg = v => (v||0).toFixed(1).replace('.', ',') + ' kg';
      const fmtMes = m => { const [y, mo] = String(m).split('-'); return new Date(+y, +mo - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }); };
      const muted = `<span style="color:var(--muted)">—</span>`;

      const totKg    = rows.reduce((s, r) => s + r.kg, 0);
      const totVenda = rows.reduce((s, r) => s + r.totalVenda, 0);

      // 1 linha por cliente. Sem filtro de mês, Faturado e Kg somam todos os meses.
      const normFilter = filterMonth ? _normFinMonth(filterMonth) : '';
      const allMonths  = [...new Set(rows.flatMap(r => r.monthList || []))].sort();
      const mesCell = r =>
        normFilter ? fmtMes(normFilter)
        : (r.monthList && r.monthList.length > 1)
          ? `<span title="${r.monthList.map(fmtMes).join(' · ')}">${r.monthList.length} meses</span>`
          : (r.monthList && r.monthList[0] ? fmtMes(r.monthList[0]) : '—');
      const legenda = normFilter
        ? `Mês: <strong style="color:var(--text)">${fmtMes(normFilter)}</strong> · 1 linha por cliente, valores desse mês.`
        : `1 linha por cliente. Faturado e Kg lavado somam <strong style="color:var(--text)">todos os meses importados</strong>${allMonths.length ? ` (${allMonths.length}: ${fmtMes(allMonths[0])} a ${fmtMes(allMonths[allMonths.length - 1])})` : ''}. Use o filtro de mês acima para isolar um mês.`;
      const legendaHtml = `<div style="font-size:0.75rem;color:var(--muted);margin-bottom:0.6rem;line-height:1.4">ℹ️ ${legenda}</div>`;

      const isMobile = window.innerWidth < 680;

      if (isMobile) {
        // Layout em cards: uma linha por cliente, info empilhada
        let html = legendaHtml + `<div style="font-size:0.75rem;color:var(--muted);margin-bottom:0.5rem">
          Total: <strong style="color:var(--text)">${fmtR(totVenda)}</strong>
          ${totKg > 0 ? ' · ' + fmtKg(totKg) + ' · ' + fmtR(totVenda/totKg) + '/kg médio' : ''}
        </div>`;

        for (const r of rows) {
          const efectivo = r.kg > 0 ? r.totalVenda / r.kg : null;
          const diff     = (efectivo !== null && r.priceKgContract) ? efectivo - r.priceKgContract : null;
          const diffColor = diff === null ? 'var(--muted)' : diff > 0 ? '#16a34a' : '#dc2626';
          const diffTxt   = diff === null ? '—' : (diff >= 0 ? '+' : '') + fmtR(diff);

          html += `<div style="background:var(--card,#fff);border:1px solid var(--border);border-left:3px solid var(--primary,#2563eb);border-radius:6px;padding:0.4rem 0.65rem;margin-bottom:0.35rem">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem;margin-bottom:0.2rem">
              <span style="font-weight:700;font-size:0.82rem;line-height:1.3">${escHtml(r.clientName)}
                <span style="font-weight:600;font-size:0.72rem;color:var(--muted)">· ${mesCell(r)}</span></span>
              <span style="font-weight:700;color:var(--primary,#2563eb);white-space:nowrap;font-size:0.85rem">${fmtR(r.totalVenda)}</span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0.1rem 0.4rem;font-size:0.7rem;line-height:1.3;font-variant-numeric:tabular-nums">
              <div><span style="color:var(--muted)">Kg lavado</span><br><strong>${r.kg > 0 ? fmtKg(r.kg) : '—'}</strong></div>
              <div><span style="color:var(--muted)">Preço efetivo</span><br><strong>${efectivo !== null ? fmtR(efectivo) : '—'}</strong></div>
              <div><span style="color:var(--muted)">Contrato/kg</span><br><strong>${r.priceKgContract ? fmtR(r.priceKgContract) : '—'}</strong></div>
              <div><span style="color:var(--muted)">Diferença</span><br><strong style="color:${diffColor}">${diffTxt}</strong></div>
            </div>
          </div>`;
        }
        container.innerHTML = html;
      } else {
        // Layout em tabela para desktop
        let html = legendaHtml + `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:0.82rem">
          <thead><tr style="background:var(--primary,#2563eb);color:#fff">
            <th style="padding:7px 10px;text-align:left">Cliente</th>
            <th style="padding:7px 10px;text-align:left">Mês</th>
            <th style="padding:7px 10px;text-align:right">Faturado</th>
            <th style="padding:7px 10px;text-align:right">Kg lavado</th>
            <th style="padding:7px 10px;text-align:right">Preço efetivo/kg</th>
            <th style="padding:7px 10px;text-align:right">Preço contrato/kg</th>
            <th style="padding:7px 10px;text-align:right">Diferença</th>
          </tr></thead><tbody>`;

        for (const r of rows) {
          const efectivo  = r.kg > 0 ? r.totalVenda / r.kg : null;
          const diff      = (efectivo !== null && r.priceKgContract) ? efectivo - r.priceKgContract : null;
          const diffStyle = diff === null ? '' : diff > 0 ? 'color:#16a34a;font-weight:700' : diff < 0 ? 'color:#dc2626;font-weight:700' : '';
          html += `<tr style="border-bottom:1px solid var(--border)">
            <td style="padding:6px 10px">${escHtml(r.clientName)}</td>
            <td style="padding:6px 10px;color:var(--muted)">${mesCell(r)}</td>
            <td style="padding:6px 10px;text-align:right;font-weight:600">${fmtR(r.totalVenda)}</td>
            <td style="padding:6px 10px;text-align:right">${r.kg > 0 ? fmtKg(r.kg) : muted}</td>
            <td style="padding:6px 10px;text-align:right">${efectivo !== null ? fmtR(efectivo) : muted}</td>
            <td style="padding:6px 10px;text-align:right">${r.priceKgContract ? fmtR(r.priceKgContract) : muted}</td>
            <td style="padding:6px 10px;text-align:right;${diffStyle}">${diff !== null ? (diff >= 0 ? '+' : '') + fmtR(diff) : muted}</td>
          </tr>`;
        }

        html += `</tbody><tfoot><tr style="background:var(--hover,#f1f5f9);font-weight:700">
          <td style="padding:7px 10px" colspan="2">Total</td>
          <td style="padding:7px 10px;text-align:right">${fmtR(totVenda)}</td>
          <td style="padding:7px 10px;text-align:right">${fmtKg(totKg)}</td>
          <td colspan="3" style="padding:7px 10px;text-align:right">${totKg > 0 ? fmtR(totVenda/totKg) + '/kg médio' : '—'}</td>
        </tr></tfoot></table></div>`;

        container.innerHTML = html;
      }
    }

    async function renderFinanceiroEvolucao() {
      const finAll   = await _getFinRows();
      const clients  = await dbGetAll_raw('clients');
      const clientMap = Object.fromEntries(clients.map(c => [c.id, c.name]));

      const clientSel = document.getElementById('fin-evol-client');
      const filterClient = clientSel.value;
      const clientIds = [...new Set(finAll.map(r => r.client_id).filter(Boolean))];
      const cur = clientSel.value;
      clientSel.innerHTML = '<option value="">Todos os clientes</option>' + clientIds.map(id => {
        const name = clientMap[id] || ('ID ' + id);
        return `<option value="${id}"${String(id) === cur ? ' selected' : ''}>${name}</option>`;
      }).join('');
      clientSel.onchange = renderFinanceiroEvolucao;

      // Agrupa por mês (e opcionalmente por cliente)
      const byMonth = {};
      for (const r of finAll) {
        if (filterClient && String(r.client_id) !== filterClient) continue;
        const em = _normFinMonth(r.month) || 'S/data';
        if (!byMonth[em]) byMonth[em] = 0;
        byMonth[em] += r.total_venda;
      }

      const months = Object.keys(byMonth).sort();
      const container = document.getElementById('fin-evol-view');
      const chartWrap = document.getElementById('fin-evol-chart-wrap');
      if (!months.length) {
        container.innerHTML = '<p style="color:var(--muted);padding:1rem 0">Nenhum dado encontrado.</p>';
        if (chartWrap) chartWrap.style.display = 'none';
        if (_charts.finEvol) { try { _charts.finEvol.destroy(); } catch(e){} delete _charts.finEvol; }
        return;
      }
      if (chartWrap) chartWrap.style.display = '';

      const fmtR = v => 'R$ ' + (v||0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const maxVal = Math.max(...months.map(m => byMonth[m]));

      let html = '<div style="display:flex;flex-direction:column;gap:0.6rem">';
      for (let i = 0; i < months.length; i++) {
        const m = months[i];
        const val = byMonth[m];
        const prev = i > 0 ? byMonth[months[i-1]] : null;
        const delta = prev !== null ? val - prev : null;
        const deltaColor = delta === null ? '' : delta >= 0 ? '#16a34a' : '#dc2626';
        const deltaSign = delta === null ? '' : delta >= 0 ? '▲' : '▼';
        const [y, mo] = m.split('-');
        const label = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
        const barPct = maxVal > 0 ? (val / maxVal * 100).toFixed(1) : 0;

        html += `<div style="background:var(--surface,#f8fafc);border:1px solid var(--border);border-radius:8px;padding:0.5rem 0.8rem">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.3rem;gap:0.4rem">
            <span style="font-weight:600;font-size:0.8rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">${label}</span>
            <div style="display:flex;align-items:center;gap:0.5rem;flex-shrink:0">
              ${delta !== null ? `<span style="font-size:0.75rem;color:${deltaColor}">${deltaSign} ${fmtR(Math.abs(delta))}</span>` : ''}
              <span style="font-weight:700;color:var(--primary,#2563eb);font-size:0.82rem">${fmtR(val)}</span>
            </div>
          </div>
          <div style="height:6px;background:var(--border);border-radius:4px;overflow:hidden">
            <div style="height:100%;width:${barPct}%;background:var(--primary,#2563eb);border-radius:4px;transition:width 0.4s"></div>
          </div>
        </div>`;
      }
      html += '</div>';
      container.innerHTML = html;

      // ── Gráfico: faturamento mensal vs média ──────────────────
      const canvas = document.getElementById('chart-fin-evol');
      if (canvas) { try { await loadChartJs(); } catch (e) { console.error('Chart.js:', e); } }
      if (canvas && typeof Chart !== 'undefined') {
        const media  = months.reduce((s, m) => s + byMonth[m], 0) / months.length;
        const labels = months.map(m => {
          const [y, mo] = m.split('-');
          return new Date(+y, +mo - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' });
        });
        const vals = months.map(m => +byMonth[m].toFixed(2));
        const brl  = v => 'R$ ' + Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        try { (_charts.finEvol || Chart.getChart?.(canvas))?.destroy(); } catch(e){}
        _charts.finEvol = new Chart(canvas, {
          type: 'bar',
          data: {
            labels,
            datasets: [
              {
                label: 'Faturamento',
                data: vals,
                backgroundColor: vals.map(v => v >= media ? 'rgba(37,99,235,0.85)' : 'rgba(148,163,184,0.75)'),
                borderRadius: 4,
                order: 2,
              },
              {
                type: 'line',
                label: `Média (${brl(media)})`,
                data: months.map(() => +media.toFixed(2)),
                borderColor: '#f59e0b',
                borderDash: [6, 3],
                borderWidth: 2,
                pointRadius: 0,
                fill: false,
                order: 1,
              },
            ],
          },
          options: {
            responsive: true,
            plugins: {
              legend: { labels: { font: { size: 11 } } },
              tooltip: { callbacks: { label: ctx => `${ctx.dataset.label}: ${brl(ctx.parsed.y)}` } },
            },
            scales: {
              y: { beginAtZero: true, ticks: { callback: v => 'R$ ' + Number(v).toLocaleString('pt-BR') } },
            },
          },
        });
      }
    }

    async function renderFinanceiroRanking() {
      const finAll   = await _getFinRows();
      const clients  = await dbGetAll_raw('clients');
      const clientMap = Object.fromEntries(clients.map(c => [c.id, c.name]));

      const monthSel = document.getElementById('fin-rank-month');
      const filterMonth = monthSel.value;
      const months = [...new Set(finAll.map(r => _normFinMonth(r.month)).filter(Boolean))].sort().reverse();
      const cur = monthSel.value;
      monthSel.innerHTML = '<option value="">Todos os meses</option>' + months.map(m => {
        const [y, mo] = m.split('-');
        const label = new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: 'numeric' });
        return `<option value="${m}"${m === cur ? ' selected' : ''}>${label}</option>`;
      }).join('');
      monthSel.onchange = renderFinanceiroRanking;

      // Agrega por cliente
      const byClient = {};
      for (const r of finAll) {
        if (filterMonth && _normFinMonth(r.month) !== filterMonth) continue;
        const name = clientMap[r.client_id] || ('Cód. ' + r.cod_financeiro);
        if (!byClient[name]) byClient[name] = 0;
        byClient[name] += r.total_venda;
      }

      const ranked = Object.entries(byClient).sort((a, b) => b[1] - a[1]);
      const container = document.getElementById('fin-rank-view');
      if (!ranked.length) { container.innerHTML = '<p style="color:var(--muted);padding:1rem 0">Nenhum dado encontrado.</p>'; return; }

      const total = ranked.reduce((s, [, v]) => s + v, 0);
      const maxVal = ranked[0][1];
      const fmtR = v => 'R$ ' + (v||0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const medals = ['🥇','🥈','🥉'];

      let html = `<div style="margin-bottom:0.75rem;font-size:0.85rem;color:var(--muted)">${ranked.length} clientes · Total: <strong style="color:var(--text)">${fmtR(total)}</strong></div>`;
      html += '<div style="display:flex;flex-direction:column;gap:0.5rem">';
      ranked.forEach(([name, val], i) => {
        const pct = (val / total * 100).toFixed(1);
        const barPct = (val / maxVal * 100).toFixed(1);
        html += `<div style="background:var(--surface,#f8fafc);border:1px solid var(--border);border-radius:8px;padding:0.5rem 0.8rem">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.28rem;gap:0.4rem">
            <span style="font-weight:600;font-size:0.79rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">${medals[i] || (i+1)+'º'} ${escHtml(name)}</span>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-shrink:0">
              <span style="font-size:0.73rem;color:var(--muted)">${pct}%</span>
              <span style="font-weight:700;color:var(--primary,#2563eb);font-size:0.81rem">${fmtR(val)}</span>
            </div>
          </div>
          <div style="height:5px;background:var(--border);border-radius:3px;overflow:hidden">
            <div style="height:100%;width:${barPct}%;background:${i===0?'#f59e0b':i===1?'#94a3b8':i===2?'#cd7f32':'var(--primary,#2563eb)'};border-radius:3px"></div>
          </div>
        </div>`;
      });
      html += '</div>';
      container.innerHTML = html;
    }

    async function renderFinanceiroView() {
      let rows = await _getFinRows();
      const clients = await dbGetAll_raw('clients');
      const clientMap = Object.fromEntries(clients.map(c => [c.id, c.name]));

      const filterMonth  = document.getElementById('fin-filter-month')?.value  || '';
      const filterClient = document.getElementById('fin-filter-client')?.value || '';
      const filterSub    = document.getElementById('fin-filter-subgrupo')?.value || '';

      if (filterMonth)  rows = rows.filter(r => _normFinMonth(r.month) === filterMonth);
      if (filterClient) rows = rows.filter(r => String(r.client_id) === filterClient);
      if (filterSub)    rows = rows.filter(r => r.sub_grupo === filterSub);

      const container = document.getElementById('fin-data-view');
      if (!rows.length) { container.innerHTML = '<p style="color:var(--muted);padding:1rem 0">Nenhum dado financeiro encontrado.</p>'; return; }

      const fmtBR = v => 'R$ ' + (parseFloat(v)||0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      const grandTotal = rows.reduce((s, r) => s + (r.total_venda || 0), 0);

      // Agrupa por cliente → mês (soma total, sem subdivisão por sub_grupo)
      const byClient = {};
      for (const r of rows) {
        const name = clientMap[r.client_id] || ('Cód. ' + r.cod_financeiro);
        if (!byClient[name]) byClient[name] = { total: 0, months: {} };
        byClient[name].total += r.total_venda;
        const mk = _normFinMonth(r.month) || 'S/data';
        byClient[name].months[mk] = (byClient[name].months[mk] || 0) + r.total_venda;
      }

      let html = `<div style="margin-bottom:0.75rem;font-weight:700;font-size:1rem">Total geral: <span style="color:var(--primary,#2563eb)">${fmtBR(grandTotal)}</span></div>`;

      Object.entries(byClient).sort((a, b) => b[1].total - a[1].total).forEach(([clientName, data], idx) => {
        const sortedMonths = Object.keys(data.months).sort(); // cronológico asc
        const cid = 'fv-c' + idx;
        html += `<div class="list-item fin-collapsed" id="${cid}" style="display:block;margin-bottom:0.5rem;padding:0.55rem 0.85rem">
          <div data-collapse-target="${cid}"
               style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;padding:0.05rem 0;margin-bottom:0.2rem;-webkit-tap-highlight-color:transparent;gap:0.4rem">
            <strong style="font-size:0.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">👤 ${escHtml(clientName)}</strong>
            <div style="display:flex;align-items:center;gap:0.4rem;flex-shrink:0">
              <span style="font-weight:700;color:var(--primary,#2563eb);font-size:0.82rem">${fmtBR(data.total)}</span>
              <span class="fv-arrow" style="color:var(--muted);font-size:0.7rem;min-width:9px">▶</span>
            </div>
          </div>
          <div class="fv-detail">`;

        // Meses em ordem decrescente (mais recente primeiro)
        [...sortedMonths].reverse().forEach((month, i, arr) => {
          const val  = data.months[month];
          const prevM = arr[i + 1]; // mês anterior no tempo (próximo no array revertido)
          const delta = prevM != null ? val - data.months[prevM] : null;
          const dColor = delta === null ? '' : delta >= 0 ? '#16a34a' : '#dc2626';
          const dSign  = delta === null ? '' : delta >= 0 ? '▲' : '▼';
          const [y, mo] = month.split('-');
          const mLabel  = mo ? new Date(+y, +mo - 1, 1).toLocaleString('pt-BR', { month: 'long', year: '2-digit' }) : month;
          html += `<div style="display:flex;justify-content:space-between;align-items:center;padding:0.22rem 0;border-top:1px solid var(--border);font-size:0.77rem">
            <span style="color:var(--muted)">${mLabel}</span>
            <div style="display:flex;align-items:center;gap:0.4rem">
              ${delta !== null ? `<span style="font-size:0.82rem;font-weight:700;color:${dColor}">${dSign}</span>` : ''}
              <span style="font-weight:600">${fmtBR(val)}</span>
            </div>
          </div>`;
        });

        html += `</div></div>`;
      });

      container.innerHTML = html;
    }

  // ─────────────────────────────────────────────────────────
  // EQUIPAMENTOS
  // ─────────────────────────────────────────────────────────
  let _equipInitialized = false;
  let _equipEditingId   = null;
  const EQUIP_ALERT_DAYS  = 30; // dias para aviso
  const EQUIP_BLOCK_DAYS  = 60; // dias para bloqueio

  async function _compressPhoto(file) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = ev => {
        const img = new Image();
        img.onload = () => {
          const MAX = 800;
          let w = img.width, h = img.height;
          if (w > MAX || h > MAX) {
            if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
            else       { w = Math.round(w * MAX / h); h = MAX; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.7));
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function _addEquipItemRow(container, name='', photoData='', qty=1) {
    const row = document.createElement('div');
    row.className = 'equip-item-row';
    row.innerHTML = `
      <div class="equip-item-top">
        <input type="number" class="equip-item-qty" value="${Number(qty)||1}" min="1" max="999"
          title="Quantidade" style="width:48px;text-align:center;font-size:0.88rem;font-weight:700;
          border:none;background:transparent;outline:none;color:var(--primary,#2563eb);padding:0.2rem 0;flex-shrink:0">
        <span style="color:var(--border,#d1d5db);flex-shrink:0">×</span>
        <input type="text" class="equip-item-name" placeholder="Nome do equipamento" value="${escHtml(name)}">
        <button type="button" class="equip-item-remove-btn" title="Remover">✕</button>
      </div>
      <div class="equip-item-photo-bar">
        ${photoData ? `<img class="equip-photo-preview equip-photo-thumb" src="${photoData}">` : ''}
        <label class="equip-photo-btn">
          📷 <span class="equip-photo-lbl">${photoData ? 'Trocar foto' : 'Foto'}</span>
          <input type="file" accept="image/*" class="equip-photo-input" style="display:none">
        </label>
      </div>
    `;
    row.querySelector('.equip-photo-input').addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const data = await _compressPhoto(file);
      let preview = row.querySelector('.equip-photo-preview');
      if (!preview) {
        preview = document.createElement('img');
        preview.className = 'equip-photo-preview equip-photo-thumb';
        row.querySelector('.equip-item-photo-bar').prepend(preview);
      }
      preview.src = data;
      const lbl = row.querySelector('.equip-photo-lbl');
      if (lbl) lbl.textContent = 'Trocar';
    });
    row.querySelector('.equip-item-remove-btn').addEventListener('click', () => row.remove());
    container.appendChild(row);
  }

  function _equipGetItemsFromForm() {
    return [...document.querySelectorAll('#equip-items-container .equip-item-row')].map(row => ({
      name:  row.querySelector('.equip-item-name')?.value?.trim() || '',
      qty:   Number(row.querySelector('.equip-item-qty')?.value) || 1,
      photo: row.querySelector('.equip-photo-preview')?.src || '',
    })).filter(i => i.name);
  }

  function _hasEquipPerm() {
    return false; // tela desativada
  }

  function _maybeCheckEquipAlerts() {
    if (_hasEquipPerm()) _checkEquipAlerts(true).catch(() => {});
  }

  function _renderEquipHomeCard(blockList, alertList) {
    const card = document.getElementById('home-equip-card');
    if (!card) return;
    const all = [...blockList, ...alertList];
    if (!all.length) { card.style.display = 'none'; return; }
    const isUrgent = blockList.length > 0;
    const color = isUrgent ? '#dc2626' : '#d97706';
    const bgColor = isUrgent ? '#fef2f2' : '#fffbeb';
    const borderColor = isUrgent ? '#dc2626' : '#f59e0b';
    const icon = isUrgent ? '🔴' : '⚠️';
    const label = isUrgent
      ? `${blockList.length} cliente(s) com vistoria muito atrasada (>60 dias)`
      : `${alertList.length} cliente(s) com vistoria pendente (>30 dias)`;
    const names = all.slice(0,3).map(x => x.name).join(', ') + (all.length > 3 ? `… +${all.length-3}` : '');
    card.style.display = '';
    card.innerHTML = `
      <div style="background:${bgColor};border:1px solid ${borderColor};border-left:4px solid ${borderColor};
        border-radius:var(--radius-sm);padding:0.55rem 0.8rem;cursor:pointer"
        onclick="show('screen-equipment');initEquipmentScreen()">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.15rem">
          <div style="font-weight:700;color:${color};font-size:0.86rem">${icon} ${label}</div>
          <span style="font-size:1rem;color:${color}">›</span>
        </div>
        <div style="font-size:0.78rem;color:${isUrgent?'#b91c1c':'#92400e'};overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${names}</div>
      </div>`;
  }

  async function _checkEquipAlerts(showBlocking = false) {
    const u = currentUser;
    if (!u) return;
    const clients  = await window.getAll('clients');
    if (!clients.length) return;
    const records  = await dbGetAll_raw('equipamentos');
    const today    = new Date();

    // Últimos registros por client_id
    const lastMap  = {};
    records.forEach(r => {
      const cid  = String(r.client_id);
      const prev = lastMap[cid];
      if (!prev || new Date(r.date) > new Date(prev.date)) lastMap[cid] = r;
    });

    const alertList  = [];
    const blockList  = [];
    clients.forEach(c => {
      const cid  = String(c.id);
      const last = lastMap[cid];
      const days = last
        ? Math.floor((today - new Date(last.date)) / 86400000)
        : 999;
      if (days >= EQUIP_BLOCK_DAYS) blockList.push({ name: c.name || c.trade_name || cid, days });
      else if (days >= EQUIP_ALERT_DAYS) alertList.push({ name: c.name || c.trade_name || cid, days });
    });

    // Check admin unblock
    const unblockUntil = u.equip_unblock_until ? new Date(u.equip_unblock_until) : null;
    const isUnblocked  = unblockUntil && unblockUntil > today;

    // Card na home screen
    _renderEquipHomeCard(blockList, alertList);

    // Blocking modal (somente para não-admin com pendências)
    if (showBlocking && blockList.length && !isUnblocked && u.role !== 'admin' && u.role !== 'diretor') {
      _showEquipBlockModal(blockList);
    }
  }

  function _showEquipBlockModal(blockList) {
    const existing = document.getElementById('equip-block-modal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'equip-block-modal';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.75);z-index:9999;display:flex;align-items:center;justify-content:center;padding:1rem';
    overlay.innerHTML = `
      <div style="background:var(--bg,#f9fafb);border-radius:14px;padding:1.5rem;max-width:420px;width:100%;box-shadow:0 8px 32px rgba(0,0,0,0.25)">
        <h3 style="margin:0 0 0.5rem;font-size:1.05rem;color:#dc2626">🔴 Vistorias em atraso</h3>
        <p style="font-size:0.85rem;color:var(--muted);margin:0 0 0.75rem">Os clientes abaixo estão há mais de ${EQUIP_BLOCK_DAYS} dias sem registro de equipamentos. Atualize-os para continuar usando o app.</p>
        <ul style="margin:0 0 1rem;padding-left:1.25rem;font-size:0.85rem;display:flex;flex-direction:column;gap:0.3rem">
          ${blockList.map(x=>`<li><strong>${escHtml(x.name)}</strong> — ${x.days} dias sem vistoria</li>`).join('')}
        </ul>
        <button id="equip-block-go-btn" class="btn-primary" style="width:100%">📋 Ir para Equipamentos</button>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#equip-block-go-btn').addEventListener('click', () => {
      overlay.remove();
      document.querySelector('.drawer-item[data-target="screen-equipment"]')?.click()
        || document.getElementById('drawer-equip-btn')?.click();
    });
  }

  async function _renderEquipList() {
    const container   = document.getElementById('equip-list-container');
    const clientFilter = document.getElementById('equip-filter-client')?.value || '';
    if (!container) return;

    const records = await dbGetAll_raw('equipamentos');
    const clients = await window.getAll('clients');
    const clientMap = Object.fromEntries(clients.map(c => [String(c.id), c.name || c.trade_name || String(c.id)]));

    let filtered = records.slice().sort((a,b) => new Date(b.date) - new Date(a.date));
    if (clientFilter) filtered = filtered.filter(r => String(r.client_id) === clientFilter);

    if (!filtered.length) {
      container.innerHTML = '<p class="equip-empty">Nenhuma vistoria encontrada.</p>';
      return;
    }

    container.innerHTML = filtered.map(r => {
      const cname   = clientMap[String(r.client_id)] || String(r.client_id);
      const rawDate = r.date ? String(r.date).slice(0, 10) : '';
      const dateStr = rawDate ? new Date(rawDate + 'T00:00:00').toLocaleDateString('pt-BR') : '—';
      const items   = Array.isArray(r.items) ? r.items
        : typeof r.items === 'string' && r.items
          ? r.items.split(';').map(s => { const m = s.trim().match(/^(\d+)x\s+(.+)$/); return m ? { qty: Number(m[1]), name: m[2].trim(), photo: '' } : { qty:1, name: s.trim(), photo:'' }; }).filter(i=>i.name)
          : [];
      const photos  = items.filter(i => i.photo);
      const tags    = [
        `📅 ${dateStr}`,
        `🔧 ${items.length} equip.`,
        photos.length ? `📷 ${photos.length}` : '',
      ].filter(Boolean).join(' · ');
      return `
        <div class="equip-card" data-id="${r.id}">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem">
            <div style="min-width:0;flex:1">
              <div style="font-weight:700;font-size:0.92rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(cname)}</div>
              <div style="font-size:0.76rem;color:var(--muted);margin-top:0.2rem">${tags}</div>
              ${r.obs ? `<div style="font-size:0.78rem;color:var(--muted);margin-top:0.3rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(r.obs)}</div>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:0.3rem;flex-shrink:0">
              <button class="equip-print-btn" data-id="${r.id}"
                style="background:none;border:1px solid var(--border);color:var(--muted);font-size:0.8rem;cursor:pointer;padding:0.2rem 0.45rem;line-height:1;border-radius:6px"
                title="Imprimir">🖨️</button>
              <button class="equip-delete-btn" data-id="${r.id}"
                style="background:none;border:none;color:var(--muted);font-size:1.1rem;cursor:pointer;padding:0.2rem 0.3rem;line-height:1;border-radius:6px">✕</button>
            </div>
          </div>
          ${photos.length ? `<div style="display:flex;gap:0.35rem;flex-wrap:wrap;margin-top:0.6rem">${photos.map(i=>`<img src="${i.photo}" class="equip-photo-thumb">`).join('')}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  async function _openEquipForm(editId = null) {
    _equipEditingId = editId;
    document.getElementById('equip-list-view').classList.add('hidden');
    document.getElementById('equip-form-view').classList.remove('hidden');
    document.getElementById('equip-form-title').textContent = editId ? 'Editar Vistoria' : 'Nova Vistoria';

    const container = document.getElementById('equip-items-container');
    container.innerHTML = '';

    // Populate client select
    const clientSel = document.getElementById('equip-client');
    const clients   = await window.getAll('clients');
    const sorted    = clients.slice().sort((a,b)=>(a.name||a.trade_name||'').localeCompare(b.name||b.trade_name||''));
    clientSel.innerHTML = '<option value="">-- Selecione o cliente --</option>' +
      sorted.map(c => `<option value="${c.id}">${escHtml(c.name || c.trade_name || String(c.id))}</option>`).join('');
    // reset e reaplica searchable
    delete clientSel.dataset.ssInit;
    const oldWrap = clientSel.closest('.ss-wrap');
    if (oldWrap) oldWrap.replaceWith(clientSel);
    _makeSearchable(clientSel);

    // Default date to today
    document.getElementById('equip-date').value = new Date().toISOString().slice(0,10);
    document.getElementById('equip-obs').value  = '';

    if (editId) {
      const rec = await getById('equipamentos', editId);
      if (rec) {
        // date pode vir como "YYYY-MM-DD" ou "YYYY-MM-DDTHH:mm:ss" (se veio do sheet)
        document.getElementById('equip-date').value = rec.date ? String(rec.date).slice(0,10) : '';
        clientSel.value = String(rec.client_id || '');
        const ssInput = clientSel.parentNode?.querySelector('.ss-input');
        if (ssInput) ssInput.value = clientSel.options[clientSel.selectedIndex]?.text || '';
        document.getElementById('equip-obs').value = rec.obs || '';
        // items pode ser array (normal) ou string resumo (se o registro foi sobrescrito pelo sheet)
        const itemsArr = Array.isArray(rec.items)
          ? rec.items
          : typeof rec.items === 'string' && rec.items
            ? rec.items.split(';').map(s => {
                const m = s.trim().match(/^(\d+)x\s+(.+)$/);
                return m ? { qty: Number(m[1]), name: m[2].trim(), photo: '' } : { qty: 1, name: s.trim(), photo: '' };
              }).filter(i => i.name)
            : [];
        itemsArr.forEach(item => _addEquipItemRow(container, item.name, item.photo, item.qty));
      }
    }

    if (!container.children.length) _addEquipItemRow(container);
  }

  function _printEquipReport(record, clientName) {
    // Aceita tanto "YYYY-MM-DD" quanto "YYYY-MM-DDTHH:mm:ss" (caso veio do sheet)
    const rawDate = record.date ? String(record.date).slice(0, 10) : '';
    const dateStr = rawDate
      ? new Date(rawDate + 'T00:00:00').toLocaleDateString('pt-BR', { weekday:'long', year:'numeric', month:'long', day:'numeric' })
      : '—';
    const techName = currentUser?.name || currentUser?.username || 'Técnico';
    // items pode ser array (IDB) ou string resumo (se veio do sheet — fallback)
    const items = Array.isArray(record.items) ? record.items : [];

    const itemsHtml = items.map(it => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px">${escHtml(it.name || '')}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;text-align:center">${it.qty || 1}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb">
          ${it.photo ? `<img src="${it.photo}" style="width:64px;height:64px;object-fit:cover;border-radius:6px;border:1px solid #e5e7eb">` : '—'}
        </td>
      </tr>`).join('');

    const win = window.open('', '_blank', 'width=800,height=900');
    win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8">
      <title>Vistoria — ${escHtml(clientName)}</title>
      <style>
        * { margin:0;padding:0;box-sizing:border-box }
        body { font-family: system-ui, sans-serif; color:#111827; padding:32px; max-width:720px; margin:auto }
        .header { display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:28px; padding-bottom:20px; border-bottom:2px solid #2563eb }
        .brand { font-size:13px; color:#6b7280 }
        .brand strong { display:block; font-size:20px; color:#111827; margin-bottom:4px }
        .badge { background:#2563eb; color:#fff; border-radius:8px; padding:4px 12px; font-size:12px; font-weight:700; white-space:nowrap }
        .info-grid { display:grid; grid-template-columns:1fr 1fr; gap:16px; margin-bottom:24px }
        .info-box { background:#f9fafb; border:1px solid #e5e7eb; border-radius:10px; padding:12px 14px }
        .info-box label { font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; display:block; margin-bottom:4px }
        .info-box span { font-size:15px; font-weight:600 }
        .section-title { font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; margin:0 0 10px }
        table { width:100%; border-collapse:collapse; border:1px solid #e5e7eb; border-radius:10px; overflow:hidden; margin-bottom:24px }
        thead { background:#2563eb; color:#fff; display:table-header-group }
        thead th { padding:10px 12px; text-align:left; font-size:13px }
        tbody tr { page-break-inside:avoid; break-inside:avoid }
        .obs-box { background:#f9fafb; border:1px solid #e5e7eb; border-radius:10px; padding:14px; font-size:14px; line-height:1.6; min-height:60px }
        .footer { margin-top:32px; padding-top:16px; border-top:1px solid #e5e7eb; display:flex; justify-content:space-between; font-size:12px; color:#9ca3af }
        @media print { body { padding:16px } .no-print { display:none } @page { size:A4 portrait; margin:10mm } }
      </style>
    </head><body>
      <div class="header">
        <div class="brand">
          <strong>Hygicare Lavanderia</strong>
          Relatório de Vistoria de Equipamentos
        </div>
        <span class="badge">🔧 VISTORIA</span>
      </div>

      <div class="info-grid">
        <div class="info-box" style="grid-column:1/-1">
          <label>Cliente</label>
          <span style="font-size:17px">${escHtml(clientName)}</span>
        </div>
        <div class="info-box">
          <label>Data</label>
          <span style="font-size:13px;font-weight:500;text-transform:capitalize">${dateStr}</span>
        </div>
        <div class="info-box">
          <label>Técnico responsável</label>
          <span>${escHtml(techName)}</span>
        </div>
      </div>

      <p class="section-title">Equipamentos vistoriados</p>
      <table>
        <thead><tr>
          <th>Equipamento</th>
          <th style="width:70px;text-align:center">Qtd</th>
          <th style="width:100px">Foto</th>
        </tr></thead>
        <tbody>${itemsHtml || '<tr><td colspan="3" style="padding:12px;color:#6b7280;text-align:center">Nenhum equipamento registrado</td></tr>'}</tbody>
      </table>

      <p class="section-title">Observações</p>
      <div class="obs-box">${record.obs ? escHtml(record.obs).replace(/\n/g,'<br>') : '<span style="color:#9ca3af">Nenhuma observação.</span>'}</div>

      <div class="footer">
        <span>Gerado em ${new Date().toLocaleString('pt-BR')}</span>
        <span>Hygicare Sistema de Lavanderia</span>
      </div>

      <div class="no-print" style="margin-top:24px;text-align:center">
        <button onclick="window.print()" style="background:#2563eb;color:#fff;border:none;border-radius:10px;padding:12px 32px;font-size:15px;font-weight:600;cursor:pointer">🖨️ Imprimir / Salvar PDF</button>
      </div>
    </body></html>`);
    win.document.close();
    setTimeout(() => win.print(), 600);
  }

  async function _saveEquipRecord(e) {
    e.preventDefault();
    const date     = document.getElementById('equip-date').value;
    const clientId = document.getElementById('equip-client').value;
    const obs      = document.getElementById('equip-obs').value.trim();
    const items    = _equipGetItemsFromForm();

    if (!date || !clientId) { alert('Preencha data e cliente.'); return; }

    // Spinner no botão
    const submitBtn = document.querySelector('#form-equipment [type="submit"]');
    const origText  = submitBtn?.innerHTML;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.innerHTML = '⏳ Salvando…'; }

    try {
      const clients   = await window.getAll('clients');
      const clientObj = clients.find(c => String(c.id) === String(clientId));
      const clientName = clientObj?.name || clientObj?.trade_name || String(clientId);

      const record = {
        date,
        client_id: Number(clientId),
        items,
        obs,
        synced: false,
        updated_at: new Date().toISOString(),
      };

      if (_equipEditingId) {
        record.id = _equipEditingId;
        await dbPut('equipamentos', record);
      } else {
        record.id = genId();
        await dbAdd('equipamentos', record);
      }

      // Sync metadata na planilha
      await _syncEquipRecord(record);
      // Upload fotos para o Drive em segundo plano (não bloqueia o fluxo)
      _uploadEquipPhotos(record).catch(() => {});

      // Update badge
      const all = await dbGetAll_raw('equipamentos');
      const badge = document.getElementById('equip-count');
      if (badge) badge.textContent = all.length;

      // Back to list
      document.getElementById('equip-form-view').classList.add('hidden');
      document.getElementById('equip-list-view').classList.remove('hidden');
      await _renderEquipList();
      await _checkEquipAlerts();

      // Offer print
      if (confirm('Vistoria salva! Deseja imprimir o relatório?')) {
        _printEquipReport(record, clientName);
      }
    } finally {
      if (submitBtn) { submitBtn.disabled = false; submitBtn.innerHTML = origText; }
    }
  }

  async function _syncEquipRecord(record) {
    const itemsSummary = (record.items || [])
      .map(i => `${i.qty || 1}x ${i.name}`)
      .join('; ');
    const photoUrls = (record.items || [])
      .filter(i => i.photo_url)
      .map(i => i.photo_url)
      .join('; ');
    const payload = {
      id:          record.id,
      date:        record.date,
      client_id:   record.client_id,
      items:       itemsSummary,
      photo_urls:  photoUrls,
      obs:         record.obs || '',
      tech:        currentUser?.name || currentUser?.username || '',
      updated_at:  record.updated_at,
    };
    try {
      let ok;
      if (record.synced) {
        ok = await patchSheetDB(SHEETS.EQUIPAMENTOS, record.id, payload);
      } else {
        ok = await postToSheetDB(SHEETS.EQUIPAMENTOS, payload);
      }
      if (ok) {
        record.synced = true;
        await dbPut('equipamentos', record);
      }
      return ok;
    } catch(e) {
      console.warn('equip sync error:', e);
      return false;
    }
  }

  async function _uploadEquipPhotos(record) {
    const toUpload = (record.items || [])
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.photo && item.photo.startsWith('data:') && !item.photo_url);

    if (!toUpload.length || !navigator.onLine) return;

    const photos = toUpload.map(({ item, idx }) => ({
      base64:   item.photo,
      filename: `equip_${record.id}_item${idx}.jpg`,
    }));

    try {
      const result = await callGAS('uploadEquipPhotos', null, photos);
      if (!result?.results) return;
      toUpload.forEach(({ item }, i) => {
        const r = result.results[i];
        if (r?.ok) {
          item.photo_url      = r.url;
          item.photo_drive_id = r.fileId;
        }
      });
      await dbPut('equipamentos', record);
      // Re-sync para gravar photo_urls na planilha
      await _syncEquipRecord(record);
    } catch(e) {
      console.warn('equip photo upload error:', e);
    }
  }

  async function _syncPendingEquip() {
    const all = await dbGetAll_raw('equipamentos');
    const pending = all.filter(r => !r.synced);
    for (const r of pending) {
      await _syncEquipRecord(r);
    }
  }

  async function initEquipmentScreen() {
    if (_equipInitialized) {
      await _renderEquipList();
      await _checkEquipAlerts();
      return;
    }
    _equipInitialized = true;

    // Populate client filter
    const filterSel = document.getElementById('equip-filter-client');
    const clients   = await window.getAll('clients');
    const sorted    = clients.slice().sort((a,b)=>(a.name||a.trade_name||'').localeCompare(b.name||b.trade_name||''));
    filterSel.innerHTML = '<option value="">Todos os clientes</option>' +
      sorted.map(c => `<option value="${c.id}">${escHtml(c.name || c.trade_name || String(c.id))}</option>`).join('');
    filterSel.addEventListener('change', () => _renderEquipList());

    // Buttons
    document.getElementById('btn-new-equip')?.addEventListener('click', () => _openEquipForm(null));
    document.getElementById('btn-equip-back')?.addEventListener('click', () => {
      document.getElementById('equip-form-view').classList.add('hidden');
      document.getElementById('equip-list-view').classList.remove('hidden');
    });
    document.getElementById('btn-equip-cancel')?.addEventListener('click', () => {
      document.getElementById('equip-form-view').classList.add('hidden');
      document.getElementById('equip-list-view').classList.remove('hidden');
    });
    document.getElementById('btn-add-equip-item')?.addEventListener('click', () => {
      _addEquipItemRow(document.getElementById('equip-items-container'));
    });
    document.getElementById('form-equipment')?.addEventListener('submit', _saveEquipRecord);

    // Event delegation for list (cards + delete) — set once
    document.getElementById('equip-list-container')?.addEventListener('click', async e => {
      const printBtn = e.target.closest('.equip-print-btn');
      if (printBtn) {
        e.stopPropagation();
        const id  = Number(printBtn.dataset.id);
        const rec = await getById('equipamentos', id);
        if (!rec) return;
        const cls = await window.getAll('clients');
        const obj = cls.find(c => String(c.id) === String(rec.client_id));
        _printEquipReport(rec, obj?.name || obj?.trade_name || String(rec.client_id));
        return;
      }
      const delBtn = e.target.closest('.equip-delete-btn');
      if (delBtn) {
        e.stopPropagation();
        const id = Number(delBtn.dataset.id);
        if (!confirm('Excluir esta vistoria?')) return;
        const recToDel = await getById('equipamentos', id);
        const db = await openDB();
        await new Promise((res, rej) => {
          const tx = db.transaction('equipamentos', 'readwrite');
          tx.objectStore('equipamentos').delete(id);
          tx.oncomplete = res; tx.onerror = rej;
        });
        if (recToDel?.synced) {
          deleteSheetDB(SHEETS.EQUIPAMENTOS, id).catch(() => {});
          const driveIds = (recToDel.items || [])
            .filter(i => i.photo_drive_id)
            .map(i => i.photo_drive_id);
          if (driveIds.length) callGAS('deleteEquipPhotos', null, driveIds).catch(() => {});
        }
        await _renderEquipList();
        await _checkEquipAlerts();
        const all = await dbGetAll_raw('equipamentos');
        const badge = document.getElementById('equip-count');
        if (badge) badge.textContent = all.length;
        return;
      }
      const card = e.target.closest('.equip-card');
      if (card) _openEquipForm(Number(card.dataset.id));
    });

    // Badge
    const all = await dbGetAll_raw('equipamentos');
    const badge = document.getElementById('equip-count');
    if (badge) badge.textContent = all.length;

    await _renderEquipList();
    await _checkEquipAlerts();
  }

  } // fim initApp()

  // ── Esconder barra de navegação quando teclado virtual estiver aberto ──
  // Fallback JS para browsers que não suportam CSS :has() (iOS Safari < 15.4)
  if (!CSS.supports('selector(body:has(input:focus))')) {
    const bnav = document.getElementById('bottom-nav');
    if (bnav) {
      document.addEventListener('focusin', e => {
        if (e.target.matches('input, textarea')) bnav.classList.add('kb-hidden');
      });
      document.addEventListener('focusout', () => {
        setTimeout(() => {
          if (!document.activeElement?.matches('input, textarea')) {
            bnav.classList.remove('kb-hidden');
          }
        }, 150);
      });
    }
  }

}); // fim DOMContentLoaded
