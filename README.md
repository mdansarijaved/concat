<p align="center">
  <img src="public/concat-logo.svg" alt="Concat — 4K 60fps WebGPU Video Studio" width="460" />
</p>

<h1 align="center">Concat</h1>

<p align="center">
  A professional 4K 60fps browser-based non-linear video editor (NLE) built with <strong>Next.js (App Router)</strong>, <strong>TypeScript</strong>, and <strong>WebGPU WGSL</strong> — featuring on-device AI background removal, local Whisper speech transcription, direct-to-disk 1-hour+ MP4 streaming export, and an IndexedDB + OPFS project vault.
</p>

---

## Architecture & Highlights

### 4K 60fps Hardware Compositing Engine
- **3-Tier GPU Pipeline** (`src/engine/webgpuCompositor.ts`, `src/engine/webgl2Compositor.ts`, `src/utils/compositor.ts`)
  - **WebGPU WGSL** primary backend with zero-copy `GPUExternalTexture` video decoding, GPU-cached high-DPI text textures, multi-pass grading, and automatic `device.lost` recovery.
  - **WebGL2 GLSL 300 es** automatic fallback with shader parity, plus **Canvas 2D** universal fallback.
- **Zero-Re-Render 60fps Playback Clock** (`src/engine/playbackClock.ts`)
  - Decouples `requestAnimationFrame` GPU rendering, GPU-composited playhead transforms, timecode readout, and stereo broadcast VU metering from React reconciliation.
- **Virtualized 1-Hour+ Multi-Track Timeline** (`src/components/TimelinePanel.tsx`)
  - Horizontal viewport culling (`0.18..160 px/s` zoom, adaptive `1s → 10m` ruler, compact clip LOD) supporting 45–60+ minute 4K 60fps multi-track edits smoothly, including a built-in **45-minute 4K60 Feature Documentary** template.

### On-Device AI Tools (100% Local in Browser, Zero Cloud Cost)
- **AI Auto Cutout (Background Removal / Magic Mask)** (`src/engine/aiSegmentation.ts`):
  - Self-hosted MediaPipe Vision (`public/ai/mediapipe/selfie_segmenter_landscape.tflite`) running on-device GPU/WASM with **Transparent Cutout**, **12-tap WebGPU Portrait Bokeh Blur**, **Solid Color Backdrop**, **Edge Choke**, **Edge Feather**, **Invert Matte**, and frame-accurate 4K60 MP4 export.
- **AI Transcription & Auto Captions (OpenAI Whisper)** (`src/workers/whisperWorker.ts`, `src/utils/aiTranscription.ts`, `src/components/AiTranscribeModal.tsx`):
  - Off-main-thread Web Worker powered by `@huggingface/transformers` with pre-bundled offline `Whisper Tiny (English)` plus optional 99-language multilingual & `Whisper Base` models, inline editable timestamped transcript, `.SRT` / `.VTT` export, and 1-click timeline caption syncing (**Studio Pill**, **Viral Pop**, **Cinema**).

### Pro Color Grading, Masking & Live Scopes
- **3-Mode Real-Time Video Scopes** (`src/components/ColorScopePanel.tsx`): `Histogram` (RGB + Luma), `RGB Parade`, and `Vectorscope` (BT.709 with skin-tone I-line).
- **256-Entry GPU 1D RGB Tone Curves**, **3-Way Lift/Gamma/Gain Color Wheels**, **8-Band HSL Secondary Qualifier**, and **3D `.cube` LUT Trilinear Sampler**.
- **100 Built-in WebGPU Effects & 35mm Film LUTs** (50 Optical/Stylized Effects + 50 Film Stocks & Cinema Looks) with live hover canvas preview.
- **GPU Shape & Freehand Pen Mask + Chroma Key**: Ellipse, Rectangle, Linear Gradient, interactive on-canvas **Freehand Pen / Polygon Mask** with draggable vertices, and real-time YCbCr Green/Blue Screen keying with despill.
- **Draggable A|B Split-Screen Compare** and **Gallery Reference Still Wipe**.

### Long-Form 4K 60fps MP4 Export & Local Browser Vault
- **WebCodecs + `mp4-muxer` Master Export** (`src/utils/mp4Exporter.ts`, `src/components/ExportModal.tsx`):
  - 25 studio resolution presets (`720p` through `8K UHD`, DCI, vertical, anamorphic, and custom `128..8192`) and 7 frame rates (`24..120 fps`).
  - **Direct-to-Disk Streaming** via File System Access API (`16 MiB` chunks, constant `~32–48 MB` RAM for 10–16 GB 45–60 min 4K60 files), paged chunked-memory fallback, **30-second interleaved chunked offline audio**, and a sliding-window LRU hardware video decoder pool.
- **IndexedDB + OPFS Browser Project Vault** (`src/utils/projectVault.ts`, `src/components/ProjectsModal.tsx`):
  - Multi-project **Projects Hub (`⌘O`)**, immediate `⌘S` save with exit flushing, persistent OPFS local media storage across tab closes and reloads, automatic orphan storage cleanup, `.concat.json` import/export, and **Media Offline** 1-click relinking.

---

## Getting Started

```bash
git clone https://github.com/mdansarijaved/concat.git
cd concat
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
# Production build
npm run build
npm run start
```
