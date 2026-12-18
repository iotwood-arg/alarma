'use strict';

const LS = { url: 'alarma.url', token: 'alarma.token', ultimoDisparo: 'alarma.ultimoDisparo' };
const REFRESCO_MS = 5000;
const OFFLINE_S = 45;      // sin reporte del ESP32 por más de esto = sin conexión

const TIPOS = {
  inicio: '🔌 ESP32 iniciado',
  zona_abierta: '🚪 Zona abierta',     // solo en eventos viejos (las zonas ya no se leen)
  zona_cerrada: '✔️ Zona cerrada',
  armado: '🔒 Alarma armada',
  desarmado: '🔓 Alarma desarmada',
  disparo: '🚨 ALARMA DISPARADA',
  fin_disparo: '🔕 Fin del disparo',
  falla_armar: '⚠️ Falla al armar',
  falla_desarmar: '⚠️ Falla al desarmar',
  comando: '📨 Comando',
  app: '📱 App',
  conexion: '📶 Conexión',
};

const RESULTADOS = {
  pendiente: 'Esperando al ESP32…',
  armado_ok: 'Armada desde la app ✔',
  desarmado_ok: 'Desarmada desde la app ✔',
  ya_armado: 'Ya estaba armada',
  ya_desarmado: 'Ya estaba desarmada',
  falla_armar: '⚠️ La central no armó: revisa que no haya zonas abiertas',
  falla_desarmar: '⚠️ La central no desarmó',
  vencida: '⚠️ La orden venció: el ESP32 no respondió',
};

let cfg = { url: localStorage.getItem(LS.url) || '', token: localStorage.getItem(LS.token) || '' };
let datos = null;
let ocupado = false;
let sirenaPedida = null;   // valor elegido en el interruptor mientras se guarda
// Las lecturas periódicas pueden llegar tarde, con datos de antes de una orden:
// cada una lleva un número y se descartan las anteriores a pedidoMinimo.
let ultimoPedido = 0;
let pedidoMinimo = 0;
let timer = null;

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
//  API
// ---------------------------------------------------------------------------
async function api(accion, extra = {}) {
  if (!cfg.url || !cfg.token) throw new Error('Falta configurar');
  let r;
  if (accion === 'estado') {
    const u = new URL(cfg.url);
    u.searchParams.set('accion', 'estado');
    u.searchParams.set('token', cfg.token);
    r = await fetch(u, { cache: 'no-store' });
  } else {
    // text/plain evita la consulta previa CORS que Apps Script no responde
    r = await fetch(cfg.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ accion, token: cfg.token }, extra)),
    });
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Error del servidor');
  return j;
}

async function refrescar() {
  if (!cfg.url || !cfg.token) { mostrarConfigPendiente(true); return; }
  mostrarConfigPendiente(false);
  const n = ++ultimoPedido;
  const viejo = () => ocupado || n < pedidoMinimo;
  try {
    const nuevos = await api('estado');
    if (viejo()) return;
    pedidoMinimo = n;
    datos = nuevos;
    render();
    revisarDisparoNuevo();
  } catch (e) {
    if (!viejo()) setChip('Error: ' + e.message, 'mal');
  }
}

async function accion(nombre, extra, mensaje) {
  if (ocupado) { toast('Espera a que termine la orden anterior'); return; }
  ocupado = true;
  if (nombre === 'sirena') sirenaPedida = extra.valor === 1;
  render();
  let error = null;
  try {
    datos = await api(nombre, extra);
  } catch (e) {
    error = e;
  }
  ocupado = false;
  sirenaPedida = null;
  pedidoMinimo = ++ultimoPedido;   // invalida las lecturas que salieron antes
  render();
  if (error) {
    toast('No se pudo: ' + error.message);
    refrescar();                   // puede haberse aplicado igual: se relee el valor real
  } else if (mensaje) {
    toast(mensaje);
  }
}

// ---------------------------------------------------------------------------
//  Render
// ---------------------------------------------------------------------------
function segundosDesde(fecha) {
  if (!fecha || !datos) return Infinity;
  const t = new Date(fecha).getTime();
  if (isNaN(t)) return Infinity;
  return (new Date(datos.ahora).getTime() - t) / 1000;
}

function haceTexto(s) {
  if (!isFinite(s)) return 'nunca';
  if (s < 60) return 'hace ' + Math.max(0, Math.round(s)) + ' s';
  if (s < 3600) return 'hace ' + Math.round(s / 60) + ' min';
  if (s < 86400) return 'hace ' + Math.round(s / 3600) + ' h';
  return 'hace ' + Math.round(s / 86400) + ' días';
}

function setChip(texto, clase) {
  const c = $('conexion');
  c.textContent = texto;
  c.className = 'chip ' + (clase || '');
}

function render() {
  if (!datos) return;
  const e = datos.estado || {};
  const c = datos.comandos || {};
  const seg = segundosDesde(e.ultimo_contacto);
  const online = seg <= OFFLINE_S;

  setChip(online ? 'ESP32 en línea' : 'ESP32 sin conexión', online ? 'ok' : 'mal');
  $('ultimoContacto').textContent = haceTexto(seg);
  $('rssi').textContent = e.rssi !== '' && e.rssi != null ? e.rssi + ' dBm' : '—';
  $('bateria').textContent = e.bateria_v !== '' && e.bateria_v != null ? Number(e.bateria_v).toFixed(2) + ' V' : '—';

  // Armado
  const armado = Number(e.armado) === 1;
  const ea = $('estadoArmado');
  ea.className = 'estado-grande ' + (armado ? 'armada' : 'ok');
  ea.querySelector('.texto').textContent = armado ? 'ARMADA' : 'DESARMADA';

  const pendiente = !!c.armar_solicitud;
  const btn = $('btnArmar');
  btn.disabled = pendiente || ocupado;
  btn.textContent = pendiente ? 'Enviando orden…' : armado ? 'Desarmar' : 'Armar';
  btn.dataset.accion = armado ? 'desarmar' : 'armar';
  $('estadoSolicitud').textContent = RESULTADOS[c.ultimo_resultado] || '';

  // Sirena
  const habilitada = Number(c.sirena_habilitada) !== 0;
  $('chkSirena').checked = sirenaPedida === null ? habilitada : sirenaPedida;
  $('chkSirena').disabled = ocupado;
  const sonando = Number(e.sirena) === 1;
  $('bannerSirena').hidden = !sonando;
  $('btnSilenciar').hidden = !habilitada;
  $('bannerCorte').hidden = habilitada;
  const corteAplicado = Number(e.corte_sirena) === 1;
  $('corteEstado').textContent = corteAplicado ? 'Corte aplicado por el ESP32.' : 'Esperando que el ESP32 aplique el corte…';

  renderEventos();
}

function renderEventos() {
  const ul = $('eventos');
  ul.replaceChildren();
  const lista = datos.eventos || [];
  if (!lista.length) {
    const li = document.createElement('li');
    li.className = 'sub';
    li.textContent = 'Sin eventos todavía';
    ul.append(li);
    return;
  }
  lista.forEach((ev) => {
    const li = document.createElement('li');
    if (ev.tipo === 'disparo') li.className = 'mal';
    const f = document.createElement('time');
    const d = new Date(ev.fecha);
    f.textContent = isNaN(d) ? '' : d.toLocaleString('es', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const t = document.createElement('span');
    t.textContent = (TIPOS[ev.tipo] || ev.tipo) + (ev.detalle ? ' · ' + ev.detalle : '');
    li.append(f, t);
    ul.append(li);
  });
}

function mostrarConfigPendiente(si) {
  $('avisoConfig').hidden = !si;
  if (si) setChip('Sin configurar', '');
}

// ---------------------------------------------------------------------------
//  Notificaciones locales (mientras la app está abierta o en segundo plano reciente)
// ---------------------------------------------------------------------------
function revisarDisparoNuevo() {
  const ev = (datos.eventos || []).find((x) => x.tipo === 'disparo');
  if (!ev) return;
  const clave = String(ev.fecha);
  const anterior = localStorage.getItem(LS.ultimoDisparo);
  localStorage.setItem(LS.ultimoDisparo, clave);
  if (anterior === null || anterior === clave) return;   // primera carga o ya visto
  notificar('🚨 Alarma disparada', 'Abre la app para ver el detalle');
}

async function notificar(titulo, cuerpo) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) reg.showNotification(titulo, { body: cuerpo, icon: 'icon-192.png', tag: 'alarma', renotify: true });
    else new Notification(titulo, { body: cuerpo });
  } catch (e) { /* sin soporte */ }
}

// ---------------------------------------------------------------------------
//  UI
// ---------------------------------------------------------------------------
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3500);
}

function abrirConfig() {
  $('cfgUrl').value = cfg.url;
  $('cfgToken').value = cfg.token;
  $('dlgConfig').showModal();
}

$('btnConfig').addEventListener('click', abrirConfig);
$('btnConfig2').addEventListener('click', abrirConfig);

$('dlgConfig').addEventListener('close', () => {
  if ($('dlgConfig').returnValue !== 'guardar') return;
  cfg.url = $('cfgUrl').value.trim();
  cfg.token = $('cfgToken').value.trim();
  localStorage.setItem(LS.url, cfg.url);
  localStorage.setItem(LS.token, cfg.token);
  refrescar();
});

$('btnArmar').addEventListener('click', () => {
  const a = $('btnArmar').dataset.accion;
  if (!a) return;
  if (!confirm(a === 'armar' ? '¿Armar la alarma?' : '¿Desarmar la alarma?')) return;
  accion('armar', { valor: a }, 'Orden enviada: ' + a);
});

$('chkSirena').addEventListener('change', (ev) => {
  const habilitar = ev.target.checked;
  if (!habilitar && !confirm('¿Cortar la sirena? No va a sonar aunque se dispare la alarma hasta que la vuelvas a habilitar.')) {
    ev.target.checked = true;
    return;
  }
  accion('sirena', { valor: habilitar ? 1 : 0 }, habilitar ? 'Sirena habilitada' : 'Sirena cortada');
});

$('btnBorrarEventos').addEventListener('click', () => {
  if (!datos || !(datos.eventos || []).length) { toast('No hay eventos para borrar'); return; }
  if (!confirm('¿Borrar todos los eventos? No se pueden recuperar.')) return;
  accion('borrar_eventos', {}, 'Eventos borrados');
});

$('btnSilenciar').addEventListener('click', () => {
  accion('sirena', { valor: 0 }, 'Sirena cortada. Vuelve a habilitarla cuando quieras.');
});

$('btnNotif').addEventListener('click', async () => {
  if (!('Notification' in window)) { toast('Este navegador no soporta notificaciones'); return; }
  const p = await Notification.requestPermission();
  toast(p === 'granted' ? 'Avisos activados (con la app abierta). Para avisos siempre, usa Telegram.' : 'Permiso denegado');
  actualizarBotonNotif();
});

// ---------------------------------------------------------------------------
//  Avisos (Telegram / email): se guardan en el Apps Script, no en el celular
// ---------------------------------------------------------------------------
function avEstado(msg, error) {
  const e = $('avEstado');
  e.textContent = msg || '';
  e.style.color = error ? 'var(--mal)' : '';
}

// Casillas de "Qué avisos enviar" ↔ categorías del Apps Script
const CASILLAS_TIPOS = { disparo: 'avTipoDisparo', arme: 'avTipoArme', fallas: 'avTipoFallas', conexion: 'avTipoConexion' };

function mostrarAvisos(a) {
  const tipos = a.tipos || {};
  Object.entries(CASILLAS_TIPOS).forEach(([c, id]) => { $(id).checked = tipos[c] !== false; });
  $('avTgToken').value = '';
  $('avTgGuardado').textContent = a.telegram_token ? 'Token guardado: ' + a.telegram_token + ' (deja el campo vacío para no cambiarlo)' : 'Sin token guardado';
  $('avTgChat').value = a.telegram_chat || '';
  $('avTgChatNombre').textContent = a.telegram_chat_nombre ? 'Chat: ' + a.telegram_chat_nombre : '';
  $('avEmail').value = a.email || '';
  $('btnBorrarTelegram').hidden = !a.telegram_token;
}

async function abrirAvisos() {
  if (!cfg.url || !cfg.token) { toast('Primero configura la URL y el token'); return; }
  avEstado('Cargando…');
  $('dlgAvisos').showModal();
  try {
    mostrarAvisos(await api('avisos'));
    avEstado('');
  } catch (e) {
    avEstado('No se pudo cargar: ' + e.message, true);
  }
}

async function guardarAvisos() {
  const datosAv = {
    tg_token: $('avTgToken').value.trim(),
    tg_chat: $('avTgChat').value.trim(),
    email: $('avEmail').value.trim(),
    tipos: Object.fromEntries(Object.entries(CASILLAS_TIPOS).map(([c, id]) => [c, $(id).checked])),
  };
  if (avisosChatNombre !== null) datosAv.tg_chat_nombre = avisosChatNombre;
  const r = await api('avisos_guardar', datosAv);
  avisosChatNombre = null;
  mostrarAvisos(r);
  return r;
}

let avisosChatNombre = null;

$('btnAbrirAvisos').addEventListener('click', () => { $('dlgConfig').close(); abrirAvisos(); });
$('btnAvisosPie').addEventListener('click', abrirAvisos);

$('btnDetectarChat').addEventListener('click', async () => {
  avEstado('Buscando el chat…');
  try {
    const r = await api('detectar_chat', { tg_token: $('avTgToken').value.trim() });
    $('avTgChat').value = r.chat_id;
    avisosChatNombre = r.nombre || '';
    $('avTgChatNombre').textContent = r.nombre ? 'Chat: ' + r.nombre : '';
    avEstado('Chat encontrado. Toca Guardar.');
  } catch (e) {
    avEstado(e.message, true);
  }
});

$('btnGuardarAvisos').addEventListener('click', async () => {
  avEstado('Guardando…');
  try {
    await guardarAvisos();
    avEstado('Guardado ✔');
  } catch (e) {
    avEstado('No se pudo guardar: ' + e.message, true);
  }
});

$('btnProbarAviso').addEventListener('click', async () => {
  avEstado('Guardando y enviando prueba…');
  try {
    await guardarAvisos();
    const r = (await api('probar_aviso')).resultado || {};
    const linea = (nombre, v) => nombre + ': ' + (v === 'ok' ? 'enviado ✔' : v);
    const error = r.telegram !== 'ok' && r.email !== 'ok';
    avEstado(linea('Telegram', r.telegram) + ' · ' + linea('Email', r.email), error);
  } catch (e) {
    avEstado('No se pudo: ' + e.message, true);
  }
});

$('btnBorrarTelegram').addEventListener('click', async () => {
  if (!confirm('¿Quitar el bot de Telegram? No vas a recibir más avisos por ahí.')) return;
  try {
    mostrarAvisos(await api('avisos_guardar', { borrar_telegram: true }));
    avEstado('Telegram quitado');
  } catch (e) {
    avEstado('No se pudo: ' + e.message, true);
  }
});

function actualizarBotonNotif() {
  const b = $('btnNotif');
  b.hidden = !('Notification' in window) || Notification.permission === 'granted';
}

function programar() {
  clearInterval(timer);
  if (document.visibilityState === 'visible') {
    refrescar();
    timer = setInterval(refrescar, REFRESCO_MS);
  }
}

document.addEventListener('visibilitychange', programar);

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

actualizarBotonNotif();
programar();
