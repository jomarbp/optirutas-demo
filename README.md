# OptiRutas · Demo interactiva

**Ver la demo:** https://jomarbp.github.io/optirutas-demo/

Página interactiva de OptiRutas: pronóstico de demanda, modelamiento de frecuencias, priorización con reglas y pesos configurables, y optimización de rutas (VRP con ventanas de tiempo).

- Mueve los parámetros (vendedores, jornada, pesos de prioridad, reglas, segmentación) y el plan se recalcula en el navegador.
- El modo **OR-Tools** muestra la solución calculada en Python con Google OR-Tools para los parámetros base (1, 2 o 3 vendedores por día).
- El modo **Navegador** usa una heurística propia (inserción más barata, 2-opt, reubicación de cadenas, intercambio y retiro por penalidad) que reproduce las mismas reglas del motor.
- Cada decisión es auditable y se puede descargar en CSV.

Datos **sintéticos**: «Distribuidora Norte» es una empresa ficticia con 78 clientes en Talara, Negritos, Lobitos y El Alto. Las distancias se estiman en línea recta por un factor de ruta.

El motor en Python (OR-Tools, pronóstico, pruebas) está en un repositorio privado; esta carpeta solo contiene la página (`index.html`, `app.js`) y los datos exportados (`data.json`).

Autor: Ing. Joel Omar Burgos Palacios.
