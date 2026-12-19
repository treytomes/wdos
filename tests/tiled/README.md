# Authoritative Tiled subset suite

`npm run paces -- --module tiled` runs the same small input/refusal suite through
both actual evaluators, plus compiled large-bound cases. No sibling checkout,
network, OS graphics/audio or personal data is required. `inline.tmx` is owned
test data; the XML fixture `tiled-meadow.tmx` and owned `meadow.tsx` test external
resolution. The suite generates malformed/boundary fixtures in memory only.
The real compiled F6/example lifecycle check lives in `paces-graphics.mjs`
(`--check I11`); parse tests use a host without graphics capabilities.
