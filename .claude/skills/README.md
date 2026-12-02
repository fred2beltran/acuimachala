# Skills de Claude Code

Las carpetas `replica-*` son las skills del paquete **Replica** de Jake Schincariol,
copiadas sin cambios desde https://github.com/Jakeschincariol/replica-skill
(commit `77c9436`), bajo licencia MIT. Ver `LICENSE-replica-skill`.

Al abrir Claude Code en este repo quedan disponibles como `/replica-recon`,
`/replica-architect`, `/replica-design`, `/replica-build`, `/replica-backend`,
`/replica-test`, `/replica-diff`, `/replica-entrepreneur`, `/replica-brand`,
`/replica-launch` y `/replica-deploy`.

Las herramientas en Python (contrast.py, parity.py, imgdiff.py, reviews.py,
sweep.py, listing.py) solo usan la librería estándar (Python 3.8+): no acceden a
la red ni ejecutan comandos externos. Los tests del paquete original no se copiaron.

Uso en Acuimachala: como método de referencia (funciones, flujos, pruebas, marca).
Se reconstruyen funciones propias, nunca código, textos ni marca de terceros.

## UI/UX Pro Max

La carpeta `ui-ux-pro-max` es la skill **UI/UX Pro Max** de Next Level Builder,
copiada sin cambios desde https://github.com/nextlevelbuilder/ui-ux-pro-max-skill
(carpeta `.claude/skills/ui-ux-pro-max`, commit `b9f48bb`, versión 2.15.0), bajo
licencia MIT. Ver `LICENSE-ui-ux-pro-max`. Solo se copió esta skill (no las demás
del repo: brand, design, slides, ui-styling, etc.) y no se copiaron sus tests.

Queda disponible como `/ui-ux-pro-max`. Su buscador (`scripts/search.py`) usa solo
la librería estándar de Python 3: lee los CSV locales de `data/`, no accede a la red
ni ejecuta comandos externos; solo escribe archivos si se usa `--persist`.

Uso en Acuimachala: revisar diseño, accesibilidad y UX de las pantallas.
Ejemplo: `python3 .claude/skills/ui-ux-pro-max/scripts/search.py "form error mobile" --domain ux`
