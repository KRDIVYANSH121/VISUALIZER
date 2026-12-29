export type ActivityMode =
  | 'WALKING'
  | 'CYCLING'
  | 'DRIVING'
  | 'TRANSIT'
  | 'FLYING'
  | 'STATIONARY'
  | 'UNKNOWN';

export interface TimelinePoint {
  lat: number;
  lng: number;
  timestamp: number; // Unix ms
  accuracy?: number;
  mode: ActivityMode;
  speedKmh: number;
  cumulativeDistanceKm: number;
  label?: string;
}

export interface TimelineVisit {
  id: string;
  lat: number;
  lng: number;
  startTime: number;
  endTime: number;
  label: string;
  address?: string;
  placeId?: string;
  durationMinutes: number;
}

export type NetworkNodeKind = 'origin' | 'hub' | 'stop' | 'destination';

export interface NetworkNode {
  id: string;
  index: number;
  lat: number;
  lng: number;
  label: string;
  address?: string;
  startTime: number;
  endTime: number;
  durationMinutes: number;
  elevation: number; // 0.15..1.0 scaled by dwell time / degree
  degree: number;
  accentColor: string;
  kind: NetworkNodeKind;
}

export interface NetworkEdge {
  id: string;
  fromId: string;
  toId: string;
  kind: 'chronological' | 'proximity' | 'return';
  weight: number; // 0..1
  color: string;
  arcHeight: number; // 0..1 for 3D Bezier curve
}

export interface NetworkGraph {
  nodes: NetworkNode[];
  edges: NetworkEdge[];
}

export interface TimelineBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  centerLat: number;
  centerLng: number;
}

export interface ModeBreakdownItem {
  mode: ActivityMode;
  distanceKm: number;
  pointCount: number;
  percentage: number;
}

export interface ParsedTimeline {
  formatName: string;
  sourceName: string;
  points: TimelinePoint[];
  visits: TimelineVisit[];
  bounds: TimelineBounds;
  startTime: number;
  endTime: number;
  totalDistanceKm: number;
  maxSpeedKmh: number;
  avgSpeedKmh: number;
  durationMs: number;
  modeBreakdown: ModeBreakdownItem[];
  rawPointCount: number;
}

export type MapStyleMode = 'google-dark' | 'google-light' | 'google-satellite' | 'google-hybrid' | 'google-terrain' | 'vector-grid';

export type TrailStyle = 'full-glow' | 'comet' | 'fade';

export type AspectPreset = 'landscape-720' | 'landscape-1080' | 'portrait-720' | 'square-1080';

export type DistanceUnit = 'km' | 'mi';

export type ViewProjection = 'isometric-3d' | 'flat-2d';

export interface VideoExportConfig {
  aspectPreset: AspectPreset;
  width: number;
  height: number;
  staticWidth: number;
  staticHeight: number;
  durationSeconds: number;
  fps: 24 | 30 | 60;
  mapStyle: MapStyleMode;
  trailStyle: TrailStyle;
  lineWidth: number;
  showVisits: boolean;
  showHud: boolean;
  showTitleCard: boolean;
  showMinimapProgress: boolean;
  colorByMode: boolean;
  accentColor: string;
  unit: DistanceUnit;
  title: string;
  subtitle: string;
  viewProjection?: ViewProjection;
  showNetworkArcs?: boolean;
  showDepthOfField?: boolean;
  showStopPopups?: boolean;
}

export const ASPECT_PRESETS: Record<
  AspectPreset,
  { label: string; badge: string; width: number; height: number; staticWidth: number; staticHeight: number }
> = {
  'landscape-720': {
    label: '16:9 HD (1280×720)',
    badge: 'YouTube / Web',
    width: 1280,
    height: 720,
    staticWidth: 640,
    staticHeight: 360,
  },
  'landscape-1080': {
    label: '16:9 Full HD (1920×1080)',
    badge: 'Crisp Export',
    width: 1920,
    height: 1080,
    staticWidth: 640,
    staticHeight: 360,
  },
  'portrait-720': {
    label: '9:16 Vertical (720×1280)',
    badge: 'Reels / Shorts',
    width: 720,
    height: 1280,
    staticWidth: 360,
    staticHeight: 640,
  },
  'square-1080': {
    label: '1:1 Square (1080×1080)',
    badge: 'Social Feed',
    width: 1080,
    height: 1080,
    staticWidth: 540,
    staticHeight: 540,
  },
};

export const MODE_COLORS: Record<ActivityMode, string> = {
  WALKING: '#10b981',
  CYCLING: '#06b6d4',
  DRIVING: '#f59e0b',
  TRANSIT: '#a78bfa',
  FLYING: '#f43f5e',
  STATIONARY: '#64748b',
  UNKNOWN: '#38bdf8',
};

export const MODE_LABELS: Record<ActivityMode, string> = {
  WALKING: 'Walking',
  CYCLING: 'Cycling',
  DRIVING: 'Driving',
  TRANSIT: 'Transit',
  FLYING: 'Flight',
  STATIONARY: 'Stationary',
  UNKNOWN: 'Path',
};
