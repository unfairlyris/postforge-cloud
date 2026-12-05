# Validation report — 0.1.0

Passed locally with Node 22.16: JS syntax (Worker and client), Bash syntax, 4 Node test suites (all 4 pass):

- Range and schedule validators.
- Deny-by-default, real RSA signature validation with simulated Cloudflare JWKS, wrong email, expired/forged JWT, invalid origin and worker/admin separation.
- Simulated D1 (SQLite schema), R2 upload, worker idempotency, protected preview, capacity, review, duplicate scheduling, manual confirmations and cleanup.
- Simulated Google OAuth state/PKCE, encrypted refresh token, cron pause, YouTube upload session and processing status; cleanup only after processing succeeds.

Not tested: actual Workers runtime, R2 network operations, real Cloudflare Access policy, actual Google OAuth or video upload, browser integration, performance under Cloudflare Free CPU limits, Meta/TikTok automated adapters, OpenShorts automatic render hook. No account, infrastructure or billing settings changed. The UI is interim, not a final design.

## Checkpoint 0.7.3 — 3 December 2026
At commit ac0d69b4c9321a4e0512124c76c86e2bb75d34d0: 35/35 Node tests, 9/9 Python tests on Linux and Windows, and Cloudflare Workers Build succeeded. Browser CI failed at tests/browser.spec.mjs:293 because its enrollment fixture had already supplied a heartbeat but the assertion expected no report. See https://github.com/unfairlyris/postforge-cloud/actions/runs/47070270713. Follow-up test now exercises enrollment with no report, simulated heartbeat, refresh of exactly one existing card, transfer-review count, and no repeated token display; final mobile and JS error assertions retained. Recheck follow-up SHA in Actions before declaring all green. No runtime code changed in this test-only hotfix. Actual Windows host, authenticated production, R2 and provider publishing remain unverified.


## Batch 03–06 acceptance checkpoint — 0.7.34
0.7.29 baseline passed backend, Chromium, Windows agent and Workers Build. 0.7.31 passed all four including workspace timezone integration and existing-post autosave browser regression. 0.7.33 passed all four including 45 Node tests and gated caption mock delivery/replay; verify current check-runs for 0.7.34. This is simulated acceptance, not production verification. Required deployment checks: backup and explicit application of D1 migrations 0003–0005, authenticated 17-page desktop/mobile visual smoke, R2 setup and same-agent receipt/sidecar round trip on real Windows host, actual provider OAuth/identity and controlled private test video, explicit caption feature flag/reconnect and quota approval. Do not enable R2/billing/flags or run live provider writes as part of CI. Meta/TikTok subtitle delivery remains manual/burned-in; composer browser-local, CSV fixed WIB, dispatch limits fixed WIB. Graph lasso, exact filesystem resume across changed ordering and production load/restore remain limitations. No claim of 100% master blueprint completion.


## 0.7.35 and 0.7.36 checkpoint
0.7.35 commit ca8ab12e28839a9ce0e7ca7093033e2debcec39a: 47/47 Node, 17/17 Python Linux and Windows each, Chromium and Workers Build successful. 0.7.36 adds fixture tests for local capability, cancelled history, stale approval/queue and same-run multi-action consistency, plus palette coverage; check CI on exact new SHA before declaring passed. Production acceptance remains untested.


0.7.36 commit 38b5b5e080a831ad5251dfa53c70bbe420f1e2df: all four checks successful (48 Node, 17 Python per OS, Chromium, Workers Build). 0.7.37 adds library action fixture and browser regressions; check exact commit CI before acceptance.


0.7.37 commit 84b84e2432df3583ae0b7932b6ea270959074cfc: all four checks successful; 49 Node and 17 Python each OS. 0.7.38 adds advanced action fixture and palette tests; verify exact SHA CI before acceptance.


0.7.38 commit 60affc4e92768d02be7216395b7801c389ac5c9d: all four checks passed (50 Node, 17 Python each OS). 0.7.39 adds event migration and transition/queue regression; verify exact SHA CI before acceptance.


0.7.39 commit 3ed30fd7f014b4fa3100f9b8a7b316c4ac81bb3e: all four CI checks passed (51 Node, 17 Python each OS). 0.7.40 adds retention, expiry and conversion regression; verify exact SHA CI before acceptance.


0.7.40 commit 463ebdb56069b12f76dc908dca6ee450e23267c1: all four checks passed (54 Node, 17 Python each OS). 0.7.41 requires new AI regression acceptance.


0.7.41: Node 56/56, Python 17/17 on each OS and Workers Build passed; Chromium failed because test did not return to Job Monitor after AI navigation. 0.7.42 fixes test flow and adds typed output/history regression.


0.7.42: new AI variant/history regression passed; full Node result 56/57 due to mixed real/fixed clock in pre-existing durable job test (queued next_try crossed a second). 0.7.43 synchronizes fixture clock with stored next_try on enqueue/retry; no production execution guard change. CI required.


0.7.43 all four checks passed (57 Node, 17 Python each OS). 0.7.44 adds custom prompt and durable batch regression; exact commit CI pending.


0.7.44 all four CI checks passed (58 Node and 17 Python each OS). 0.7.45 adds mock analytics snapshots regression; exact SHA CI required.


0.7.45 navigation VM regression detected a removed youtubeStats panel reference in settings preferences. 0.7.46 replaces it with navigation to the existing Analytics page; no duplicate panel. Recheck CI on exact SHA.


0.7.47 adds migration upgrade/tombstone/disconnect isolation and unsupported-platform/no-fetch tests (`tests/analytics-platforms.test.mjs`). Baseline 0.7.46 exact SHA 3d88e485b30175c56882bb7208f988d545f0bfbe: four checks passed. New CI pending; no live calls or production migration.


0.7.47 all 4 CI green, 61 Node and 17 Python each OS. 0.7.48 adds gated Facebook analytics; exact SHA CI required; no live verification.


0.7.48 4/4 CI green at 09354b5af11b281277e47cb07554159b0144c140 (62 Node, Linux 17). 0.7.49 adds TikTok mocked public ID/receipt and token fence tests; exact SHA CI required.


0.7.49 4/4 CI green at 6be5bca212f377415889b50a26973dbe50e6ad5a (63 Node, 17 Linux Python). 0.7.50 adds explicit account detail isolation and unsupported Instagram Chromium path; exact SHA CI required.


0.7.50 all 4 CI green at f3eb436c7ab34a7d317ed235e9b459c0ff353a7b (63 Node, 17 Linux Python). 0.7.51 adds local-derived insights/export and Chromium coverage; exact SHA CI required.


0.7.51 4/4 CI green at 6f2e822fba72bfd68f7676d531f7c23c8a3d5aba (66 Node, 17 Linux Python). 0.7.52 adds social ranking, receipt mapping and browser checks; exact SHA CI required.


0.7.52 exact SHA 2ff15009cc575ed2df2c0ce3abd56e3677f1d18c all 4 CI green (67 Node, 17 Linux Python). 0.7.53 adds reconciliation transaction/owner guards and browser test; exact SHA CI required.


0.7.53 original SHA 15c5fe81d0c3bf0dc7285ce03edc17b750901552 backend 68/68, Linux 17/17, Windows and Workers green; browser failed waiting for detached audit form although dialog closed and form hidden. Corrected test to assert hidden, dialog closed, reconciliation completed, unchanged charge and zero provider calls; application unchanged. Exact new SHA CI required.


0.7.53 test-only fix d49dc612432e64da27acf82bf073a5fb5735ee7a passed all 4 CI. 0.7.54 adds retention/export tests; exact SHA CI required.


0.7.54 SHA 850020299119feab1d19c0c8de8820fe24c98e37 all four CI green; Node 69, Python 17. 0.7.55 retirement tests require exact SHA CI.


0.7.55 original SHA 0494e896e208dde847f5409455d56daf1babd87a: Node 69/69, Linux 17/17, Windows and Workers pass; Chromium retirement confirmation was auto-dismissed because test had no dialog accept handler. Added explicit accept, preserved actual retirement/detachment assertions. No app behavior change. Exact fix SHA CI pending.


0.7.55 fix SHA b970385a34d579050238aac1c4e4547bde5cc2d1 4/4 CI green. 0.7.56 adds scoped external key regression tests; exact SHA CI required.


0.7.56 SHA 63d3ca676f9b369c12e2ee0040069a94dfec8298 all 4 checks green. 0.7.57 write receipt tests require exact SHA CI.


0.7.57 SHA 2df26ccd652ac5e6732609bbc58d44dce3b7e412 all 4 checks green; 71 Node, 17 Python. 0.7.58 adds read quota and schedule context tests; exact SHA CI required.


0.7.59 adds OpenAPI contract and stdlib CLI mock tests; exact SHA CI required. UI unchanged, studio-74 retained.


0.7.59 exact SHA ac7932db17eb1e1a4be798727c4258165a6fe22c 4/4 CI green, 73 Node, 20 Python. 0.7.60 outbox/signing mock tests require exact SHA CI.


0.7.61 MCP mock and stdio subprocess tests require exact SHA CI. UI unchanged (studio-75).


- 0.7.61: GitHub CI run 47467677722, all 4 checks success. 0.7.62 adds recovery manifest integration test; see current CI rather than assuming deployed production readiness.


- 0.7.62 SHA 5a64ae54aa6b7e5faeb1ceea2669d831f1169745: CI 4/4, 75 Node, 23 Python. 0.7.63 adds legacy export/restore/cap regression coverage.


- 0.7.63 backend 76 Node, 23 Python; new 0.7.64 tests require exact SHA CI. Release gates document real staging and owner acceptance that cannot be inferred from mocks.
