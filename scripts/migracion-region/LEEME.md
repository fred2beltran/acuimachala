# Mover Supabase de Oregon a Virginia

Plan completo, riesgos y vuelta atrás: documento «Plan: mover Supabase a Virginia (producción)».
El proyecto de Oregon **solo se lee**: ningún paso escribe ni borra en él.

## Qué necesitas en la computadora

- Git Bash (viene con Git para Windows).
- Herramientas de cliente de PostgreSQL **17** (`pg_dump`, `pg_dumpall`, `psql`). En PowerShell:
  `winget install PostgreSQL.PostgreSQL.17` y agrega `C:\Program Files\PostgreSQL\17\bin` al PATH.
  No hace falta Docker.

## Ensayo (no afecta a nadie)

1. Supabase › New project: región **East US (North Virginia)**, misma organización. Guarda la clave de la base.
2. En el proyecto nuevo, Authentication › URL Configuration: Site URL y Redirect URLs iguales a las del actual.
   Copia también Email Templates, SMTP y «Confirm email» si los cambiaste.
3. Crea `scripts/migracion-region/.env.migracion` (no se sube a git) con dos líneas, tomadas de
   Supabase › Connect › **Session pooler** de cada proyecto, con su clave:
   ```
   VIEJA="postgresql://postgres.<ref-oregon>:<clave>@aws-0-us-west-2.pooler.supabase.com:5432/postgres"
   NUEVA="postgresql://postgres.<ref-virginia>:<clave>@aws-0-us-east-1.pooler.supabase.com:5432/postgres"
   ```
4. En Git Bash, dentro de `scripts/migracion-region`:
   ```
   bash copiar.sh respaldo
   bash copiar.sh restaurar ~/acuimachala-respaldos/respaldo-AAAAMMDD-HHMM
   ```
   El respaldo queda fuera del repositorio, en tu carpeta de usuario. Al final dice «OK: mismas filas en todas las tablas» o lista las diferencias.
5. Vercel › Settings › Environment Variables: agrega `NEXT_PUBLIC_SUPABASE_URL` y `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   del proyecto nuevo **solo para Preview, rama `claude/ensayo-virginia`**. Redespliega esa vista previa.
   Esta rama trae `vercel.json` con la región iad1, así que la vista previa corre en Washington junto a Virginia.
6. En la vista previa: ingresar (con tu clave de siempre), un descargo de prueba, inventario del ERP,
   Ajustes › Versión y base de datos sin pendientes, «Recuperar clave».

## Corte real (con hora acordada)

Mismos pasos 4 a 6, pero con la app en pausa, las colas «sin señal» vacías y las variables de **Production**.
Antes del corte, el proyecto nuevo se vacía (lo preparo con el resultado del ensayo).
Vuelta atrás: restaurar las variables de Oregon en Vercel y redesplegar.
