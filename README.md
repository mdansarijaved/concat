# Concat Web Studio — 4K 60fps WebGPU Video Editor

A browser-based non-linear video editor (NLE) built with **Next.js (App Router)** and **TypeScript**, powered by a 3-tier hardware-accelerated rendering pipeline (**WebGPU WGSL → WebGL2 GLSL 300 es → Canvas 2D**).

## Architecture & Highlights

### 4K 60fps Hardware Compositing Engine
- **3-Tier GPU Pipeline** (`src/engine/webgpuCompositor.ts`, `src/engine/webgl2Compositor.ts`, `src/utils/compositor.ts`)
  - **WebGPU WGSL** primary backend with zero-copy `GPUExternalTexture` decoding for hardware-accelerated 4K video playback, GPU-cached high-DPI text textures, and multi-pass compositing.
  - **WebGL2 GLSL 300 es** automatic fallback with 1:1 shader parity for browsers without WebGPU.
  - **Canvas 2D** universal fallback.
- **Zero-Re-Render 60fps Playback Clock** (`src/engine/playbackClock.ts`)
  - Decouples `requestAnimationFrame` GPU rendering, GPU-composited playhead transform (`translate3d`), timecode readout, and Stereo VU metering from React reconciliation.
  - Live telemetry popover (`WebGPU` / `WebGL2 GPU` / `Canvas2D`, adapter name, surface resolution up to `3840 × 2160`, rolling FPS, frame budget ms, dropped frames).

### Pro Color Grading & Live Video Scopes
- **3-Mode Real-Time Video Scopes** (`src/components/ColorScopePanel.tsx`): `Histogram` (RGB + Luma 0–100 IRE), `RGB Parade` (spatial 3-channel waveform), and `Vectorscope` (BT.709 with skin-tone I-line).
- **256-Entry GPU 1D RGB Tone Curves** (`src/engine/toneCurve.ts`): Monotone Fritsch-Carlson cubic Hermite spline editor across `Master (Y)`, `Red`, `Green`, and `Blue`, uploaded as a `256×1 RGBA8` LUT texture to the fragment shader.
- **3-Way Color Wheels**: Interactive `Lift`, `Gamma`, and `Gain` wheels.
- **100 Built-in WebGPU Effects & 35mm Cinema LUTs (50 Effects + 50 Filters)**:
  - **50 Optical & Stylized Effects** across 6 categories (`Optical & Lens`, `Retro & VHS`, `Glitch & Sci-Fi`, `Glow & Dream`, `Stylized & Art`, `Cinema Matte`): `Vivid`, `Cinematic`, `Tilt-Shift Mini`, `Fisheye Action`, `Anamorphic Flare`, `Radial Zoom Blur`, `VHS Retro`, `Hi8 Camcorder 98`, `Super 8mm Reel`, `CRT Television`, `CCTV Security`, `Cyber Glitch`, `Night Vision NVG`, `FLIR Thermal`, `Infrared Aero`, `X-Ray Negative`, `Solarize Acid`, `Pro-Mist 1/4`, `35mm Halation`, `Comic Halftone`, `Pop Art Poster`, `8-Bit Mosaic`, `Neon Edge Outline`, `Mirror Split`, `Kaleidoscope 4x`, `Scope 2.39:1`, and more.
  - **50 Film Stocks & Color LUTs** across 6 categories (`35mm Film`, `Cinema LUTs`, `Portrait`, `Nature`, `B&W & Moody`, `Neon & Creative`): `Kodak 2383`, `Portra 400/800`, `Gold 200`, `Ektar 100`, `Vision3 500T`, `Fuji Eterna`, `Velvia 50`, `Pro 400H`, `Superia 400`, `CineStill 800T`, `Agfa Vista 200`, `Teal & Orange`, `Bleach Bypass`, `Dune Desert Gold`, `Blade 2049 Amber`, `Euphoria Night`, `Ilford HP5`, `Kodak Tri-X 400`, `Leica Monochrom`, `Cyberpunk Neon`, `Vaporwave 84`, `Tokyo Night`, and more.
- **Draggable A|B Split-Screen Compare**: Interactive `ORIGINAL | GRADED` wipe handle directly on the Preview monitor.
- **GPU Crop, Corner Radius & Chroma Key**: Real-time YCbCr green/blue screen keying with similarity, smoothness, and spill suppression in the layer shader.

- **Neutral Pro Studio Design System** (`src/app/globals.css`, `src/components/TopBar.tsx`, `src/components/LookPreviewThumb.tsx`): True neutral obsidian/graphite surfaces (`#0a0a0a` / `#141414` / `#1e1e1e`), bespoke `Concat` web brand mark, high-contrast white Export CTA, live-graded photorealistic video frame thumbnails for all 17 Effects & 35mm Film LUTs, real-time 4K hover LUT preview on canvas, and animated split-frame A→B transition previews.
- **Final Cut-Style Media Pool & Direct Canvas Manipulation** (`src/components/LeftLibraryPanel.tsx`, `src/components/PreviewPanel.tsx`): Horizontal hover filmstrip skimming with live video scrub preview, `4K`/`HD` badges, instant bin search, and direct on-canvas video transform handles (pan, corner scale, rotation, magnetic center snap guides, double-click reset).

### Multi-Track Timeline, Keyframes & Audio
- **Multi-Track Editing** (`src/components/TimelinePanel.tsx`): Switchable sequences (`Core`, `Timeline 3`, `+`), resizable panels, marquee multi-selection, magnetic snapping, Final Cut-style ruler hover skimmer hairline + timecode badge, interactive DaVinci-style on-clip fade handles with live SVG envelopes, hardware-decoded **Freeze Frame (`⇧F`)** capture (saved to `Processed` bin), live drag/trim timecode HUD, Blade split (`⌘B`), Ripple Delete (`⇧⌫`), Work Area In/Out (`I`/`O`), markers (`M`), and 80-step Undo/Redo.
- **Keyframe Animation Engine** (`src/engine/keyframes.ts`): Cubic ease-in/out, linear, and damped spring interpolation for Scale, Rotation, Opacity, Effect Intensity, and Volume, plus 1-click motion presets (`Ken Burns In`, `Zoom Out`, `Fade In/Out`, `Spring Pop`) and double-click-to-reset on every inspector slider.
- **Web Audio Mixing & 3-Band Parametric EQ** (`src/utils/audioEngine.ts`, `src/components/StereoBroadcastMeter.tsx`): Embedded video AAC audio decoding + waveform strip, **Detach Audio to Track**, dual-channel stereo broadcast VU peak meter with PPM ballistics and quick mute, real-time 3-band EQ (`180 Hz`, `1.2 kHz`, `6 kHz`), broadcast Dynamics Compressor, Microphone Voiceover recording, and Auto-Captions.
- **4K 60fps Master Export** (`src/components/ExportModal.tsx`): Renders composed WebGPU frames + mixed Web Audio stream to MP4 (`avc3`/`avc1`) or WebM (`VP9`) up to `3840 × 2160 · 60 fps · 35 Mbps`.
- **Persistence & Productivity**: Automatic localStorage save, `.concat.json` project file import/export, Command Palette (`⌘K`), and Keyboard Shortcuts cheat sheet (`?`).

## Getting Started

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
# Production build
npm run build
npm run start
```
