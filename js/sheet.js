// Where the map has room to draw, given the panel over it. Numbers only, so
// the suite can check them without a page.

// On a desktop the panel is a column on the right: this wide at most, never
// more than this share of the window, standing this far off the edge.
export const SIDE_REM = 32;
export const SIDE_VW = 0.4;
export const SIDE_GAP_REM = 1.5;

// The strip of canvas the map centres in. On a phone the home panel covers
// the bottom of the screen and the install rail sits under it; on a desktop
// the panel is beside the map, so only the rail comes off.
export const bandFor = (height, panel = 0, rail = 0, desktop = false) =>
  Math.max(1, Math.round(height - rail - (desktop ? 0 : panel)));

// How much of the right edge the desktop panel takes, gap included.
export const sideFor = (width, rem = 16, desktop = false) =>
  desktop ? Math.round(Math.min(SIDE_REM * rem, SIDE_VW * width) + SIDE_GAP_REM * rem) : 0;
