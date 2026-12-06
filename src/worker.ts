import { pcm16 } from "./pcm.js";
import { sampleRate, type CaptureEvent, type InputMessage, type SinkReply, type WorkerSetup } from "./protocol.js";
import { StreamingResampler } from "./resampler.js";

const owner = globalThis as unknown as {
  onmessage: (event: MessageEvent<WorkerSetup | { type: "prepare" }>) => void;
  postMessage(message: string | { error: string } | { fault: string }): void;
};

owner.onmessage = ({ data: setup }) => {
  if ("type" in setup) {
    owner.postMessage("loaded");
    return;
  }
  try {
    capture(setup);
    owner.postMessage("ready");
  } catch (error) {
    owner.postMessage({ error: String(error) });
  }
};

function capture({ input, output, inputRate, frameSamples, outputSlots }: WorkerSetup) {
  const resampler = inputRate === sampleRate ? undefined : new StreamingResampler(inputRate);
  const available = Array.from({ length: outputSlots }, () => new DataView(new ArrayBuffer(frameSamples * 2)));
  let frame: DataView<ArrayBuffer> | undefined;
  let offset = 0;
  let received = 0;
  let sequence = 0;
  let filled = 0;
  let status: "running" | "ending" | "done" = "running";
  let firstSampleAtMs = 0;
  let captureReadyAtMs = 0;
  let inputOffset = 0;
  let inputFirstAtMs = 0;
  let failure: string | undefined;

  function fail(message: string) {
    if (status === "done") return;
    status = "done";
    failure = message;
    output.postMessage({ type: "error", message, sampleOffset: offset } satisfies CaptureEvent);
    owner.postMessage({ fault: message });
  }

  function sendFrame() {
    if (!frame || !filled) return;
    const pcm = frame.buffer;
    output.postMessage({
      type: "frame", sequence: sequence++, sampleOffset: offset, samples: filled,
      partial: filled < frameSamples, pcm, firstSampleAtMs, captureReadyAtMs,
      workerAtMs: performance.timeOrigin + performance.now(),
    } satisfies CaptureEvent, [pcm]);
    offset += filled;
    filled = 0;
    frame = undefined;
  }

  function takeSample(value: number) {
    if (!frame) {
      frame = available.pop();
      if (!frame) throw new Error("Ison output buffer exhausted");
      // Map the first output sample to the clock of the input block used to produce it.
      firstSampleAtMs = inputFirstAtMs + 1000 * (offset / sampleRate - inputOffset / inputRate);
    }
    frame.setInt16(filled++ * 2, pcm16(value), true);
    if (filled === frameSamples) sendFrame();
  }

  input.onmessage = ({ data }: MessageEvent<InputMessage>) => {
    if (status !== "running") return;
    try {
      switch (data.type) {
        case "input": {
          if (data.offset !== received) throw new Error("Ison input sample gap");
          received += data.samples;
          inputOffset = data.offset;
          inputFirstAtMs = data.firstAtMs;
          captureReadyAtMs = data.readyAtMs;
          const samples = new Float32Array(data.data, 0, data.samples);
          if (resampler) resampler.push(samples, takeSample);
          else for (const sample of samples) takeSample(sample);
          input.postMessage(data.data, [data.data]);
          break;
        }
        case "track":
          output.postMessage(data);
          break;
        case "error":
          fail(data.message);
          break;
        case "stop":
          resampler?.flush(takeSample);
          sendFrame();
          status = "ending";
          output.postMessage({ type: "end", samples: offset } satisfies CaptureEvent);
          break;
      }
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  };

  output.onmessage = ({ data }: MessageEvent<SinkReply>) => {
    if (data.type === "recycle" && status === "running") available.push(new DataView(data.buffer));
    if (data.type === "error") fail(data.message);
    if (data.type === "failed" && failure) owner.postMessage({ error: failure });
    if (data.type === "drained" && status === "ending") {
      status = "done";
      owner.postMessage("drained");
    }
  };
}
