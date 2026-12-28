// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// Source: DeepTutor web/features/co-writer/components/CoWriterWorkspace.tsx
// lines 1021-1070 (commit 1961fbe) — POST-based SSE reading loop only.
// Modified for Cortex: extracted into a small generic helper; event names
// and payload handling are Cortex chat events (token/done/error) instead
// of the co-writer stream/result/error events. Message shape idea from
// DeepTutor api/routers/co_writer.py (deeptutor/api/routers/co_writer.py).

import { ApiError } from '../data/errors';

/** One parsed Server-Sent Event. */
export interface SseEvent {
  event: string;
  data: unknown;
}

export interface ReadSseStreamOptions {
  /** Called for every parsed event, in arrival order. */
  onEvent: (event: SseEvent) => void;
  /** AbortSignal forwarded to the underlying fetch/reader. */
  signal?: AbortSignal;
}

/**
 * POST to `url` with a JSON body and read the `text/event-stream` response,
 * invoking `onEvent` for each `event:`/`data:` frame as it arrives.
 *
 * Frames are split on blank lines; a trailing partial frame at EOF is
 * flushed. Throws on a non-2xx status (with the response text), on a
 * missing body, and when the stream ends without a `done` event.
 * `AbortError` from `signal` propagates to the caller.
 */
export async function readSseStream(
  url: string,
  body: unknown,
  { onEvent, signal }: ReadSseStreamOptions,
): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    // Typed like every other client call (CR-F3-3): status + the server's detail, never the raw JSON body.
    const text = await response.text();
    let detail: string | null = text || null;
    try {
      const d = (JSON.parse(text) as { detail?: unknown }).detail;
      if (typeof d === 'string') detail = d;
    } catch {
      /* plain-text body */
    }
    throw new ApiError({ kind: 'http', status: response.status, method: 'POST', detail, message: `API ${response.status}: ${detail ?? response.statusText}` });
  }
  if (!response.body) {
    throw new Error("Streaming response body is missing.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;

  const processSseChunk = (chunk: string) => {
    const lines = chunk.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const payload = JSON.parse(dataLines.join("\n")) as unknown;
    if (eventName === "done") sawDone = true;
    if (eventName === "error") {
      const detail =
        payload != null && typeof payload === "object" && "message" in payload
          ? String((payload as { message?: unknown }).message ?? "")
          : "";
      throw new Error(detail || "Assistant stream failed.");
    }
    onEvent({ event: eventName, data: payload });
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      while (true) {
        const delimiterIndex = buffer.indexOf("\n\n");
        if (delimiterIndex === -1) break;
        const rawEvent = buffer.slice(0, delimiterIndex);
        buffer = buffer.slice(delimiterIndex + 2);
        processSseChunk(rawEvent);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      processSseChunk(buffer.trim());
    }
  } finally {
    // Release the reader lock so an aborted/cancelled stream frees its
    // underlying fetch body promptly.
    try {
      reader.releaseLock();
    } catch {
      /* reader already released */
    }
  }
  if (!sawDone) {
    throw new Error("Did not receive a final done event.");
  }
}
