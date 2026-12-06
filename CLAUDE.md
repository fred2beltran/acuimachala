# Acuimachala

Sistema interno de gestión para camaroneras (no se comercializa: sin precios ni planes; integrable con un ERP) (Next.js 15 App Router, React 19, Supabase, Vercel). La interfaz y los textos van en español de Ecuador.

## Reglas de diseño (obligatorias)

Lee **`DESIGN_SYSTEM.md` → "Reglas de marca"** antes de tocar cualquier pantalla. En corto:

- **Logo:** solo `components/BrandLogo.tsx` (camarón a la izquierda; nombre y eslogan en texto, alineados a la izquierda). Nunca una imagen con texto.
- **Tipografía:** Plus Jakarta Sans (`--font-display`) para títulos y marca; Inter (`--font-sans`) para todo lo demás y para las cifras (`tabular-nums`). Ninguna otra fuente.
- **Color:** solo tokens de `app/globals.css`. Azul Pacífico para marca, océano para acciones, coral solo de marca (nunca un estado). Los estados llevan siempre texto.
- **Diseño:** reutiliza los componentes documentados; espaciado `--space-*`, bordes de 1 px, sin sombras salvo capas flotantes. Revisa en 1440 px y 390 px antes de publicar.
- Si cambias algo visual que la app instalada guarda (CSS, imágenes), sube la versión de `CACHE` en `public/sw.js`.

## Comprobaciones antes de un PR

```bash
npx tsc --noEmit
npx vitest run
NEXT_PUBLIC_SUPABASE_URL=https://example.supabase.co NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy npx next build
```

## Versiones y migraciones

- La versión está en `package.json` y se ve en el menú y en Ajustes. Al publicar una versión: sube el número, agrega su sección arriba en `CHANGELOG.md` (con las migraciones que trae) y, tras fusionar, etiqueta `main` con `vX.Y.Z`.
- Migraciones: `supabase/migrations/NNNN_nombre.sql`, repetibles, se ejecutan a mano en el editor SQL de Supabase. **Cada migración nueva termina registrándose**:
  `insert into public.schema_migrations (version, name) values ('NNNN', 'nombre') on conflict (version) do nothing;`
  Ajustes › Versión y base de datos compara los archivos del repositorio con esa tabla y avisa las pendientes.

## Seguridad

Nunca pongas claves de Supabase ni otras credenciales en el código, en commits ni en mensajes.
