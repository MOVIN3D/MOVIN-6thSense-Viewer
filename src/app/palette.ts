// The colours of the data on screen: skeletons, timeline lanes, overlays. The controls take theirs from the
// shadcn/ui theme (src/index.css); these are drawn on canvases and in three.js, which need plain values.
//
// The five hues are the ones of shadcn/ui's dark chart palette (blue, emerald, amber, purple, rose), in the
// lighter step that reads as a thin line on a dark picture. Each has one job, so a colour means the same
// thing wherever it shows up.
export const HUE = {
  blue: '#60a5fa',
  emerald: '#34d399',
  amber: '#fbbf24',
  purple: '#c084fc',
  rose: '#fb7185',
} as const;

/** neutrals of the theme, for text and tracks drawn on a canvas */
export const INK = { strong: '#fafafa', soft: '#a1a1a1', faint: '#525252', track: '#262626', well: '#0a0a0a' } as const;

/** The left side of the body is warm, the right side cool, in both motions. */
export const MOTION_COLORS = {
  /** the take's own motion: amber / emerald on a near-white body */
  online: { left: HUE.amber, right: HUE.emerald, body: '#f5f5f5' },
  /** the offline motion: rose / purple on a violet body */
  offline: { left: HUE.rose, right: HUE.purple, body: '#ddd6fe' },
} as const;

/** hands tracked in the EGO pictures use the sides' colours of the online motion */
export const LEFT_COLOR = MOTION_COLORS.online.left;
export const RIGHT_COLOR = MOTION_COLORS.online.right;

/** what the TRACIN detector saw in its own video (contour, keypoints): blue, apart from any motion */
export const DETECTED = { contour: HUE.blue, others: 'rgba(163,163,163,0.8)', keypoint: '#bfdbfe' } as const;

/** timeline lanes: one hue per stream; EGO is amber on both lanes; what is missing is rose */
export const LANE = { points: HUE.purple, video: HUE.blue, motion: HUE.emerald, ego: HUE.amber, gap: HUE.rose } as const;
