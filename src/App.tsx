import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Download,
  Film,
  Map as MapIcon,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Upload,
  Video,
} from 'lucide-react';
import {
  ASPECT_PRESETS,
  MODE_COLORS,
  MODE_LABELS,
  type AspectPreset,
  type DistanceUnit,
  type MapStyleMode,
  type ParsedTimeline,
  type TimelineVisit,
  type TrailStyle,
  type VideoExportConfig,
} from './types/timeline';
import { createSyntheticTestTrack, parseTimelineJson } from './lib/timelineParser';
import { getMapViewport } from './lib/videoRenderer';
import { exportCanvasSnapshotPng, exportTimelineVideo, type ExportResult } from './lib/videoExporter';
import { InteractiveGoogleMap, type LiveMapType } from './components/InteractiveGoogleMap';
import { VideoStudioCanvas } from './components/VideoStudioCanvas';
import { DropZoneModal } from './components/DropZoneModal';

const ACCENT_SWATCHES = ['#38bdf8', '#10b981', '#f59e0b', '#a78bfa', '#f43f5e'];

function formatDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60_000));
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs >= 24) {
    const days = Math.floor(hrs / 24);
    const remHrs = hrs % 24;
    return `${days}d ${remHrs}h`;
  }
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

function formatDist(km: number, unit: DistanceUnit): string {
  const v = unit === 'mi' ? km * 0.621371 : km;
  return `${v < 10 ? v.toFixed(2) : v.toFixed(1)} ${unit}`;
}

export default function App() {
  const [timeline, setTimeline] = useState<ParsedTimeline>(() => createSyntheticTestTrack());
  // Default directly to real Interactive Google Maps showing animated movement + stop pop-ups
  const [viewMode, setViewMode] = useState<'studio' | 'google-map'>('google-map');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Playback state — start animating smoothly right away
  const [progress, setProgress] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [speedMultiplier, setSpeedMultiplier] = useState(0.75);
  const [followCamera, setFollowCamera] = useState(true);
  const [showAutoPopups, setShowAutoPopups] = useState(true);
  const [liveMapType, setLiveMapType] = useState<LiveMapType>('hybrid');
  const [activeVisitId, setActiveVisitId] = useState<string | null>(null);

  // Export & visual configuration
  const [aspectPreset, setAspectPreset] = useState<AspectPreset>('landscape-720');
  const [durationSeconds, setDurationSeconds] = useState(18);
  const [fps, setFps] = useState<24 | 30 | 60>(30);
  const [mapStyle, setMapStyle] = useState<MapStyleMode>('google-hybrid');
  const [trailStyle, setTrailStyle] = useState<TrailStyle>('full-glow');
  const [lineWidth, setLineWidth] = useState(4.5);
  const [showVisits, setShowVisits] = useState(true);
  const [showHud, setShowHud] = useState(true);
  const [showTitleCard, setShowTitleCard] = useState(true);
  const [showMinimapProgress, setShowMinimapProgress] = useState(true);
  const [colorByMode, setColorByMode] = useState(true);
  const [accentColor, setAccentColor] = useState('#38bdf8');
  const [unit, setUnit] = useState<DistanceUnit>('km');
  const [title, setTitle] = useState('Journey Replay');
  const [subtitle, setSubtitle] = useState('SYNTHETIC GPS TEST TRACK');

  // Google Static Map backdrop image state (served through /api/static-map for CORS-clean video export)
  const [backdropImage, setBackdropImage] = useState<HTMLImageElement | null>(null);
  const [backdropStatus, setBackdropStatus] = useState<'idle' | 'loading' | 'google' | 'fallback'>('idle');
  const [backdropMessage, setBackdropMessage] = useState<string | null>(null);

  // Video export state
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportResult, setExportResult] = useState<ExportResult | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const preset = ASPECT_PRESETS[aspectPreset];
  const config: VideoExportConfig = useMemo(
    () => ({
      aspectPreset,
      width: preset.width,
      height: preset.height,
      staticWidth: preset.staticWidth,
      staticHeight: preset.staticHeight,
      durationSeconds,
      fps,
      mapStyle,
      trailStyle,
      lineWidth,
      showVisits,
      showHud,
      showTitleCard,
      showMinimapProgress,
      colorByMode,
      accentColor,
      unit,
      title,
      subtitle,
    }),
    [
      aspectPreset,
      preset,
      durationSeconds,
      fps,
      mapStyle,
      trailStyle,
      lineWidth,
      showVisits,
      showHud,
      showTitleCard,
      showMinimapProgress,
      colorByMode,
      accentColor,
      unit,
      title,
      subtitle,
    ]
  );

  // Fetch CORS-clean Google Static Maps backdrop when in Video Studio mode
  useEffect(() => {
    if (viewMode !== 'studio') return;
    if (mapStyle === 'vector-grid') {
      setBackdropImage(null);
      setBackdropStatus('fallback');
      setBackdropMessage('Offline Minimal Vector Grid');
      return;
    }

    let cancelled = false;
    const { centerLat, centerLng, zoom } = getMapViewport(timeline, config);
    const maptype =
      mapStyle === 'google-satellite'
        ? 'satellite'
        : mapStyle === 'google-hybrid'
          ? 'hybrid'
          : mapStyle === 'google-terrain'
            ? 'terrain'
            : 'roadmap';
    const theme = mapStyle === 'google-light' ? 'light' : 'dark';

    setBackdropStatus('loading');
    setBackdropMessage(null);

    const url = `/api/static-map?lat=${encodeURIComponent(centerLat.toFixed(6))}&lng=${encodeURIComponent(
      centerLng.toFixed(6)
    )}&zoom=${zoom}&width=${preset.staticWidth}&height=${preset.staticHeight}&scale=2&maptype=${maptype}&theme=${theme}`;

    fetch(url)
      .then(async (resp) => {
        if (!resp.ok) {
          const errData = await resp.json().catch(() => null);
          throw new Error(errData?.error || `Static map HTTP ${resp.status}`);
        }
        return resp.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        const objectUrl = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          setBackdropImage((prev) => {
            if (prev?.src.startsWith('blob:')) URL.revokeObjectURL(prev.src);
            return img;
          });
          setBackdropStatus('google');
          setBackdropMessage(null);
        };
        img.onerror = () => {
          URL.revokeObjectURL(objectUrl);
          if (!cancelled) {
            setBackdropImage(null);
            setBackdropStatus('fallback');
            setBackdropMessage('Google backdrop unavailable — using Vector Grid');
          }
        };
        img.src = objectUrl;
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : 'Google map server proxy unavailable';
        setBackdropImage(null);
        setBackdropStatus('fallback');
        setBackdropMessage(
          msg.includes('not configured')
            ? 'Enable Static Maps server key on Cloud Run (or run locally with .env)'
            : 'Google Static Map unavailable — using Vector Grid'
        );
      });

    return () => {
      cancelled = true;
    };
  }, [viewMode, timeline, preset.staticWidth, preset.staticHeight, mapStyle]);

  // Smooth preview playback loop (loops gracefully for live demonstration)
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let last = performance.now();
    const totalMs = Math.max(2000, durationSeconds * 1000) / speedMultiplier;

    const frame = (now: number) => {
      const dt = now - last;
      last = now;
      setProgress((prev) => {
        const next = prev + dt / totalMs;
        if (next >= 1) {
          setIsPlaying(false);
          return 1;
        }
        return next;
      });
      rafId = requestAnimationFrame(frame);
    };
    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, durationSeconds, speedMultiplier]);

  useEffect(() => {
    return () => {
      if (exportResult?.url) URL.revokeObjectURL(exportResult.url);
    };
  }, [exportResult]);

  const handleFileSelected = useCallback(async (file: File) => {
    setUploadError(null);
    try {
      const text = await file.text();
      const parsed = parseTimelineJson(text, file.name);
      setTimeline(parsed);
      setTitle(file.name.replace(/\.(json|geojson)$/i, '').replace(/[_-]+/g, ' ').slice(0, 32) || 'Timeline Replay');
      const d1 = new Date(parsed.startTime).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      const d2 = new Date(parsed.endTime).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      setSubtitle(d1 === d2 ? d1.toUpperCase() : `${d1} – ${d2}`.toUpperCase());
      setActiveVisitId(null);
      setProgress(0);
      setIsPlaying(true);
      setExportResult(null);
      setViewMode('google-map');
      setUploadOpen(false);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to parse JSON file.');
    }
  }, []);

  const handleLoadDemo = useCallback(() => {
    setUploadError(null);
    const demo = createSyntheticTestTrack();
    setTimeline(demo);
    setTitle('Journey Replay');
    setSubtitle('SYNTHETIC GPS TEST TRACK');
    setActiveVisitId(null);
    setProgress(0);
    setIsPlaying(true);
    setExportResult(null);
    setViewMode('google-map');
    setUploadOpen(false);
  }, []);

  const handleJumpToVisit = (visit: TimelineVisit) => {
    const span = Math.max(timeline.endTime - timeline.startTime, 1);
    const pct = Math.max(0, Math.min(1, (visit.startTime - timeline.startTime) / span));
    setIsPlaying(false);
    setProgress(pct);
    setActiveVisitId(visit.id);
    setViewMode('google-map');
  };

  const handleStartExport = async () => {
    setViewMode('studio');
    setExportError(null);
    setIsPlaying(false);
    setExportProgress(0);
    if (exportResult?.url) {
      URL.revokeObjectURL(exportResult.url);
      setExportResult(null);
    }

    const ac = new AbortController();
    exportAbortRef.current = ac;
    setIsExporting(true);

    try {
      const result = await exportTimelineVideo({
        timeline,
        config,
        backdropImage,
        usingGoogleBackdrop: backdropStatus === 'google' && Boolean(backdropImage),
        onProgress: setExportProgress,
        signal: ac.signal,
      });
      setExportResult(result);
      setExportProgress(1);
      setProgress(1);
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        setExportError(err instanceof Error ? err.message : 'Video export failed.');
      }
    } finally {
      setIsExporting(false);
      exportAbortRef.current = null;
    }
  };

  const handleCancelExport = () => {
    exportAbortRef.current?.abort();
  };

  const handleSnapshot = () => {
    exportCanvasSnapshotPng(
      timeline,
      config,
      backdropImage,
      backdropStatus === 'google' && Boolean(backdropImage),
      progress
    );
  };

  const currentTimestamp = timeline.startTime + (timeline.endTime - timeline.startTime) * progress;

  return (
    <div className="app-shell">
      {/* Top Studio Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Video size={18} />
          </div>
          <div className="brand-text">
            <strong>VISUALIZER</strong>
            <span>{timeline.formatName}</span>
          </div>
        </div>

        <nav className="mode-switch" aria-label="View mode">
          <button
            type="button"
            className={`mode-tab ${viewMode === 'google-map' ? 'is-active' : ''}`}
            onClick={() => setViewMode('google-map')}
          >
            <MapIcon size={14} />
            <span>Live Google Map</span>
          </button>
          <button
            type="button"
            className={`mode-tab ${viewMode === 'studio' ? 'is-active' : ''}`}
            onClick={() => setViewMode('studio')}
          >
            <Film size={14} />
            <span>Video Studio</span>
          </button>
        </nav>

        <div className="topbar-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setUploadOpen(true)}>
            <Upload size={14} />
            <span>Import JSON</span>
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-label={sidebarOpen ? 'Hide controls panel' : 'Show controls panel'}
            title="Toggle studio controls"
          >
            <SlidersHorizontal size={16} />
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className={`workspace ${sidebarOpen ? '' : 'sidebar-collapsed'}`}>
        <section className="stage-area">
          <div className="stats-ribbon" aria-label="Timeline metrics">
            <div className="stat-pill">
              <strong>{timeline.points.length.toLocaleString()}</strong>
              <span>pts</span>
            </div>
            <div className="stat-pill">
              <strong>{formatDist(timeline.totalDistanceKm, unit)}</strong>
              <span>total</span>
            </div>
            <div className="stat-pill">
              <strong>{formatDuration(timeline.durationMs)}</strong>
              <span>span</span>
            </div>
            <div className="stat-pill">
              <strong>{timeline.visits.length}</strong>
              <span>stops</span>
            </div>
          </div>

          {viewMode === 'google-map' ? (
            <InteractiveGoogleMap
              timeline={timeline}
              progress={progress}
              isPlaying={isPlaying}
              followCamera={followCamera}
              onToggleFollow={() => setFollowCamera((v) => !v)}
              showVisits={showVisits}
              showAutoPopups={showAutoPopups}
              onToggleAutoPopups={() => setShowAutoPopups((v) => !v)}
              colorByMode={colorByMode}
              accentColor={accentColor}
              unit={unit}
              mapType={liveMapType}
              onMapTypeChange={(t) => {
                setLiveMapType(t);
                setMapStyle(
                  t === 'satellite'
                    ? 'google-satellite'
                    : t === 'hybrid'
                      ? 'google-hybrid'
                      : t === 'terrain'
                        ? 'google-terrain'
                        : 'google-dark'
                );
              }}
              activeVisitId={activeVisitId}
              onSelectVisit={(v) => setActiveVisitId(v?.id ?? null)}
            />
          ) : (
            <VideoStudioCanvas
              timeline={timeline}
              config={config}
              progress={progress}
              backdropImage={backdropImage}
              backdropStatus={backdropStatus}
              backdropMessage={backdropMessage}
            />
          )}
        </section>

        {sidebarOpen && (
          <aside className="sidebar" aria-label="Video and map controls">
            {/* Important Locations along the line */}
            {timeline.visits.length > 0 && (
              <div className="panel-card">
                <h2 className="panel-title">
                  <MapPin size={13} /> Important Locations ({timeline.visits.length})
                </h2>
                <div className="stops-list">
                  {timeline.visits.slice(0, 12).map((visit, idx) => {
                    const reached = visit.startTime <= currentTimestamp;
                    const active = activeVisitId === visit.id;
                    return (
                      <button
                        key={visit.id}
                        type="button"
                        className={`stop-item ${active ? 'is-active' : ''} ${reached ? 'is-reached' : ''}`}
                        onClick={() => handleJumpToVisit(visit)}
                      >
                        <span className="stop-num">{idx + 1}</span>
                        <span className="stop-info">
                          <strong>{visit.label}</strong>
                          <small>
                            {new Date(visit.startTime).toLocaleTimeString(undefined, {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}{' '}
                            · {visit.durationMinutes} min
                          </small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Export Panel */}
            <div className="panel-card">
              <h2 className="panel-title">
                <Film size={13} /> Export Video
              </h2>

              <div className="field">
                <label htmlFor="aspect-preset">Resolution &amp; Aspect</label>
                <select
                  id="aspect-preset"
                  value={aspectPreset}
                  onChange={(e) => setAspectPreset(e.target.value as AspectPreset)}
                >
                  {(Object.keys(ASPECT_PRESETS) as AspectPreset[]).map((key) => (
                    <option key={key} value={key}>
                      {ASPECT_PRESETS[key].label} — {ASPECT_PRESETS[key].badge}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="duration-input">
                    Duration <span>{durationSeconds}s</span>
                  </label>
                  <input
                    id="duration-input"
                    type="range"
                    min={5}
                    max={60}
                    step={1}
                    value={durationSeconds}
                    onChange={(e) => setDurationSeconds(Number(e.target.value))}
                  />
                </div>
                <div className="field">
                  <label htmlFor="fps-select">Frame Rate</label>
                  <select
                    id="fps-select"
                    value={fps}
                    onChange={(e) => setFps(Number(e.target.value) as 24 | 30 | 60)}
                  >
                    <option value={24}>24 fps</option>
                    <option value={30}>30 fps</option>
                    <option value={60}>60 fps</option>
                  </select>
                </div>
              </div>

              {!isExporting ? (
                <div className="field-row">
                  <button type="button" className="btn btn-primary" onClick={handleStartExport}>
                    <Video size={14} /> Render Video
                  </button>
                  <button type="button" className="btn btn-secondary" onClick={handleSnapshot}>
                    <Camera size={14} /> PNG Frame
                  </button>
                </div>
              ) : (
                <div className="export-progress-wrap">
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${Math.round(exportProgress * 100)}%` }} />
                  </div>
                  <div className="scrubber-labels">
                    <span>Encoding video...</span>
                    <span>{Math.round(exportProgress * 100)}%</span>
                  </div>
                  <button type="button" className="btn btn-danger btn-block" onClick={handleCancelExport}>
                    <Square size={12} /> Cancel Render
                  </button>
                </div>
              )}

              {exportError && (
                <div className="export-error" role="alert">
                  {exportError}
                </div>
              )}

              {exportResult && (
                <div className="export-result">
                  <video src={exportResult.url} controls className="export-video-preview" />
                  <span className="export-meta">
                    {(exportResult.sizeBytes / (1024 * 1024)).toFixed(2)} MB · {exportResult.extension.toUpperCase()}
                  </span>
                  <a
                    className="btn btn-primary btn-block"
                    href={exportResult.url}
                    download={`visualizer-${aspectPreset}.${exportResult.extension}`}
                  >
                    <Download size={14} /> Download Video (.{exportResult.extension})
                  </a>
                </div>
              )}
            </div>

            {/* Map & Trail Styling */}
            <div className="panel-card">
              <h2 className="panel-title">
                <MapIcon size={13} /> Map &amp; Trail Style
              </h2>

              <div className="field">
                <label htmlFor="map-style">Backdrop Style</label>
                <select
                  id="map-style"
                  value={mapStyle}
                  onChange={(e) => {
                    const next = e.target.value as MapStyleMode;
                    setMapStyle(next);
                    if (next === 'google-hybrid') setLiveMapType('hybrid');
                    else if (next === 'google-satellite') setLiveMapType('satellite');
                    else if (next === 'google-terrain') setLiveMapType('terrain');
                    else if (next === 'google-dark' || next === 'google-light') setLiveMapType('roadmap');
                  }}
                >
                  <option value="google-hybrid">Google Maps — Earth Hybrid</option>
                  <option value="google-satellite">Google Maps — Satellite</option>
                  <option value="google-dark">Google Maps — Dark Cinema</option>
                  <option value="google-light">Google Maps — Clean Light</option>
                  <option value="google-terrain">Google Maps — Terrain</option>
                  <option value="vector-grid">Minimal Vector Grid (Offline)</option>
                </select>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor="trail-style">Trail Mode</label>
                  <select
                    id="trail-style"
                    value={trailStyle}
                    onChange={(e) => setTrailStyle(e.target.value as TrailStyle)}
                  >
                    <option value="full-glow">Full Glow</option>
                    <option value="fade">Soft Fade</option>
                    <option value="comet">Comet Tail</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="unit-select">Units</label>
                  <select
                    id="unit-select"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value as DistanceUnit)}
                  >
                    <option value="km">Metric (km)</option>
                    <option value="mi">Imperial (mi)</option>
                  </select>
                </div>
              </div>

              <div className="field">
                <label htmlFor="line-width">
                  Path Thickness <span>{lineWidth.toFixed(1)}px</span>
                </label>
                <input
                  id="line-width"
                  type="range"
                  min={2}
                  max={10}
                  step={0.5}
                  value={lineWidth}
                  onChange={(e) => setLineWidth(Number(e.target.value))}
                />
              </div>

              {!colorByMode && (
                <div className="field">
                  <label>Trail Color</label>
                  <div className="swatches">
                    {ACCENT_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`Select accent color ${c}`}
                        className={`swatch ${accentColor === c ? 'is-selected' : ''}`}
                        style={{ backgroundColor: c }}
                        onClick={() => setAccentColor(c)}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="toggle-list">
                <label className="toggle-item">
                  <span>Color by Activity Mode</span>
                  <input type="checkbox" checked={colorByMode} onChange={(e) => setColorByMode(e.target.checked)} />
                </label>
                <label className="toggle-item">
                  <span>Auto Location Pop-ups</span>
                  <input
                    type="checkbox"
                    checked={showAutoPopups}
                    onChange={(e) => setShowAutoPopups(e.target.checked)}
                  />
                </label>
                <label className="toggle-item">
                  <span>Show Stop Markers</span>
                  <input type="checkbox" checked={showVisits} onChange={(e) => setShowVisits(e.target.checked)} />
                </label>
                <label className="toggle-item">
                  <span>Live Telemetry HUD</span>
                  <input type="checkbox" checked={showHud} onChange={(e) => setShowHud(e.target.checked)} />
                </label>
                <label className="toggle-item">
                  <span>Title Overlay</span>
                  <input type="checkbox" checked={showTitleCard} onChange={(e) => setShowTitleCard(e.target.checked)} />
                </label>
                <label className="toggle-item">
                  <span>Top Progress Bar</span>
                  <input
                    type="checkbox"
                    checked={showMinimapProgress}
                    onChange={(e) => setShowMinimapProgress(e.target.checked)}
                  />
                </label>
              </div>
            </div>

            {/* Titles */}
            <div className="panel-card">
              <h2 className="panel-title">Video Title</h2>
              <div className="field">
                <label htmlFor="video-title">Title</label>
                <input
                  id="video-title"
                  type="text"
                  maxLength={48}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="video-subtitle">Subtitle</label>
                <input
                  id="video-subtitle"
                  type="text"
                  maxLength={64}
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                />
              </div>
            </div>

            {/* Activity Breakdown */}
            <div className="panel-card">
              <h2 className="panel-title">Activity Breakdown</h2>
              <div className="mode-list">
                {timeline.modeBreakdown.slice(0, 5).map((item) => (
                  <div className="mode-row" key={item.mode}>
                    <span className="mode-dot" style={{ backgroundColor: MODE_COLORS[item.mode] }} />
                    <span>{MODE_LABELS[item.mode]}</span>
                    <span className="mode-dist">{formatDist(item.distanceKm, unit)}</span>
                  </div>
                ))}
              </div>
            </div>
          </aside>
        )}
      </main>

      {/* Bottom Playback Timeline Bar */}
      <footer className="playback-bar">
        <div className="playback-controls">
          <button
            type="button"
            className="play-btn"
            onClick={() => {
              if (progress >= 0.999) {
                setProgress(0);
                setActiveVisitId(null);
              }
              setIsPlaying((v) => !v);
            }}
            aria-label={isPlaying ? 'Pause playback' : 'Play animation'}
          >
            {isPlaying ? <Pause size={17} /> : <Play size={17} style={{ marginLeft: 2 }} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setIsPlaying(false);
              setProgress(0);
              setActiveVisitId(null);
            }}
            aria-label="Restart animation"
            title="Restart"
          >
            <RotateCcw size={15} />
          </button>
        </div>

        <div className="scrubber-wrap">
          <div className="scrubber-labels">
            <span>
              {new Date(currentTimestamp).toLocaleString(undefined, {
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
            <span>{Math.round(progress * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.001}
            value={progress}
            onChange={(e) => {
              setIsPlaying(false);
              setActiveVisitId(null);
              setProgress(Number(e.target.value));
            }}
            className="scrubber-range"
            aria-label="Timeline playback position"
          />
        </div>

        <select
          className="speed-select"
          value={speedMultiplier}
          onChange={(e) => setSpeedMultiplier(Number(e.target.value))}
          aria-label="Playback speed"
        >
          <option value={0.5}>0.5×</option>
          <option value={0.75}>0.75×</option>
          <option value={1}>1×</option>
          <option value={2}>2×</option>
          <option value={4}>4×</option>
        </select>
      </footer>

      <DropZoneModal
        isOpen={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onFileSelected={handleFileSelected}
        onLoadDemo={handleLoadDemo}
        error={uploadError}
      />
    </div>
  );
}
