# Cloud API

Route definitions in `src/http/` and typed contracts in the repository's `shared/` directory are authoritative.

| Area | Route prefix |
| --- | --- |
| Identity | /api/v1/auth |
| Registration | /api/v1/registrations |
| Account | /api/v1/me |
| Research | /api/v1/me/web-research |
| Availability | /api/v1/web-research/status |
| Public results | /api/v1/community/web-publications |
| Profiles | /api/v1/community/profiles |
| Scheduler | /api/v1/runner/web-research/tick |

Account and research mutations use server-side identity and request validation. Public results expose publication-safe fields. Research credentials remain server-side; the scheduler uses authenticated callbacks. Consult the route implementations and tests for exact methods, schemas and response contracts.
