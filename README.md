# photo-heal

> "I removed my ex from every vacation photo"

Content-aware object removal that runs entirely in your browser. Paint over anything in a photo and watch it disappear — powered by exemplar-based inpainting compiled from Rust to WebAssembly.

**[Live Demo](https://noontech-ops.github.io/photo-heal)**

## How It Works

1. Upload any photo
2. Paint over the object you want to remove
3. Click **Heal** and watch it vanish
4. Compare before/after with the slider
5. Download the result

## Tech

- **Rust + WebAssembly** core for high-performance pixel processing
- **Exemplar-based inpainting** inspired by the Criminisi algorithm
- **Patch matching** with sum-of-squared-differences (SSD) across a local search window
- **Priority-driven fill order** — boundary pixels with strong gradients are filled first
- **Distance-weighted interpolation** fallback for robust gap-filling
- **Gaussian smoothing** post-pass to reduce seam artifacts
- Zero server calls — everything runs locally in your browser
