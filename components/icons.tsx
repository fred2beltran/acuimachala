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
export const IconPlan = ({ size = 22 }: P) => (
  <svg {...base(size)}><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 10h18" /><path d="M7 15h4" /></svg>
);
export const IconAdmin = ({ size = 22 }: P) => (
  <svg {...base(size)}><path d="M12 3 4 6v6c0 4.4 3.4 8 8 9 4.6-1 8-4.6 8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
);
export const IconLogo = ({ size = 26 }: P) => (
  <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
    <rect width="32" height="32" rx="8" fill="var(--accent)" />
    <path d="M7 19c2.5-2.5 5-2.5 7.5 0s5 2.5 7.5 0 2.5-2.5 3 0" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
    <path d="M9 12c1.7-1.7 3.3-1.7 5 0s3.3 1.7 5 0" fill="none" stroke="#fff" strokeOpacity=".7" strokeWidth="2" strokeLinecap="round" />
  </svg>
);
