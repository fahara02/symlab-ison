/**
 * The public API: everything an application needs, grouped by layer.
 *
 *   errors/      IsonError, isIsonError, codes          typed failures with stage and offset context
 *   protocol/    sampleRate, CaptureEvent, CaptureMark  wire contracts, marks and runtime guards
 *   pcm/         pcm16ToFloat32                         PCM16 compatibility view
 *   sink/        consumeCapture, requestSankshep        callback sink with buffer recycling, encode requests
 *   capture/     prepareCapture, startCapture           prepare before a gesture or start now
 *   sankshep/    chooseCodec, SankshepPart              the optional compressed path, off by default
 */

export { IsonError, isIsonError, type IsonErrorCode, type IsonErrorDetails } from "./errors.js";
export {
  sampleRate,
  type CaptureEvent,
  type CaptureMark,
  type DeviceChangeMark,
  type DeviceRef,
  type GapMark,
  type GapWhy,
  type HintKind,
  type HintMark,
  type MicLostMark,
  type MicLostWhy,
  type PcmFrame,
  type ProcessingForcedMark,
  type ProcessingMark,
  type ProcessingName,
  type ProcessingReport,
} from "./protocol.js";
export type {
  CaptureAssets,
  CaptureOptions,
  CaptureSession,
  CaptureSettings,
  CaptureSinkOptions,
  PreparedCapture,
} from "./contracts.js";
export { pcm16ToFloat32 } from "./pcm.js";
export {
  chooseCodec,
  sankshepBacklogMsDefault,
  sankshepBitrateDefault,
  sankshepBitrateMax,
  sankshepBitrateMin,
  type SankshepCodec,
  type SankshepFallback,
  type SankshepLimits,
  type SankshepMark,
  type SankshepPart,
  type SankshepRequest,
  type SankshepSettings,
  type SankshepView,
  type SankshepWhy,
} from "./sankshep.js";
export { consumeCapture, requestSankshep } from "./sink.js";
export { prepareCapture, startCapture } from "./capture.js";
