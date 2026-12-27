# Prepreg Layup Simulator

Browser-based research demo for hand layup of carbon-fiber prepreg on 3D molds (English / 한국어 UI).
Static site: no server, everything runs in the browser.

Pick a mold, then a flat pattern method:
- **ARAP**: LSCM + ARAP flattening, greedy darts/slits at the largest current distortion.
- **GNN** (hypothesis): a linear graph network predicts the strain field from the shape only;
  cuts go where the prediction is largest, then ARAP unfolds and measures the pattern.

The 2D pattern is shown next to the mold, and the same pattern is draped onto the mold
(XPBD cloth model, deepest point first): shear locking (wrinkle risk), gaps, edge draw-in.
A table compares ARAP and GNN (flattening strain, and draping results at 5 s).

Molds: 6 example pocket molds + 132 real experiment molds (PLA and complex Ti/STS series,
converted from STEP, 1 unit = 1 mm).

**Status: research demo.** Material values are partner data, literature reference values or
hypotheses; cut rules and the GNN are hypotheses. Results have not been compared with real
layups yet, so use them for qualitative comparison between molds only.

Third-party: three.js (MIT, see `vendor/three-LICENSE`).
