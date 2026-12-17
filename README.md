# Alarma PPA Codigus 4D + ESP32 + Google Sheets + PWA

Un ESP32 supervisa la central de alarma **sin reemplazarla**:
- Lee el estado de las 4 zonas (también las de sensores inalámbricos), si está armada y si la sirena suena.
- Reporta todo a una planilla de Google.
- Recibe órdenes desde una app web instalable (PWA): **cortar o habilitar la sirena** y **armar o desarmar**.
- Avisa por **Telegram** o **email** cuando se dispara la alarma, cuando no puede armar y cuando el ESP32 pierde la conexión.

```
ESP32 ──HTTPS──► Apps Script (Web App) ◄──HTTPS── PWA (GitHub Pages)
                        │
                  Google Sheet ──► Avisos por Telegram / email
```

| Carpeta | Contenido |
|---|---|
| [docs/conexionado.md](docs/conexionado.md) | Cómo conectar el ESP32 a la central (leer primero) |
| [firmware/alarma_esp32/](firmware/alarma_esp32/) | Programa del ESP32 (Arduino) |
| [apps-script/Code.gs](apps-script/Code.gs) | API sobre Google Sheets |
| [pwa/](pwa/) | App web |

---

## 1. Planilla y Apps Script

1. Crea una planilla nueva en Google Sheets (por ejemplo, "Alarma casa").
2. Ve a **Extensiones → Apps Script**, borra el contenido y pega el de [apps-script/Code.gs](apps-script/Code.gs). Guarda.
3. Elige la función **`configurarPlanilla`** en el selector y pulsa **Ejecutar**. Acepta los permisos.
   - Se crean las pestañas *Estado*, *Comandos*, *Zonas* y *Eventos*.
   - En el **registro de ejecución** aparece el **TOKEN**. Cópialo: lo necesitas para el ESP32 y para la app.
4. Ejecuta **`instalarDisparador`**. Cada 5 minutos revisa si el ESP32 dejó de reportar.
5. Ve a **Implementar → Nueva implementación → tipo "Aplicación web"** y configura:
   - **Ejecutar como:** yo.
   - **Quién tiene acceso:** cualquier usuario.
   - Copia la **URL**, que termina en `/exec`.

> Si después cambias el código, usa **Implementar → Administrar implementaciones → editar (lápiz) → Versión: nueva**. Así la URL no cambia.

### Avisos por Telegram (recomendado)
1. En Telegram, habla con **@BotFather** y envía `/newbot`. Copia el **token del bot**.
2. Envía cualquier mensaje a tu bot nuevo.
3. Abre en el navegador `https://api.telegram.org/bot<TOKEN_DEL_BOT>/getUpdates` y busca `"chat":{"id": ...}`. Ese número es tu **chat_id**.
4. En Apps Script, ve a **Configuración del proyecto (⚙) → Propiedades del script** y agrega:
   - `TELEGRAM_TOKEN` = el token del bot
   - `TELEGRAM_CHAT_ID` = el chat_id
5. Ejecuta **`probarAviso`** y comprueba que te llega el mensaje.

Si prefieres avisos por email, agrega la propiedad `EMAIL_AVISOS` con tu dirección. Puedes usar las dos.

### Probar la API
```bash
curl -L "https://script.google.com/macros/s/XXXX/exec?accion=estado&token=TU_TOKEN"
```
Debe responder un JSON con `"ok":true`.

---

## 2. Firmware del ESP32

1. En Arduino IDE, instala el soporte para placas **esp32** (Espressif, probado con 3.0.3) y la librería **ArduinoJson** (sirven la v6 y la v7).
2. Copia `firmware/alarma_esp32/config.example.h` como **`config.h`** y completa:
   - WiFi
   - `SCRIPT_URL`
   - `API_TOKEN`
   - Los niveles activos según cómo cableaste las entradas (ver [docs/conexionado.md](docs/conexionado.md)).
3. Placa: **ESP32 Dev Module**. Carga el programa y abre el **Monitor Serie a 115200**.
4. Cada 5 s aparece una línea `[ESTADO] Z1:... Z2:...`. Abre puertas y pasa frente a los PIR para comprobar que cada zona cambia.
5. Arma la central y comprueba que las zonas pasan a `parpadeo`. Si alguna aparece como `ENCENDIDO` estando armada, el parpadeo de tu central es más lento: sube `ESTABLE_MS` en `config.h`. Ten en cuenta que las aperturas más cortas que `ESTABLE_MS` (~1,2 s) no se registran.

`config.h` está en `.gitignore`: tus claves no se suben a GitHub.

---

## 3. App (PWA) en GitHub Pages

1. Crea un repositorio en GitHub y sube esta carpeta (sin `config.h`).
2. En el repositorio, ve a **Settings → Pages → Source: GitHub Actions**. El flujo [.github/workflows/pages.yml](.github/workflows/pages.yml) publica la carpeta `pwa/` en cada push a `main`.
3. Abre la URL de Pages en el celular. Toca **⚙** y pega la **URL del Apps Script** y el **TOKEN**. Se guardan solo en ese dispositivo, nunca en el repositorio.
4. En el menú del navegador, elige **"Agregar a la pantalla de inicio"** o **"Instalar app"**.
5. En cada zona, toca **Editar** y carga el nombre y los sensores, por ejemplo: "Puertas: principal, cocina, patio".

Para probarla en la PC sin publicar: `npx serve pwa` y abre `http://localhost:3000`.

### Qué muestra la app
- Si la alarma está **armada o desarmada**, con el botón **Armar/Desarmar** (pide confirmación).
- El interruptor **Sirena habilitada**: si lo apagas, el ESP32 corta la sirena hasta que lo vuelvas a encender.
- Un **cartel rojo** cuando la sirena está sonando, con un botón para silenciarla.
- El estado de cada zona (**Cerrada / Abierta / Armada**) con sus sensores.
- Los últimos 30 eventos, cuándo reportó el ESP32 por última vez, la señal WiFi y la batería.

---

## 4. Lista de comprobación final

- [ ] Cada puerta y cada PIR cambian su zona en la app (tarda entre 5 y 10 s).
- [ ] Al armar con el control remoto, la app muestra **ARMADA**.
- [ ] Armar y desarmar desde la app funciona, también después de haber usado el control remoto.
- [ ] Al intentar armar desde la app con una puerta abierta, aparece **"La central no armó"** y llega el aviso.
- [ ] Al disparar la alarma, llega el aviso de Telegram con la zona, y **Silenciar** la corta en menos de 10 s.
- [ ] Con la sirena cortada desde la app, al disparar la alarma **no suena**, pero llega el aviso. Al volver a habilitarla, suena de inmediato si la central sigue disparada.
- [ ] Al reiniciar el ESP32 sin WiFi, la sirena suena igual cuando la central dispara (arranca habilitada).
- [ ] Unos 5 minutos después de desconectar el ESP32, llega el aviso "ESP32 sin conexión".

## Limitaciones

- Hay una demora de unos 5 a 10 s, porque el ESP32 y la app consultan la planilla de forma periódica.
- El estado es **por zona**, no por sensor individual. Si más adelante necesitas ver cada sensor por separado, se puede agregar un receptor de 433 MHz (RXB6) al ESP32.
- Las notificaciones de la PWA solo funcionan con la app abierta. Para recibir avisos siempre, usa Telegram o email.
- El ESP32 no valida el certificado HTTPS de Google (`setInsecure`). Para este uso es aceptable, y se puede endurecer más adelante agregando la CA raíz.
- La sirena está en el contacto **NA**: si el ESP32 falla, no suena. Un watchdog lo reinicia si se cuelga, y el aviso "ESP32 sin conexión" te alerta (ver [docs/conexionado.md §6](docs/conexionado.md)).
- Con el relé común en A/D, un reinicio del ESP32 puede desarmar la central si se armó desde la app (ver [docs/conexionado.md §7](docs/conexionado.md)).
