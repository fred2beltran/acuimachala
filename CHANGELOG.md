# Registro de cambios

Formato: una sección por versión, la más nueva arriba. Números `MAYOR.MENOR.PARCHE`:
- **PARCHE** (0.9.1): correcciones sin cambios de uso.
- **MENOR** (0.10.0): funciones nuevas o cambios de pantallas.
- **MAYOR** (1.0.0): entrada a producción y cambios que obligan a migrar datos o a cambiar la forma de trabajar.

Cada versión indica las migraciones de Supabase que trae. Se ejecutan en orden antes de usar la versión.

## 0.9.0 — 2026-12-06

Primera versión numerada, antes de entrar a producción.

- Menú en tres bloques: Hoy, Piscinas y Administración. Costos, cuentas contables y diarios juntos en Administración, fuera del trabajo diario.
- Pasos del ciclo de cada piscina (preparar, sembrar, engorde, cosechar y cerrar) con «Qué sigue».
- Semáforo de piscinas arriba en Inicio, con motivo, qué hacer y datos clave.
- Botón «+» que explica cada indicador y modo explicativo en Ajustes para mostrar u ocultar las ayudas.
- Navegación en el celular: botón Guardar fijo, menús que no se salen de la pantalla, descargo de bodega compacto.
- Versión visible en el menú y en Ajustes, que además avisa las migraciones pendientes.

Migraciones: `0026_modo_explicativo`, `0027_registro_migraciones`.
