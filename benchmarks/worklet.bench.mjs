/**
 * The worklet's work per render quantum: conversion to 16 kHz, level and clock watching, buffering. Run with
 * `npm run bench` (builds dist first), or alone: `node --expose-gc benchmarks/worklet.bench.mjs`.
 *
 * The real dist/worklet.js runs with the globals of an AudioWorkletGlobalScope faked; its input port hands every buffer
 * straight back, as a worker keeping up would. Each process() call is timed on its own.
 */
import { performance } from "node:perf_hooks";

const quanta = 40_000;
const warmup = 2_000;

let Processor;
globalThis.AudioWorkletProcessor = class {
  port = { postMessage() {}, onmessage: null };
};
globalThis.registerProcessor = (_name, registered) => {
  Processor = registered;
};
globalThis.currentFrame = 0;
await import("../dist/worklet.js");
const scope = globalThis;

function tap(rate) {
  const processor = new Processor();
  const input = {
    onmessage: null,
    postMessage(message) {
      if (message.type === "input") input.onmessage({ data: message.data });
    },
  };
  const inputSamples = rate === 16_000 ? 320 : 80;
  processor.port.onmessage({ data: { input, inputSamples, inputSlots: 64, sampleRate: rate, version: 3 } });
  return { processor };
}

function run(rate) {
  scope.currentFrame = 0;
  const { processor } = tap(rate);
  const quantum = new Float32Array(128);
  for (let index = 0; index < 128; index++) quantum[index] = Math.sin(index / 7) * 0.3;
  const inputs = [[quantum]];
  const times = new Float64Array(quanta);
  for (let index = 0; index < warmup; index++) {
    processor.process(inputs);
    scope.currentFrame += 128;
  }
  globalThis.gc?.();
  const heapBefore = process.memoryUsage().heapUsed;
  for (let index = 0; index < quanta; index++) {
    const started = performance.now();
    processor.process(inputs);
    times[index] = performance.now() - started;
    scope.currentFrame += 128;
  }
  const heapAfter = process.memoryUsage().heapUsed;
  times.sort();
  const mean = times.reduce((total, time) => total + time, 0) / quanta;
  const budgetMs = (128 * 1000) / rate;
  const at = (share) => times[Math.min(quanta - 1, Math.floor(share * quanta))] * 1000;
  console.log(
    `${String(rate).padStart(6)} Hz  mean ${(mean * 1000).toFixed(2).padStart(6)} us  p50 ${at(0.5).toFixed(2).padStart(6)} us` +
      `  p99 ${at(0.99).toFixed(2).padStart(6)} us  max ${at(1).toFixed(1).padStart(7)} us` +
      `  ${((mean / budgetMs) * 100).toFixed(2).padStart(5)} % of the ${budgetMs.toFixed(2)} ms quantum` +
      `  heap ${(((heapAfter - heapBefore) / quanta) | 0).toString().padStart(4)} B/quantum`,
  );
}

console.log(`worklet process(): ${quanta} quanta of 128 samples per rate, after ${warmup} to warm up`);
for (const rate of [8_000, 16_000, 44_100, 48_000, 96_000]) run(rate);
