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

## Seguridad

Nunca pongas claves de Supabase ni otras credenciales en el código, en commits ni en mensajes.
