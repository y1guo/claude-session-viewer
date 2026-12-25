import type { View } from "./route.js";

interface PageInfo { view: View; path: string; name: string; what: string; icon: JSX.Element }

export const NAV: PageInfo[] = [
  { view: "now", path: "", name: "Now", what: "What is open and what happened today", icon: <path d="M1.5 9h3.2l2-5.5 3.6 11 2.2-5.5h4" /> },
  { view: "sessions", path: "sessions", name: "Sessions", what: "Every session", icon: <path d="M2 14.5V11l4-3 3 2 3-6.5 4 3v8z" /> },
  { view: "map", path: "map", name: "Map", what: "Which session started which", icon: <><circle cx="3.5" cy="9" r="2" /><circle cx="14.5" cy="4" r="2" /><circle cx="14.5" cy="14" r="2" /><path d="M5.5 9c4 0 3-5 7-5M5.500 9c4 0 3 5 7 5" /></> },
  { view: "spend", path: "spend", name: "Spend", what: "What the money went to", icon: <path d="M2 5h14M2 9h9M2 13h5" /> },
  { view: "setup", path: "setup", name: "Overhead", what: "What every call carries", icon: <path d="M9 2 2 5.500 9 9l7-3.500zM2 9l7 3.500L16 9M2 12.500 9 16l7-3.500" /> },
];
/** The pages at the foot of the sidebar. */
export const FOOT: PageInfo[] = [
  { view: "settings", path: "settings", name: "Settings", what: "Style, light or dark, refresh and interpretations", icon: <><path d="M2 5.500h7M13 5.500h3M2 12.500h3M9 12.500h7" /><circle cx="11" cy="5.500" r="2" /><circle cx="7" cy="12.500" r="2" /></> },
  { view: "guide", path: "guide", name: "Guide", what: "What the words, colors and drawings mean", icon: <><circle cx="9" cy="9" r="7" /><path d="M7 7.200a2 2 0 1 1 2.700 1.900c-.5.200-.7.500-.7 1.100M9 12.600v.1" /></> },
];
