"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireCompany } from "@/lib/data";

const back = (msg: string, key: "error" | "ok" = "error"): never => redirect(`/admin?${key}=${encodeURIComponent(msg)}`);

export async function recordPayment(f: FormData) {
  const { supabase } = await requireCompany();
  const { error } = await supabase.rpc("record_payment", {
    cid: String(f.get("company_id")),
    plan_code: String(f.get("plan")),
    amount: Number(String(f.get("amount") ?? "0").replace(",", ".")),
    paid_until: String(f.get("paid_until")),
    pay_method: String(f.get("method") ?? "transferencia"),
    pay_reference: String(f.get("reference") ?? "") || null,
  });
  if (error) back(error.message);
  revalidatePath("/admin");
  back("Pago registrado y plan activado", "ok");
}

export async function updatePlan(code: string, f: FormData) {
  const { supabase } = await requireCompany();
  const price = String(f.get("price_month") ?? "").trim();
  const { error } = await supabase
    .from("plans")
    .update({ price_month: price === "" ? null : Number(price.replace(",", ".")), pond_limit: Number(f.get("pond_limit")) })
    .eq("code", code);
  if (error) back(error.message);
  revalidatePath("/admin");
}
