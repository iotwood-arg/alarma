// ============================================================================
//  Portal de configuración (punto de acceso propio del ESP32)
//
//  Abre la red WiFi AP_SSID (clave AP_PASS) con una página en 192.168.4.1 para
//  cargar la red WiFi de la casa, la URL del Apps Script y el token.
//  Se abre:
//    - siempre que no haya una red configurada (sin límite de tiempo),
//    - manteniendo apretado el botón BOOT unos 5 s,
//    - tras PORTAL_SIN_WIFI_MS sin poder conectarse (una vez por caída).
//  Se cierra solo tras PORTAL_TIMEOUT_MS sin uso. Mientras está abierto, la
//  alarma sigue funcionando normalmente (la sirena la maneja otra tarea).
// ============================================================================
#include <WebServer.h>
#include <DNSServer.h>

WebServer servidorPortal(80);
DNSServer dnsPortal;
bool portalAbierto = false;
bool portalSinLimite = false;
bool rutasRegistradas = false;
uint32_t portalUltimaActividad = 0;
String opcionesRedes;
String mensajePortal;

bool portalActivo() { return portalAbierto; }

int portalClientes() { return portalAbierto ? WiFi.softAPgetStationNum() : 0; }

String escaparHtml(const String &s) {
  String o;
  o.reserve(s.length() + 8);
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (c == '&') o += "&amp;";
    else if (c == '<') o += "&lt;";
    else if (c == '>') o += "&gt;";
    else if (c == '"') o += "&quot;";
    else if (c == '\'') o += "&#39;";
    else o += c;
  }
  return o;
}

void escanearRedes() {
  int n = WiFi.scanNetworks();
  opcionesRedes = "";
  for (int i = 0; i < n; i++) {
    String ssid = WiFi.SSID(i);
    if (ssid.isEmpty()) continue;
    bool repetida = false;
    for (int j = 0; j < i; j++)
      if (WiFi.SSID(j) == ssid) repetida = true;
    if (repetida) continue;
    opcionesRedes += "<option value=\"" + escaparHtml(ssid) + "\">" + String(WiFi.RSSI(i)) + " dBm" +
                     (WiFi.encryptionType(i) == WIFI_AUTH_OPEN ? " (abierta)" : "") + "</option>";
  }
  WiFi.scanDelete();
  Serial.printf("[PORTAL] %d redes encontradas\n", n < 0 ? 0 : n);
}

const char ESTILO_PORTAL[] PROGMEM = R"CSS(
body{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;margin:0;padding:16px}
main{max-width:460px;margin:0 auto}h1{font-size:1.3rem}
.t{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:16px;margin-bottom:12px}
label{display:block;margin:12px 0;font-size:.9rem;color:#94a3b8}
input{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:11px;font:inherit;color:#e2e8f0;background:#0f172a;border:1px solid #334155;border-radius:10px}
button{width:100%;padding:14px;font:inherit;font-weight:600;color:#fff;background:#3b82f6;border:0;border-radius:10px;margin-top:8px}
a{color:#60a5fa}.ok{color:#22c55e}.mal{color:#ef4444}.s{color:#94a3b8;font-size:.85rem}.m{background:#14532d;padding:10px;border-radius:10px}
)CSS";

void paginaPortal() {
  portalUltimaActividad = millis();
  bool conectado = WiFi.status() == WL_CONNECTED;
  String h;
  h.reserve(4096);
  h += F("<!DOCTYPE html><html lang='es'><head><meta charset='utf-8'>"
         "<meta name='viewport' content='width=device-width,initial-scale=1'>"
         "<title>Configurar alarma</title><style>");
  h += FPSTR(ESTILO_PORTAL);
  h += F("</style></head><body><main><h1>Configurar alarma</h1>");
  if (mensajePortal.length()) h += "<p class='m'>" + mensajePortal + "</p>";

  h += F("<div class='t'><b>Estado</b><br>");
  if (aj.ssid.isEmpty()) h += F("<span class='mal'>Sin red WiFi configurada</span>");
  else if (conectado)
    h += "<span class='ok'>Conectado a " + escaparHtml(aj.ssid) + "</span><br><span class='s'>IP " +
         WiFi.localIP().toString() + " · " + String(WiFi.RSSI()) + " dBm</span>";
  else h += "<span class='mal'>Sin conexión a " + escaparHtml(aj.ssid) + "</span>";
  h += F("<br><span class='s'>Apps Script: ");
  h += aj.url.isEmpty() ? F("<span class='mal'>falta la URL</span>") : F("URL cargada");
  h += F(" · token: ");
  h += aj.token.isEmpty() ? F("<span class='mal'>falta</span>") : F("cargado");
  h += F("</span></div>");

  h += F("<form method='post' action='/guardar' class='t'><b>Red WiFi de la casa</b>"
         "<label>Nombre de la red<input name='ssid' list='redes' autocomplete='off' value='");
  h += escaparHtml(aj.ssid);
  h += F("' placeholder='Elige o escribe la red'><datalist id='redes'>");
  h += opcionesRedes;
  h += F("</datalist></label><p class='s'><a href='/escanear'>Buscar redes otra vez</a></p>"
         "<label>Clave del WiFi<input name='pass' type='password' autocomplete='off' placeholder='");
  h += aj.pass.isEmpty() ? F("Clave") : F("(guardada: vacío = no cambiar)");
  h += F("'></label><b>Google Apps Script</b>"
         "<label>URL (termina en /exec)<input name='url' type='url' value='");
  h += escaparHtml(aj.url);
  h += F("' placeholder='https://script.google.com/macros/s/.../exec'></label>"
         "<label>Token<input name='token' type='password' autocomplete='off' placeholder='");
  h += aj.token.isEmpty() ? F("Token de configurarPlanilla()") : F("(guardado: vacío = no cambiar)");
  h += F("'></label><button>Guardar y conectar</button></form>"
         "<p class='s'>Esta red de configuración se cierra sola a los 5 minutos sin uso.</p>"
         "</main></body></html>");
  servidorPortal.send(200, "text/html; charset=utf-8", h);
}

void guardarPortal() {
  portalUltimaActividad = millis();
  String ssid = servidorPortal.arg("ssid");
  String pass = servidorPortal.arg("pass");
  String url = servidorPortal.arg("url");
  String token = servidorPortal.arg("token");
  ssid.trim();
  url.trim();
  token.trim();

  if (ssid.isEmpty()) {
    mensajePortal = "Falta el nombre de la red.";
    paginaPortal();
    return;
  }
  if (url.length() && !url.startsWith("https://")) {
    mensajePortal = "La URL debe empezar con https://";
    paginaPortal();
    return;
  }

  bool redNueva = ssid != aj.ssid;
  aj.ssid = ssid;
  if (pass.length() || redNueva) aj.pass = pass;  // clave vacía en una red nueva = red abierta
  if (url.length()) aj.url = url;
  if (token.length()) aj.token = token;
  guardarAjustes();
  Serial.printf("[PORTAL] Ajustes guardados. Red \"%s\"\n", aj.ssid.c_str());

  mensajePortal = "Guardado. Conectando a " + escaparHtml(aj.ssid) +
                  "... Recarga esta página en unos segundos para ver el estado. "
                  "Puede que el celular se desconecte de esta red: es normal.";
  servidorPortal.sendHeader("Location", "/", true);
  servidorPortal.send(303);

  conectarWiFi();
  // Ya configurado: el portal queda 1 minuto más para ver el resultado y se cierra.
  portalSinLimite = false;
  portalUltimaActividad = millis() - (PORTAL_TIMEOUT_MS - 60000);
}

void redirigirPortal() {
  // Cualquier dirección (detección de portal cautivo de Android/iOS) va a la página
  servidorPortal.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/", true);
  servidorPortal.send(302, "text/plain", "");
}

void abrirPortal(bool sinLimite, const char *motivo) {
  if (portalAbierto) {
    portalUltimaActividad = millis();
    portalSinLimite = portalSinLimite || sinLimite;
    return;
  }
  Serial.printf("[PORTAL] Abriendo red \"%s\" (%s). Entra a http://192.168.4.1\n", AP_SSID, motivo);
  WiFi.mode(WIFI_AP_STA);
  // Mientras el portal está abierto no se reintenta conectar a la red guardada:
  // cada intento recorre todos los canales y la red del portal se vuelve
  // inestable (el celular no logra conectarse o se cae).
  WiFi.setAutoReconnect(false);
  if (WiFi.status() != WL_CONNECTED) WiFi.disconnect();
  WiFi.softAP(AP_SSID, AP_PASS);
  delay(100);
  dnsPortal.start(53, "*", WiFi.softAPIP());
  escanearRedes();

  if (!rutasRegistradas) {
    rutasRegistradas = true;
    servidorPortal.on("/", HTTP_GET, paginaPortal);
    servidorPortal.on("/guardar", HTTP_POST, guardarPortal);
    servidorPortal.on("/escanear", HTTP_GET, []() {
      escanearRedes();
      servidorPortal.sendHeader("Location", "/", true);
      servidorPortal.send(303);
    });
    servidorPortal.onNotFound(redirigirPortal);
  }
  servidorPortal.begin();
  mensajePortal = "";
  portalAbierto = true;
  portalSinLimite = sinLimite;
  portalUltimaActividad = millis();
}

void cerrarPortal() {
  if (!portalAbierto) return;
  Serial.println("[PORTAL] Cerrando la red de configuración");
  servidorPortal.stop();
  dnsPortal.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  portalAbierto = false;
  WiFi.setAutoReconnect(true);
  if (WiFi.status() != WL_CONNECTED) conectarWiFi();  // retoma los reintentos
}

void atenderPortal() {
  if (!portalAbierto) return;
  dnsPortal.processNextRequest();
  servidorPortal.handleClient();
  // millis() se lee recién AQUÍ: abrirPortal() (que escanea redes durante 2-4 s)
  // y las páginas guardan portalUltimaActividad = millis(), que puede ser
  // POSTERIOR al "ahora" tomado al inicio del loop. Con un "ahora" viejo la resta
  // daba negativa -> en uint32_t un número enorme -> el portal se cerraba enseguida.
  uint32_t ahora = millis();
  // Con un celular conectado al portal, siempre le queda al menos 1 minuto.
  // (Aritmética sin signo: las restas "ahora - x" funcionan aunque millis() sea chico.)
  if (WiFi.softAPgetStationNum() > 0 && ahora - portalUltimaActividad > PORTAL_TIMEOUT_MS - 60000) {
    portalUltimaActividad = ahora - (PORTAL_TIMEOUT_MS - 60000);
  }
  if (!portalSinLimite && !aj.ssid.isEmpty() && ahora - portalUltimaActividad >= PORTAL_TIMEOUT_MS) {
    cerrarPortal();
  }
}
