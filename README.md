# Prepreg Layup Simulators

Two browser-based research demos for hand layup of carbon-fiber prepreg on 3D molds
(English / 한국어 UI). Static site: no server, everything runs in the browser.

- **drape/**: draping simulator (XPBD cloth model). One sheet is pressed onto the mold,
  deepest point first; shows shear locking (wrinkle risk), gaps and edge draw-in.
- **flatpattern/**: flat pattern and cut-line prediction (LSCM + ARAP flattening, greedy darts/slits).

Molds: 6 example pocket molds + 132 real experiment molds (PLA and complex Ti/STS series,
converted from STEP, 1 unit = 1 mm).

**Status: research demo.** Material values are literature reference values or hypotheses;
cut rules are hypotheses. Results have not been compared with real layups yet, so use them
for qualitative comparison between molds only.

Third-party: three.js (MIT, see `*/vendor/three-LICENSE`).
