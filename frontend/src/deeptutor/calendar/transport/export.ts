// Copyright 2025 Data Intelligence Lab, The University of Hong Kong
// Licensed under the Apache License, Version 2.0 (see ../LICENSE).
// Source: DeepTutor web/features/calendar/transport/export.ts @ 1961fbe
// Modified for Cortex: plain fetch (the response is a file, so the shared JSON
// client does not fit) with failures raised as the app's ApiError; the
// content-disposition helper is inlined (no @/lib import).

import { ApiError } from '../../../data/errors'

/**
 * Calendar-page download helper.
 */

const endpoint = '/api/calendar'

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

/** Split only at parameter boundaries: a quoted name can itself contain `;` or `=`. */
function* dispositionParameters(header: string) {
  let quoted = false
  let start = 0
  for (let i = 0; i < header.length; i++) {
    if (quoted && header[i] === '\\') i++
    else if (header[i] === '"') quoted = !quoted
    else if (!quoted && header[i] === ';') {
      yield header.slice(start, i)
      start = i + 1
    }
  }
  if (!quoted) yield header.slice(start)
}

/** Prefer the RFC 5987 filename, regardless of the order of the parameters. */
function filenameFromDisposition(header: string | null, fallback = 'export'): string {
  if (!header) return fallback
  let plain = ''
  for (const part of dispositionParameters(header)) {
    const equals = part.indexOf('=')
    if (equals < 0) continue
    const key = part.slice(0, equals).trim().toLowerCase()
    const value = part.slice(equals + 1).trim()
    if (key === 'filename*') {
      const encoded = /^(?:utf-8)?'[^']*'(.+)$/i.exec(value)
      if (encoded) {
        try {
          return decodeURIComponent(encoded[1])
        } catch {
          // Invalid percent-encoding: keep looking for the plain parameter.
        }
      }
    } else if (key === 'filename' && !plain) {
      const quoted = /^"((?:\\.|[^"\\])*)"$/.exec(value)
      if (quoted) plain = quoted[1].replace(/\\(.)/g, '$1').trim()
      else if (!value.includes('"')) plain = value
    }
  }
  return plain || fallback
}

export async function exportIcs(calendarId?: string): Promise<void> {
  const search = calendarId ? `?calendar_id=${encodeURIComponent(calendarId)}` : ''
  const response = await fetch(`${endpoint}/export.ics${search}`, {
    cache: 'no-store',
  })
  if (!response.ok) {
    let detail = ''
    try {
      detail = String((await response.json())?.detail ?? '')
    } catch {
      /* no body */
    }
    throw new ApiError({
      kind: 'http',
      status: response.status,
      detail: detail || null,
      method: 'GET',
      message: detail ? `API ${response.status}: ${detail}` : `API ${response.status}: ${response.statusText}`,
    })
  }
  saveBlob(
    await response.blob(),
    filenameFromDisposition(response.headers.get('content-disposition'), 'calendar.ics')
  )
}
