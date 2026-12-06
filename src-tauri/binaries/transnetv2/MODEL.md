# TransNetV2 — shot boundary detection (ONNX)

ONNX re-encoding of the official TransNetV2 weights, numerically equivalent to the
upstream TensorFlow SavedModel (output parity ~3e-6). Drop-in for ONNX Runtime — no
TensorFlow or PyTorch needed at inference time.

## Files in this folder

| File | Description |
|------|-------------|
| `LICENSE` | Upstream MIT license — governs the model weights. |
| `transnetv2.onnx.json` | Machine-generated provenance: source commit, export settings, parity metrics, upstream weight hashes, dependency versions. |
| `README.md` | This model card. |

The model binary itself (`transnetv2.onnx`, ~30 MiB) is **not** committed here; it is a
release asset — see *Download* below.

## Download

```bash
# always-latest URL (stable across future releases)
curl -L -o transnetv2.onnx \
  https://github.com/compilons/videosteno-models/releases/latest/download/transnetv2.onnx
shasum -a 256 transnetv2.onnx   # expect 43d4e5c4...77b436
```

Pinned release: [`transnetv2-v1`](https://github.com/compilons/videosteno-models/releases/tag/transnetv2-v1)
also carries `transnetv2.onnx.json` and `transnetv2-onnx-43d4e5c4.zip` (model + sidecar +
this card + license, bundled).

## Integrity

```
transnetv2.onnx
  sha256: 43d4e5c404c8ae06f8cb5a196c13bebf739381d432ddb6bd2d9d3a488e77b436
  size:   31254511 bytes (29.8 MiB)
```

## Interface (pinned contract)

- **Input** `frames`: `uint8`, shape `[1, 100, 27, 48, 3]`, layout `NTHWC` (channels-last
  video batch), raw RGB `0-255`. Cast/normalize preprocessing is baked into the graph.
- **Outputs** (`float32`, shape `[1, 100, 1]`, **logits** — consumer applies `sigmoid`):
  `single_frame_predictions` (primary), `all_frame_predictions` (auxiliary).
- **Frame prep**: resize each source frame to `48x27` (W×H, aspect ratio ignored), slide a
  `100`-frame window with stride `50`.

## Provenance

- repository: <https://github.com/soCzech/TransNetV2>
- commit: `85cef72af9a916bdfd7cc94a670c9cdfbf12d1ed`
- export: PyTorch → ONNX, opset `16`
- parity vs TF reference: max abs logit diff `2.86e-6`, threshold-0.5 masks identical

Full details in [`transnetv2.onnx.json`](transnetv2.onnx.json).

## License & attribution

The trained weights are the work of the upstream TransNetV2 authors, licensed under the
**MIT License** — see [`LICENSE`](LICENSE) (© 2020 Tomáš Souček). The MIT notice must travel
with any redistribution. The ONNX conversion and packaging are produced by Compilons; the
format change does not alter the upstream weights' license or authorship.

If you find the model useful, the upstream authors ask that you cite it:

```bibtex
@article{soucek2020transnetv2,
  title   = {{TransNet V2}: An effective deep network architecture for fast shot transition detection},
  author  = {Sou{\v c}ek, Tom{\' a}{\v s} and Loko{\v c}, Jakub},
  journal = {arXiv preprint arXiv:2008.04838},
  year    = {2020}
}
```
