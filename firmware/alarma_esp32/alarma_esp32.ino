// ============================================================================
//  Supervisor ESP32 para la central de alarma PPA Codigus 4D
//
//  - Lee el borne LED (armado) y el borne +SIR- (sirena). Las zonas no se leen:
//    los LEDs de zona están multiplexados con el teclado.
//  - Reporta el estado a Google Sheets a través de un Apps Script (Web App).
//  - Recibe comandos: habilitar/cortar sirena y armar/desarmar (entrada A/D).
//
//  - WiFi, URL del Apps Script y token se cargan desde el portal de
//    configuración (red "Alarma-Config", ver portal.ino) y se guardan en la
//    memoria interna del ESP32.
//
//  Placa: ESP32 Dev Module (ESP32-WROOM-32)
//  Librerías: ArduinoJson v6 o v7 (Benoit Blanchon). El resto viene con el core ESP32.
//  Antes de compilar: copiar config.example.h como config.h (pines y opciones).
// ============================================================================
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <ArduinoJson.h>
#include "driver/gpio.h"
#include "esp_task_wdt.h"
#include "esp_arduino_version.h"
#include "config.h"

// Valores opcionales: si config.h no los define, se usan estos.
// WIFI_SSID / WIFI_PASS / SCRIPT_URL / API_TOKEN solo sirven como valores
// iniciales: lo que se guarde desde el portal tiene prioridad.
#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASS
#define WIFI_PASS ""
#endif
#ifndef SCRIPT_URL
#define SCRIPT_URL ""
#endif
#ifndef API_TOKEN
#define API_TOKEN ""
#endif
#ifndef AP_SSID
#define AP_SSID "Alarma-Config"
#endif
#ifndef AP_PASS
#define AP_PASS "alarma1234"
#endif
#ifndef PIN_BOTON_CONFIG
#define PIN_BOTON_CONFIG 0          // botón BOOT de la placa
#endif
#ifndef BOTON_CONFIG_MS
#define BOTON_CONFIG_MS 5000        // mantener apretado para abrir el portal
#endif
#ifndef PORTAL_TIMEOUT_MS
#define PORTAL_TIMEOUT_MS 300000    // el portal se cierra tras 5 min sin uso
#endif
#ifndef PORTAL_SIN_WIFI_MS
#define PORTAL_SIN_WIFI_MS 300000   // abre el portal tras 5 min sin poder conectarse
#endif
#ifndef SIRENA_PCT_ENCIENDE
#define SIRENA_PCT_ENCIENDE 35      // % de actividad de +SIR en 4 s para dar "disparo"
#endif
#ifndef SIRENA_PCT_APAGA
#define SIRENA_PCT_APAGA 15         // por debajo de este %, fin del disparo
#endif
#ifndef RELE_SIRENA_COPIA
#define RELE_SIRENA_COPIA 0         // 0 = relé cerrado mientras la sirena esté habilitada
#endif
#ifndef DIAGNOSTICO_ENTRADAS
#define DIAGNOSTICO_ENTRADAS 0      // 1 = muestra la señal cruda de las entradas cada 5 s
#endif
static_assert(SUBVENTANA_MS <= 255, "SUBVENTANA_MS debe ser <= 255 (contador de 8 bits)");

// Ajustes guardados en la memoria interna (NVS)
// (las funciones cargarAjustes/guardarAjustes están más abajo: el IDE de Arduino
//  inserta los prototipos antes de la primera función y necesita ver antes los structs)
struct Ajustes {
  String ssid, pass, url, token;
} aj;

// Compatibilidad ArduinoJson v6 y v7
#if ARDUINOJSON_VERSION_MAJOR >= 7
#define DOC_JSON(nombre) JsonDocument nombre
#define NUEVO_OBJETO(arr) (arr).add<JsonObject>()
#else
#define DOC_JSON(nombre) DynamicJsonDocument nombre(3072)
#define NUEVO_OBJETO(arr) (arr).createNestedObject()
#endif

// ---------------------------------------------------------------------------
//  Lectura de señales: muestreo cada 1 ms en una tarea propia.
//  Cada 100 ms (subventana) se anota si la señal estuvo activa al menos una
//  vez. Luego, por bordes (cambios):
//    - sin bordes durante ESTABLE_MS           -> APAGADO o ENCENDIDO
//    - 4 bordes dentro de VENTANA_PARPADEO_MS  -> PARPADEO
//    - otro caso                               -> se mantiene el estado anterior
//  Además se lleva la ACTIVIDAD: ms activos en los últimos N_ACTIVIDAD × 100 ms
//  (4 s). La sirena se decide por actividad (ver detectarCambios): así sirve
//  con +SIR fijo o pulsante, y los bips de arme/desarme no cuentan como disparo.
// ---------------------------------------------------------------------------
enum Nivel : uint8_t { APAGADO = 0, ENCENDIDO = 1, PARPADEO = 2 };
static const uint8_t N_ACTIVIDAD = 40;  // subventanas de la ventana de actividad (4 s)

struct Canal {
  uint8_t pin;
  uint8_t activo;
  bool vistoEnSub;
  uint8_t valor;          // valor de la última subventana (0/1)
  uint32_t bordes[4];     // instantes de los últimos 4 bordes (anillo)
  uint8_t iBorde;         // posición del borde más viejo / próximo a escribir
  uint8_t nBordes;        // cuántos bordes hay registrados (máx. 4)
  uint32_t ultimoBorde;
  volatile uint8_t estable;
  // Diagnóstico: cuántas muestras de 1 ms estuvieron activas en cada subventana
  uint8_t cuentaSub;
  char crudo[30];         // anillo con las últimas 30 subventanas (3 s)
  uint8_t iCrudo;
  // Actividad: ms activos por subventana en la ventana de N_ACTIVIDAD subventanas
  uint8_t cuentas[N_ACTIVIDAD];
  uint8_t iCuenta;
  volatile uint16_t actividad;  // suma de cuentas[] (0 .. N_ACTIVIDAD × SUBVENTANA_MS)
};

// Porcentaje del tiempo que la señal estuvo activa en los últimos 4 s
uint8_t actividadPct(const Canal &c) {
  return (uint32_t)c.actividad * 100 / ((uint32_t)N_ACTIVIDAD * SUBVENTANA_MS);
}

enum { C_ARMADO = 0, C_SIRENA, N_CANALES };

Canal canales[N_CANALES] = {
  {PIN_ARMADO, ARMADO_ACTIVO},
  {PIN_SIRENA, SIRENA_ACTIVO},
};

static void procesarSubventana(Canal &c, uint32_t ahora) {
  uint8_t v = c.vistoEnSub ? 1 : 0;
  c.vistoEnSub = false;
  // '.' nunca activa, '-' menos de la mitad, '+' más de la mitad, '#' siempre activa
  uint8_t n = c.cuentaSub;
  c.cuentaSub = 0;
  c.crudo[c.iCrudo] = n == 0 ? '.' : n >= SUBVENTANA_MS ? '#' : n * 2 < SUBVENTANA_MS ? '-' : '+';
  c.iCrudo = (c.iCrudo + 1) % sizeof(c.crudo);
  c.actividad = c.actividad - c.cuentas[c.iCuenta] + n;
  c.cuentas[c.iCuenta] = n;
  c.iCuenta = (c.iCuenta + 1) % N_ACTIVIDAD;
  if (v != c.valor) {
    c.valor = v;
    c.bordes[c.iBorde] = ahora;
    c.iBorde = (c.iBorde + 1) & 3;
    if (c.nBordes < 4) c.nBordes++;
    c.ultimoBorde = ahora;
  }
  if (ahora - c.ultimoBorde >= ESTABLE_MS) {
    c.estable = v ? ENCENDIDO : APAGADO;
  } else if (c.nBordes == 4 && ahora - c.bordes[c.iBorde] <= VENTANA_PARPADEO_MS) {
    c.estable = PARPADEO;  // bordes[iBorde] es el más viejo de los 4
  }
}

// ---------------------------------------------------------------------------
//  Relés
// ---------------------------------------------------------------------------
static const uint8_t RELE_ON = RELE_ACTIVO_ALTO ? HIGH : LOW;
static const uint8_t RELE_OFF = RELE_ACTIVO_ALTO ? LOW : HIGH;

static void salidaEnReposo(uint8_t pin) {
  // Fija el nivel de reposo antes de pasar a salida para no "pulsar" el relé.
  gpio_set_level((gpio_num_t)pin, RELE_OFF);
  pinMode(pin, OUTPUT);
  digitalWrite(pin, RELE_OFF);
}

// Sirena en el contacto NA del relé 1, alimentada desde +SIR de la central.
// RELE_SIRENA_COPIA 0: el relé queda cerrado mientras la sirena esté habilitada
//   desde la app (la central decide cuándo suena; no depende de la detección).
// RELE_SIRENA_COPIA 1: el relé solo se cierra mientras se detecta +SIR activo.
// Al arrancar queda HABILITADA, para que la alarma suene aunque no haya WiFi.
volatile bool sirenaHabilitada = true;
volatile bool releSirenaOn = false;

void setSirenaHabilitada(bool hab) {
  if (hab == sirenaHabilitada) return;
  sirenaHabilitada = hab;
  Serial.printf("[SIRENA] %s desde la app\n", hab ? "Habilitada" : "CORTADA");
}

// ---------------------------------------------------------------------------
//  Tarea de muestreo (núcleo 1, prioridad 2): no depende de la red, así la
//  sirena responde aunque el loop esté esperando una respuesta HTTP.
// ---------------------------------------------------------------------------
void tareaMuestreo(void *) {
  esp_task_wdt_add(nullptr);  // si esta tarea se cuelga, el ESP32 se reinicia
  TickType_t ultimo = xTaskGetTickCount();
  uint16_t ms = 0;
  for (;;) {
    for (auto &c : canales) {
      if (digitalRead(c.pin) == c.activo) {
        c.vistoEnSub = true;
        c.cuentaSub++;
      }
    }
    if (++ms >= SUBVENTANA_MS) {
      ms = 0;
      uint32_t t = millis();
      for (auto &c : canales) procesarSubventana(c, t);

#if RELE_SIRENA_COPIA
      bool activar = sirenaHabilitada && canales[C_SIRENA].valor;  // copia +SIR
#else
      bool activar = sirenaHabilitada;  // cerrado mientras esté habilitada
#endif
      if (activar != releSirenaOn) {
        releSirenaOn = activar;
        digitalWrite(PIN_RELE_SIRENA, activar ? RELE_ON : RELE_OFF);
      }
      esp_task_wdt_reset();
    }
    vTaskDelayUntil(&ultimo, pdMS_TO_TICKS(1) ? pdMS_TO_TICKS(1) : 1);
  }
}

// Pone el contacto A/D-COM cerrado (true) o abierto (false).
void setAD(bool cerrado) {
#if RELE_AD_BIESTABLE
  uint8_t pin = cerrado ? PIN_RELE_AD_SET : PIN_RELE_AD_RESET;
  digitalWrite(pin, RELE_ON);
  delay(PULSO_BIESTABLE_MS);
  digitalWrite(pin, RELE_OFF);
#else
  digitalWrite(PIN_RELE_AD, cerrado ? RELE_ON : RELE_OFF);
#endif
  Serial.printf("[RELE] A/D %s\n", cerrado ? "CERRADO" : "ABIERTO");
}

// ---------------------------------------------------------------------------
//  Estado y eventos
// ---------------------------------------------------------------------------
struct Evento {
  char tipo[16];
  char detalle[80];
};

static const uint8_t MAX_EVENTOS = 12;
Evento cola[MAX_EVENTOS];
uint8_t nCola = 0;

void encolar(const char *tipo, const char *detalle = "") {
  if (nCola == MAX_EVENTOS) {  // descarta el más viejo
    memmove(cola, cola + 1, sizeof(Evento) * (MAX_EVENTOS - 1));
    nCola--;
  }
  Evento &e = cola[nCola++];
  strlcpy(e.tipo, tipo, sizeof(e.tipo));
  strlcpy(e.detalle, detalle, sizeof(e.detalle));
  Serial.printf("[EVENTO] %s %s\n", tipo, detalle);
}

bool armadoRep = false;
bool sirenaRep = false;
bool inicializado = false;
bool forzarReporte = true;

bool armadoActual() { return canales[C_ARMADO].estable != APAGADO; }

void detectarCambios(uint32_t ahora) {
  if (!inicializado) {
    if (ahora < ARRANQUE_MS) return;
    armadoRep = armadoActual();
    inicializado = true;
    encolar("inicio", "ESP32 iniciado");
    forzarReporte = true;
    return;
  }

  // Armado
  bool a = armadoActual();
  if (a != armadoRep) {
    armadoRep = a;
    encolar(a ? "armado" : "desarmado");
    forzarReporte = true;
  }

  // Sirena: activa al menos SIRENA_PCT_ENCIENDE % de los últimos 4 s = disparo
  // (con +SIR fijo tarda ~1,4 s). Se da por terminada por debajo de
  // SIRENA_PCT_APAGA % (histéresis: una sirena pulsante no corta y vuelve).
  // Los bips de arme/desarme (décimas de segundo) quedan muy por debajo.
  uint8_t pct = actividadPct(canales[C_SIRENA]);
  bool sonando = sirenaRep ? pct >= SIRENA_PCT_APAGA : pct >= SIRENA_PCT_ENCIENDE;
  if (sonando != sirenaRep) {
    sirenaRep = sonando;
    if (sonando) {
      // No se sabe qué zona fue: la central lo muestra en el teclado (tecla P).
      encolar("disparo", sirenaHabilitada
                                ? "Para ver la zona: desarma y pulsa P en el teclado"
                                : "Sirena cortada. Para ver la zona: desarma y pulsa P en el teclado");
    } else {
      encolar("fin_disparo");
    }
    forzarReporte = true;
  }
}

// ---------------------------------------------------------------------------
//  Secuencia de arme/desarme por la entrada A/D (actúa por flanco):
//    armar:    abrir contacto -> esperar -> cerrar  (flanco de cierre = arma)
//    desarmar: cerrar contacto -> esperar -> abrir  (flanco de apertura = desarma)
//  Funciona sin saber la posición previa del relé. La confirmación se toma
//  del borne LED de la central.
// ---------------------------------------------------------------------------
enum Paso { INACTIVA, PREPARANDO, VERIFICANDO };
Paso paso = INACTIVA;
bool objetivoArmar = false;
uint32_t pasoDesde = 0;
String solicitudEnCurso;
String ultimoIdProcesado;
String ackId, ackRes;

void finalizarSolicitud(const String &id, const char *resultado) {
  ackId = id;
  ackRes = resultado;
  forzarReporte = true;
  Serial.printf("[CMD] Solicitud %s -> %s\n", id.c_str(), resultado);
}

void iniciarSecuencia(bool armar, const String &id, uint32_t ahora) {
  if (armar == armadoActual()) {
    finalizarSolicitud(id, armar ? "ya_armado" : "ya_desarmado");
    return;
  }
  objetivoArmar = armar;
  solicitudEnCurso = id;
  setAD(!armar);
  paso = PREPARANDO;
  pasoDesde = ahora;
}

void avanzarSecuencia(uint32_t ahora) {
  if (paso == PREPARANDO && ahora - pasoDesde >= PULSO_AD_MS) {
    setAD(objetivoArmar);
    paso = VERIFICANDO;
    pasoDesde = ahora;
  } else if (paso == VERIFICANDO) {
    if (armadoActual() == objetivoArmar) {
      finalizarSolicitud(solicitudEnCurso, objetivoArmar ? "armado_ok" : "desarmado_ok");
      paso = INACTIVA;
    } else if (ahora - pasoDesde >= VERIFICACION_MS) {
      if (objetivoArmar) {
        setAD(false);  // vuelve a reposo (abrir con la central desarmada no hace nada)
        encolar("falla_armar", "la central no armo (zona abierta?)");
        finalizarSolicitud(solicitudEnCurso, "falla_armar");
      } else {
        encolar("falla_desarmar", "la central no desarmo");
        finalizarSolicitud(solicitudEnCurso, "falla_desarmar");
      }
      paso = INACTIVA;
    }
  }
}

// ---------------------------------------------------------------------------
//  Ajustes en memoria interna (NVS)
// ---------------------------------------------------------------------------
void cargarAjustes() {
  Preferences p;
  p.begin("alarma", true);
  aj.ssid = p.getString("ssid", WIFI_SSID);
  aj.pass = p.getString("pass", WIFI_PASS);
  aj.url = p.getString("url", SCRIPT_URL);
  aj.token = p.getString("token", API_TOKEN);
  p.end();
}

void guardarAjustes() {
  Preferences p;
  p.begin("alarma", false);
  p.putString("ssid", aj.ssid);
  p.putString("pass", aj.pass);
  p.putString("url", aj.url);
  p.putString("token", aj.token);
  p.end();
}

// ---------------------------------------------------------------------------
//  Comunicación con el Apps Script
// ---------------------------------------------------------------------------
String urlEncode(const String &s) {
  static const char *hex = "0123456789ABCDEF";
  String out;
  out.reserve(s.length() * 3);
  for (size_t i = 0; i < s.length(); i++) {
    uint8_t c = (uint8_t)s[i];
    if (isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') {
      out += (char)c;
    } else {
      out += '%';
      out += hex[c >> 4];
      out += hex[c & 0x0F];
    }
  }
  return out;
}

float leerBateria() {
#if BAT_HABILITADA
  uint32_t mv = 0;
  for (int i = 0; i < 16; i++) mv += analogReadMilliVolts(PIN_BAT);
  return (mv / 16.0f) * (BAT_R1 + BAT_R2) / BAT_R2 / 1000.0f;
#else
  return NAN;
#endif
}

void aplicarComandos(JsonVariantConst c) {
  if (c.isNull()) return;
  int sirenaHab = c["s"] | 1;
  setSirenaHabilitada(sirenaHab != 0);

  const char *a = c["a"] | "";
  const char *id = c["id"] | "";
  bool valida = strcmp(a, "armar") == 0 || strcmp(a, "desarmar") == 0;
  if (valida && *id && ultimoIdProcesado != id && paso == INACTIVA && inicializado) {
    ultimoIdProcesado = id;
    Serial.printf("[CMD] %s (id %s)\n", a, id);
    iniciarSecuencia(strcmp(a, "armar") == 0, String(id), millis());
  }
}

bool enviarReporte() {
  if (aj.url.isEmpty() || aj.token.isEmpty()) {
    static uint32_t ultimoAviso = 0;
    if (millis() - ultimoAviso > 60000) {
      ultimoAviso = millis();
      Serial.println("[HTTP] Falta la URL o el token: cárgalos en el portal (red " AP_SSID ")");
    }
    return false;
  }
  DOC_JSON(doc);
  doc["armado"] = armadoRep ? 1 : 0;
  doc["sirena"] = sirenaRep ? 1 : 0;
  doc["corte"] = sirenaHabilitada ? 0 : 1;
  doc["rssi"] = WiFi.RSSI();
  doc["up"] = millis() / 1000;
  float bat = leerBateria();
  if (!isnan(bat)) doc["bat"] = roundf(bat * 100) / 100;
  if (ackId.length()) {
    doc["ack"] = ackId;
    doc["res"] = ackRes;
  }
  JsonArray ev = doc["ev"].to<JsonArray>();
  for (uint8_t i = 0; i < nCola; i++) {
    JsonObject o = NUEVO_OBJETO(ev);
    o["t"] = cola[i].tipo;
    if (cola[i].detalle[0]) o["d"] = cola[i].detalle;
  }
  uint8_t enviados = nCola;

  String json;
  serializeJson(doc, json);
  String url = aj.url + "?accion=reporte&token=" + urlEncode(aj.token) + "&datos=" + urlEncode(json);

  WiFiClientSecure cliente;
  cliente.setInsecure();  // sin validar certificado (ver docs para fijar la CA raíz)
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);  // Apps Script responde 302
  http.setTimeout(12000);
  if (!http.begin(cliente, url)) {
    Serial.println("[HTTP] No se pudo iniciar la conexion");
    return false;
  }
  int code = http.GET();
  if (code != 200) {
    Serial.printf("[HTTP] Error %d\n", code);
    http.end();
    return false;
  }
  String cuerpo = http.getString();
  http.end();

  DOC_JSON(r);
  if (deserializeJson(r, cuerpo)) {
    Serial.println("[HTTP] Respuesta no es JSON (¿URL o permisos del Apps Script?)");
    return false;
  }
  if (!(r["ok"] | false)) {
    Serial.printf("[HTTP] Rechazado: %s\n", (const char *)(r["error"] | "?"));
    return false;
  }

  // Éxito: se quitan los eventos enviados y el ack
  if (enviados >= nCola) nCola = 0;
  else {
    memmove(cola, cola + enviados, sizeof(Evento) * (nCola - enviados));
    nCola -= enviados;
  }
  ackId = "";
  ackRes = "";
  aplicarComandos(r["comandos"]);
  return true;
}

// ---------------------------------------------------------------------------
//  WiFi
// ---------------------------------------------------------------------------
uint32_t ultimoIntentoWiFi = 0;

// Conecta (o reconecta) con los ajustes actuales. La usa también el portal al guardar.
void conectarWiFi() {
  ultimoIntentoWiFi = millis();
  if (aj.ssid.isEmpty()) return;
  Serial.printf("[WiFi] Conectando a \"%s\"...\n", aj.ssid.c_str());
  WiFi.disconnect();
  WiFi.begin(aj.ssid.c_str(), aj.pass.c_str());
}

void mantenerWiFi(uint32_t ahora) {
  static bool estabaConectado = false;
  static uint32_t desconectadoDesde = 0;
  static bool portalAbiertoEnEstaCaida = false;

  // Sin red configurada: portal abierto sin límite de tiempo hasta que se configure.
  if (aj.ssid.isEmpty()) {
    if (!portalActivo()) abrirPortal(true, "no hay red WiFi configurada");
    return;
  }

  bool conectado = WiFi.status() == WL_CONNECTED;
  if (conectado != estabaConectado) {
    estabaConectado = conectado;
    if (conectado) {
      Serial.printf("[WiFi] Conectado, IP %s\n", WiFi.localIP().toString().c_str());
      portalAbiertoEnEstaCaida = false;
    } else {
      Serial.println("[WiFi] Desconectado");
      desconectadoDesde = ahora;
    }
  }
  if (conectado) return;

  // Tras PORTAL_SIN_WIFI_MS sin conexión se abre el portal (una vez por caída)
  if (!portalAbiertoEnEstaCaida && ahora - desconectadoDesde >= PORTAL_SIN_WIFI_MS) {
    portalAbiertoEnEstaCaida = true;
    abrirPortal(false, "no se pudo conectar al WiFi");
  }

  // Reintentos. Con el portal abierto no se reintenta: el escaneo de canales
  // del ESP32 vuelve inestable la red del portal y corta al celular. Al guardar
  // en el portal se intenta una vez, y al cerrarse el portal se retoma.
  if (!portalActivo() && ahora - ultimoIntentoWiFi >= 15000) conectarWiFi();
}

void revisarBotonConfig(uint32_t ahora) {
  static uint32_t apretadoDesde = 0;
  static bool disparado = false;
  if (digitalRead(PIN_BOTON_CONFIG) == LOW) {
    if (apretadoDesde == 0) apretadoDesde = ahora ? ahora : 1;
    if (!disparado && ahora - apretadoDesde >= BOTON_CONFIG_MS) {
      disparado = true;
      abrirPortal(false, "botón de configuración");
    }
  } else {
    apretadoDesde = 0;
    disparado = false;
  }
}

// Diagnóstico: señal cruda de cada entrada en los últimos 3 s (de la más vieja a
// la más nueva), un carácter por subventana de 100 ms según el tiempo ACTIVA:
//   '.' nunca   '-' menos de la mitad   '+' más de la mitad   '#' todo el tiempo
void imprimirCrudo() {
  static const char *nombres[N_CANALES] = {"ARM", "SIR"};
  for (int k = 0; k < N_CANALES; k++) {
    const Canal &c = canales[k];
    char s[sizeof(c.crudo) + 1];
    uint8_t i0 = c.iCrudo;
    for (size_t j = 0; j < sizeof(c.crudo); j++) {
      char ch = c.crudo[(i0 + j) % sizeof(c.crudo)];
      s[j] = ch ? ch : ' ';
    }
    s[sizeof(c.crudo)] = 0;
    Serial.printf("[CRUDO] %-3s pin %2d lee %d |%s|\n", nombres[k], c.pin, digitalRead(c.pin), s);
  }
}

// ---------------------------------------------------------------------------
void setup() {
  // Relés en reposo lo antes posible
  salidaEnReposo(PIN_RELE_SIRENA);
#if RELE_AD_BIESTABLE
  salidaEnReposo(PIN_RELE_AD_SET);
  salidaEnReposo(PIN_RELE_AD_RESET);
#else
  salidaEnReposo(PIN_RELE_AD);
#endif

  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== Supervisor alarma PPA Codigus 4D ===");

  for (auto &c : canales) pinMode(c.pin, ENTRADAS_PULLUP ? INPUT_PULLUP : INPUT);
#if BAT_HABILITADA
  analogSetPinAttenuation(PIN_BAT, ADC_11db);
#endif

  // Watchdog: si la tarea de muestreo (que maneja la sirena) no responde en 8 s, reinicia.
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  esp_task_wdt_config_t wdt = {.timeout_ms = 8000, .idle_core_mask = 0, .trigger_panic = true};
  if (esp_task_wdt_reconfigure(&wdt) != ESP_OK) esp_task_wdt_init(&wdt);
#else
  esp_task_wdt_init(8, true);
#endif

  xTaskCreatePinnedToCore(tareaMuestreo, "muestreo", 3072, nullptr, 2, nullptr, 1);

  pinMode(PIN_BOTON_CONFIG, INPUT_PULLUP);
  cargarAjustes();
  Serial.printf("[CONFIG] Red: \"%s\" | URL: %s | token: %s\n", aj.ssid.c_str(),
                aj.url.isEmpty() ? "(falta)" : "ok", aj.token.isEmpty() ? "(falta)" : "ok");

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  conectarWiFi();
}

void loop() {
  static uint32_t ultimoReporte = 0;
  static uint32_t noAntesDe = 0;
  static uint32_t ultimoLog = 0;
  uint32_t ahora = millis();

  revisarBotonConfig(ahora);
  mantenerWiFi(ahora);
  atenderPortal();
  detectarCambios(ahora);
  avanzarSecuencia(ahora);

  bool toca = forzarReporte || ahora - ultimoReporte >= INTERVALO_REPORTE_MS;
  if (inicializado && toca && (int32_t)(ahora - noAntesDe) >= 0 && WiFi.status() == WL_CONNECTED) {
    forzarReporte = false;
    if (enviarReporte()) {
      ultimoReporte = millis();
    } else {
      forzarReporte = true;
      noAntesDe = millis() + REINTENTO_MS;
    }
  }

  if (ahora - ultimoLog >= 5000) {
    ultimoLog = ahora;
    static const char *nombres[] = {"apagado", "ENCENDIDO", "parpadeo"};
    Serial.printf("[ESTADO] borne LED:%s +SIR:%u%% activa (4 s) | armado:%d sirena:%d corte:%d | eventos en cola:%d\n",
                  nombres[canales[C_ARMADO].estable], actividadPct(canales[C_SIRENA]),
                  armadoRep, sirenaRep, !sirenaHabilitada, nCola);
#if DIAGNOSTICO_ENTRADAS
    imprimirCrudo();
#endif
  }
  delay(10);
}
