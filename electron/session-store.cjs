const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

let DatabaseSync
try {
  ;({ DatabaseSync } = require('node:sqlite'))
} catch {
  DatabaseSync = undefined
}

function safeSegment(value, fallback) {
  const result = String(value || '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_.-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return result || fallback
}

function compactTimestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function recordingExtension(mimeType) {
  return String(mimeType || '').toLowerCase().startsWith('video/mp4') ? 'mp4' : 'webm'
}

class SessionStore {
  static async create(parentPath, input) {
    const id = randomUUID()
    const startedAt = new Date()
    const participant = safeSegment(input.participantCode, 'anonymous')
    const packageName = `RecallSync-${compactTimestamp(startedAt)}-${participant}`
    const packagePath = path.join(parentPath, packageName)
    const recallPath = path.join(packagePath, 'recall')
    const stimulusPath = path.join(packagePath, 'stimulus')
    const exportsPath = path.join(packagePath, 'exports')

    await fs.mkdir(recallPath, { recursive: true })
    await fs.mkdir(stimulusPath, { recursive: true })
    await fs.mkdir(exportsPath, { recursive: true })

    const store = new SessionStore({
      id,
      startedAt,
      packagePath,
      input,
    })
    await store.initialize()
    return store
  }

  constructor({ id, startedAt, packagePath, input }) {
    this.id = id
    this.startedAt = startedAt
    this.packagePath = packagePath
    this.input = input
    this.startedHrtime = process.hrtime.bigint()
    this.recordingStartedMs = null
    this.eventSequence = 0
    this.markerSequence = 0
    this.markers = []
    this.queue = Promise.resolve()
    this.closed = false
    this.eventsPath = path.join(packagePath, 'events.jsonl')
    this.recordingExtension = recordingExtension(this.input.recordingMimeType)
    this.recordingFileName = `recall.${this.recordingExtension}`
    this.recordingPartialPath = path.join(packagePath, 'recall', `${this.recordingFileName}.partial`)
    this.recordingFinalPath = path.join(packagePath, 'recall', this.recordingFileName)
    this.manifestPartialPath = path.join(packagePath, 'manifest.json.partial')
    this.manifestFinalPath = path.join(packagePath, 'manifest.json')
    this.databasePath = path.join(packagePath, 'session.sqlite3')
    this.database = null
  }

  nowSessionMs() {
    return Math.max(0, Number((process.hrtime.bigint() - this.startedHrtime) / 1_000_000n))
  }

  async initialize() {
    await fs.writeFile(this.eventsPath, '', { flag: 'wx' })
    await fs.writeFile(this.recordingPartialPath, '', { flag: 'wx' })

    if (DatabaseSync) {
      this.database = new DatabaseSync(this.databasePath)
      this.database.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          participant_code TEXT NOT NULL,
          started_at_utc TEXT NOT NULL,
          ended_at_utc TEXT,
          status TEXT NOT NULL,
          app_version TEXT NOT NULL,
          notes TEXT NOT NULL
        );
        CREATE TABLE stimulus_sources (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          label TEXT NOT NULL,
          source_path TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          offset_ms INTEGER NOT NULL,
          is_reference INTEGER NOT NULL,
          display_order INTEGER NOT NULL
        );
        CREATE TABLE timeline_events (
          seq INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          session_ms INTEGER NOT NULL,
          event_type TEXT NOT NULL,
          source_id TEXT,
          stimulus_ms INTEGER,
          aligned_ms INTEGER,
          recall_media_ms INTEGER,
          playback_rate REAL,
          payload_json TEXT NOT NULL
        );
        CREATE TABLE markers (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          marker_sequence INTEGER NOT NULL,
          session_ms INTEGER NOT NULL,
          recall_media_ms INTEGER NOT NULL,
          created_by TEXT NOT NULL
        );
        CREATE TABLE marker_positions (
          marker_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          stimulus_ms INTEGER,
          aligned_ms INTEGER NOT NULL,
          playback_state TEXT NOT NULL,
          visible INTEGER NOT NULL,
          playback_rate REAL NOT NULL,
          PRIMARY KEY (marker_id, source_id)
        );
      `)
      this.database.prepare(`
        INSERT INTO sessions
          (id, participant_code, started_at_utc, status, app_version, notes)
        VALUES (?, ?, ?, 'recording', ?, ?)
      `).run(this.id, this.input.participantCode, this.startedAt.toISOString(), this.input.appVersion, this.input.notes || '')

      const insertSource = this.database.prepare(`
        INSERT INTO stimulus_sources
          (id, session_id, label, source_path, size_bytes, offset_ms, is_reference, display_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      this.input.sources.forEach((source, index) => {
        insertSource.run(
          source.id,
          this.id,
          source.name,
          source.path,
          source.sizeBytes,
          Math.round(source.offsetMs),
          source.isReference ? 1 : 0,
          index,
        )
      })
    }

    await this.writeManifest('recording', this.manifestPartialPath)
    await this.appendEvent({ event_type: 'SESSION_STARTED' })
  }

  enqueue(operation) {
    if (this.closed) return Promise.reject(new Error('Session is already closed'))
    const next = this.queue.then(operation, operation)
    this.queue = next.catch(() => {})
    return next
  }

  async writeManifest(status, destination, endedAt = null) {
    const manifest = {
      schemaVersion: 1,
      app: 'RecallSync',
      appVersion: this.input.appVersion,
      sessionId: this.id,
      participantCode: this.input.participantCode,
      notes: this.input.notes || '',
      startedAtUtc: this.startedAt.toISOString(),
      endedAtUtc: endedAt?.toISOString() || null,
      status,
      playbackMode: this.input.playbackMode,
      focusLayout: this.input.focusLayout,
      displayMode: this.input.displayMode,
      displayId: this.input.displayId,
      recording: {
        mimeType: this.input.recordingMimeType,
        cameraLabel: this.input.cameraLabel,
        microphoneLabel: this.input.microphoneLabel,
        path: status === 'complete' ? `recall/${this.recordingFileName}` : `recall/${this.recordingFileName}.partial`,
      },
      sources: this.input.sources.map(source => ({
        id: source.id,
        name: source.name,
        originalPath: source.path,
        sizeBytes: source.sizeBytes,
        offsetMs: Math.round(source.offsetMs),
        isReference: source.isReference,
        visible: source.visible,
      })),
      sqliteAvailable: Boolean(DatabaseSync),
    }
    await fs.writeFile(destination, `${JSON.stringify(manifest, null, 2)}\n`)
  }

  buildEvent(event) {
    return {
      ...event,
      seq: ++this.eventSequence,
      session_id: this.id,
      session_ms: this.nowSessionMs(),
      wall_clock_utc: new Date().toISOString(),
    }
  }

  async writeEvent(record) {
    await fs.appendFile(this.eventsPath, `${JSON.stringify(record)}\n`)
    if (this.database) {
      const knownKeys = new Set([
        'seq', 'session_id', 'session_ms', 'event_type', 'source_id', 'stimulus_ms',
        'aligned_ms', 'recall_media_ms', 'playback_rate', 'wall_clock_utc',
      ])
      const payload = Object.fromEntries(Object.entries(record).filter(([key]) => !knownKeys.has(key)))
      this.database.prepare(`
        INSERT INTO timeline_events
          (seq, session_id, session_ms, event_type, source_id, stimulus_ms, aligned_ms, recall_media_ms, playback_rate, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.seq,
        record.session_id,
        record.session_ms,
        record.event_type,
        record.source_id ?? null,
        record.stimulus_ms ?? null,
        record.aligned_ms ?? null,
        record.recall_media_ms ?? null,
        record.playback_rate ?? null,
        JSON.stringify({ wall_clock_utc: record.wall_clock_utc, ...payload }),
      )
    }
  }

  appendEvent(event) {
    return this.enqueue(async () => {
      const record = this.buildEvent(event)
      await this.writeEvent(record)
      return record
    })
  }

  markRecordingStarted() {
    return this.enqueue(async () => {
      this.recordingStartedMs = this.nowSessionMs()
      const record = this.buildEvent({
        event_type: 'RECORDING_STARTED',
        recall_media_ms: 0,
      })
      await this.writeEvent(record)
    })
  }

  appendRecordingChunk(chunk) {
    return this.enqueue(() => fs.appendFile(this.recordingPartialPath, Buffer.from(chunk)))
  }

  createMarker({ positions, createdBy }) {
    return this.enqueue(async () => {
      const sessionMs = this.nowSessionMs()
      const recallMediaMs = Math.max(0, sessionMs - (this.recordingStartedMs ?? 0))
      const id = randomUUID()
      const sequence = ++this.markerSequence
      const marker = {
        id,
        sequence,
        sessionMs,
        recallMediaMs,
        positions,
        createdBy,
      }
      this.markers.push(marker)

      if (this.database) {
        this.database.prepare(`
          INSERT INTO markers
            (id, session_id, marker_sequence, session_ms, recall_media_ms, created_by)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, this.id, sequence, sessionMs, recallMediaMs, createdBy)
        const insertPosition = this.database.prepare(`
          INSERT INTO marker_positions
            (marker_id, source_id, stimulus_ms, aligned_ms, playback_state, visible, playback_rate)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        for (const position of positions) {
          insertPosition.run(
            id,
            position.sourceId,
            position.mediaMs,
            Math.round(position.alignedMs),
            position.playbackState,
            position.visible ? 1 : 0,
            position.playbackRate,
          )
        }
      }

      const record = this.buildEvent({
        event_type: 'MARKER_CREATED',
        marker_id: id,
        marker_sequence: sequence,
        recall_media_ms: recallMediaMs,
        created_by: createdBy,
        positions,
      })
      await this.writeEvent(record)
      return marker
    })
  }

  async finish() {
    const endedAt = new Date()
    await this.appendEvent({ event_type: 'SESSION_ENDED' })
    await this.queue
    await fs.rename(this.recordingPartialPath, this.recordingFinalPath)
    await this.writeExports()
    await this.writeManifest('complete', this.manifestFinalPath, endedAt)
    await fs.rm(this.manifestPartialPath, { force: true })
    if (this.database) {
      this.database.prepare(`
        UPDATE sessions SET ended_at_utc = ?, status = 'complete' WHERE id = ?
      `).run(endedAt.toISOString(), this.id)
      this.database.close()
      this.database = null
    }
    this.closed = true
    return { packagePath: this.packagePath }
  }

  async writeExports() {
    const sourceNames = new Map(this.input.sources.map(source => [source.id, source.name]))
    const markerRows = [
      ['marker_sequence', 'marker_id', 'participant_code', 'session_ms', 'recall_media_ms', 'created_by'],
      ...this.markers.map(marker => [
        marker.sequence,
        marker.id,
        this.input.participantCode,
        marker.sessionMs,
        marker.recallMediaMs,
        marker.createdBy,
      ]),
    ]
    const positionRows = [
      ['marker_sequence', 'marker_id', 'source_id', 'source_name', 'stimulus_ms', 'aligned_ms', 'playback_state', 'visible', 'playback_rate'],
      ...this.markers.flatMap(marker => marker.positions.map(position => [
        marker.sequence,
        marker.id,
        position.sourceId,
        sourceNames.get(position.sourceId) || '',
        position.mediaMs,
        position.alignedMs,
        position.playbackState,
        position.visible,
        position.playbackRate,
      ])),
    ]
    const toCsv = rows => `${rows.map(row => row.map(csvCell).join(',')).join('\n')}\n`
    await fs.writeFile(path.join(this.packagePath, 'exports', 'markers.csv'), toCsv(markerRows))
    await fs.writeFile(path.join(this.packagePath, 'exports', 'marker_positions.csv'), toCsv(positionRows))

    const events = (await fs.readFile(this.eventsPath, 'utf8'))
      .split(/\r?\n/)
      .filter(Boolean)
      .map(line => JSON.parse(line))
    await fs.writeFile(path.join(this.packagePath, 'exports', 'timeline.json'), `${JSON.stringify(events, null, 2)}\n`)
  }

  async abort(reason) {
    if (this.closed) return
    const endedAt = new Date()
    await this.appendEvent({ event_type: 'SESSION_INTERRUPTED', reason })
    await this.queue
    await this.writeManifest('interrupted', this.manifestPartialPath, endedAt)
    if (this.database) {
      this.database.prepare(`
        UPDATE sessions SET ended_at_utc = ?, status = 'interrupted' WHERE id = ?
      `).run(endedAt.toISOString(), this.id)
      this.database.close()
      this.database = null
    }
    this.closed = true
  }
}

module.exports = { SessionStore, safeSegment, compactTimestamp, csvCell, recordingExtension }
