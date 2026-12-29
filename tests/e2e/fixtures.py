"""Opaque-box synthetic timeline payload generators for VISUALIZER E2E tests.

All data is completely synthetic and safe to commit. Oversized (>25 MB) payloads
are generated lazily to a temporary file and must be cleaned up by the caller.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Iterator

BASE_TIME = datetime(2026, 3, 14, 7, 30, 0, tzinfo=timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.isoformat().replace("+00:00", "Z")


def _interpolate_points(
    lat1: float,
    lng1: float,
    lat2: float,
    lng2: float,
    steps: int,
    start: datetime,
    duration_min: float,
) -> list[dict]:
    pts = []
    for i in range(steps + 1):
        t = i / max(steps, 1)
        curve = math.sin(t * math.pi) * 0.0025
        pts.append(
            {
                "lat": lat1 + (lat2 - lat1) * t + curve,
                "lng": lng1 + (lng2 - lng1) * t - curve * 0.6,
                "time": _iso(start + timedelta(minutes=duration_min * t)),
            }
        )
    return pts


def make_commuter_daily_loop() -> dict:
    """On-Device semanticSegments daily commuter loop: Home -> Office -> Gym -> Cafe -> Home."""
    stops = [
        ("Home Base", 28.6139, 77.2090, 0, 45, "HOME"),
        ("Cyber Hub Office", 28.4950, 77.0895, 85, 420, "WORK"),
        ("Pulse Fitness Gym", 28.5355, 77.1520, 540, 75, "INFERRED_GYM"),
        ("Third Wave Cafe", 28.5700, 77.2050, 640, 40, "SEARCHED_ADDRESS"),
        ("Home Base Evening", 28.6139, 77.2090, 710, 60, "HOME"),
    ]
    segments: list[dict] = []
    for idx, (label, lat, lng, start_min, dwell_min, sem_type) in enumerate(stops):
        s = BASE_TIME + timedelta(minutes=start_min)
        e = s + timedelta(minutes=dwell_min)
        segments.append(
            {
                "startTime": _iso(s),
                "endTime": _iso(e),
                "visit": {
                    "topCandidate": {
                        "placeId": f"synthetic-place-{idx + 1}",
                        "semanticType": sem_type,
                        "placeLocation": {
                            "latLng": f"{lat:.6f}°, {lng:.6f}°",
                            "name": label,
                        },
                    }
                },
            }
        )
        if idx < len(stops) - 1:
            n_label, n_lat, n_lng, n_start_min, _, _ = stops[idx + 1]
            dep = e
            arr = BASE_TIME + timedelta(minutes=n_start_min)
            travel_min = max(10.0, (arr - dep).total_seconds() / 60.0)
            path_pts = _interpolate_points(lat, lng, n_lat, n_lng, 10, dep, travel_min)
            mode = ["IN_PASSENGER_VEHICLE", "IN_SUBWAY", "WALKING", "CYCLING"][idx % 4]
            segments.append(
                {
                    "startTime": _iso(dep),
                    "endTime": _iso(arr),
                    "timelinePath": [
                        {"point": f"{p['lat']:.6f}°, {p['lng']:.6f}°", "time": p["time"]}
                        for p in path_pts
                    ],
                }
            )
            segments.append(
                {
                    "startTime": _iso(dep),
                    "endTime": _iso(arr),
                    "activity": {
                        "start": {"latLng": f"{lat:.6f}°, {lng:.6f}°"},
                        "end": {"latLng": f"{n_lat:.6f}°, {n_lng:.6f}°"},
                        "topCandidate": {"type": mode, "probability": 0.94},
                    },
                }
            )
    return {"semanticSegments": segments}


def make_semantic_segments() -> dict:
    """Compact semanticSegments fixture for Tier 1 format coverage."""
    return make_commuter_daily_loop()


# 22 synthetic Indian city waypoints for road trip scenario (all >16 and >12 stops).
INDIA_ROAD_TRIP_STOPS = [
    ("India Gate, New Delhi", 28.6129, 77.2295),
    ("Gurugram Sector 29", 28.4595, 77.0266),
    ("Neemrana Fort", 27.9889, 76.3880),
    ("Hawa Mahal, Jaipur", 26.9239, 75.8267),
    ("Ajmer Dargah", 26.4565, 74.6289),
    ("Pushkar Lake", 26.4897, 74.5511),
    ("Mehrangarh, Jodhpur", 26.2981, 73.0188),
    ("Ranakpur Temple", 25.1154, 73.4728),
    ("City Palace, Udaipur", 24.5764, 73.6835),
    ("Mount Abu", 24.5926, 72.7156),
    ("Sabarmati, Ahmedabad", 23.0608, 72.5809),
    ("Vadodara Junction", 22.3107, 73.1812),
    ("Statue of Unity, Kevadia", 21.8380, 73.7191),
    ("Surat Diamond Hub", 21.1702, 72.8311),
    ("Daman Promenade", 20.3974, 72.8328),
    ("Marine Drive, Mumbai", 18.9432, 72.8235),
    ("Lonavala Ridge", 18.7557, 73.4091),
    ("Shaniwar Wada, Pune", 18.5196, 73.8553),
    ("Mahabaleshwar Point", 17.9307, 73.6477),
    ("Kolhapur Mahalaxmi", 16.6946, 74.2229),
    ("Panaji Quay, Goa", 15.4989, 73.8278),
    ("Palolem Beach, South Goa", 15.0100, 74.0232),
]


def make_india_road_trip() -> dict:
    """Takeout timelineObjects with 22 distinct named stops across India (>16 and >12 stops)."""
    objects: list[dict] = []
    cur = BASE_TIME
    for idx, (name, lat, lng) in enumerate(INDIA_ROAD_TRIP_STOPS):
        visit_end = cur + timedelta(minutes=60)
        objects.append(
            {
                "placeVisit": {
                    "location": {
                        "latitudeE7": int(round(lat * 1e7)),
                        "longitudeE7": int(round(lng * 1e7)),
                        "placeId": f"ChIJ-india-synth-{idx + 1}",
                        "name": name,
                        "address": f"Waypoint {idx + 1}, NH Corridor, India",
                    },
                    "duration": {
                        "startTimestamp": _iso(cur),
                        "endTimestamp": _iso(visit_end),
                    },
                }
            }
        )
        cur = visit_end
        if idx < len(INDIA_ROAD_TRIP_STOPS) - 1:
            _, nlat, nlng = INDIA_ROAD_TRIP_STOPS[idx + 1]
            act_end = cur + timedelta(minutes=150)
            pts = _interpolate_points(lat, lng, nlat, nlng, 4, cur, 150)
            objects.append(
                {
                    "activitySegment": {
                        "startLocation": {
                            "latitudeE7": int(round(lat * 1e7)),
                            "longitudeE7": int(round(lng * 1e7)),
                        },
                        "endLocation": {
                            "latitudeE7": int(round(nlat * 1e7)),
                            "longitudeE7": int(round(nlng * 1e7)),
                        },
                        "duration": {
                            "startTimestamp": _iso(cur),
                            "endTimestamp": _iso(act_end),
                        },
                        "activityType": "IN_PASSENGER_VEHICLE" if idx % 3 != 0 else "IN_TRAIN",
                        "waypointPath": {
                            "waypoints": [
                                {
                                    "latE7": int(round(p["lat"] * 1e7)),
                                    "lngE7": int(round(p["lng"] * 1e7)),
                                }
                                for p in pts
                            ]
                        },
                    }
                }
            )
            cur = act_end
    return {"timelineObjects": objects}


def make_records_json() -> dict:
    """Compact Takeout Records.json with 5 stops and movement segments."""
    stops = [
        (12.9716, 77.5946),
        (12.9352, 77.6245),
        (12.9279, 77.6271),
        (12.9698, 77.7500),
        (13.0827, 80.2707),
    ]
    locations: list[dict] = []
    cur = BASE_TIME
    for idx, (lat, lng) in enumerate(stops):
        for dwell_i in range(4):
            locations.append(
                {
                    "latitudeE7": int(round((lat + dwell_i * 0.00004) * 1e7)),
                    "longitudeE7": int(round((lng + dwell_i * 0.00004) * 1e7)),
                    "timestamp": _iso(cur + timedelta(minutes=dwell_i * 12)),
                    "accuracy": 10,
                }
            )
        cur += timedelta(minutes=48)
        if idx < len(stops) - 1:
            nlat, nlng = stops[idx + 1]
            for step in range(1, 5):
                f = step / 5.0
                t = cur + timedelta(minutes=step * 20)
                locations.append(
                    {
                        "latitudeE7": int(round((lat + (nlat - lat) * f) * 1e7)),
                        "longitudeE7": int(round((lng + (nlng - lng) * f) * 1e7)),
                        "timestamp": _iso(t),
                        "activity": [
                            {
                                "timestamp": _iso(t),
                                "activity": [{"type": "IN_VEHICLE", "confidence": 88}],
                            }
                        ],
                    }
                )
            cur += timedelta(minutes=100)
    return {"locations": locations}


def make_timeline_objects() -> dict:
    """Classic Takeout Semantic Location History timelineObjects fixture."""
    stops = [
        ("Victoria Terminus", 18.9398, 72.8355, "ChIJ-synth-1"),
        ("Bandra Kurla Hub", 19.0653, 72.8687, "ChIJ-synth-2"),
        ("Powai Lake Studio", 19.1277, 72.9056, "ChIJ-synth-3"),
        ("Chhatrapati Airport", 19.0896, 72.8656, "ChIJ-synth-4"),
    ]
    objects: list[dict] = []
    cur = BASE_TIME
    for idx, (name, lat, lng, pid) in enumerate(stops):
        visit_end = cur + timedelta(minutes=45)
        objects.append(
            {
                "placeVisit": {
                    "location": {
                        "latitudeE7": int(round(lat * 1e7)),
                        "longitudeE7": int(round(lng * 1e7)),
                        "placeId": pid,
                        "name": name,
                        "address": f"{idx + 1} Synthetic Ave, Mumbai",
                    },
                    "duration": {
                        "startTimestamp": _iso(cur),
                        "endTimestamp": _iso(visit_end),
                    },
                }
            }
        )
        cur = visit_end
        if idx < len(stops) - 1:
            _, nlat, nlng, _ = stops[idx + 1]
            act_end = cur + timedelta(minutes=30)
            pts = _interpolate_points(lat, lng, nlat, nlng, 6, cur, 30)
            objects.append(
                {
                    "activitySegment": {
                        "startLocation": {
                            "latitudeE7": int(round(lat * 1e7)),
                            "longitudeE7": int(round(lng * 1e7)),
                        },
                        "endLocation": {
                            "latitudeE7": int(round(nlat * 1e7)),
                            "longitudeE7": int(round(nlng * 1e7)),
                        },
                        "duration": {
                            "startTimestamp": _iso(cur),
                            "endTimestamp": _iso(act_end),
                        },
                        "activityType": "IN_PASSENGER_VEHICLE" if idx % 2 == 0 else "IN_TRAIN",
                        "waypointPath": {
                            "waypoints": [
                                {
                                    "latE7": int(round(p["lat"] * 1e7)),
                                    "lngE7": int(round(p["lng"] * 1e7)),
                                }
                                for p in pts
                            ]
                        },
                    }
                }
            )
            cur = act_end
    return {"timelineObjects": objects}


def make_geojson_linestring() -> dict:
    """GeoJSON FeatureCollection with LineString + Point stop features."""
    coords = [
        [77.5946, 12.9716],
        [77.6095, 12.9580],
        [77.6245, 12.9352],
        [77.6680, 12.9279],
        [77.7090, 12.9560],
        [77.7500, 12.9698],
    ]
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": "Bengaluru Tech Corridor", "activityType": "CYCLING"},
                "geometry": {"type": "LineString", "coordinates": coords},
            },
            {
                "type": "Feature",
                "properties": {"name": "MG Road Origin"},
                "geometry": {"type": "Point", "coordinates": coords[0]},
            },
            {
                "type": "Feature",
                "properties": {"name": "Whitefield Node"},
                "geometry": {"type": "Point", "coordinates": coords[-1]},
            },
        ],
    }


def make_geojson_antimeridian_multilinestring() -> dict:
    """GeoJSON FeatureCollection with MultiLineString crossing the antimeridian (178E -> -178W)."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"name": "Trans-Pacific Dateline Link", "mode": "FLYING"},
                "geometry": {
                    "type": "MultiLineString",
                    "coordinates": [
                        [
                            [174.7633, -36.8485],
                            [176.5000, -29.0000],
                            [178.4500, -18.1416],
                            [179.9500, -12.5000],
                        ],
                        [
                            [-179.9500, -11.9000],
                            [-178.2000, -6.4000],
                            [-175.1982, 2.5000],
                            [-157.8583, 21.3069],
                        ],
                    ],
                },
            },
            {
                "type": "Feature",
                "properties": {"name": "Suva Fiji Relay"},
                "geometry": {"type": "Point", "coordinates": [178.4500, -18.1416]},
            },
            {
                "type": "Feature",
                "properties": {"name": "Honolulu Hub"},
                "geometry": {"type": "Point", "coordinates": [-157.8583, 21.3069]},
            },
        ],
    }


def make_generic_array() -> list[dict]:
    """Generic array of coordinate objects."""
    pts = [
        ("Start Pier", 37.8080, -122.4177),
        ("Embarcadero Hub", 37.7955, -122.3937),
        ("Mission Plaza", 37.7599, -122.4148),
        ("Twin Peaks Node", 37.7544, -122.4477),
        ("Golden Gate Overlook", 37.8024, -122.4730),
    ]
    out = []
    for i, (label, lat, lng) in enumerate(pts):
        out.append(
            {
                "lat": lat,
                "lng": lng,
                "timestamp": _iso(BASE_TIME + timedelta(minutes=i * 35)),
                "name": label,
            }
        )
    return out


def make_malformed_json() -> str:
    return "{not valid json: [1, 2, 3"


def make_empty_json() -> str:
    return "{}"


def make_single_point_json() -> dict:
    return {
        "semanticSegments": [
            {
                "startTime": _iso(BASE_TIME),
                "endTime": _iso(BASE_TIME + timedelta(minutes=5)),
                "timelinePath": [
                    {"point": "28.613900°, 77.209000°", "time": _iso(BASE_TIME)}
                ],
            }
        ]
    }


def make_xss_bidi_payload() -> dict:
    """timelineObjects payload embedding XSS script/img-onerror, bidi override, and a 5,000-char name."""
    long_label = "LONGNODE_" + ("A" * 5000)
    xss_script = "<script>window.__xss=1</script>Alpha Stop"
    xss_img = '<img src=x onerror="window.__xss=2">Beta Stop'
    bidi_label = "Safe\u202Etxt.exe Gamma Stop"
    stops = [
        (xss_script, 28.6139, 77.2090, 0),
        (xss_img, 28.6350, 77.2300, 60),
        (bidi_label, 28.6450, 77.2400, 120),
        (long_label, 28.6550, 77.2500, 180),
    ]
    objects: list[dict] = []
    for name, lat, lng, offset_min in stops:
        s = BASE_TIME + timedelta(minutes=offset_min)
        e = s + timedelta(minutes=30)
        objects.append(
            {
                "placeVisit": {
                    "location": {
                        "latitudeE7": int(round(lat * 1e7)),
                        "longitudeE7": int(round(lng * 1e7)),
                        "name": name,
                        "address": name[:180],
                    },
                    "duration": {
                        "startTimestamp": _iso(s),
                        "endTimestamp": _iso(e),
                    },
                }
            }
        )
    return {"timelineObjects": objects}


def make_hostile_untrusted_payload_raw() -> str:
    """Raw timelineObjects JSON string with __proto__, constructor, XSS, bidi, extreme timestamps, 5k strings."""
    long_str = "H" * 5000
    t0 = _iso(BASE_TIME)
    t1 = _iso(BASE_TIME + timedelta(minutes=25))
    t2 = _iso(BASE_TIME + timedelta(minutes=45))
    t3 = _iso(BASE_TIME + timedelta(minutes=60))
    t4 = _iso(BASE_TIME + timedelta(minutes=90))
    return (
        '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},'
        '"timelineObjects":['
        '{"placeVisit":{"location":{"latitudeE7":190760000,"longitudeE7":728777000,'
        '"name":"<script>window.__xss=1</script>Origin\\u202Eevil","address":"<img src=x onerror=window.__xss=3>"},'
        f'"duration":{{"startTimestamp":"{t0}","endTimestamp":"{t1}"}}}}}},'
        '{"activitySegment":{"startLocation":{"latitudeE7":190760000,"longitudeE7":728777000},'
        '"endLocation":{"latitudeE7":190960000,"longitudeE7":728977000},'
        '"duration":{"startTimestamp":-999999999999,"endTimestamp":1e20},'
        '"activityType":"IN_PASSENGER_VEHICLE",'
        '"waypointPath":{"waypoints":[{"latE7":190860000,"lngE7":728877000}]}}},'
        '{"placeVisit":{"location":{"latitudeE7":190960000,"longitudeE7":728977000,'
        f'"name":"<img src=x onerror=window.__xss=2>{long_str}"}},'
        f'"duration":{{"startTimestamp":"{t3}","endTimestamp":"{t4}"}}}}}},'
        '{"placeVisit":{"location":{"latitudeE7":191060000,"longitudeE7":729077000,'
        '"name":"Safe\\u202EFinal"},'
        f'"duration":{{"startTimestamp":"{t2}","endTimestamp":"{t3}"}}}}}}'
        ']}'
    )


def make_antipodal_and_extreme_timestamps() -> list[dict]:
    """Antipodal coordinates (within Web Mercator |lat|<=85.05) combined with extreme timestamps (1e20)."""
    return [
        {"lat": 45.0, "lng": 0.0, "timestamp": 1e20, "name": "North Hemisphere Antipode"},
        {"lat": -45.0, "lng": 180.0, "timestamp": 1e20, "name": "South Hemisphere Antipode"},
        {"lat": 0.0, "lng": -179.9, "timestamp": _iso(BASE_TIME), "name": "West Dateline"},
        {"lat": 0.0, "lng": 179.9, "timestamp": _iso(BASE_TIME + timedelta(hours=2)), "name": "East Dateline"},
    ]


def write_oversized_json_tempfile(min_bytes: int = 26 * 1024 * 1024) -> Path:
    """Lazily write a >25 MB synthetic JSON file to a temp path. Caller must delete."""
    fd, raw_path = tempfile.mkstemp(prefix="visualizer_oversized_", suffix=".json")
    path = Path(raw_path)
    chunk_record = '{"latitudeE7":286139000,"longitudeE7":772090000,"timestamp":"2026-03-14T08:00:00Z","note":"' + ("x" * 120) + '"},'
    chunk_block = (chunk_record * 256).encode("utf-8")
    try:
        with os.fdopen(fd, "wb") as f:
            header = b'{"locations":['
            f.write(header)
            written = len(header)
            while written < min_bytes:
                f.write(chunk_block)
                written += len(chunk_block)
            f.write(b'{"latitudeE7":286239000,"longitudeE7":772190000,"timestamp":"2026-03-14T09:00:00Z"}]}')
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return path


@contextlib.contextmanager
def temp_fixture_file(payload: str | dict | list, suffix: str = ".json") -> Iterator[Path]:
    """Write a fixture payload to a temporary file and always delete it on exit."""
    text = payload if isinstance(payload, str) else json.dumps(payload)
    fd, raw_path = tempfile.mkstemp(prefix="visualizer_fix_", suffix=suffix)
    path = Path(raw_path)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        yield path
    finally:
        path.unlink(missing_ok=True)
