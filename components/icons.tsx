// Íconos propios en SVG (trazo simple, 24×24). Decorativos: el texto del botón da el nombre.
type P = { size?: number };
const base = (size: number) => ({
  width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
  strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true,
});

export const IconHome = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M3 11 12 4l9 7" /><path d="M5 10v10h14V10" /><path d="M10 20v-6h4v6" /></svg>
);
export const IconPonds = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M6 12c1.5-1.5 3-1.5 4.5 0s3 1.5 4.5 0 3-1.5 3 0" /></svg>
);
export const IconField = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="6" y="3" width="12" height="18" rx="2" /><path d="M10 7h4" /><path d="M9 12l2 2 4-4" /></svg>
);
export const IconMore = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M4 6h16" /><path d="M4 12h16" /><path d="M4 18h16" /></svg>
);
export const IconTeam = ({ size = 22 }: P) => (
  <svg {...base(size)}><circle cx="9" cy="8" r="3" /><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" /><path d="M16 5a3 3 0 0 1 0 6" /><path d="M18 14c1.8.8 3 2.6 3 4.7" /></svg>
);
export const IconSettings = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M4 7h10" /><path d="M18 7h2" /><circle cx="16" cy="7" r="2" /><path d="M4 17h4" /><path d="M12 17h8" /><circle cx="10" cy="17" r="2" /></svg>
);
export const IconCosts = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M12 3v4" /><rect x="8" y="7" width="8" height="4" rx="1" /><path d="M12 11v3" /><path d="M5 17v-3h14v3" /><rect x="2" y="17" width="6" height="4" rx="1" /><rect x="16" y="17" width="6" height="4" rx="1" /></svg>
);
export const IconPlan = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" /><path d="M7 15h4" /></svg>
);
export const IconAdmin = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M12 3 4 6v6c0 4.4 3.4 8 8 9 4.6-1 8-4.6 8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
);
export const IconFeed = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M7 3h10l-1 4H8z" /><path d="M8 7c-2 2-3 5-3 8a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4c0-3-1-6-3-8" /><path d="M10 13h4" /></svg>
);
export const IconSample = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M5 9h14l-2 11H7z" /><path d="M9 9a3 3 0 0 1 6 0" /><path d="M12 3v3" /></svg>
);
export const IconWater = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" /><path d="M9.5 15a2.5 2.5 0 0 0 2.5 2.5" /></svg>
);
export const IconSeed = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M12 21v-9" /><path d="M12 12c0-4 3-7 7-7 0 4-3 7-7 7z" /><path d="M12 14c0-3-2-5-6-5 0 3 2 5 6 5z" /></svg>
);
export const IconMoney = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="3" y="6" width="18" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /><path d="M7 9.5v5M17 9.5v5" /></svg>
);
export const IconTransfer = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M4 8h13" /><path d="m14 5 3 3-3 3" /><path d="M20 16H7" /><path d="m10 13-3 3 3 3" /></svg>
);
export const IconHarvest = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M4 10h16l-2 9H6z" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /><path d="M9 14h6" /></svg>
);
export const IconFarm = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="2" y="9" width="9" height="11" rx="2" /><rect x="13" y="9" width="9" height="11" rx="2" /><path d="M4 15c1-1 2-1 3 0s2 1 3 0" /><path d="M15 15c1-1 2-1 3 0s2 1 3 0" /><path d="M12 3 4 7h16z" /></svg>
);
export const IconRun = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18" /><path d="M8 3v4" /><path d="M16 3v4" /><path d="M10 13.5v4l3.5-2z" /></svg>
);
export const IconProduction = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M3 20h18" /><rect x="5" y="11" width="3" height="6" rx="1" /><rect x="10.5" y="7" width="3" height="10" rx="1" /><rect x="16" y="4" width="3" height="13" rx="1" /></svg>
);
export const IconHistory = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></svg>
);
export const IconPlus = ({ size = 22 }: P) => (
  <svg {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 8v8M8 12h8" /></svg>
);
export const IconSun = ({ size = 20 }: P) => (
  <svg {...base(size)}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
);
export const IconMoon = ({ size = 20 }: P) => (
  <svg {...base(size)}><path d="M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5 8.5 8.5 0 1 0 20.5 14.2z" /></svg>
);
// Símbolo de la marca Pacífico: camarón curvado en coral (se lee también como la «C» de ciclo).
export const IconCheck = ({ size = 16 }: P) => (
  <svg {...base(size)}><path d="M5 12.5 10 17l9-10" /></svg>
);
export const IconClose = ({ size = 16 }: P) => (
  <svg {...base(size)}><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>
);
export const IconAlert = ({ size = 16 }: P) => (
  <svg {...base(size)}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5" /><path d="M12 16.5h.01" /></svg>
);
export const IconLogo = ({ size = 26 }: P) => (
  <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="logo-mark">
    <rect width="48" height="48" rx="11" fill="#0B2A4A" />
    <path d="M33.5 15.5a11 11 0 1 0 1.2 13.6" fill="none" stroke="#E8613C" strokeWidth={size < 24 ? 6.5 : 5} strokeLinecap="round" />
    {size >= 24 && <path d="M34.7 29.1l4.3 2.4M34.7 29.1l1.6 4.8" stroke="#E8613C" strokeWidth="3" strokeLinecap="round" />}
    {size >= 24 && <circle cx="31.2" cy="17.6" r="1.7" fill="#fff" />}
  </svg>
);
export const IconLedger = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h11" /><path d="M9 8h6M9 11h4" /></svg>
);
export const IconJournal = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>
);
export const IconWarehouse = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M3 9 12 4l9 5v11H3z" /><path d="M7 20v-7h10v7" /><path d="M7 16h10" /></svg>
);
