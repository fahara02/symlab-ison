import { pcm16ToFloat32, startCapture } from "@fhr-den/symlab-ison";
import workerUrl from "@fhr-den/symlab-ison/worker.js?worker&url";
import workletUrl from "@fhr-den/symlab-ison/worklet.js?url&no-inline";
import { openMicrophone, readAudioStream, type CaptureClose, type ReadCaptureStream } from "./liveDictation";

export const readPilotAudioStream: ReadCaptureStream = async (stream, onFrame, onSourceLost) => {
  if (import.meta.env.VITE_ISON_CAPTURE !== "1") return readAudioStream(stream, onFrame);
  const track = stream.getAudioTracks().find(track => track.readyState === "live");
  if (!track) return readAudioStream(stream, onFrame);

  let accepting = true;
  let closing = false;
  const sourceLost = () => {
    if (closing) return;
    onSourceLost?.();
  };
  let capture;
  try {
    capture = await startCapture(track, { workletUrl, workerUrl, onEvent(event) {
      if (event.type === "frame" && accepting) onFrame(pcm16ToFloat32(event.pcm, event.samples));
      if (event.type === "track" && event.state === "ended") sourceLost();
    } });
  } catch {
    return readAudioStream(stream, onFrame);
  }
  void capture.done.catch(sourceLost);

  const abort: CaptureClose = () => {
    closing = true;
    accepting = false;
    void capture.stop().catch(() => {});
  };
  abort.drain = async () => {
    closing = true;
    try { await capture.stop(); } finally { accepting = false; }
  };
  return abort;
};

export const openPilotMicrophone: typeof openMicrophone = (onFrame, onSourceLost) =>
  openMicrophone(onFrame, onSourceLost, readPilotAudioStream);
