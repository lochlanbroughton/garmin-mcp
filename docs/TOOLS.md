# Garmin MCP: tool surface

There are 54 core tools: 29 read, 4 composite and 21 write. There are also 3 optional tools (`garmin_raw_get`, `garmin_jetlag_get` and `garmin_jetlag_plan`). About 22 tools are registered in Personal-API-only mode (§6). The conventions are in [PLAN.md §5](PLAN.md#5-conventions).

**Backend key**

| Key | Meaning |
|---|---|
| **P** | Personal API |
| **E** | Extended (unofficial) only |
| **P/E** | P serves part of the tool and E adds the rest |
| **P\*** | P via server-side FIT parsing |

E-only tools aren't registered when the extended backend is off. If a P/E tool is asked for an E-only `kind`, it returns `UNSUPPORTED_ON_BACKEND`.

**Annotation key.** RO = readOnly, non-destructive, idempotent.

## 1. Read tools

| Tool | Key params | Endpoints covered | Backend | Ann. |
|---|---|---|---|---|
| **Profile, devices, reference** | | | | |
| `garmin_connection_status` | – | Token state and expiry, backend health, available tools, cache age | P/E | RO |
| `garmin_profile_get` | `sections[]`: settings, personal_info, profile_base, biometrics, privacy, usage | userprofile settings (P). Personal-information, userProfileBase, biometric current, privacy, usage (E) | P/E | RO |
| `garmin_devices_get` | `device_id?`, `include[]`: settings, solar, sensors, app_info, messages | Devices, last used, active, primary training device, settings, solar, sensors, app info, messages | E | RO |
| `garmin_reference_get` | `kind`: activity_types, event_types, gear_types, workout_sports, workout_step_types, lifestyle_behaviours, badge_categories | activityTypes (P), others (E) | P/E | RO |
| **Daily wellness** | | | | |
| `garmin_daily_summary_get` | `date` or range, `rf` | usersummary daily, v2 dailysummaries | P | RO |
| `garmin_wellness_stats_get` | `metric`: steps, floors, intensity_minutes, calories, resting_hr, stress, hydration. `granularity`: intraday, daily, weekly, monthly. Range | stats steps, stress and hydration daily (P). Charts, weekly and monthly stats, IM, RHR, calories (E) | P/E | RO |
| `garmin_wellness_activities_list` | range, paging | wellnessactivity range (P), daily movement (E) | P/E | RO |
| **Sleep** | | | | |
| `garmin_sleep_get` | `view`: night, range, stats. `include[]`: stages, hr, hrv, spo2, respiration, movement, naps, notes | dailySleep and summaries (P). Scores, stats, naps, notes (E) | P/E | RO |
| **Heart / HRV / stress / BB / resp / SpO2** | | | | |
| `garmin_metrics_get` | `metric`: heart_rate, hrv, stress, body_battery, body_battery_events, respiration, spo2, health_status, daily_events, epochs, glucose. `date` or range, `granularity`, `max_points` | HR, HRV, spo2acclimation, BB reports, stress stats (P). Intraday stress, manual stress, BB events, respiration, full SpO2, health status, epochs, glucose (E) | P/E | RO |
| `garmin_health_recordings_list` | `kind`: health_snapshot, ecg. Range, `recording_id?` | Health snapshots. ECG (ghs.garmin.com, auth TBC) | E | RO |
| **Body** | | | | |
| `garmin_body_get` | `kind`: weight, body_composition, blood_pressure, power_to_weight, weight_goal. `view`: range, day, latest, first, weekly | Weight range and all, weight goal (P). Dayview, latest, weekly, BP, power-to-weight (E) | P/E | RO |
| **Nutrition** | | | | |
| `garmin_nutrition_get` | `kind`: food_log, meals, hydration, recent, favourites, custom_foods, recipes, settings | Food logs and hydration stats (P). The rest (E) | P/E | RO |
| `garmin_food_search` | `query`, `barcode` or `natural_language`, `limit` | Food search, barcode, NLP | E | RO |
| **Activities** | | | | |
| `garmin_activities_search` | Range, `activity_type`, `name_contains`, `favourites_only`, `min_distance_km`, `min_duration_min`, paging, `rf` | activitylist search (P). Count, favourites (E) | P/E | RO |
| `garmin_activity_get` | `activity_id`, `include[]`: splits, laps, typed_splits, split_summaries, hr_zones, power_zones, weather, exercise_sets, workout, stamina, ciq_fields, images | Activity and workouts (P). All sub-resources (E). Laps and zones from FIT in P mode | P/E | RO |
| `garmin_activity_streams_get` | `activity_id`, `streams[]`: hr, pace, speed, power, cadence, elevation, temperature, latlng, stamina. `max_points`, `x_axis` | Details and polyline (E), FIT parse (P\*) | P\*/E | RO |
| `garmin_activities_summary_get` | `kind`: progress, weekly, lifetime_totals, averages. `group_by` | Progress, weekly, totals, averages (E). Computed from search in P mode | P\*/E | RO |
| `garmin_file_get` | `kind`: activity, workout, course, wellness. `id` or `date`. `format`: fit, tcx, gpx, kml, csv | Activity FIT (P, with GPX and CSV converted). Other exports (E). Returns a `resource_link`, never inline binary | P/E | RO |
| **Performance & training** | | | | |
| `garmin_training_status_get` | `date` or range. `include[]`: readiness, status, load_balance, acute_chronic | Training readiness, training status, load balance | E | RO |
| `garmin_performance_get` | `metric`: vo2max, fitness_age, hr_zones, power_zones, race_predictions, endurance_score, hill_score, running_tolerance, heat_acclimation, altitude_acclimation, cycling_ability, running_economy, lactate_threshold, ftp, critical_swim_speed, strength_1rm, strength_benchmarks, stamina_curve, power_curve. `sport?` | maxmet, fitnessage, HR zones (P). All others (E) | P/E | RO |
| **Records, badges, goals** | | | | |
| `garmin_records_get` | `kind`: personal_records, fastest_splits, segments | PRs, fastest splits, segments | E | RO |
| `garmin_achievements_list` | `kind`: badges_earned, badges_available, badge, challenges_badge, challenges_virtual, challenges_adhoc | Badges, challenges | E | RO |
| `garmin_goals_get` | `kind?`: all, steps, floors, intensity_minutes, weight | Weight goal (P), goals (E) | P/E | RO |
| **Gear** | | | | |
| `garmin_gear_get` | `gear_id?`. `include[]`: stats, defaults, activities. `status` | Gear list, stats, defaults, activities per gear | E | RO |
| **Workouts / calendar / plans / courses** | | | | |
| `garmin_workouts_get` | `workout_id?` or filters, paging | Workouts list and get | E | RO |
| `garmin_calendar_get` | `view`: week, month, range. `item_types[]` | Calendar month, week and events | E | RO |
| `garmin_training_plans_get` | `view`: available, active, plan, tasks. `plan_id?` | Training plans | E | RO |
| `garmin_courses_get` | `course_id?`. `include[]`: geometry, pace_bands | Courses, pace bands | E | RO |
| **Women's health / lifestyle / golf** | | | | |
| `garmin_womens_health_get` | `view`: summary, dayview, calendar, pregnancy | Summary and dayview (P). Calendar and pregnancy (E) | P/E | RO |
| `garmin_lifestyle_get` | `view`: log, behaviours | Lifestyle log and behaviours | E | RO |
| `garmin_golf_get` | `view`: scorecards, scorecard, stats | Golf scorecards and stats | E | RO |
| **Optional** | | | | |
| `garmin_jetlag_get` | – | Jet lag adviser | E | RO |
| `garmin_raw_get` (TBC) | `path` (allow-listed service prefixes only, never oauth, gdpr, sso or diauth), `query{}`, `max_bytes` | Any GET the curated tools miss. Behind `RAW_GET_ENABLED`, default off, every call logged | E | RO |

## 2. Write tools

All write tools are E-only. They need the `garmin:write` scope and `WRITES_ENABLED`. Every write is audit-logged without its values. Where noted, the tool returns the previous values so the change can be undone by hand.

| Tool | Key params | Covers | destr. | idemp. | Safety |
|---|---|---|---|---|---|
| `garmin_settings_update` | `scope`: user_settings or primary_training_device. `patch{}`. `dry_run` (default **true**) | user-settings PUT, primary device | **T** | T | The dry run shows a diff. Patch keys come from an allow-list. Device settings PUT is excluded from v1. |
| `garmin_sleep_log` | `action`: set_window, add_note, add_nap, update_nap | Sleep window, notes, naps | F | F | Takes an `idempotency_key`. |
| `garmin_body_log` | `kind`: weight or blood_pressure, values, `timestamp`, `entry_id?` | Weigh-in, body composition (server-built FIT), BP set and update | F | F (T with `entry_id`) | Range checks. Takes an `idempotency_key`. |
| `garmin_hydration_log` | `amount_ml` (± ml), `date` | Hydration log | F | F | Amounts are capped at ±5000 ml. |
| `garmin_food_log` | `action`: log, update or move. `meal`, food plus servings or `natural_language` | Food log, NLP log, quick add | F | F | The dry run resolves the NLP to specific foods first. |
| `garmin_nutrition_library_save` | `kind`: custom_food, recipe, favourite or meal_settings | Nutrition CRUD apart from delete (~20 endpoints) | F | F/T | |
| `garmin_activity_create` | `source`: manual or file (fit, gpx, tcx), `dry_run` | Upload, manual create | F | F | A duplicate upload (409) returns the existing ID. |
| `garmin_activity_update` | `activity_id`, `name?`, `activity_type?`, `description?`, `favourite?`, `add_image_url?` | Rename, type, description, favourite, images | F | T | Returns the previous values. |
| `garmin_zones_update` | `kind`: hr or power, `sport?`, `method`, bounds, `dry_run` (default **true**) | HR and power zones PUT | **T** | T | Returns the previous values. |
| `garmin_goal_set` | `kind`, `value` | Daily, steps and weight goals | F | T | Returns the previous values. |
| `garmin_gear_save` | `action`: create, update, retire, unretire or set_default | Gear v2, defaults | F | F/T | |
| `garmin_gear_link` | `gear_id`, `activity_ids[]` (≤50), `action` | Link and unlink gear | F | T | |
| `garmin_workout_save` | `workout_id?`, `copy_from_id?`, `workout{}` (schema at `garmin://schema/workout`), `dry_run` | Workout create, update, copy | F | F/T | The dry run validates the workout and estimates its time and distance. |
| `garmin_workout_schedule` | `action`: schedule, reschedule or send_to_device | Schedule, push to device | F | F | |
| `garmin_calendar_entry_save` | `kind`: event, note or move | Calendar events, notes, move | F | F | |
| `garmin_training_plan_enroll` | `plan_id`, `start_date` or `race_date`, `dry_run` (default **true**) | Training plan schedule | **T** | F | Replaces the active plan. |
| `garmin_course_save` | `source`: gpx, points or from_activity_id. `pace_band?` | Course CRUD, import, pace bands | F | F/T | |
| `garmin_womens_health_log` | `kind`: daily_log or cycle_setup | Cycle logging | F | T | Extra flag `WOMENS_HEALTH_WRITES`, off by default. |
| `garmin_lifestyle_log` | `date`, `entries[]` | Lifestyle log and batch | F | T | |
| `garmin_item_delete` | `kind` (activity, image, weigh_in, bp, nap, sleep_note, food entry, custom food, recipe, favourite, workout, scheduled workout, calendar event or note, training plan, course, gear, lifestyle log), `id`, `dry_run` (default **true**) | Every delete, clear and unschedule | **T** | T | **The only deleting tool.** The delete needs a second call with `dry_run: false`. Deleting an activity returns a FIT backup link first. |
| `garmin_jetlag_plan` (optional) | Trip legs | Jet lag write | F | T | |

Composite tools never call write tools.

## 3. Composite tools (read-only)

| Tool | Value | Combines | Backend |
|---|---|---|---|
| `garmin_daily_overview` | **High** | Daily summary, last night's sleep, HRV against baseline, body battery, RHR, stress, readiness and training status (E), the day's activities, flags | P/E |
| `garmin_training_overview` | **High** | Week or weeks: completed activities against scheduled and plan tasks (E), volume by sport, load and balance (E), IM, VO2max delta, race predictions (E), upcoming events | P/E |
| `garmin_trends_get` | **High** | An aligned per-day table for `metrics[]` (sleep, HRV, RHR, BB, stress, steps, weight, VO2max, load, readiness), with 7-day smoothing, baselines and deltas | P/E |
| `garmin_activities_compare` | Medium | 2 to 5 activities side by side: splits, HR and pace at matched distance, efficiency | P\*/E |

## 4. Resources & prompts

**Resources**
- `garmin://activity/{id}/file.{fit,gpx,tcx,csv}`
- `garmin://activity/{id}/streams.json` (full resolution)
- `garmin://workout/{id}/file.fit`
- `garmin://course/{id}/file.{gpx,fit}`
- `garmin://profile/context`: units, timezone, zones, max HR, LTHR, FTP
- `garmin://reference/{kind}`
- `garmin://schema/workout`
- `ui://garmin/*`: the app bundles

**Prompts**
- `weekly_training_review`
- `recovery_check`
- `sleep_analysis`
- `activity_debrief`
- `race_prep`
- `build_workout`
- `monthly_health_report`
- `gear_check`

## 5. MCP Apps candidates (all TBC, Lochlan to choose)

| # | App | Attaches to | Shows / does | Interactivity | Backend | Size | Value |
|---|---|---|---|---|---|---|---|
| A1 | **Activity viewer** | `garmin_activity_get`, `garmin_activity_streams_get` | A route map with synced HR, pace, elevation and power charts, a splits and laps table, zone bars | Brush or zoom loads full-resolution data through the app-only `garmin_ui_streams_page`. Map tiles need a CSP `resourceDomains` entry, or an SVG track can be drawn without tiles | P\*/E | M–L | **H** |
| A2 | **Recovery & trends dashboard** | `garmin_trends_get`, `garmin_daily_overview` | HRV with a baseline band, RHR, sleep score, BB, stress and readiness on a shared axis, with a 7, 30 or 90 day toggle | The range toggle calls the tool. The selected window goes back to Claude through `ui/update-model-context` | P/E | M | **H** |
| A3 | **Sleep hypnogram** | `garmin_sleep_get` | A stage timeline with HR, HRV, SpO2 and respiration overlays, the score breakdown, and previous and next night | Navigation | P/E | S–M | **H** |
| A4 | Training week / calendar | `garmin_training_overview`, `garmin_calendar_get` | A planned against completed week grid, with load bars and races | Dragging an entry reschedules it through `garmin_workout_schedule` | E | M–L | H |
| A5 | Workout builder | `garmin_workouts_get`, `garmin_workout_save` | A step editor with zone targets and an intensity preview | A dry run on each edit, plus Save, Schedule and Send | E | L | H |
| A6 | Daily overview card | `garmin_daily_overview` | Tiles and flags | A date stepper | P/E | S | M |
| A7 | Gear mileage tracker | `garmin_gear_get` | Distance against retirement target | Retire, set default and link | E | S | M |
| A8 | Body trends | `garmin_body_get` | Weight and body fat with a goal line, and BP by category | A quick-add form | P/E | S–M | M |
| A9 | Performance panel | `garmin_performance_get`, `garmin_training_status_get` | VO2max, race predictions, endurance and hill scores, power and pace curve | A metric selector | P/E | M | M |
| A10 | Activity comparison | `garmin_activities_compare` | Pace and HR overlaid against distance, with aligned splits | Add or remove activities | P\*/E | M | M |

**Recommended top 3: A2, A1, A3.** All three work in Personal-only mode. If extended mode passes M0, the next two are A4 and then A5, which shows off the write tools.

Build notes:
- Bundle each app as one Vite single-file build.
- Keep the default CSP unless map tiles are chosen.
- Feature-detect host capabilities.
- Every attached tool must stay useful without its UI.

## 6. Coverage, exclusions, Personal-only mode

**Coverage.** Every endpoint group in [research/03](research/03-garmin-data-access.md) maps to at least one tool above.

**Excluded on purpose**

| Endpoint | Reason |
|---|---|
| GraphQL gateway | Too broad, and it duplicates REST |
| GDPR consent grant/revoke | Has legal effect and could cut off access |
| `request_reload` | Low value and triggers reprocessing on Garmin's side |
| Device settings PUT | Risk of breaking the watch configuration (v2 candidate) |
| Dogs | Niche |
| Report export | Delivered by email |
| Privacy write, usage indicators | Not useful here |
| SSO/MFA/diauth | Never exposed as tools |
| Social | Third-party data |

**Personal-only mode (~22 tools)**
- `garmin_connection_status`
- `garmin_profile_get` (settings only)
- `garmin_reference_get` (activity types)
- `garmin_daily_summary_get`
- `garmin_wellness_stats_get` (steps, stress, hydration, daily only)
- `garmin_wellness_activities_list`
- `garmin_sleep_get` (night and range)
- `garmin_metrics_get` (HR, HRV, BB, SpO2, daily stress)
- `garmin_body_get` (weight, weight goal)
- `garmin_nutrition_get` (food log, hydration)
- `garmin_activities_search`
- `garmin_activity_get`
- `garmin_activity_streams_get` (FIT)
- `garmin_activities_summary_get` (computed)
- `garmin_file_get` (FIT, plus converted GPX and CSV)
- `garmin_performance_get` (VO2max, fitness age, HR zones)
- `garmin_goals_get` (weight)
- `garmin_womens_health_get` (summary, dayview)
- The 4 composites, in reduced form

**Not available without extended mode**
- All writes
- Readiness, training status and load
- Advanced performance metrics
- Devices, gear, workouts, calendar, plans, courses
- Records, badges, challenges
- Respiration, health status, intraday stress, ECG, glucose
- Sleep scores and naps
- BP
- Food search, lifestyle logging, golf
- Native TCX and KML exports

**Open points**
- Whether Personal API FIT files have proprietary fields stripped. This affects how complete the P\* streams, laps and zones are.
- Auth for the ECG host.
- Whether to ship `garmin_raw_get`.
- The default for women's health writes.
