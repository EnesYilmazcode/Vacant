# fonts

`public-sans-latin-wght.woff2` is **Public Sans**, the variable-weight (400-800)
latin subset, served from this repository so the app never asks another
company for a font (privacy.html says so).

- Typeface: Public Sans, by the United States Web Design System.
- Licence: SIL Open Font License 1.1, <https://openfontlicense.org>.
- Source: the Google Fonts release,
  `https://fonts.gstatic.com/s/publicsans/v21/ijwRs572Xtc6ZYQws9YVwnNGfJ4.woff2`,
  fetched 2026-12-09, 26,832 bytes.

To update it, fetch the latin subset again, replace the file, and re-measure
the shell figure in the `sw.js` header (the file is in `SHELL_ASSETS`).
