import { pipeline, env } from '@huggingface/transformers';

// Configure ONNX Runtime WASM to load from self-hosted /ai/onnx/ (single-threaded SIMD works without COOP/COEP headers)
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = '/ai/onnx/';
  env.backends.onnx.wasm.numThreads = 1;
}
env.localModelPath = '/ai/models/';
env.allowLocalModels = true;
env.useBrowserCache = true;

export type WhisperModelId =
  | 'onnx-community/whisper-tiny.en'
  | 'onnx-community/whisper-tiny'
  | 'onnx-community/whisper-base.en';

interface TranscribeRequest {
  type: 'transcribe';
  jobId: string;
  modelId: WhisperModelId;
  language?: string; // e.g. 'english', 'hindi', 'spanish', 'auto' (multilingual model only)
  audio: Float32Array;
  sampleRate: number;
}

type AsrPipeline = (
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{
  text?: string;
  chunks?: { text: string; timestamp: [number | null, number | null] }[];
}>;

let activeModelId: string | null = null;
let asrPipeline: AsrPipeline | null = null;

async function getOrLoadPipeline(modelId: WhisperModelId, jobId: string): Promise<AsrPipeline> {
  if (asrPipeline && activeModelId === modelId) {
    return asrPipeline;
  }

  const isLocalBundled = modelId === 'onnx-community/whisper-tiny.en';
  env.allowLocalModels = true;
  env.allowRemoteModels = !isLocalBundled;

  self.postMessage({
    type: 'status',
    jobId,
    phase: isLocalBundled ? 'Loading local Whisper model…' : 'Downloading Whisper model (cached locally)…',
    progress: 5,
  });

  const pipe = await (pipeline as unknown as (
    task: string,
    model: string,
    opts: Record<string, unknown>
  ) => Promise<AsrPipeline>)('automatic-speech-recognition', modelId, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (info: { status?: string; file?: string; progress?: number }) => {
      if (typeof info.progress === 'number') {
        self.postMessage({
          type: 'status',
          jobId,
          phase: isLocalBundled
            ? `Loading Whisper (${info.file?.split('/').pop() || 'weights'})…`
            : `Downloading ${info.file?.split('/').pop() || 'model'}…`,
          progress: Math.min(95, Math.max(5, Math.round(info.progress))),
        });
      }
    },
  });

  asrPipeline = pipe;
  activeModelId = modelId;
  return pipe;
}

self.addEventListener('message', async (ev: MessageEvent<TranscribeRequest>) => {
  const msg = ev.data;
  if (!msg || msg.type !== 'transcribe') return;

  const { jobId, modelId, language, audio } = msg;

  try {
    const transcriber = await getOrLoadPipeline(modelId, jobId);

    self.postMessage({
      type: 'status',
      jobId,
      phase: 'Transcribing speech on-device…',
      progress: 55,
    });

    const isMultilingual = modelId === 'onnx-community/whisper-tiny';
    const opts: Record<string, unknown> = {
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5,
    };
    if (isMultilingual) {
      opts.task = 'transcribe';
      if (language && language !== 'auto') {
        opts.language = language;
      }
    }

    const output = await transcriber(audio, opts);
    const rawChunks = Array.isArray(output?.chunks) ? output.chunks : [];
    const cleaned = rawChunks
      .map((ch) => ({
        text: (ch.text || '').trim(),
        start: typeof ch.timestamp?.[0] === 'number' ? ch.timestamp[0] : 0,
        end: typeof ch.timestamp?.[1] === 'number' ? ch.timestamp[1] : null,
      }))
      .filter((ch) => ch.text.length > 0);

    // If Whisper returned text without chunk array, wrap as a single segment
    if (cleaned.length === 0 && output?.text && output.text.trim().length > 0) {
      cleaned.push({
        text: output.text.trim(),
        start: 0,
        end: audio.length / 16000,
      });
    }

    self.postMessage({
      type: 'done',
      jobId,
      fullText: (output?.text || '').trim(),
      chunks: cleaned,
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      jobId,
      message: err instanceof Error ? err.message : 'Whisper transcription failed',
    });
  }
});
