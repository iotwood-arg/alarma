/**
 * API de la alarma PPA Codigus 4D sobre Google Sheets.
 *
 * Instalación (detalle en README.md):
 *  1. Crear una planilla de Google -> Extensiones -> Apps Script -> pegar este archivo.
 *  2. Ejecutar configurarPlanilla() una vez (crea las pestañas y el TOKEN; míralo en el registro).
 *  3. Ejecutar instalarDisparador() (aviso si el ESP32 deja de reportar).
 *  4. Los avisos (Telegram / email) se configuran desde la app (⚙ → Avisos).
 *     También se pueden cargar a mano en Propiedades del script:
 *     TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, EMAIL_AVISOS.
 *  5. Implementar -> Nueva implementación -> Aplicación web
 *     (Ejecutar como: yo; Quién tiene acceso: cualquier usuario).
 *
 * Acciones (parámetro "accion", siempre con "token"):
 *  - estado   (PWA)   : devuelve estado, comandos y últimos eventos.
 *  - reporte  (ESP32) : datos=<JSON> con el estado; responde los comandos.
 *  - sirena   (PWA)   : valor=1 habilita / 0 corta la sirena.
 *  - armar    (PWA)   : valor="armar" | "desarmar".
 *  - borrar_eventos (PWA): vacía la pestaña Eventos.
 *  - avisos, avisos_guardar, detectar_chat, probar_aviso (PWA): configuración de avisos
 *    (canales Telegram / email y qué tipos de aviso se envían).
 */

const HOJA = { ESTADO: 'Estado', COMANDOS: 'Comandos', EVENTOS: 'Eventos' };
const MAX_EVENTOS = 500;
const EVENTOS_A_DEVOLVER = 30;
const SOLICITUD_VENCE_MS = 2 * 60 * 1000;   // una orden de arme vence a los 2 minutos
const OFFLINE_MS = 5 * 60 * 1000;           // sin reportes por 5 min = ESP32 desconectado
// Tipos de aviso que se pueden elegir desde la app (⚙ → Avisos).
// Cada categoría agrupa tipos de evento; "conexion" son los avisos de ESP32
// sin conexión / reconectado. Se guarda en la propiedad AVISOS_TIPOS.
const CATEGORIAS_AVISO = {
  disparo: ['disparo'],
  arme: ['armado', 'desarmado'],
  fallas: ['falla_armar', 'falla_desarmar'],
  conexion: [],
};
const AVISOS_POR_DEFECTO = { disparo: true, arme: true, fallas: true, conexion: true };

// ============================================================================
//  Instalación
// ============================================================================
function configurarPlanilla() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  crearKV_(ss, HOJA.ESTADO, [
    ['armado', 0], ['sirena', 0], ['corte_sirena', 0],
    ['ultimo_contacto', ''], ['rssi', ''], ['bateria_v', ''], ['uptime_s', ''],
  ]);
  crearKV_(ss, HOJA.COMANDOS, [
    ['sirena_habilitada', 1], ['armar_solicitud', ''], ['solicitud_id', ''], ['ultimo_resultado', ''],
  ]);

  const ev = ss.getSheetByName(HOJA.EVENTOS) || ss.insertSheet(HOJA.EVENTOS);
  if (ev.getLastRow() === 0) {
    // La columna "zonas" queda vacía (reservada para un futuro receptor de 433 MHz).
    ev.getRange(1, 1, 1, 4).setValues([['fecha', 'tipo', 'zonas', 'detalle']]);
    ev.setFrozenRows(1);
  }

  // solicitud_id como texto para no perder dígitos
  ss.getSheetByName(HOJA.COMANDOS).getRange('B:B').setNumberFormat('@');

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TOKEN')) {
    props.setProperty('TOKEN', Utilities.getUuid().replace(/-/g, ''));
  }
  Logger.log('TOKEN (cópialo en config.h y en la app): ' + props.getProperty('TOKEN'));
}

function instalarDisparador() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'revisarConexion')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('revisarConexion').timeBased().everyMinutes(5).create();
  Logger.log('Disparador instalado: revisarConexion cada 5 minutos');
}

function probarAviso() {
  avisar_('🔔 Prueba de aviso de la alarma: si lees esto, los avisos funcionan.');
}

// ============================================================================
//  Web App
// ============================================================================
function doGet(e) {
  return manejar_((e && e.parameter) || {});
}

function doPost(e) {
  let p = {};
  try { p = JSON.parse(e.postData.contents); } catch (err) { /* cuerpo vacío o no JSON */ }
  return manejar_(Object.assign({}, (e && e.parameter) || {}, p));
}

function manejar_(p) {
  const token = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!token || String(p.token || '') !== token) return json_({ ok: false, error: 'token invalido' });

  try {
    switch (p.accion) {
      case 'estado': return json_(Object.assign({ ok: true }, leerTodo_()));
      case 'reporte': return json_(conBloqueo_(() => reporte_(p)));
      case 'sirena': return json_(conBloqueo_(() => cmdSirena_(p)));
      case 'armar': return json_(conBloqueo_(() => cmdArmar_(p)));
      case 'borrar_eventos': return json_(conBloqueo_(() => borrarEventos_()));
      case 'avisos': return json_(leerAvisos_());
      case 'avisos_guardar': return json_(conBloqueo_(() => guardarAvisos_(p)));
      case 'detectar_chat': return json_(detectarChat_(p));
      case 'probar_aviso': return json_({ ok: true, resultado: avisar_('🔔 Prueba de aviso de la alarma: si lees esto, los avisos funcionan.') });
      default: return json_({ ok: false, error: 'accion desconocida' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

// ============================================================================
//  Acciones
// ============================================================================
function reporte_(p) {
  const d = typeof p.datos === 'string' ? JSON.parse(p.datos) : (p.datos || {});
  const ahora = new Date();

  const cambios = {
    ultimo_contacto: ahora,
    rssi: d.rssi != null ? d.rssi : '',
    bateria_v: d.bat != null ? d.bat : '',
    uptime_s: d.up != null ? d.up : '',
  };
  if ('armado' in d) cambios.armado = d.armado ? 1 : 0;
  if ('sirena' in d) cambios.sirena = d.sirena ? 1 : 0;
  if ('corte' in d) cambios.corte_sirena = d.corte ? 1 : 0;
  escribirKV_(HOJA.ESTADO, cambios);

  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('OFFLINE_AVISADO')) {
    props.deleteProperty('OFFLINE_AVISADO');
    registrarEvento_('conexion', 'ESP32 reconectado', ahora);
    if (avisoActivo_('conexion')) avisar_('✅ El ESP32 de la alarma volvió a conectarse.');
  }

  let cmd = leerKV_(HOJA.COMANDOS);
  (d.ev || []).forEach(ev => {
    // Origen del arme/desarme: lo decide el Apps Script con las órdenes de la app.
    if ((ev.t === 'armado' || ev.t === 'desarmado') && !ev.d) {
      ev.d = origenEsApp_(ev.t, cmd, props) ? 'desde la app' : 'desde la central (teclado o control)';
    }
    registrarEvento_(ev.t, ev.d || '', ahora);
    if (avisoActivo_(categoriaAviso_(ev.t))) avisar_(textoAviso_(ev));
  });

  if (d.ack && String(d.ack) === String(cmd.solicitud_id)) {
    registrarEvento_('comando', (cmd.armar_solicitud || '?') + ' → ' + (d.res || ''), ahora);
    if (d.res === 'armado_ok' || d.res === 'desarmado_ok') {
      // Por si el evento de arme/desarme llega en un reporte posterior a la confirmación
      props.setProperty('ULTIMO_OK_APP', JSON.stringify({ res: d.res, t: Date.now(), id: String(cmd.solicitud_id) }));
    }
    escribirKV_(HOJA.COMANDOS, { armar_solicitud: '', ultimo_resultado: d.res || '' });
    cmd = leerKV_(HOJA.COMANDOS);
  } else if (cmd.armar_solicitud && Date.now() - Number(cmd.solicitud_id) > SOLICITUD_VENCE_MS) {
    registrarEvento_('comando', cmd.armar_solicitud + ' → vencida (el ESP32 no la ejecutó a tiempo)', ahora);
    escribirKV_(HOJA.COMANDOS, { armar_solicitud: '', ultimo_resultado: 'vencida' });
    cmd = leerKV_(HOJA.COMANDOS);
  }

  return {
    ok: true,
    comandos: {
      s: Number(cmd.sirena_habilitada) === 0 ? 0 : 1,
      a: cmd.armar_solicitud || '',
      id: String(cmd.solicitud_id || ''),
    },
  };
}

function cmdSirena_(p) {
  const v = Number(p.valor) === 0 ? 0 : 1;
  escribirKV_(HOJA.COMANDOS, { sirena_habilitada: v });
  registrarEvento_('app', v ? 'Sirena habilitada desde la app' : 'Sirena CORTADA desde la app', new Date());
  return Object.assign({ ok: true }, leerTodo_());
}

function cmdArmar_(p) {
  const v = String(p.valor || '');
  if (v !== 'armar' && v !== 'desarmar') return { ok: false, error: 'valor invalido' };
  escribirKV_(HOJA.COMANDOS, {
    armar_solicitud: v,
    solicitud_id: String(Date.now()),
    ultimo_resultado: 'pendiente',
  });
  registrarEvento_('app', 'Solicitud desde la app: ' + v, new Date());
  return Object.assign({ ok: true }, leerTodo_());
}

// ¿El arme/desarme (tipo 'armado' | 'desarmado') lo pidió la app?
// Sí, si hay una orden de la app pendiente del mismo tipo, o si el ESP32 la
// confirmó (armado_ok / desarmado_ok) hace menos de ORIGEN_APP_MS. Cada orden
// se usa una sola vez (ORIGEN_APP_USADO), para no atribuirle a la app un arme
// posterior hecho desde el teclado o el control.
const ORIGEN_APP_MS = 60 * 1000;

function origenEsApp_(tipo, cmd, props) {
  const pedido = tipo === 'armado' ? 'armar' : 'desarmar';
  const okEsperado = tipo === 'armado' ? 'armado_ok' : 'desarmado_ok';
  let id = '';
  if (cmd.armar_solicitud === pedido) {
    id = String(cmd.solicitud_id || '');
  } else {
    let u = {};
    try { u = JSON.parse(props.getProperty('ULTIMO_OK_APP') || '{}'); } catch (err) { /* dañado: se ignora */ }
    if (u.res === okEsperado && Date.now() - Number(u.t) < ORIGEN_APP_MS) id = String(u.id || '');
  }
  if (!id || props.getProperty('ORIGEN_APP_USADO') === id) return false;
  props.setProperty('ORIGEN_APP_USADO', id);
  return true;
}

function borrarEventos_() {
  const h = hoja_(HOJA.EVENTOS);
  const n = h.getLastRow();
  if (n >= 2) h.deleteRows(2, n - 1);
  return Object.assign({ ok: true }, leerTodo_());
}

// ============================================================================
//  Disparador: ESP32 sin conexión
// ============================================================================
function revisarConexion() {
  const est = leerKV_(HOJA.ESTADO);
  const ultimo = est.ultimo_contacto instanceof Date ? est.ultimo_contacto.getTime() : 0;
  const props = PropertiesService.getScriptProperties();
  if (ultimo && Date.now() - ultimo > OFFLINE_MS && !props.getProperty('OFFLINE_AVISADO')) {
    props.setProperty('OFFLINE_AVISADO', '1');
    registrarEvento_('conexion', 'ESP32 sin conexión', new Date());
    if (avisoActivo_('conexion')) avisar_('⚠️ El ESP32 de la alarma no reporta desde ' +
      Utilities.formatDate(new Date(ultimo), Session.getScriptTimeZone(), 'dd/MM HH:mm') +
      '. Puede haber un corte de WiFi o de energía.');
  }
}

// ============================================================================
//  Avisos (Telegram y/o email)
// ============================================================================
// Categoría de aviso de un tipo de evento ('' si ese evento no avisa nunca).
function categoriaAviso_(tipo) {
  return Object.keys(CATEGORIAS_AVISO).find(c => CATEGORIAS_AVISO[c].indexOf(tipo) >= 0) || '';
}

// Qué categorías de aviso están activas (lo guardado, completado con los valores por defecto).
function tiposAviso_() {
  let guardados = {};
  try { guardados = JSON.parse(PropertiesService.getScriptProperties().getProperty('AVISOS_TIPOS') || '{}'); } catch (err) { /* valor dañado: por defecto */ }
  const r = {};
  Object.keys(AVISOS_POR_DEFECTO).forEach(c => { r[c] = c in guardados ? !!guardados[c] : AVISOS_POR_DEFECTO[c]; });
  return r;
}

function avisoActivo_(categoria) {
  return !!categoria && tiposAviso_()[categoria] === true;
}

function textoAviso_(ev) {
  const det = ev.d ? '\n' + ev.d : '';
  switch (ev.t) {
    case 'disparo':
      return '🚨 ALARMA DISPARADA' + det;
    case 'armado':
      return '🔒 Alarma ARMADA' + det;
    case 'desarmado':
      return '🔓 Alarma DESARMADA' + det;
    case 'falla_armar':
      return '⚠️ No se pudo armar la alarma.' + det;
    case 'falla_desarmar':
      return '⚠️ No se pudo desarmar la alarma desde la app.' + det;
    default:
      return 'Alarma: ' + ev.t + det;
  }
}

// Envía el aviso por los canales configurados. Devuelve el resultado de cada uno.
function avisar_(texto) {
  const props = PropertiesService.getScriptProperties();
  const tgToken = props.getProperty('TELEGRAM_TOKEN');
  const tgChat = props.getProperty('TELEGRAM_CHAT_ID');
  const email = props.getProperty('EMAIL_AVISOS');
  const res = { telegram: 'no configurado', email: 'no configurado' };
  if (tgToken && tgChat) {
    try {
      const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ chat_id: tgChat, text: texto }),
        muteHttpExceptions: true,
      });
      const j = JSON.parse(r.getContentText() || '{}');
      res.telegram = j.ok ? 'ok' : 'error: ' + (j.description || ('HTTP ' + r.getResponseCode()));
    } catch (err) {
      res.telegram = 'error: ' + err;
    }
    if (res.telegram !== 'ok') console.error('Telegram: ' + res.telegram);
  }
  if (email) {
    try {
      MailApp.sendEmail(email, 'Alarma: aviso', texto);
      res.email = 'ok';
    } catch (err) {
      res.email = 'error: ' + err;
      console.error('Email: ' + err);
    }
  }
  return res;
}

// ============================================================================
//  Configuración de avisos desde la app
// ============================================================================
const RE_TOKEN_BOT = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function enmascarar_(t) {
  if (!t) return '';
  const [id, clave] = t.split(':');
  return id + ':…' + (clave || '').slice(-4);
}

function leerAvisos_() {
  const props = PropertiesService.getScriptProperties();
  return {
    ok: true,
    telegram_token: enmascarar_(props.getProperty('TELEGRAM_TOKEN')),  // nunca se devuelve completo
    telegram_chat: props.getProperty('TELEGRAM_CHAT_ID') || '',
    telegram_chat_nombre: props.getProperty('TELEGRAM_CHAT_NOMBRE') || '',
    email: props.getProperty('EMAIL_AVISOS') || '',
    tipos: tiposAviso_(),
  };
}

// tg_token: vacío = no cambiar. borrar_telegram: true = quita token y chat.
// tipos: { disparo, arme, fallas, conexion } con true/false (opcional).
function guardarAvisos_(p) {
  const props = PropertiesService.getScriptProperties();
  if (p.borrar_telegram) {
    ['TELEGRAM_TOKEN', 'TELEGRAM_CHAT_ID', 'TELEGRAM_CHAT_NOMBRE'].forEach(k => props.deleteProperty(k));
  } else {
    const tok = String(p.tg_token || '').trim();
    if (tok) {
      if (!RE_TOKEN_BOT.test(tok)) return { ok: false, error: 'El token del bot no tiene el formato 123456:ABC…' };
      props.setProperty('TELEGRAM_TOKEN', tok);
    }
    if (p.tg_chat !== undefined) {
      const chat = String(p.tg_chat || '').trim();
      if (chat && !/^-?\d+$/.test(chat)) return { ok: false, error: 'El chat debe ser un número' };
      if (chat) props.setProperty('TELEGRAM_CHAT_ID', chat); else props.deleteProperty('TELEGRAM_CHAT_ID');
      if (p.tg_chat_nombre !== undefined) props.setProperty('TELEGRAM_CHAT_NOMBRE', String(p.tg_chat_nombre || '').slice(0, 80));
    }
  }
  if (p.email !== undefined) {
    const email = String(p.email || '').trim();
    if (email && !RE_EMAIL.test(email)) return { ok: false, error: 'El email no es válido' };
    if (email) props.setProperty('EMAIL_AVISOS', email); else props.deleteProperty('EMAIL_AVISOS');
  }
  if (p.tipos && typeof p.tipos === 'object') {
    const tipos = tiposAviso_();
    Object.keys(AVISOS_POR_DEFECTO).forEach(c => { if (c in p.tipos) tipos[c] = !!p.tipos[c]; });
    props.setProperty('AVISOS_TIPOS', JSON.stringify(tipos));
  }
  registrarEvento_('app', 'Configuración de avisos actualizada', new Date());
  return leerAvisos_();
}

// Busca el último chat que le escribió al bot (hay que mandarle un mensaje antes).
function detectarChat_(p) {
  const tok = String(p.tg_token || '').trim() || PropertiesService.getScriptProperties().getProperty('TELEGRAM_TOKEN');
  if (!tok) return { ok: false, error: 'Primero escribe el token del bot' };
  if (!RE_TOKEN_BOT.test(tok)) return { ok: false, error: 'El token del bot no tiene el formato 123456:ABC…' };
  const r = UrlFetchApp.fetch('https://api.telegram.org/bot' + tok + '/getUpdates', { muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  if (!j.ok) return { ok: false, error: 'Telegram respondió: ' + (j.description || ('HTTP ' + r.getResponseCode())) };
  const chats = (j.result || [])
    .map(u => (u.message || u.edited_message || u.channel_post || u.my_chat_member || {}).chat)
    .filter(Boolean);
  if (!chats.length) {
    return { ok: false, error: 'No hay mensajes: abre tu bot en Telegram, envíale "hola" y vuelve a intentar.' };
  }
  const c = chats[chats.length - 1];
  const nombre = c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username || '';
  return { ok: true, chat_id: String(c.id), nombre };
}

// ============================================================================
//  Utilidades de planilla
// ============================================================================
function leerTodo_() {
  return {
    ahora: new Date(),
    estado: leerKV_(HOJA.ESTADO),
    comandos: leerKV_(HOJA.COMANDOS),
    eventos: leerEventos_(EVENTOS_A_DEVOLVER),
  };
}

function hoja_(nombre) {
  const h = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nombre);
  if (!h) throw new Error('Falta la pestaña "' + nombre + '": ejecuta configurarPlanilla()');
  return h;
}

function crearKV_(ss, nombre, filas) {
  const h = ss.getSheetByName(nombre) || ss.insertSheet(nombre);
  if (h.getLastRow() === 0) {
    h.getRange(1, 1, 1, 2).setValues([['clave', 'valor']]);
    h.getRange(2, 1, filas.length, 2).setValues(filas);
    h.setFrozenRows(1);
  } else {
    const kv = leerKV_(nombre);
    filas.filter(f => !(f[0] in kv)).forEach(f => h.appendRow(f));
  }
}

function leerKV_(nombre) {
  const h = hoja_(nombre);
  const n = h.getLastRow();
  const o = {};
  if (n < 2) return o;
  h.getRange(2, 1, n - 1, 2).getValues().forEach(([k, v]) => { if (k !== '') o[k] = v; });
  return o;
}

function escribirKV_(nombre, cambios) {
  const h = hoja_(nombre);
  const n = h.getLastRow();
  const valores = n >= 2 ? h.getRange(2, 1, n - 1, 2).getValues() : [];
  const vistos = {};
  valores.forEach(f => {
    if (f[0] in cambios) { f[1] = cambios[f[0]]; vistos[f[0]] = true; }
  });
  if (valores.length) h.getRange(2, 1, valores.length, 2).setValues(valores);
  Object.keys(cambios).filter(k => !vistos[k]).forEach(k => h.appendRow([k, cambios[k]]));
}

function leerEventos_(cuantos) {
  const h = hoja_(HOJA.EVENTOS);
  const n = h.getLastRow();
  if (n < 2) return [];
  const desde = Math.max(2, n - cuantos + 1);
  return h.getRange(desde, 1, n - desde + 1, 4).getValues()
    .reverse()
    .map(([fecha, tipo, , detalle]) => ({ fecha, tipo, detalle: String(detalle) }));
}

function registrarEvento_(tipo, detalle, fecha) {
  const h = hoja_(HOJA.EVENTOS);
  // La 3ª columna ("zonas") queda vacía: se mantiene para no desalinear planillas existentes.
  h.appendRow([fecha || new Date(), String(tipo || ''), '', String(detalle || '')]);
  const sobran = h.getLastRow() - 1 - MAX_EVENTOS;
  if (sobran > 0) h.deleteRows(2, sobran);
}

function conBloqueo_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
