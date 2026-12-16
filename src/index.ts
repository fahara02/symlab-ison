/**
 * The public API: everything an application needs, grouped by layer.
 *
 *   errors/      IsonError, isIsonError, codes          typed failures with stage and offset context
 *   protocol/    sampleRate, CaptureEvent, PcmFrame     wire contracts and runtime guards
 *   pcm/         pcm16ToFloat32                         PCM16 compatibility view
 *   sink/        consumeCapture                         callback sink with buffer recycling
 *   capture/     prepareCapture, startCapture           prepare before a gesture or start now
 */

export { IsonError, isIsonError, type IsonErrorCode, type IsonErrorDetails } from "./errors.js";
export { sampleRate, type CaptureEvent, type PcmFrame } from "./protocol.js";
export type {
  CaptureAssets,
  CaptureOptions,
  CaptureSession,
  CaptureSettings,
  CaptureSinkOptions,
  PreparedCapture,
} from "./contracts.js";
export { pcm16ToFloat32 } from "./pcm.js";
export { consumeCapture } from "./sink.js";
export { prepareCapture, startCapture } from "./capture.js";
