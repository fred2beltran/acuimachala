import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { requireCompany } from "@/lib/data";
import { signOut } from "../login/actions";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { membership } = await requireCompany();
  return (
    <>
      <header className="top">
        <strong>{APP_NAME} · {membership.companies.name}</strong>
        <Link href="/">Dashboard</Link>
        <Link href="/piscinas">Piscinas</Link>
        {membership.role === "admin" && <Link href="/equipo">Equipo</Link>}
        <form action={signOut}><button className="secondary">Salir</button></form>
      </header>
      <main>{children}</main>
    </>
  );
}
