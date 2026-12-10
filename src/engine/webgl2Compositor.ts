import { MediaItem, Sequence, TextStyle, TimelineClip } from '../types/editor';
import { DEFAULT_TEXT_STYLE } from '../data/initialProject';
import { mediaCache } from '../utils/mediaLoader';
import { clamp } from '../utils/timecode';
import { resolveCanvasFontFamily } from '../utils/compositor';
import { evaluateClipTransform } from './keyframes';
import { AggregatedGrade } from './gradeUtils';

// ============================================================================
// WebGL2 GLSL 300 es Shaders — 1:1 Mathematical Parity with WebGPU WGSL!
// Ensures full hardware-accelerated 4K60 grading & filters on every browser.
// ============================================================================
const LAYER_VS = `#version 300 es
precision highp float;

uniform vec4 u_transform0; // centerX, centerY, scaleX, scaleY
uniform vec4 u_transform1; // rotRad, opacity, flipH, flipV
uniform vec4 u_transition; // wipeFrac, dipDark, blurAmt, aspect

out vec2 v_uv;
out vec2 v_screenUv;

void main() {
  const vec2 quad[6] = vec2[6](
    vec2(-1.0, -1.0), vec2( 1.0, -1.0), vec2(-1.0,  1.0),
    vec2(-1.0,  1.0), vec2( 1.0, -1.0), vec2( 1.0,  1.0)
  );
  const vec2 uvs[6] = vec2[6](
    vec2(0.0, 1.0), vec2(1.0, 1.0), vec2(0.0, 0.0),
    vec2(0.0, 0.0), vec2(1.0, 1.0), vec2(1.0, 0.0)
  );

  vec2 local = quad[gl_VertexID];
  float aspect = u_transition.w;

  vec2 p = vec2(
    local.x * u_transform0.z * u_transform1.z,
    local.y * u_transform0.w * u_transform1.w
  );

  p.x *= aspect;
  float c = cos(u_transform1.x);
  float s = sin(u_transform1.x);
  vec2 rot = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  p = vec2(rot.x / aspect, rot.y);
  p += u_transform0.xy;

  gl_Position = vec4(p, 0.0, 1.0);
  v_uv = uvs[gl_VertexID];
  v_screenUv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
}
`;

const LAYER_FS = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec4 u_transform1; // rotRad, opacity, flipH, flipV
uniform vec4 u_transition; // wipeFrac, dipDark, blurAmt, aspect

in vec2 v_uv;
in vec2 v_screenUv;
out vec4 fragColor;

void main() {
  if (v_screenUv.x > u_transition.x) discard;

  float blurAmt = u_transition.z;
  vec4 col = texture(u_tex, v_uv);

  if (blurAmt > 0.0005) {
    vec4 acc = col * 0.24;
    float o = blurAmt;
    acc += texture(u_tex, v_uv + vec2( o,  0.0)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(-o,  0.0)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(0.0,  o)) * 0.12;
    acc += texture(u_tex, v_uv + vec2(0.0, -o)) * 0.12;
    acc += texture(u_tex, v_uv + vec2( o,  o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2(-o,  o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2( o, -o)) * 0.07;
    acc += texture(u_tex, v_uv + vec2(-o, -o)) * 0.07;
    col = acc;
  }

  float dip = clamp(u_transition.y, 0.0, 1.0);
  vec3 rgb = col.rgb * (1.0 - dip);
  float alpha = col.a * u_transform1.y;
  fragColor = vec4(rgb, alpha);
}
`;

const POST_VS = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  const vec2 quad[6] = vec2[6](
    vec2(-1.0, -1.0), vec2( 1.0, -1.0), vec2(-1.0,  1.0),
    vec2(-1.0,  1.0), vec2( 1.0, -1.0), vec2( 1.0,  1.0)
  );
  const vec2 uvs[6] = vec2[6](
    vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0),
    vec2(0.0, 1.0), vec2(1.0, 0.0), vec2(1.0, 1.0)
  );
  gl_Position = vec4(quad[gl_VertexID], 0.0, 1.0);
  v_uv = uvs[gl_VertexID];
}
`;

const POST_FS = `#version 300 es
precision highp float;

uniform sampler2D u_scene;
uniform sampler2D u_curveLut;
uniform vec4 u_p0; // brightness, contrast, saturation, vibrance
uniform vec4 u_p1; // exposure, temperature, tint, highlights
uniform vec4 u_p2; // shadows, sharpen, chromatic, blurPx
uniform vec4 u_p3; // vignette, grain, vhs, glow
uniform vec4 u_liftTime; // lift.rgb, timeSec
uniform vec4 u_gammaGuide; // gamma.rgb, safeGuides
uniform vec4 u_gainInvW; // gain.rgb, invW
uniform vec4 u_texelInfo; // invH, width, height, splitCompare
uniform float u_curveStrength;

in vec2 v_uv;
out vec4 fragColor;

float hash12(vec2 p, float t) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031 + t * 0.173);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = v_uv;
  vec2 texel = vec2(u_gainInvW.w, u_texelInfo.x);
  float timeSec = u_liftTime.w;
  float splitX = u_texelInfo.w; // > 0 means A|B split compare at x = splitX

  // Ungraded original on the left side when A|B split compare is enabled
  if (splitX > 0.01 && uv.x < splitX) {
    vec3 raw = texture(u_scene, uv).rgb;
    if (abs(uv.x - splitX) < texel.x * 1.6) {
      raw = vec3(0.72, 0.66, 1.0);
    }
    fragColor = vec4(raw, 1.0);
    return;
  }

  // VHS subtle horizontal tracking wobble
  if (u_p3.z > 0.01) {
    float wobble = sin(uv.y * 42.0 + timeSec * 11.0) * 0.0016 * u_p3.z;
    uv.x = clamp(uv.x + wobble, 0.0, 1.0);
  }

  // Chromatic aberration + VHS RGB split
  float ca = (u_p2.z * 0.006) + (u_p3.z * 0.0035);
  vec3 rgb;
  if (ca > 0.0002) {
    vec2 dir = (uv - vec2(0.5)) * ca;
    float r = texture(u_scene, clamp(uv + dir, vec2(0.0), vec2(1.0))).r;
    float g = texture(u_scene, uv).g;
    float b = texture(u_scene, clamp(uv - dir, vec2(0.0), vec2(1.0))).b;
    rgb = vec3(r, g, b);
  } else {
    rgb = texture(u_scene, uv).rgb;
  }

  // Blur pass
  if (u_p2.w > 0.08) {
    vec2 stepUv = texel * u_p2.w * 1.4;
    vec3 acc = rgb * 0.24;
    acc += texture(u_scene, uv + vec2( stepUv.x, 0.0)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(-stepUv.x, 0.0)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(0.0,  stepUv.y)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2(0.0, -stepUv.y)).rgb * 0.12;
    acc += texture(u_scene, uv + vec2( stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2(-stepUv.x,  stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2( stepUv.x, -stepUv.y)).rgb * 0.07;
    acc += texture(u_scene, uv + vec2(-stepUv.x, -stepUv.y)).rgb * 0.07;
    rgb = acc;
  }

  // 3x3 Unsharp Mask Sharpen
  if (u_p2.y > 0.01) {
    vec3 s1 = texture(u_scene, uv + vec2(texel.x, 0.0)).rgb;
    vec3 s2 = texture(u_scene, uv - vec2(texel.x, 0.0)).rgb;
    vec3 s3 = texture(u_scene, uv + vec2(0.0, texel.y)).rgb;
    vec3 s4 = texture(u_scene, uv - vec2(0.0, texel.y)).rgb;
    vec3 avg = (s1 + s2 + s3 + s4) * 0.25;
    rgb = rgb + (rgb - avg) * (u_p2.y * 1.6);
  }

  // Soft Glow / Highlight Bloom
  if (u_p3.w > 0.01) {
    vec2 bStep = texel * 6.5;
    vec3 bloom = texture(u_scene, uv + vec2( bStep.x,  bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2(-bStep.x,  bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2( bStep.x, -bStep.y)).rgb;
    bloom += texture(u_scene, uv + vec2(-bStep.x, -bStep.y)).rgb;
    bloom *= 0.25;
    float hiMask = smoothstep(0.45, 1.0, dot(bloom, vec3(0.2126, 0.7152, 0.0722)));
    rgb = 1.0 - (1.0 - rgb) * (1.0 - bloom * hiMask * u_p3.w * 0.52);
  }

  // Exposure & Brightness
  rgb = rgb * pow(2.0, u_p1.x * 1.25);
  rgb = rgb + vec3(u_p0.x * 0.45);

  // 3-Way Color Wheels: Lift / Gamma / Gain
  vec3 lift = u_liftTime.xyz;
  vec3 gamma = u_gammaGuide.xyz;
  vec3 gain = u_gainInvW.xyz;
  rgb = rgb * (vec3(1.0) + gain);
  rgb = rgb + lift * (vec3(1.0) - clamp(rgb, vec3(0.0), vec3(1.0)));
  vec3 safeRgb = max(rgb, vec3(0.0001));
  vec3 gammaExp = clamp(vec3(1.0) - gamma * 0.85, vec3(0.35), vec3(2.4));
  rgb = pow(safeRgb, gammaExp);

  // Highlights & Shadows recovery
  float luma0 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float shadowMask = 1.0 - smoothstep(0.0, 0.55, luma0);
  float highMask = smoothstep(0.45, 1.0, luma0);
  rgb += vec3(u_p2.x * 0.35 * shadowMask);
  rgb += vec3(u_p1.w * 0.35 * highMask);

  // Contrast
  float contrastMul = 1.0 + u_p0.y * 0.95;
  rgb = (rgb - vec3(0.5)) * contrastMul + vec3(0.5);

  // Temperature & Tint
  float temp = u_p1.y * 0.24;
  float tint = u_p1.z * 0.2;
  rgb.r += temp + tint * 0.5;
  rgb.g -= tint * 0.75;
  rgb.b -= temp - tint * 0.5;

  // Saturation + Skin-Safe Vibrance
  float luma1 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float satMul = max(0.0, 1.0 + u_p0.z);
  rgb = mix(vec3(luma1), rgb, satMul);

  if (abs(u_p0.w) > 0.005) {
    float maxC = max(rgb.r, max(rgb.g, rgb.b));
    float minC = min(rgb.r, min(rgb.g, rgb.b));
    float currentSat = maxC - minC;
    float vibBoost = u_p0.w * (1.0 - clamp(currentSat * 1.4, 0.0, 1.0)) * 0.75;
    float luma2 = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(luma2), rgb, 1.0 + vibBoost);
  }

  // 256-entry RGB Tone Curve LUT Lookup
  if (u_curveStrength > 0.005) {
    vec3 cl = clamp(rgb, vec3(0.0), vec3(1.0));
    float cr = texture(u_curveLut, vec2(cl.r, 0.5)).r;
    float cg = texture(u_curveLut, vec2(cl.g, 0.5)).g;
    float cb = texture(u_curveLut, vec2(cl.b, 0.5)).b;
    rgb = mix(rgb, vec3(cr, cg, cb), u_curveStrength);
  }

  // VHS scanlines & rolling bar
  if (u_p3.z > 0.01) {
    float scan = sin(gl_FragCoord.y * 1.65) * 0.5 + 0.5;
    rgb *= 1.0 - (0.16 * u_p3.z * scan);
    float trackY = fract(timeSec * 0.18);
    float trackBar = exp(-abs(uv.y - trackY) * 45.0) * 0.1 * u_p3.z;
    rgb += vec3(trackBar);
  }

  // Procedural GPU Film Grain
  if (u_p3.y > 0.01) {
    float n = (hash12(floor(gl_FragCoord.xy), fract(timeSec * 60.0)) - 0.5) * 0.18 * u_p3.y;
    rgb += vec3(n);
  }

  // Smooth Radial Vignette
  if (u_p3.x > 0.01) {
    float d = distance(uv, vec2(0.5));
    float vig = smoothstep(0.32, 0.88, d) * u_p3.x * 0.82;
    rgb *= (1.0 - vig);
  }

  // Optional Title Safe Guides
  if (u_gammaGuide.w > 0.5) {
    float w = u_texelInfo.y;
    float h = u_texelInfo.z;
    bool onOuter =
      ((abs(uv.x - 0.05) < texel.x * 1.4 || abs(uv.x - 0.95) < texel.x * 1.4) && uv.y >= 0.05 && uv.y <= 0.95) ||
      ((abs(uv.y - 0.05) < texel.y * 1.4 || abs(uv.y - 0.95) < texel.y * 1.4) && uv.x >= 0.05 && uv.x <= 0.95);
    bool onInner =
      ((abs(uv.x - 0.10) < texel.x * 1.1 || abs(uv.x - 0.90) < texel.x * 1.1) && uv.y >= 0.10 && uv.y <= 0.90) ||
      ((abs(uv.y - 0.10) < texel.y * 1.1 || abs(uv.y - 0.90) < texel.y * 1.1) && uv.x >= 0.10 && uv.x <= 0.90);
    bool onCross =
      (abs(gl_FragCoord.x - w * 0.5) < 1.0 && abs(gl_FragCoord.y - h * 0.5) < 16.0) ||
      (abs(gl_FragCoord.y - h * 0.5) < 1.0 && abs(gl_FragCoord.x - w * 0.5) < 16.0);
    if (onOuter) rgb = mix(rgb, vec3(0.545, 0.486, 0.965), 0.55);
    else if (onInner || onCross) rgb = mix(rgb, vec3(1.0), 0.35);
  }

  fragColor = vec4(clamp(rgb, vec3(0.0), vec3(1.0)), 1.0);
}
`;

interface CachedGLTex {
  tex: WebGLTexture;
  width: number;
  height: number;
  hash: string;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export class WebGL2Compositor {
  private gl: WebGL2RenderingContext;
  private layerProg: WebGLProgram;
  private postProg: WebGLProgram;
  private vao: WebGLVertexArrayObject | null;
  private sceneFbo: WebGLFramebuffer | null = null;
  private sceneTex: WebGLTexture | null = null;
  private curveLutTex: WebGLTexture | null = null;
  private lastCurveHash = '';
  private sceneW = 0;
  private sceneH = 0;

  private mediaTexCache = new Map<string, CachedGLTex>();
  private textTexCache = new Map<string, CachedGLTex>();
  private textCanvas: HTMLCanvasElement | null = null;
  public rendererName: string;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.layerProg = this.createProgram(LAYER_VS, LAYER_FS);
    this.postProg = this.createProgram(POST_VS, POST_FS);
    this.vao = gl.createVertexArray();

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rawRenderer = dbg
      ? (gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as string)
      : 'WebGL2 Hardware GPU';
    this.rendererName = rawRenderer
      .replace(/^ANGLE \((.*)\)$/, '$1')
      .replace(/,?\s*OpenGL.*$/, '')
      .trim() || 'WebGL2 GPU';
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) throw new Error('WebGL2 createShader failed');
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh) || 'Shader compile error';
      gl.deleteShader(sh);
      throw new Error(log);
    }
    return sh;
  }

  private createProgram(vsSrc: string, fsSrc: string): WebGLProgram {
    const gl = this.gl;
    const vs = this.compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL2 createProgram failed');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(prog) || 'Program link error';
      gl.deleteProgram(prog);
      throw new Error(log);
    }
    return prog;
  }

  private ensureSceneFbo(width: number, height: number) {
    const gl = this.gl;
    if (this.sceneFbo && this.sceneW === width && this.sceneH === height) return;

    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.curveLutTex) gl.deleteTexture(this.curveLutTex);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);

    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.sceneTex = tex;
    this.sceneFbo = fbo;
    this.sceneW = width;
    this.sceneH = height;
  }

  private uploadMediaSource(
    key: string,
    source: HTMLImageElement | HTMLVideoElement,
    isVideo: boolean
  ): CachedGLTex | null {
    const gl = this.gl;
    const w = isVideo
      ? (source as HTMLVideoElement).videoWidth
      : (source as HTMLImageElement).naturalWidth;
    const h = isVideo
      ? (source as HTMLVideoElement).videoHeight
      : (source as HTMLImageElement).naturalHeight;
    if (!w || !h) return null;

    const existing = this.mediaTexCache.get(key);
    const hash = isVideo ? `vid_${(source as HTMLVideoElement).currentTime.toFixed(4)}` : `${(source as HTMLImageElement).src}_${w}x${h}`;

    if (existing && !isVideo && existing.hash === hash) {
      return existing;
    }

    const tex = existing?.tex || gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    const entry: CachedGLTex = { tex, width: w, height: h, hash };
    this.mediaTexCache.set(key, entry);
    return entry;
  }

  private getOrUploadTextTexture(
    clip: TimelineClip,
    canvasWidth: number,
    canvasHeight: number
  ): { cached: CachedGLTex; unscaledW: number; unscaledH: number } | null {
    const gl = this.gl;
    if (!this.textCanvas) this.textCanvas = document.createElement('canvas');
    const ctx = this.textCanvas.getContext('2d');
    if (!ctx) return null;

    const style: TextStyle = { ...DEFAULT_TEXT_STYLE, ...clip.textStyle };
    const text = (clip.text ?? clip.name ?? '').trim() || 'Text';
    const baseFontSizePx = (style.fontSize / 100) * canvasHeight;
    const resolvedFont = resolveCanvasFontFamily(style.fontFamily);
    const fontStyle = style.italic ? 'italic' : 'normal';

    ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;
    const lines = text.split('\n');
    let maxW = 0;
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line).width);
    }
    const lineH = baseFontSizePx * (style.lineHeight || 1.25);
    const padX = baseFontSizePx * 0.42;
    const padY = baseFontSizePx * 0.24;
    const unscaledW = Math.max(40, Math.ceil(maxW + padX * 2));
    const unscaledH = Math.max(24, Math.ceil(lines.length * lineH + padY * 2));
    const margin = Math.ceil(baseFontSizePx * 0.35);
    const texW = Math.min(3840, unscaledW + margin * 2);
    const texH = Math.min(2160, unscaledH + margin * 2);

    const hash = [
      text,
      style.fontFamily,
      style.fontWeight,
      style.fontSize,
      style.italic,
      style.color,
      style.opacity,
      style.dropShadow,
      style.background,
      style.backgroundColor,
      style.backgroundOpacity,
      style.align,
      style.lineHeight,
      texW,
      texH,
    ].join('|');

    const existing = this.textTexCache.get(clip.id);
    if (existing && existing.hash === hash) {
      return { cached: existing, unscaledW: texW, unscaledH: texH };
    }

    this.textCanvas.width = texW;
    this.textCanvas.height = texH;
    ctx.clearRect(0, 0, texW, texH);

    const alpha = clamp((style.opacity ?? 100) / 100, 0, 1);
    if (style.background) {
      ctx.save();
      ctx.globalAlpha = alpha * clamp((style.backgroundOpacity ?? 88) / 100, 0, 1);
      ctx.fillStyle = style.backgroundColor || '#000000';
      drawRoundedRectPath(ctx, margin, margin, unscaledW, unscaledH, Math.max(4, baseFontSizePx * 0.14));
      ctx.fill();
      ctx.restore();
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = `${fontStyle} ${style.fontWeight} ${baseFontSizePx}px ${resolvedFont}`;
    ctx.fillStyle = style.color || '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = style.align || 'center';

    if (style.dropShadow) {
      ctx.shadowColor = 'rgba(0, 0, 0, 0.72)';
      ctx.shadowBlur = Math.max(4, baseFontSizePx * 0.22);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = Math.max(1, baseFontSizePx * 0.06);
    }

    const totalTextH = lines.length * lineH;
    const startY = texH / 2 - totalTextH / 2 + lineH / 2;
    const alignX =
      style.align === 'left'
        ? margin + padX
        : style.align === 'right'
        ? texW - margin - padX
        : texW / 2;

    lines.forEach((line, i) => ctx.fillText(line, alignX, startY + i * lineH));
    ctx.restore();

    const tex = existing?.tex || gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.textCanvas);

    const entry: CachedGLTex = { tex, width: texW, height: texH, hash };
    this.textTexCache.set(clip.id, entry);
    return { cached: entry, unscaledW: texW, unscaledH: texH };
  }

  render(
    width: number,
    height: number,
    sequence: Sequence,
    currentTime: number,
    mediaMap: Map<string, MediaItem>,
    grade: AggregatedGrade,
    options?: { isPlaying?: boolean; safeGuides?: boolean; splitCompare?: boolean; splitPosition?: number }
  ) {
    const gl = this.gl;
    this.ensureSceneFbo(width, height);
    if (!this.sceneFbo || !this.sceneTex) return;

    const visibleTrackIds = new Set(sequence.tracks.filter((t) => !t.hidden).map((t) => t.id));
    const trackOrder = new Map<string, number>();
    sequence.tracks.forEach((t, idx) => trackOrder.set(t.id, idx));

    const activeClips = sequence.clips.filter(
      (c) =>
        !c.disabled &&
        visibleTrackIds.has(c.trackId) &&
        currentTime >= c.startTime &&
        currentTime <= c.startTime + c.duration
    );

    const activeVisuals = activeClips
      .filter((c) => c.type === 'video' && c.mediaId)
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const activeTexts = activeClips
      .filter((c) => c.type === 'text')
      .sort((a, b) => (trackOrder.get(b.trackId) ?? 0) - (trackOrder.get(a.trackId) ?? 0));

    const canvasAspect = width / Math.max(1, height);
    gl.bindVertexArray(this.vao);
    gl.viewport(0, 0, width, height);

    // PASS 1: Render Video / Image layers into sceneFbo
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.clearColor(0.035, 0.035, 0.047, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.layerProg);

    const uT0 = gl.getUniformLocation(this.layerProg, 'u_transform0');
    const uT1 = gl.getUniformLocation(this.layerProg, 'u_transform1');
    const uTr = gl.getUniformLocation(this.layerProg, 'u_transition');
    const uTex = gl.getUniformLocation(this.layerProg, 'u_tex');

    for (const clip of activeVisuals) {
      const media = clip.mediaId ? mediaMap.get(clip.mediaId) : undefined;
      if (!media) continue;
      const loaded = mediaCache.get(media);
      if (!loaded) continue;

      const speed = clip.audio?.speed ?? 1;
      const localTime = (currentTime - clip.startTime) * speed;
      const sourceTime = clamp(localTime + clip.trimStart, 0, Math.max(0.1, media.duration));

      let uploaded: CachedGLTex | null = null;
      if (loaded.kind === 'video' && loaded.videoEl) {
        mediaCache.syncVideoElement(loaded.videoEl, sourceTime, Boolean(options?.isPlaying), speed);
        if (loaded.videoEl.readyState >= 2) {
          uploaded = this.uploadMediaSource(media.id, loaded.videoEl, true);
        } else if (loaded.fallbackImageEl && loaded.fallbackImageEl.complete) {
          uploaded = this.uploadMediaSource(`${media.id}_thumb`, loaded.fallbackImageEl, false);
        }
      } else if (loaded.imageEl && loaded.ready) {
        uploaded = this.uploadMediaSource(media.id, loaded.imageEl, false);
      }

      if (!uploaded) continue;

      const tr = evaluateClipTransform(clip, currentTime);

      let transAlpha = 1;
      let transOffsetX = 0;
      let transScaleMul = 1;
      let transBlur = 0;
      let wipeFraction = 1.01;
      let dipDarkness = 0;

      if (clip.transitionIn && clip.transitionIn.type !== 'none' && localTime < clip.transitionIn.duration) {
        const p = clamp(localTime / Math.max(0.05, clip.transitionIn.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionIn.type) {
          case 'cross-dissolve': transAlpha *= ease; break;
          case 'dip-black': dipDarkness = Math.max(dipDarkness, 1 - ease); break;
          case 'slide-left': transOffsetX += (1 - ease) * 1.25; break;
          case 'zoom-in': transScaleMul *= 0.84 + 0.16 * ease; transAlpha *= ease; break;
          case 'wipe-right': wipeFraction = ease; break;
          case 'blur-fade': transBlur += (1 - ease) * 0.014; transAlpha *= ease; break;
        }
      }

      const timeLeft = clip.duration - (currentTime - clip.startTime);
      if (clip.transitionOut && clip.transitionOut.type !== 'none' && timeLeft < clip.transitionOut.duration) {
        const p = clamp(timeLeft / Math.max(0.05, clip.transitionOut.duration), 0, 1);
        const ease = 1 - Math.pow(1 - p, 3);
        switch (clip.transitionOut.type) {
          case 'cross-dissolve': transAlpha *= ease; break;
          case 'dip-black': dipDarkness = Math.max(dipDarkness, 1 - ease); break;
          case 'slide-left': transOffsetX -= (1 - ease) * 1.25; break;
          case 'zoom-in': transScaleMul *= 1 + (1 - ease) * 0.14; transAlpha *= ease; break;
          case 'wipe-right': wipeFraction = Math.min(wipeFraction, ease); break;
          case 'blur-fade': transBlur += (1 - ease) * 0.014; transAlpha *= ease; break;
        }
      }

      const srcAspect = uploaded.width / Math.max(1, uploaded.height);
      const isContain = tr.fitMode === 'contain';
      const fitScaleX = isContain
        ? srcAspect > canvasAspect
          ? 1
          : srcAspect / canvasAspect
        : srcAspect > canvasAspect
        ? srcAspect / canvasAspect
        : 1;
      const fitScaleY = isContain
        ? srcAspect > canvasAspect
          ? canvasAspect / srcAspect
          : 1
        : srcAspect > canvasAspect
        ? 1
        : canvasAspect / srcAspect;
      const userScale = (tr.scale / 100) * transScaleMul;

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, uploaded.tex);
      gl.uniform1i(uTex, 0);
      gl.uniform4f(uT0, tr.x * 2 + transOffsetX, -(tr.y * 2), fitScaleX * userScale, fitScaleY * userScale);
      gl.uniform4f(
        uT1,
        -(tr.rotation * Math.PI) / 180,
        clamp((tr.opacity ?? 100) / 100, 0, 1) * transAlpha,
        tr.flipH ? -1 : 1,
        tr.flipV ? -1 : 1
      );
      gl.uniform4f(uTr, wipeFraction, dipDarkness, transBlur, canvasAspect);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // PASS 2: Full Pro Color Grade + Curve LUT -> Screen
    if (!this.curveLutTex) {
      this.curveLutTex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (this.lastCurveHash !== grade.curveHash) {
      gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, grade.curveLut);
      this.lastCurveHash = grade.curveHash;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.BLEND);
    gl.useProgram(this.postProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(gl.getUniformLocation(this.postProg, 'u_scene'), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.curveLutTex);
    gl.uniform1i(gl.getUniformLocation(this.postProg, 'u_curveLut'), 1);
    gl.uniform1f(gl.getUniformLocation(this.postProg, 'u_curveStrength'), grade.curveStrength);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_p0'), grade.brightness, grade.contrast, grade.saturation, grade.vibrance);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_p1'), grade.exposure, grade.temperature, grade.tint, grade.highlights);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_p2'), grade.shadows, grade.sharpen, grade.chromatic, grade.blur);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_p3'), grade.vignette, grade.grain, grade.vhs, grade.glow);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_liftTime'), grade.lift[0], grade.lift[1], grade.lift[2], currentTime);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_gammaGuide'), grade.gamma[0], grade.gamma[1], grade.gamma[2], options?.safeGuides ? 1 : 0);
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_gainInvW'), grade.gain[0], grade.gain[1], grade.gain[2], 1 / Math.max(1, width));
    gl.uniform4f(gl.getUniformLocation(this.postProg, 'u_texelInfo'), 1 / Math.max(1, height), width, height, options?.splitCompare ? (options.splitPosition ?? 0.5) : 0.0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // PASS 3: Crisp GPU-Cached Text Overlays on Top
    if (activeTexts.length > 0) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(this.layerProg);

      for (const clip of activeTexts) {
        const uploaded = this.getOrUploadTextTexture(clip, width, height);
        if (!uploaded) continue;
        const tr = evaluateClipTransform(clip, currentTime);
        const scaleFactor = clamp(tr.scale, 10, 400) / 100;
        const scaleX = (uploaded.unscaledW * scaleFactor) / width;
        const scaleY = (uploaded.unscaledH * scaleFactor) / height;

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, uploaded.cached.tex);
        gl.uniform1i(uTex, 0);
        gl.uniform4f(uT0, tr.x * 2, -(tr.y * 2), scaleX, scaleY);
        gl.uniform4f(
          uT1,
          -(tr.rotation * Math.PI) / 180,
          clamp((tr.opacity ?? 100) / 100, 0, 1),
          1,
          1
        );
        gl.uniform4f(uTr, 1.05, 0, 0, canvasAspect);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
    }
  }

  dispose() {
    const gl = this.gl;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.curveLutTex) gl.deleteTexture(this.curveLutTex);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    this.mediaTexCache.forEach((v) => gl.deleteTexture(v.tex));
    this.mediaTexCache.clear();
    this.textTexCache.forEach((v) => gl.deleteTexture(v.tex));
    this.textTexCache.clear();
    gl.deleteProgram(this.layerProg);
    gl.deleteProgram(this.postProg);
    if (this.vao) gl.deleteVertexArray(this.vao);
  }
}
