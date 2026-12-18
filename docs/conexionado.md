# Conexionado: ESP32 ↔ central PPA Codigus 4D

> ⚠️ Trabaja con la central **sin 220 V y con la batería desconectada**. Los bornes AC llevan la salida del transformador. Nunca conectes el ESP32 a esos bornes.

**Esquema completo:** [hardware/esquema_alarma_esp32.pdf](../hardware/esquema_alarma_esp32.pdf). El proyecto KiCad para editarlo está en [hardware/kicad/](../hardware/kicad/).

## 1. Resumen de pines

| ESP32 | Función | Se conecta a | Interfaz |
|---|---|---|---|
| GPIO 32 | Zona 1 | LED de zona 1 (panel frontal) | ver §3 |
| GPIO 33 | Zona 2 | LED de zona 2 | ver §3 |
| GPIO 25 | Zona 3 | LED de zona 3 | ver §3 |
| GPIO 26 | Zona 4 | LED de zona 4 | ver §3 |
| GPIO 27 | Armado | Borne **LED** (+) / **COM** (–) | 10k + 100k a GND (§4) |
| GPIO 14 | Sirena | Borne **+SIR** / **SIR–** | PC817 (§5) |
| GPIO 34 | Batería (opcional) | +12 V | divisor 100k/27k |
| GPIO 18 | Relé de sirena (contacto NA) | módulo de relé IN1 | §6 |
| GPIO 19 | Relé A/D | módulo de relé IN2 | §7 |
| GPIO 23 | Reset del relé biestable (solo si se usa) | — | §7 |
| GPIO 0 | Botón BOOT de la placa: 5 s apretado abre el portal de configuración | — | — |
| VIN / 5V | Alimentación | salida del step-down 12→5 V | §2 |
| GND | Masa | borne **–** de 12 V de la central | — |

No uses los GPIO 0, 2, 12 y 15 (definen el modo de arranque) ni del 6 al 11 (están conectados a la memoria flash).

## 2. Alimentación

```
Central +12V ──► Step-down MP1584/LM2596 (ajustado a 5,0 V) ──► ESP32 VIN
Central  –   ──────────────────────────────────────────────► ESP32 GND
                                                             └─► módulo relés GND / VCC=5V
```
- Ajusta el step-down a 5,0 V **antes** de conectar el ESP32.
- Alimentado desde la central, el ESP32 sigue funcionando con la batería cuando se corta la luz.
- Consumo aproximado: ESP32 ~80 mA (con picos de 250 mA al transmitir por WiFi) + ~70 mA por cada relé activado. La batería de 7 Ah de la central lo soporta sin problema, pero conviene tenerlo en cuenta en un corte de luz largo.

## 3. LEDs de zona (estado de las zonas)

Según el manual (sección 5), cada LED de zona indica:
- **Apagado:** zona cerrada.
- **Encendido:** zona abierta o con movimiento.
- **Parpadeando:** sistema armado.

Como los sensores inalámbricos llegan por RF a la central, estos LEDs son la única forma de ver el estado de **todas** las zonas.

### 3.1 Valores medidos en esta central
Medido en el pin de cada LED, respecto al borne **–**:

| LED de zona | Tensión | Lo que lee el ESP32 |
|---|---|---|
| Apagado | 4,5 V | HIGH |
| Encendido | 0 V | LOW (activo) |

Ajuste en `config.h`: `ZONAS_ACTIVO LOW`.

**Con la central armada los LEDs titilan, y siguen titilando igual cuando se dispara.** Por eso, a partir de los LEDs:
- Con la central desarmada se ve qué zona está abierta.
- Con la central armada **no** se ve qué zona se abrió ni cuál disparó. El disparo se detecta por la salida de sirena (§5).
- Para saber qué zona fue, desarma y pulsa **P** en el teclado: se encienden los LEDs de las zonas violadas (manual, sección 4.2).

### 3.2 Conexión: resistencia de 47k + diodo BAT85
El ESP32 comparte la masa con la central (se alimenta de ella), así que la señal se toma directamente, sin optoacoplador:
```
Punto del LED ──[47k]──┬──► GPIO zona (32, 33, 25, 26)
                       │
                     BAT85 (ánodo en la señal, cátodo a +3,3 V)
                       │
                     +3,3 V
```
- La resistencia de 47k toma muy poca corriente: el LED del panel no cambia de brillo.
- El BAT85 recorta la tensión a ~3,5 V, así que los 4,5 V del LED no dañan el GPIO.
- **Sin pull-up interno:** `ENTRADAS_PULLUP 0`. Con el pull-up, la lectura quedaría a medio camino y sería ambigua.
- Suelda un cable fino al punto elegido, con un poco de termocontraíble. No hace falta cortar pistas.

## 4. Estado de armado: borne LED

La central usa el borne **LED** para un LED externo que se enciende con el sistema armado (manual, sección 5). Medido en esta central: **3,3 V armada** y **0 V desarmada**.
```
Borne LED ──[10k]──┬──► GPIO 27
                   ├── BAT85 a +3,3 V (protección)
                [100k]
                   │
                  GND
```
- Al GPIO le llegan 3,0 V, que el ESP32 lee como HIGH (necesita unos 2,5 V). Ajuste: `ARMADO_ACTIVO HIGH`.
- No uses un divisor 33k/10k: con 3,3 V dejaría 0,77 V y el ESP32 nunca vería la central armada.
- El BAT85 y los 10k protegen el pin aunque el borne suba hasta 12 V, por ejemplo al quitar el LED externo.

## 5. Detección de sirena: borne +SIR-

```
+SIR ──[2k2]──┬──► PC817 pata 1
              │
         1N4148 (cátodo hacia +SIR, en paralelo con el LED del PC817, protege de picos)
              │
SIR– ─────────┴──► PC817 pata 2
                   PC817 pata 4 ──► GPIO 14 (pull-up 10k a 3,3 V)
                   PC817 pata 3 ──► GND ESP32
```
- Medido en esta central: **+SIR** sube a 13,9 V (tensión de batería) cuando se dispara. Por el LED del PC817 pasan unos 6 mA. Ajuste: `SIRENA_ACTIVO LOW`.
- Toma la señal **directamente de los bornes de la central**, antes del relé de sirena, para detectar el disparo aunque la sirena esté cortada. El relé copia esta misma señal.
- El firmware solo considera "sirena sonando" una señal continua de más de 3 s (`SIRENA_MIN_MS`). Así ignora los beeps de arme y desarme (índice 13 de la programación).

## 6. Relé 1: sirena en el contacto normal abierto (NA)

```
Central +SIR ──► Relé1 COM   Relé1 NA ──► Sirena +
Central SIR– ─────────────────────────► Sirena –
```
- La sirena está **siempre desconectada** y solo suena cuando el ESP32 activa el relé.
- La central sigue decidiendo **cuándo** suena y **cuánto tiempo** (índice 22). El ESP32 copia la salida +SIR al relé cada 100 ms, mientras la sirena esté habilitada en la app.
- Esto lo hace una tarea propia del ESP32, que no espera a la red: la sirena responde en unos 0,1 s aunque el WiFi esté lento o caído.
- Los beeps de arme y desarme por la sirena (índice 13) también pasan.
- Al encenderse, el ESP32 arranca con la sirena **habilitada**, aunque todavía no tenga WiFi.
- El PC817 de detección (§5) va conectado a los **bornes de la central**, antes del relé. Así detecta el disparo aunque la sirena esté cortada.
- Los contactos del relé deben soportar la corriente de la sirena. Las de 12 V consumen de 0,5 a 1,5 A; los relés de 10 A de los módulos para Arduino sobran.

### ⚠️ Ya no es a prueba de fallas
Con el contacto NA, **si el ESP32 se queda sin alimentación, se cuelga o se quema, la sirena no suena**, aunque la central dispare. Igual va a llamar a los teléfonos programados, si hay línea.

Para reducir el riesgo:
- El firmware tiene un **watchdog**: si la tarea que maneja la sirena deja de responder durante 8 s, el ESP32 se reinicia solo.
- El ESP32 se alimenta de la central, que tiene batería: un corte de luz no lo apaga.
- El aviso **"ESP32 sin conexión"** (Telegram o email) te avisa si deja de reportar. Si llega, ten en cuenta que la sirena puede no estar funcionando.

Si más adelante prefieres que la sirena suene aunque falle el ESP32, pásala al contacto **NC** e invierte la lógica en el firmware. Con NC, activar el relé corta la sirena.

## 7. Relé 2: armado y desarmado por la entrada A/D

```
Borne A/D ──► Relé2 COM    Relé2 NA ──► Borne COM
```
Según el manual (sección 4.1), A/D es una entrada de "llave de retención" que actúa **por flanco**:
- **Cerrar** el contacto arma todas las zonas.
- **Abrir** el contacto desarma todas las zonas.

El firmware no necesita saber en qué posición quedó el relé:
- **Para armar:** abre el contacto, espera 1,2 s y lo cierra. Después espera hasta 5 s a que el borne LED confirme el armado.
- **Para desarmar:** cierra el contacto, espera 1,2 s y lo abre. Después espera la confirmación.
- Si la central no arma (por ejemplo, porque hay una zona abierta), registra `falla_armar` y avisa.

### ⚠️ Riesgo con un relé común
Con un relé común, mientras la alarma está armada desde la app el relé queda **activado**. Si el ESP32 se reinicia (corte de WiFi prolongado, cuelgue, actualización), el relé se suelta, el contacto se abre y **la central se desarma**.

Con el módulo de 2 relés común (configuración por defecto, `RELE_AD_BIESTABLE 0`), ten en cuenta este riesgo. Si te preocupa, arma con el control remoto y usa la app solo para desarmar: así el relé queda en reposo.

Si más adelante quieres eliminar el riesgo, cambia el relé 2 por un **módulo de relé biestable** (de enclavamiento, con entradas SET y RESET), que mantiene la posición aunque el ESP32 se reinicie. En `config.h`:
```c
#define RELE_AD_BIESTABLE 1
#define PIN_RELE_AD_SET   19
#define PIN_RELE_AD_RESET 23
```

**Otras notas sobre A/D:**
- El desarme por A/D **no corta el discador telefónico** (manual, sección 4.4).
- El control remoto y el teclado siguen funcionando igual.

## 8. Módulos de relé con 3,3 V

Los módulos de 5 V con optoacoplador funcionan con la señal de 3,3 V del ESP32 si:
- **VCC** del módulo va a 5 V.
- **IN** va al GPIO.
- El módulo de esta instalación se activa con **0 V**: `RELE_ACTIVO_ALTO 0`.

**Prueba antes de conectar la central:** con el ESP32 encendido y sin disparo, los dos relés tienen que quedar sueltos. Si alguno queda activado, los 3,3 V del ESP32 no alcanzan para apagarlo. En ese caso, si el módulo tiene puente JD-VCC, quítalo y conecta **JD-VCC a 5 V** y **VCC a 3,3 V**.

## 9. Ajustes recomendados en la central

| Índice | Ajuste | Motivo |
|---|---|---|
| 08 | Cambiar la contraseña de usuario (de fábrica, 1234) | Seguridad |
| 07 | Cambiar la contraseña de instalador (de fábrica, 4321) | Seguridad |
| 12 | Revisar el auto-arme (de fábrica, 60 min) | Puede armarse sola; la app lo va a mostrar |
| 20 | Habilitar "falla al armar" en la sirena (opcional) | Avisa también en el lugar |

## 10. Lista de materiales

- ESP32-WROOM-32 DevKit
- Módulo de relé de 2 canales 5 V (o 1 común + 1 biestable)
- 1 × PC817 (detección de sirena)
- 5 × BAT85 (zonas y armado)
- 1 × 1N4148
- Resistencias: 4 × 47k, 2 × 10k, 100k, 2k2 y, para la batería (opcional), otra de 100k + 27k
- Capacitor de 100 nF (solo para la batería)
- Step-down MP1584 o LM2596
- Placa perforada, borneras y cable
