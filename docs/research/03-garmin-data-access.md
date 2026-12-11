# Garmin data access for a personal MCP (researched 2026-12-11)

## Bottom line
- **Official Personal API (launched Oct 2026)** — self-serve key in Garmin Connect web, exchanged for a 24 h bearer. Plain HTTPS, works from Workers. Read-only, ~26 GET endpoints. Missing: training readiness/status, race predictions, devices, gear, workouts, courses, all writes.
- **Unofficial Connect API** — ~445 methods incl. writes, but fragile: March 2026 login change broke garth/OAuth1; Cloudflare TLS fingerprinting, login 429s, 48–72 h account blocks. Only maintained lib (python-garminconnect 0.3.x) uses `curl_cffi` TLS impersonation, which Workers can't do.
- **Design implication**: Personal API as the core; optional "extended" mode using a locally obtained DI refresh token. Whether connectapi/diauth accept Worker egress is **untested**.

## Official programs
- Connect Developer Program (Health/Activity/Training/Courses/Women's Health): business-only; individuals rejected (https://developer.garmin.com/gc-developer-program/program-faq). Paused Mar 2026, reopened Oct 2026 with Personal/Starter/Enterprise tiers (https://www.dcrainmaker.com/2026/10/garmin-connect-api-revamps-connect-developer.html). New terms ban onward sharing; an AI/knowledge-base clause is reported but **unconfirmed**. Not viable for personal use beyond the Personal tier.

### Personal API
- Docs: https://developer.garmin.com/gc-developer-program/personal/personal-api/ , FAQ …/personal-faq/ , Swagger …/swagger-docs/
- Key: `https://connect.garmin.com/app/settings/personalApiToken` (web only), expiry 30/90/180 d or 1 y, shown once, one per account; email before expiry.
- Exchange: `POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token` with `Authorization: ApiKey <key>` → JWT, 24 h, no refresh token (re-exchange). China host `personal.connectapi.garmin.cn`.
- Data: `https://personal.connectapi.garmin.com/<internal path>` with `Authorization: Bearer`. Personal, non-commercial; no published rate limits.
- Range limits: dailysummaries 365 d; steps/stress 28 d; sleep/HRV/body battery/hydration 31 d. Weight in grams.
- Endpoints (GET):
  - Profile `/userprofile-service/userprofile/settings`
  - Daily summary `/usersummary-service/usersummary/daily/{displayName}?calendarDate=`; range `/usersummary-service/v2/dailysummaries?startDate&endDate`
  - Stats `/usersummary-service/stats/{steps|stress|hydration}/daily/{from}/{to}`
  - HR `/wellness-service/wellness/dailyHeartRate?date=`
  - SpO2 `/wellness-service/wellness/daily/spo2acclimation/{date}`
  - Body Battery `/wellness-service/wellness/bodyBattery/reports/daily?startDate&endDate`
  - Sleep `/sleep-service/sleep/dailySleep?date=`, `/sleep-service/sleep/dailySleepSummariesByDate?startDate&endDate`
  - HRV `/hrv-service/hrv/{date}`, `/hrv-service/hrv/daily/{from}/{to}`
  - VO2max `/metrics-service/metrics/maxmet/daily/{from}/{to}`
  - HR zones `/biometric-service/heartRateZones/v2`
  - Fitness age `/fitnessage-service/fitnessage/v2/{date}`
  - Weight `/weight-service/weight/range/{from}/{to}?includeAll=true`, `/weight-service/weight/all/...`; weight goal `/goal-service/goal/user/effective/weightgoal/{from}/{to}`
  - Nutrition `/nutrition-service/food/logs/{date}`
  - Menstrual `/periodichealth-service/menstrualcycle/summary/{date}`, `/dayview/{date}`
  - Wellness activities `/wellnessactivity-service/activity/summary/range/{from}/{to}`
  - Activity types `/activity-service/activity/activityTypes/simple`
  - Activity search `/activitylist-service/activities/search/activities?start&limit&startDate&endDate&activityType`
  - Activity `/activity-service/activity/{id}`, `/{id}/workouts`
  - FIT `/download-service/files/activity/{id}` (ZIP; proprietary fields may be stripped)
- Reference code: official Python client https://github.com/garmin/connect-personal-api-python ; **TS MCP on Workers** https://github.com/tonbiattack/garmin-mcp (OAuth provider, KV token cache, FIT JS SDK) ; https://github.com/Samiu1/garmin-connect-mcp

## Unofficial Connect API
| Library | Status |
|---|---|
| matin/garth | Deprecated 2026-03-27 (https://github.com/matin/garth/discussions/222) |
| cyberjunky/python-garminconnect | Active, v0.3.22 (2026-12-06), own client w/ curl_cffi, 445 methods, map in docs/API_ENDPOINTS.md |
| Pythe1337N/garmin-connect (npm) | Dead (2024), old OAuth1 flow |
| Taxuspt/garmin_mcp | Active Python MCP, 110+ tools |

### Current auth flow (python-garminconnect 0.3.22)
1. `GET sso.garmin.com/mobile/sso/en_US/sign-in?clientId=GCM_IOS_DARK…` (sets cookies), wait 2–5 s.
2. `POST sso.garmin.com/mobile/api/login` JSON {username,password,rememberMe,captchaToken} → `SUCCESSFUL` (serviceTicketId) | `MFA_REQUIRED` | … 
3. MFA: `POST /mobile/api/mfa/verifyCode`.
4. Ticket → token: `POST https://diauth.garmin.com/di-oauth2-service/oauth/token` (Basic `client_id:`; grant `…/grant/service_ticket`; client ids `GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2`, …) → JWT access + refresh.
5. Refresh: same endpoint `grant_type=refresh_token` (access ~25 h, refresh rotates ~30 d — read JWT `exp`).
6. API: `https://connectapi.garmin.com`, Bearer, `User-Agent: GCM-Android-5.23`, `X-Garmin-User-Agent…`, `X-Garmin-Client-Platform: Android`, `X-App-Ver`, `X-Lang`, `X-GCExperience: GC5`.

### Endpoint inventory (unofficial, connectapi; [W] = write)
- **Profile/settings**: user-settings (get, [W] PUT), settings, personal-information, userProfileBase, biometric current, privacy settings, usage indicators, GDPR consent ([W] grant/revoke), primary training device ([W]), GraphQL gateway (POST), [W] request_reload.
- **Daily/steps/floors/IM/calories**: daily summary + range, steps chart, floors, stats steps daily/weekly/monthly, stress weekly, IM weekly/hourly, averages, lifetime totals, daily movement, IM daily, RHR/calories daily/weekly/monthly.
- **HR/HRV/stress/BB/resp/SpO2**: daily HR, HRV day+range, stress day, manual stress, body battery reports/events/messaging, daily events, respiration, SpO2 + acclimation, health status, ECG (ghs.garmin.com), glucose.
- **Sleep**: daily sleep data, stats daily/weekly/overall, sleep scores, [W] sleep window create/set, [W] sleep notes, naps ([W] CRUD).
- **Health snapshots & lifestyle logging**: snapshots, epochs, wellness FIT; lifestyle daily log + behaviours ([W] log/clear/batch).
- **Hydration/nutrition**: hydration read, [W] hydration log; nutrition logs/meals/search/barcode/NLP/recent/custom/favourites/recipes + ~20 [W].
- **Weight/body comp/BP**: weight dateRange/range/dayview/latest/first/weekly, [W] add weigh-in, [W] delete; [W] body composition via FIT upload; BP range/dayview/last/weekly/category, [W] set/update/delete; power-to-weight.
- **Activities**: search (≤1000), count, fastest splits, favourite; get, details (chart/polyline), splits, typed splits, split summaries, weather, HR/power time in zones, exercise sets, polyline, workouts, laps, map, stamina, CIQ fields; downloads FIT/TCX/GPX/KML/CSV; [W] upload, create manual, rename/type/description/favourite/update, delete, images; progress summary, weekly stats, segments, power curve.
- **Performance**: VO2max (range/latest), training readiness, training status (aggregated/daily/weekly), training load balance, race predictions, endurance score, hill score, running tolerance, heat/altitude acclimation, cycling ability, running economy, stamina curve, fitness age, lactate threshold, FTP, critical swim speed, HR zones ([W]), power zones ([W]), strength 1RM/benchmarks.
- **PRs/badges/challenges/goals**: personal records, badges (earned/available/detail), badge/virtual/ad-hoc challenges, goals, [W] set daily/steps goal.
- **Devices**: registered devices, settings ([W]), last used, active, app info, primary training device, solar, sensors, device messages ([W] push workout).
- **Gear**: list/stats/defaults, [W] default per type, [W] link/unlink, v2 [W] CRUD, activities per gear.
- **Workouts/calendar/plans/courses**: workouts list/get/FIT, [W] create/update/delete/copy, [W] schedule/unschedule/reschedule, send to device; calendar month/week/events ([W] events/notes/move); training plans list/get/active/tasks ([W] schedule/delete); courses list/get/GPX/FIT ([W] CRUD/import/from activity), pace bands.
- **Women's health**: cycle dayview/calendar/summary/pregnancy, [W] daily log/cycle setup.
- **Other**: golf scorecards/stats, jet lag ([W]), dogs ([W]), report export.

## Risks
- Login: TLS fingerprinting, 429s (retry makes worse), cloud IPs blocked, 48–72 h account blocks; no permanent bans found.
- API calls: no published limits; be sequential, cache, never retry 429.
- ToS: unofficial path impersonates Garmin apps — unsanctioned, may break. Personal API is sanctioned (personal, non-commercial). Check key terms re AI use.

## Uncertainties
DI token lifetimes; Personal API rate limits/history depth; FIT field stripping; Swagger completeness; whether unofficial connectapi works from Workers.
