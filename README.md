# Editor local de zonas prohibidas y paredes virtuales (Xiaomi Robot Vacuum S40) para Home Assistant

Panel para Home Assistant que permite **crear, mover, redimensionar y eliminar** las zonas prohibidas y
las paredes virtuales del Xiaomi Robot Vacuum S40 (`xiaomi.vacuum.ov81gl`), **100 % por red local, sin
usar la nube de Xiaomi**.

No hay plano de fondo: el S40 solo entrega el plano a través de la nube de Xiaomi (ver «Limitaciones»),
así que el editor dibuja las zonas sobre una cuadrícula en metros, en el sistema de coordenadas del robot.

## Cómo funciona

- Las zonas y paredes son dos propiedades MIOT de lectura/escritura del robot (JSON):
  - `siid 2 / piid 13` → `{"forbidden_regions":[{"id":0,"fb_attr":0,"fb_point":[x,y, x,y, x,y, x,y]}]}`
  - `siid 2 / piid 14` → `{"restricted_walls":[{"id":0,"wall_points":[x1,y1,x2,y2]}]}`
  - Coordenadas en milímetros. Una zona son 4 esquinas; una pared son 2 extremos.
- `scripts/s40_zones.py` habla con el robot por UDP/54321 con `python-miio` (que ya incluye Home Assistant)
  y lee IP y token de la caché local de la integración `xiaomi_miot`.
- Home Assistant lo expone con tres `shell_command` (`s40_zones_get`, `_set`, `_switch`) y el panel
  `www/s40-zones-panel.js` los llama por websocket (`return_response`).

## Requisitos

- Home Assistant reciente (los `shell_command` deben poder devolver respuesta: ≥ 2023.7).
- Integración [`xiaomi_miot`](https://github.com/al-one/hass-xiaomi-miot) con el S40 ya añadido (se usa su caché
  `/config/.storage/xiaomi_miot/devices-*.json` para obtener IP y token).
- `python-miio` disponible en el entorno donde corre Home Assistant (viene en la imagen oficial).

## Instalación

1. Copia `scripts/s40_zones.py` a `/config/scripts/` y `www/s40-zones-panel.js` a `/config/www/`.
2. Añade `configuration.example.yaml` a tu `configuration.yaml` y **reinicia** Home Assistant.
3. Aparece el panel «S40 Zonas» en la barra lateral (solo administradores).

## Uso

- **Seleccionar**: arrastra un elemento para moverlo; esquinas/extremos para cambiarlo; el fondo para desplazar la
  vista; rueda para zoom. **Supr** elimina el seleccionado.
- **Nueva zona / Nueva pared**: arrastra sobre el plano.
- Campos numéricos (cm) para ajustar al milímetro. «Ajustar a 5 cm» activa un imán de rejilla.
- **Invertir eje Y**: por si el plano sale dado la vuelta respecto a tu app.
- **Aplicar al robot** pide confirmación, escribe, vuelve a leer y verifica. Antes guarda una copia del estado
  anterior en `/config/s40_backups/` (las últimas 30, con el `map_id`).

## Varias plantas

El robot aplica las zonas al **mapa activo**; las propiedades no llevan ID de mapa. Por eso:

- El panel muestra el mapa activo y guarda su `map_id` en cada copia de seguridad.
- `set` exige el `map_id` con el que se cargó el editor y **se niega a escribir** si el robot ya está en otro.
  Al volver a la pestaña, el panel detecta el cambio: recarga solo si no tienes cambios pendientes.
- Con 2 o más mapas aparece un selector de planta (`Set Map`). Solo actúa con el robot en Idle/Charging/Charged
  y sin cambios pendientes en el editor.

## Limitaciones y cosas sin verificar

- **Sin plano de fondo.** El S40 solo sube el mapa (cifrado) al almacenamiento de Xiaomi; en local solo expone
  el nombre del objeto. Se comprobó: acciones de consulta de la especificación, 21 comandos miIO no documentados y
  escaneo de puertos (solo UDP/54321 abierto). No es rooteable públicamente (no está en Valetudo).
- **Cambio de planta no probado contra un robot real con dos mapas.** El script prueba dos formatos de la orden
  `Set Map` y, si ninguno cambia el mapa, falla sin modificar nada. La hipótesis de que las zonas son por mapa
  tampoco está verificada con un segundo mapa.
- No se ha probado dejar el robot **sin ninguna** zona o pared (escribir la lista vacía).
- Las zonas que no son rectángulos rectos se muestran bloqueadas (solo se pueden borrar), para no deformarlas.
- Orientación del plano: depende del sistema de coordenadas del robot; usa «Invertir eje Y» si hace falta.
- `shell_command` con `{{ payload }}`: el script valida que sea base64 estricto; aun así, solo administradores
  de HA pueden llamar al servicio.

## Tests

```bash
python3 tests/test_script.py        # script contra un robot simulado con dos plantas (13 casos)
bash tests/run_panel_test.sh        # panel en Chrome sin interfaz con un robot simulado (requiere Chrome/Chromium)
```

No tocan el robot real: usan `tests/stub/miio.py` como sustituto de `python-miio`.

## Estructura

```
scripts/s40_zones.py            get | set <base64> | switch <map_id>
www/s40-zones-panel.js          panel personalizado (custom element)
configuration.example.yaml      bloque para configuration.yaml
tests/                          robot simulado + tests del script y del panel
```

Hecho para un uso personal; sin licencia definida.
