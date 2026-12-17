// ============================================================================
//  Configuración del supervisor ESP32 para la alarma PPA Codigus 4D
//  Copia este archivo como "config.h" (en la misma carpeta) y completa tus datos.
//  config.h está en .gitignore: NO se sube a GitHub.
// ============================================================================
#pragma once

// ---------- Red y nube ----------
#define WIFI_SSID   "MiWiFi"
#define WIFI_PASS   "MiClaveWiFi"
// URL de la implementación del Apps Script (termina en /exec)
#define SCRIPT_URL  "https://script.google.com/macros/s/XXXXXXXXXXXXXXXX/exec"
// Token que muestra la función configurarPlanilla() del Apps Script
#define API_TOKEN   "pega-aqui-el-token"

// ---------- Entradas (señales de la central) ----------
// Zonas 1..4 = LEDs de zona del panel frontal
#define PIN_ZONA1   32
#define PIN_ZONA2   33
#define PIN_ZONA3   25
#define PIN_ZONA4   26
// Borne "LED" de la central (encendido = sistema armado)
#define PIN_ARMADO  27
// Borne "+SIR-" de la central (12 V = sirena activada por la central)
#define PIN_SIRENA  14

// Nivel lógico que lee el GPIO cuando la señal está ACTIVA.
// Con optoacoplador PC817 (colector al GPIO con pull-up, emisor a GND) => LOW.
// Con divisor resistivo tomado del lado "+" de la señal => HIGH.
#define ZONAS_ACTIVO   LOW
#define ARMADO_ACTIVO  LOW
#define SIRENA_ACTIVO  LOW
// 1 = activar pull-up interno (necesario con optoacopladores; igual se
// recomienda una resistencia externa de 10k a 3,3 V). 0 = sin pull-up (divisores).
#define ENTRADAS_PULLUP 1

// ---------- Salidas (relés) ----------
#define PIN_RELE_SIRENA 18   // Relé de sirena (contacto NA: +SIR -> COM, NA -> sirena +)
#define PIN_RELE_AD     19   // Relé de arme/desarme (contacto NA entre A/D y COM)
// 1 = el módulo de relé se activa con HIGH; 0 = se activa con LOW (muy común
// en los módulos de 1/2 canales con optoacoplador).
#define RELE_ACTIVO_ALTO 0

// Relé A/D: 0 = relé común (módulo de 2 relés). Con relé común, si el ESP32 se
// reinicia mientras la alarma fue armada desde la app, el relé se suelta y la
// central se DESARMA (ver docs/conexionado.md §7). 1 = relé biestable.
#define RELE_AD_BIESTABLE 0
#define PIN_RELE_AD_SET   19  // bobina "set"   (cierra el contacto) - solo biestable
#define PIN_RELE_AD_RESET 23  // bobina "reset" (abre el contacto)   - solo biestable
#define PULSO_BIESTABLE_MS 60

// ---------- Batería (opcional) ----------
// Divisor R1 (arriba, a +12 V) / R2 (abajo, a GND) hacia un pin solo-entrada.
#define BAT_HABILITADA 0
#define PIN_BAT  34
#define BAT_R1   100000.0f
#define BAT_R2   27000.0f

// ---------- Tiempos (ms) ----------
#define SUBVENTANA_MS          100    // agrupa 100 muestras de 1 ms (tolera LEDs multiplexados)
// Una señal se toma como fija tras ESTABLE_MS sin cambios. Debe ser MAYOR que la
// duración de cada fase del parpadeo de "zona armada" (mídelo; 1200 sirve hasta ~1,1 s).
// Aperturas más cortas que esto no se registran.
#define ESTABLE_MS             1200
#define VENTANA_PARPADEO_MS    4500   // 4 cambios dentro de esta ventana = parpadeo
#define SIRENA_MIN_MS          3000   // sirena encendida fija este tiempo = disparo
#define VENTANA_DISPARO_MS     60000  // zonas abiertas en este lapso se informan en el disparo
#define PULSO_AD_MS            1200   // tiempo entre la 1ª y 2ª posición del relé A/D
#define VERIFICACION_MS        5000   // espera a que la central confirme arme/desarme
#define INTERVALO_REPORTE_MS   10000  // reporte periódico (y lectura de comandos)
#define REINTENTO_MS           5000   // reintento si falla un reporte
#define ARRANQUE_MS            4000   // espera inicial para estabilizar lecturas
