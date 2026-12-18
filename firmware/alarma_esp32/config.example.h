// ============================================================================
//  Configuración del supervisor ESP32 para la alarma PPA Codigus 4D
//  Copia este archivo como "config.h" (en la misma carpeta) y completa tus datos.
//  config.h está en .gitignore: NO se sube a GitHub.
// ============================================================================
#pragma once

// ---------- Red y nube: se cargan desde el PORTAL de configuración ----------
// La red WiFi, la URL del Apps Script y el token se configuran desde el celular:
// conéctate a la red "Alarma-Config" que crea el ESP32 y entra a http://192.168.4.1
// El portal se abre solo la primera vez, o manteniendo apretado el botón BOOT 5 s.
//
// Red y clave del portal. CAMBIA la clave (mínimo 8 caracteres): el repositorio es público.
#define AP_SSID  "Alarma-Config"
#define AP_PASS  "alarma1234"
#define PIN_BOTON_CONFIG 0          // botón BOOT de la placa
#define BOTON_CONFIG_MS  5000       // tiempo apretado para abrir el portal
#define PORTAL_TIMEOUT_MS  300000   // se cierra tras 5 min sin uso
#define PORTAL_SIN_WIFI_MS 300000   // se abre solo tras 5 min sin poder conectarse

// Opcional: valores iniciales (lo guardado desde el portal tiene prioridad).
// #define WIFI_SSID  "MiWiFi"
// #define WIFI_PASS  "MiClaveWiFi"
// #define SCRIPT_URL "https://script.google.com/macros/s/XXXX/exec"
// #define API_TOKEN  "token"

// ---------- Entradas (señales de la central) ----------
// Las zonas NO se leen: los LEDs de zona están multiplexados con el teclado.
// (A futuro, un receptor de 433 MHz podría informar los sensores inalámbricos.)
// Borne "LED" de la central (encendido = sistema armado)
#define PIN_ARMADO  27
// Borne "+SIR-" de la central (sirena activada por la central)
#define PIN_SIRENA  14

// Nivel lógico que lee el GPIO cuando la señal está ACTIVA.
//  - Armado: 10k en serie + 100k a GND + BAT85 desde el borne LED
//    (medido: 3,3 V armada, 0 V desarmada) => HIGH.
//  - Sirena: medido en el GPIO 14: 1 (HIGH) sonando, 0 (LOW) en reposo => HIGH.
//    (Si se arma el PC817 con colector al GPIO y pull-up 10k, la lógica se invierte: LOW.)
#define ARMADO_ACTIVO  HIGH
#define SIRENA_ACTIVO  HIGH
// 0 = sin pull-up interno (las dos entradas tienen su propia resistencia externa).
#define ENTRADAS_PULLUP 0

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
#define SUBVENTANA_MS          100    // agrupa 100 muestras de 1 ms
// Una señal se toma como fija tras ESTABLE_MS sin cambios. Así se ignoran los
// beeps de arme/desarme por la sirena (se ven como parpadeo, no como disparo).
#define ESTABLE_MS             1200
#define VENTANA_PARPADEO_MS    4500   // 4 cambios dentro de esta ventana = parpadeo
#define SIRENA_MIN_MS          3000   // sirena encendida fija este tiempo = disparo
#define PULSO_AD_MS            1200   // tiempo entre la 1ª y 2ª posición del relé A/D
#define VERIFICACION_MS        5000   // espera a que la central confirme arme/desarme
#define INTERVALO_REPORTE_MS   10000  // reporte periódico (y lectura de comandos)
#define REINTENTO_MS           5000   // reintento si falla un reporte
#define ARRANQUE_MS            4000   // espera inicial para estabilizar lecturas

// ---------- Diagnóstico ----------
// 1 = cada 5 s muestra en el monitor serie la señal cruda de cada entrada
// (últimos 3 s, un carácter cada 100 ms). Ver alarma_esp32.ino, imprimirCrudo().
#define DIAGNOSTICO_ENTRADAS 1
