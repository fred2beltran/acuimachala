import Link from "next/link";
import { BrandLogo } from "@/components/BrandLogo";

export default function NotFound() {
  return (
    <main className="auth-single">
      <div className="auth-logo">
        <BrandLogo size="sm" tone="light" slogan={false} />
      </div>
      <div className="card stack">
        <h1>Página no encontrada</h1>
        <p className="muted">
          La dirección que abriste no existe o el registro ya no está disponible.
        </p>
        <div>
          <Link href="/" className="btn">
            Volver al inicio
          </Link>
        </div>
      </div>
    </main>
  );
}
