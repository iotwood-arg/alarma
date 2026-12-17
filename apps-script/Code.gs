/**
 * API de la alarma PPA Codigus 4D sobre Google Sheets.
 *
 * Instalación (detalle en README.md):
 *  1. Crear una planilla de Google -> Extensiones -> Apps Script -> pegar este archivo.
 *  2. Ejecutar configurarPlanilla() una vez (crea las pestañas y el TOKEN; míralo en el registro).
 *  3. Ejecutar instalarDisparador() (aviso si el ESP32 deja de reportar).
 *  4. (Opcional) Propiedades del script: TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, EMAIL_AVISOS.
 *  5. Implementar -> Nueva implementación -> Aplicación web
 *     (Ejecutar como: yo; Quién tiene acceso: cualquier usuario).
 *
 * Acciones (parámetro "accion", siempre con "token"):
 *  - estado   (PWA)   : devuelve estado, comandos, zonas y últimos eventos.
 *  - reporte  (ESP32) : datos=<JSON> con el estado; responde los comandos.
 *  - sirena   (PWA)   : valor=1 habilita / 0 corta la sirena.
 *  - armar    (PWA)   : valor="armar" | "desarmar".
 *  - zona     (PWA)   : zona=1..4, nombre, sensores.
 */

const HOJA = { ESTADO: 'Estado', COMANDOS: 'Comandos', ZONAS: 'Zonas', EVENTOS: 'Eventos' };
const MAX_EVENTOS = 500;
const EVENTOS_A_DEVOLVER = 30;
const SOLICITUD_VENCE_MS = 2 * 60 * 1000;   // una orden de arme vence a los 2 minutos
const OFFLINE_MS = 5 * 60 * 1000;           // sin reportes por 5 min = ESP32 desconectado
const TIPOS_CON_AVISO = ['disparo', 'falla_armar', 'falla_desarmar'];

// ============================================================================
//  Instalación
// ============================================================================
function configurarPlanilla() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  crearKV_(ss, HOJA.ESTADO, [
    ['zona1', 0], ['zona2', 0], ['zona3', 0], ['zona4', 0],
    ['armado', 0], ['sirena', 0], ['corte_sirena', 0],
    ['ultimo_contacto', ''], ['rssi', ''], ['bateria_v', ''], ['uptime_s', ''],
  ]);
  crearKV_(ss, HOJA.COMANDOS, [
    ['sirena_habilitada', 1], ['armar_solicitud', ''], ['solicitud_id', ''], ['ultimo_resultado', ''],
  ]);

  const z = ss.getSheetByName(HOJA.ZONAS) || ss.insertSheet(HOJA.ZONAS);
  if (z.getLastRow() === 0) {
    z.getRange(1, 1, 5, 3).setValues([
      ['zona', 'nombre', 'sensores'],
      [1, 'Zona 1', ''], [2, 'Zona 2', ''], [3, 'Zona 3', ''], [4, 'Zona 4', ''],
    ]);
    z.setFrozenRows(1);
  }

  const ev = ss.getSheetByName(HOJA.EVENTOS) || ss.insertSheet(HOJA.EVENTOS);
  if (ev.getLastRow() === 0) {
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
      case 'zona': return json_(conBloqueo_(() => cmdZona_(p)));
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
  if (Array.isArray(d.z)) d.z.forEach((v, i) => { cambios['zona' + (i + 1)] = Number(v) || 0; });
  if ('armado' in d) cambios.armado = d.armado ? 1 : 0;
  if ('sirena' in d) cambios.sirena = d.sirena ? 1 : 0;
  if ('corte' in d) cambios.corte_sirena = d.corte ? 1 : 0;
  escribirKV_(HOJA.ESTADO, cambios);

  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('OFFLINE_AVISADO')) {
    props.deleteProperty('OFFLINE_AVISADO');
    registrarEvento_('conexion', [], 'ESP32 reconectado', ahora);
    avisar_('✅ El ESP32 de la alarma volvió a conectarse.');
  }

  const zonas = leerZonas_();
  (d.ev || []).forEach(ev => {
    registrarEvento_(ev.t, ev.z || [], ev.d || '', ahora);
    if (TIPOS_CON_AVISO.indexOf(ev.t) >= 0) avisar_(textoAviso_(ev, zonas));
  });

  let cmd = leerKV_(HOJA.COMANDOS);
  if (d.ack && String(d.ack) === String(cmd.solicitud_id)) {
    registrarEvento_('comando', [], (cmd.armar_solicitud || '?') + ' → ' + (d.res || ''), ahora);
    escribirKV_(HOJA.COMANDOS, { armar_solicitud: '', ultimo_resultado: d.res || '' });
    cmd = leerKV_(HOJA.COMANDOS);
  } else if (cmd.armar_solicitud && Date.now() - Number(cmd.solicitud_id) > SOLICITUD_VENCE_MS) {
    registrarEvento_('comando', [], cmd.armar_solicitud + ' → vencida (el ESP32 no la ejecutó a tiempo)', ahora);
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
  registrarEvento_('app', [], v ? 'Sirena habilitada desde la app' : 'Sirena CORTADA desde la app', new Date());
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
  registrarEvento_('app', [], 'Solicitud desde la app: ' + v, new Date());
  return Object.assign({ ok: true }, leerTodo_());
}

function cmdZona_(p) {
  const n = Number(p.zona);
  if (!(n >= 1 && n <= 4)) return { ok: false, error: 'zona invalida' };
  const h = hoja_(HOJA.ZONAS);
  const nombre = String(p.nombre || ('Zona ' + n)).slice(0, 60);
  const sensores = String(p.sensores || '').slice(0, 500);
  h.getRange(n + 1, 1, 1, 3).setValues([[n, nombre, sensores]]);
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
    registrarEvento_('conexion', [], 'ESP32 sin conexión', new Date());
    avisar_('⚠️ El ESP32 de la alarma no reporta desde ' +
      Utilities.formatDate(new Date(ultimo), Session.getScriptTimeZone(), 'dd/MM HH:mm') +
      '. Puede haber un corte de WiFi o de energía.');
  }
}

// ============================================================================
//  Avisos (Telegram y/o email)
// ============================================================================
function textoAviso_(ev, zonas) {
  const lista = (ev.z || []).map(n => {
    const z = zonas.find(x => Number(x.zona) === Number(n)) || { nombre: 'Zona ' + n, sensores: '' };
    return '• Zona ' + n + ' – ' + z.nombre + (z.sensores ? ' (' + z.sensores.replace(/\n/g, ', ') + ')' : '');
  }).join('\n');
  const det = ev.d ? '\n' + ev.d : '';
  switch (ev.t) {
    case 'disparo':
      return '🚨 ALARMA DISPARADA\n' + (lista || 'Zona no identificada') + det;
    case 'falla_armar':
      return '⚠️ No se pudo armar la alarma.' + (lista ? '\nZonas abiertas:\n' + lista : '') + det;
    case 'falla_desarmar':
      return '⚠️ No se pudo desarmar la alarma desde la app.' + det;
    default:
      return 'Alarma: ' + ev.t + det;
  }
}

function avisar_(texto) {
  const props = PropertiesService.getScriptProperties();
  const tgToken = props.getProperty('TELEGRAM_TOKEN');
  const tgChat = props.getProperty('TELEGRAM_CHAT_ID');
  const email = props.getProperty('EMAIL_AVISOS');
  if (tgToken && tgChat) {
    try {
      UrlFetchApp.fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ chat_id: tgChat, text: texto }),
        muteHttpExceptions: true,
      });
    } catch (err) { console.error('Telegram: ' + err); }
  }
  if (email) {
    try { MailApp.sendEmail(email, 'Alarma: aviso', texto); } catch (err) { console.error('Email: ' + err); }
  }
}

// ============================================================================
//  Utilidades de planilla
// ============================================================================
function leerTodo_() {
  return {
    ahora: new Date(),
    estado: leerKV_(HOJA.ESTADO),
    comandos: leerKV_(HOJA.COMANDOS),
    zonas: leerZonas_(),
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

function leerZonas_() {
  const h = hoja_(HOJA.ZONAS);
  const n = h.getLastRow();
  if (n < 2) return [];
  return h.getRange(2, 1, n - 1, 3).getValues()
    .filter(f => f[0] !== '')
    .map(([zona, nombre, sensores]) => ({ zona: Number(zona), nombre: String(nombre), sensores: String(sensores) }));
}

function leerEventos_(cuantos) {
  const h = hoja_(HOJA.EVENTOS);
  const n = h.getLastRow();
  if (n < 2) return [];
  const desde = Math.max(2, n - cuantos + 1);
  return h.getRange(desde, 1, n - desde + 1, 4).getValues()
    .reverse()
    .map(([fecha, tipo, zonas, detalle]) => ({ fecha, tipo, zonas: String(zonas), detalle: String(detalle) }));
}

function registrarEvento_(tipo, zonas, detalle, fecha) {
  const h = hoja_(HOJA.EVENTOS);
  // Zonas separadas por espacio: "2,3" se interpretaría como el número 2,3 en planillas en español.
  h.appendRow([fecha || new Date(), String(tipo || ''), (zonas || []).join(' '), String(detalle || '')]);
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
