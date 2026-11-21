export const sampleRate = 16_000;

export interface PcmFrame {
  type: "frame";
  sequence: number;
  sampleOffset: number;
  samples: number;
  partial: boolean;
  pcm: ArrayBuffer;
  firstSampleAtMs: number;
  captureReadyAtMs: number;
  workerAtMs: number;
}

export type CaptureEvent =
  | PcmFrame
  | { type: "track"; state: "muted" | "unmuted" | "ended" }
  | { type: "end"; samples: number }
  | { type: "error"; message: string; sampleOffset: number };

export type CaptureEventListener = (event: CaptureEvent) => void;
export type SinkReply =
  | { type: "recycle"; buffer: ArrayBuffer }
  | { type: "drained" }
  | { type: "failed" }
  | { type: "error"; message: string };

export type InputMessage =
  | { type: "input"; data: ArrayBuffer; samples: number; offset: number; firstAtMs: number; readyAtMs: number }
  | { type: "track"; state: "muted" | "unmuted" | "ended" }
  | { type: "stop" }
  | { type: "error"; message: string };

export interface WorkerSetup {
  input: MessagePort;
  output: MessagePort;
  inputRate: number;
  frameSamples: number;
  outputSlots: number;
}

export interface WorkletSetup {
  input: MessagePort;
  inputSamples: number;
  inputSlots: number;
}
