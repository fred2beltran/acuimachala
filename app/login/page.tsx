import { APP_NAME } from "@/lib/brand";
import { signIn, signUp } from "./actions";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  return (
    <main style={{ maxWidth: 420 }}>
      <h1>{APP_NAME}</h1>
      <div className="card">
        <form style={{ display: "grid", gap: 12 }}>
          <label>Correo<input name="email" type="email" required autoComplete="email" /></label>
          <label>Contraseña<input name="password" type="password" required minLength={8} autoComplete="current-password" /></label>
          {error && <p className="error">{error}</p>}
          {ok && <p>{ok}</p>}
          <button formAction={signIn}>Ingresar</button>
          <button className="secondary" formAction={signUp}>Crear cuenta</button>
        </form>
      </div>
    </main>
  );
}
