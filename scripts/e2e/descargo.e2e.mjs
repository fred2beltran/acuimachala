// E2E del flujo feliz del descargo de alimento, contra una instalación de PRUEBA (nunca producción).
//
// Requisitos: migración 0018 ejecutada, una bodega creada en Bodega › Ajustes con su conexión al ERP,
// y un usuario de prueba con al menos una piscina en cultivo. Playwright no es dependencia del proyecto:
//   npx -y playwright@1 install chromium   (una vez)
//   $env:E2E_URL="https://staging…"; $env:E2E_EMAIL="…"; $env:E2E_PASSWORD="…"; $env:E2E_ITEM="BAL35"; $env:E2E_POND="P1"
//   npx -y -p playwright@1 node scripts/e2e/descargo.e2e.mjs
//
// Recorre: login → nuevo descargo → escanea 5 veces el producto → piscina y cantidad con teclado →
// Ctrl+Enter → estado Confirmado → la salida aparece en el kardex. Mide el tiempo de captura (< 60 s).
import { chromium } from "playwright";

const { E2E_URL, E2E_EMAIL, E2E_PASSWORD, E2E_ITEM, E2E_POND } = process.env;
if (!E2E_URL || !E2E_EMAIL || !E2E_PASSWORD || !E2E_ITEM || !E2E_POND) {
  console.error("Faltan E2E_URL, E2E_EMAIL, E2E_PASSWORD, E2E_ITEM o E2E_POND");
  process.exit(2);
}
const fail = (m) => { console.error(`FALLO: ${m}`); process.exit(1); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(`${E2E_URL}/login`);
await page.getByLabel("Correo").fill(E2E_EMAIL);
await page.getByLabel("Contraseña").fill(E2E_PASSWORD);
await page.getByRole("button", { name: "Ingresar" }).click();
await page.waitForURL((u) => !u.pathname.startsWith("/login"));

await page.goto(`${E2E_URL}/bodega/descargo/nuevo`);
await page.waitForSelector("#scan:not([placeholder^='Cargando'])", { timeout: 30000 });
const t0 = Date.now();
for (let i = 0; i < 5; i++) {
  await page.locator("#scan").focus();
  await page.keyboard.type(E2E_ITEM);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+A");
  await page.keyboard.type(E2E_POND);
  await page.keyboard.press("Enter");
  await page.keyboard.type("0.2");
  await page.keyboard.press("Enter");
  // Si la unidad del ERP no es kg, el cursor pasa a kg: se escriben.
  if ((await page.evaluate(() => document.activeElement?.getAttribute("data-f"))) === "kg") {
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
  }
}
const seconds = (Date.now() - t0) / 1000;
// Las 5 líneas son del mismo producto y piscina: se suman en una (el sistema lo propone).
while (await page.getByRole("button", { name: /Sumar a la línea/ }).count()) await page.getByRole("button", { name: /Sumar a la línea/ }).first().click();
const costs = page.locator('[data-f="cost"]');
for (let i = 0; i < (await costs.count()); i++) if (!(await costs.nth(i).inputValue())) await costs.nth(i).fill("1");
await page.keyboard.press("Control+Enter");
await page.waitForURL(/\/bodega\/descargo\/[0-9a-f-]{36}\?ok=/, { timeout: 60000 }).catch(async () => fail(await page.locator(".flash").innerText().catch(() => "no confirmó")));
const doc = (await page.locator("h1").innerText()).trim();
if (!(await page.getByText("Confirmado", { exact: true }).count())) fail("el estado no es Confirmado");
await page.goto(`${E2E_URL}/bodega/kardex?item=${encodeURIComponent(E2E_ITEM)}`);
if (!(await page.getByRole("link", { name: doc }).count())) fail(`la salida de ${doc} no está en el kardex`);
console.log(`OK: ${doc} confirmado y en el kardex. Captura de 5 líneas en ${seconds.toFixed(1)} s.`);
console.log("Anúlalo desde su pantalla si no quieres que quede el movimiento de prueba.");
await browser.close();
