// Minimal strict TypeScript declarations for the WebGPU API (offline-safe without external @webgpu/types)
interface Navigator {
  readonly gpu?: GPU;
}

interface GPU {
  requestAdapter(options?: {
    powerPreference?: 'low-power' | 'high-performance';
    forceFallbackAdapter?: boolean;
  }): Promise<GPUAdapter | null>;
  getPreferredCanvasFormat(): GPUTextureFormat;
}

interface GPUAdapterInfo {
  readonly vendor?: string;
  readonly architecture?: string;
  readonly device?: string;
  readonly description?: string;
}

interface GPUAdapter {
  readonly info?: GPUAdapterInfo;
  requestAdapterInfo?(): Promise<GPUAdapterInfo>;
  requestDevice(descriptor?: { label?: string }): Promise<GPUDevice>;
}

type GPUTextureFormat =
  | 'rgba8unorm'
  | 'bgra8unorm'
  | 'rgba16float';

interface GPUDevice {
  readonly queue: GPUQueue;
  readonly lost: Promise<{ reason?: string; message: string }>;
  createShaderModule(descriptor: { label?: string; code: string }): GPUShaderModule;
  createRenderPipeline(descriptor: Record<string, unknown>): GPURenderPipeline;
  createBuffer(descriptor: {
    label?: string;
    size: number;
    usage: number;
    mappedAtCreation?: boolean;
  }): GPUBuffer;
  createTexture(descriptor: {
    label?: string;
    size: [number, number, number?];
    format: GPUTextureFormat;
    usage: number;
  }): GPUTexture;
  createSampler(descriptor?: {
    magFilter?: 'nearest' | 'linear';
    minFilter?: 'nearest' | 'linear';
    addressModeU?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
    addressModeV?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  }): GPUSampler;
  createBindGroup(descriptor: {
    layout: GPUBindGroupLayout;
    entries: Array<{ binding: number; resource: unknown }>;
  }): GPUBindGroup;
  createCommandEncoder(descriptor?: { label?: string }): GPUCommandEncoder;
  importExternalTexture(descriptor: { source: HTMLVideoElement | VideoFrame }): GPUExternalTexture;
  destroy(): void;
}

interface GPUQueue {
  writeBuffer(
    buffer: GPUBuffer,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number
  ): void;
  writeTexture(
    destination: { texture: GPUTexture; mipLevel?: number; origin?: [number, number, number] },
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: { offset?: number; bytesPerRow?: number; rowsPerImage?: number },
    size: [number, number, number?]
  ): void;
  copyExternalImageToTexture(
    source: { source: HTMLImageElement | HTMLCanvasElement | ImageBitmap | OffscreenCanvas | VideoFrame; flipY?: boolean },
    destination: { texture: GPUTexture; premultipliedAlpha?: boolean },
    copySize: [number, number]
  ): void;
  submit(commandBuffers: GPUCommandBuffer[]): void;
}

interface GPUCanvasContext {
  configure(configuration: {
    device: GPUDevice;
    format: GPUTextureFormat;
    alphaMode?: 'opaque' | 'premultiplied';
    usage?: number;
  }): void;
  getCurrentTexture(): GPUTexture;
  unconfigure(): void;
}

interface GPUShaderModule {}
interface GPUBindGroupLayout {}
interface GPUBindGroup {}
interface GPUExternalTexture {}
interface GPUSampler {}
interface GPUCommandBuffer {}

interface GPURenderPipeline {
  getBindGroupLayout(index: number): GPUBindGroupLayout;
}

interface GPUBuffer {
  destroy(): void;
}

interface GPUTexture {
  readonly width: number;
  readonly height: number;
  createView(): GPUTextureView;
  destroy(): void;
}

interface GPUTextureView {}

interface GPUCommandEncoder {
  beginRenderPass(descriptor: {
    colorAttachments: Array<{
      view: GPUTextureView;
      clearValue?: { r: number; g: number; b: number; a: number };
      loadOp: 'clear' | 'load';
      storeOp: 'store' | 'discard';
    }>;
  }): GPURenderPassEncoder;
  finish(): GPUCommandBuffer;
}

interface GPURenderPassEncoder {
  setPipeline(pipeline: GPURenderPipeline): void;
  setBindGroup(index: number, bindGroup: GPUBindGroup): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  end(): void;
}

declare var GPUTextureUsage: {
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly TEXTURE_BINDING: number;
  readonly STORAGE_BINDING: number;
  readonly RENDER_ATTACHMENT: number;
};

declare var GPUBufferUsage: {
  readonly MAP_READ: number;
  readonly MAP_WRITE: number;
  readonly COPY_SRC: number;
  readonly COPY_DST: number;
  readonly INDEX: number;
  readonly VERTEX: number;
  readonly UNIFORM: number;
  readonly STORAGE: number;
  readonly INDIRECT: number;
};
