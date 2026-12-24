"""Normalize Garmin activity summaries into the validated fitness journal."""
from datetime import date

import fitness

SPORTS = {
    **{x: ('cardio', 'run') for x in ('running', 'trail_running', 'treadmill_running')},
    **{x: ('cardio', 'bike') for x in ('cycling', 'indoor_cycling', 'virtual_ride', 'mountain_biking')},
    **{x: ('cardio', 'walk') for x in ('walking', 'hiking')},
    'strength_training': ('strength', 'strength'),
    **{x: ('cardio', 'other') for x in ('rowing', 'lap_swimming', 'elliptical', 'stair_climbing')},
}


def parse_zones(payload):
    if not isinstance(payload, list):
        return None
    zones = [None] * 5
    for item in payload:
        if not isinstance(item, dict):
            continue
        index, seconds = item.get('zoneNumber'), item.get('secsInZone')
        if (isinstance(index, int) and not isinstance(index, bool) and 1 <= index <= 5
                and isinstance(seconds, (int, float)) and not isinstance(seconds, bool)
                and 0 <= seconds < 1000000):
            zones[index - 1] = round(seconds)
    return zones if any(x is not None for x in zones) else None


def parse_activity(activity, zones):
    from garmin_recovery import number
    raw_id = activity.get('activityId')
    activity_id = str(raw_id)
    if not activity_id.isascii() or not activity_id.isdigit() or len(activity_id) > 40:
        raise ValueError('Invalid activity identifier')
    day = date.fromisoformat(str(activity.get('startTimeLocal', ''))[:10])
    kind = activity.get('activityType') or {}
    kind = kind.get('typeKey', '') if isinstance(kind, dict) else ''
    category, sport = SPORTS.get(kind, ('other', 'other'))
    duration = number(activity.get('duration'), integer=False)
    distance = number(activity.get('distance'), integer=False)
    elevation = number(activity.get('elevationGain'), integer=False)
    avg_hr = number(activity.get('averageHR'), low=25, high=250)
    max_hr = number(activity.get('maxHR'), low=25, high=250)
    if avg_hr is not None and max_hr is not None and avg_hr > max_hr:
        avg_hr = max_hr = None
    splits = parse_zones(zones)
    if splits and duration is not None and sum(x or 0 for x in splits) > duration + 6:
        splits = None
    return day, fitness.Workout(id=f'garmin-{activity_id}', source='garmin',
        source_ref=f'Garmin Activity #{activity_id}', garmin_activity_id=activity_id,
        category=category, sport=sport, title=kind.replace('_', ' ').title()[:100] or 'Garmin activity',
        intensity='strength' if sport == 'strength' else 'unknown',
        intensity_basis='not_applicable' if sport == 'strength' else 'unknown',
        duration_min=duration / 60 if duration is not None else None,
        distance_mi=distance / 1609.344 if distance is not None else None,
        elevation_ft=elevation * 3.280839895 if elevation is not None else None,
        avg_hr=avg_hr, max_hr=max_hr, avg_watts=number(activity.get('averagePower'), integer=False),
        zone_seconds=splits)


def upsert(day, incoming):
    root = fitness.data_root()
    path = fitness.path_for(root, day)
    if path.exists():
        record = fitness.DayRecord.model_validate_json(path.read_text(encoding='utf-8'))
        if record.date != day:
            raise ValueError('Fitness record date mismatch')
    else:
        record = fitness.DayRecord(date=day, status='workouts', source='garmin',
                                   source_ref=incoming.source_ref, workouts=[incoming])
        fitness._atomic_write_json(path, record.model_dump(mode='json'))
        return 'new'
    match = next((w for w in record.workouts if w.id == incoming.id or
                  w.garmin_activity_id == incoming.garmin_activity_id or
                  w.source_ref == incoming.source_ref), None)
    if match is None and record.source_ref == incoming.source_ref and len(record.workouts) == 1:
        match = record.workouts[0]
    if match is None:
        candidates = [w for w in record.workouts if (w.source or record.source) in ('manual', 'chat') and not w.garmin_activity_id
                      and w.sport == incoming.sport and w.duration_min is not None
                      and incoming.duration_min is not None and abs(w.duration_min - incoming.duration_min) <= 5]
        # Multiple plausible matches are ambiguous: leave all records untouched and report it.
        if len(candidates) > 1:
            return 'ambiguous'
        match = candidates[0] if candidates else None
    if match is None:
        record.workouts.append(incoming)
        result = 'new'
    else:
        is_garmin = match.source == 'garmin' or match.id == incoming.id
        result = 'updated' if is_garmin or match.garmin_activity_id else 'enriched'
        for name in ('zone_seconds', 'avg_hr', 'max_hr', 'avg_watts', 'elevation_ft', 'distance_mi', 'duration_min'):
            if getattr(incoming, name) is not None and (is_garmin or getattr(match, name) is None):
                candidate = match.model_dump()
                candidate[name] = getattr(incoming, name)
                try:
                    fitness.Workout.model_validate(candidate)
                except ValueError:
                    continue
                setattr(match, name, getattr(incoming, name))
        match.garmin_activity_id = incoming.garmin_activity_id
    record.status = 'workouts'
    record = fitness.DayRecord.model_validate(record.model_dump(mode='json'))
    fitness._atomic_write_json(path, record.model_dump(mode='json'))
    return result
