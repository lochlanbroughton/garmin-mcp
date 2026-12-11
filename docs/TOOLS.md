# Garmin MCP: tool surface (Personal API only)

There are **23 read-only tools**: 19 data tools (one of them is the status tool) and 4 composites. There are also resources, prompts and 3 MCP Apps. Every tool has `readOnlyHint: true`, `destructiveHint: false` and `idempotentHint: true`. The conventions are in [PLAN.md §6](PLAN.md#6-conventions).

**FIT\*** means the data comes from parsing the activity's FIT file on the server. The Personal API has no endpoint for it.

## 1. Data tools

| Tool | Key params | Personal API endpoints |
|---|---|---|
| **Status & profile** | | |
| `garmin_connection_status` | – | none (shows key expiry, health, cache age) |
| `garmin_profile_get` | – | `userprofile-service/userprofile/settings` |
| `garmin_activity_types_get` | – | `activity-service/activity/activityTypes/simple` (also offered as a resource) |
| **Daily wellness** | | |
| `garmin_daily_summary_get` | `date` or range (≤365 d), `response_format` | `usersummary/daily/{displayName}`, `v2/dailysummaries` |
| `garmin_wellness_stats_get` | `metric`: steps, stress or hydration; range | `usersummary-service/stats/{steps,stress,hydration}/daily/{from}/{to}` (28 or 31 d chunks) |
| `garmin_wellness_activities_list` *(not built yet)* | range, paging | `wellnessactivity-service/activity/summary/range` |
| **Sleep** | | |
| `garmin_sleep_get` | `view`: night or range; `date` or range; `include[]`: stages, hr, hrv, spo2, respiration, movement | `sleep/dailySleep`, `sleep/dailySleepSummariesByDate` |
| **Heart & recovery** | | |
| `garmin_heart_rate_get` | `date`, `max_points` | `wellness/dailyHeartRate` |
| `garmin_hrv_get` | `date` or range | `hrv/{date}`, `hrv/daily/{from}/{to}` |
| `garmin_body_battery_get` | range, `chunks?` | `bodyBattery/reports/daily` |
| `garmin_spo2_get` | `date` | `wellness/daily/spo2acclimation/{date}` |
| **Body & nutrition** | | |
| `garmin_weight_get` | range; `include_goal` | `weight/range`, `weight/all`, `goal/user/effective/weightgoal` (grams → kg) |
| `garmin_nutrition_get` | `date` | `nutrition-service/food/logs/{date}` |
| **Performance** | | |
| `garmin_performance_get` | `metric`: vo2max, fitness_age or hr_zones; `date` or range; `sport?` | `metrics/maxmet/daily`, `fitnessage/v2/{date}`, `heartRateZones/v2` |
| **Activities** | | |
| `garmin_activities_search` | range, `activity_type`, `name_contains`, `min_distance_km`, `min_duration_min`, paging, `response_format` | `activitylist-service/activities/search/activities` |
| `garmin_activity_get` | `activity_id`; `include[]`: laps, hr_zones, power_zones, workout | `activity/{id}`, `activity/{id}/workouts`; laps and zones are FIT\* |
| `garmin_activity_streams_get` | `activity_id`; `streams[]`: hr, pace, speed, power, cadence, elevation, temperature, latlng; `max_points`; `x_axis` | FIT\* (`download-service/files/activity/{id}`) |
| `garmin_activity_file_get` | `activity_id`; `format`: fit, gpx or csv | FIT download; GPX and CSV are converted from FIT. Returns a `resource_link`. |
| **Women's health** | | |
| `garmin_menstrual_cycle_get` *(not built yet)* | `view`: summary or dayview; `date` | `periodichealth-service/menstrualcycle/{summary,dayview}` |

**Implementation status (2026-12-11):** every tool above is built except the two marked *not built yet* (deferred by Lochlan). There is also the app-only `garmin_ui_streams_page`. The Personal API's `dailySleep` has no per-epoch stages or intraday series, so `garmin_sleep_get` night view returns stage totals plus HR, HRV and Body Battery series fetched from their own endpoints (about 6 calls per night).

## 2. Composite tools

| Tool | Combines |
|---|---|
| `garmin_daily_overview` | The daily summary, last night's sleep, HRV against baseline, body battery, RHR, average stress, the day's activities, and flags (for example, "HRV below baseline for 3 days") |
| `garmin_training_overview` | Per-week activities, volume by sport, intensity minutes, the change in VO2max, and a check of the training load from activities |
| `garmin_trends_get` | An aligned table, one row per day, for `metrics[]`: sleep score and duration, HRV, RHR, body battery high and low, average stress, steps, weight and VO2max. Includes 7-day smoothing, baselines and deltas |
| `garmin_activities_compare` | 2–5 activities side by side, using FIT\* splits, HR and pace at matched distance, and efficiency |

## 3. Resources & prompts

**Resources**
- `garmin://activity/{id}/file.{fit,gpx,csv}`
- `garmin://activity/{id}/streams.json` (full resolution)
- `garmin://profile/context`: units, timezone, HR zones and max HR
- `garmin://reference/activity-types`
- `ui://garmin/{trends,activity,sleep}`

**Prompts**
- `weekly_training_review`
- `recovery_check`
- `sleep_analysis`
- `activity_debrief`
- `monthly_health_report`
- `race_readiness` (VO2max trend plus training volume)

## 4. MCP Apps (decided: A2, A1, A3)

All three apps are built with Vercel's UI SDK for Web Components (`@ui-sdk/web`), plus [uPlot](https://github.com/leeoniya/uPlot) charts, and bundled as single files. See [PLAN.md §5](PLAN.md#5-mcp-apps-ui-stack).

| App | Attaches to | Shows | Interactivity | UI building blocks |
|---|---|---|---|---|
| **A2 Recovery & trends dashboard** | `garmin_trends_get`, `garmin_daily_overview` | HRV with a baseline band, RHR, sleep score, body battery and stress on a shared axis; marks hard sessions | A 7/30/90-day toggle that calls `garmin_trends_get`. `ui/update-model-context` sends the selected window back to Claude. | uPlot (bands for HRV baseline, multi-axis); UI SDK Tabs (range), Tooltip, Select (metric), Segmented control |
| **A1 Activity viewer** | `garmin_activity_get`, `garmin_activity_streams_get` | The route as an SVG track; HR, pace, elevation and power charts with a cursor synced to the map; laps table; zone bars | Brush to zoom, which loads full resolution through the app-only `garmin_ui_streams_page` tool (`visibility: ["app"]`) | uPlot stacked charts with `cursor.sync` and drag-zoom, SVG map; UI SDK Slider (brush), Tabs, Tooltip; laps table |
| **A3 Sleep hypnogram** | `garmin_sleep_get` | A sleep-stage timeline with HR, HRV, SpO2 and respiration overlays, and a score breakdown | Previous and next night | uPlot stepped hypnogram + overlays; UI SDK Toolbar (prev/next), Tooltip, Segmented control (overlays) |

**Later candidates, not planned:**
- A6 Daily overview card
- A8 Weight trend
- A9 VO2max/fitness panel
- A10 Activity comparison

## 5. Not available (out of scope: no unofficial API)

- **Writes:** logging, uploads, editing or deleting activities, workouts, gear, goals and settings.
- **Training metrics:** training readiness, training status and load balance, race predictions, endurance and hill scores, lactate threshold, FTP.
- **Account data:** devices, gear, workouts, calendar, training plans, courses, personal records, badges, challenges.
- **Health detail:** intraday stress, respiration as its own metric, health status, ECG, blood pressure, sleep scores and stats beyond what dailySleep returns, naps.
- **Other:** native TCX/KML exports, golf, lifestyle logging.

If Garmin adds endpoints to the Personal API, add an entry to `routes.ts` and a tool.

The research inventory for these is kept in [research/03](research/03-garmin-data-access.md).
