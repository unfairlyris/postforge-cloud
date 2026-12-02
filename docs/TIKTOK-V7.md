# TikTok Dual Mode · PostForge v7

## Upgrade
Stop PostForge, back up `PostForge\data`, extract this ZIP over the old `D:\AI-CLIPPER\PostForge` application. Keep the existing data and media. Start `START-POSTFORGE.bat` and refresh the browser. The database adds a `tiktok_options` column; existing jobs remain inbox mode. No gateway, Docker, WSL or Python package changes. FFprobe (already used by OpenShorts) must be available in PATH for Direct Post. Use your own Windows account.

## Setup
1. Create an eligible app at https://developers.tiktok.com/ and add Login Kit/User Info and Content Posting API. Request `user.info.basic`, `video.upload` for inbox and `video.publish` for Direct Post. Use the official authorization flow to get a user access token granted both scopes. This release accepts an existing OAuth access token; it does not automatically create an app, exchange OAuth codes, or refresh TikTok tokens.
2. In Pengaturan > TikTok, enter the authorized token and verify/save. Identity verification only proves account access. Click **Periksa Direct Post** to query creator information. This verifies creator-info access, not approval to publicly publish.
3. In Buat Post, choose video, title/caption, TikTok plus any other platforms. Select **Draft Upload — inbox TikTok** or **Direct Publish — langsung ke profil**. These are alternative modes per post, not two sends of one video.
4. Direct: verify creator, select privacy yourself, select interactions if desired, disclose commercial/AI content if applicable, read and accept music/brand terms, preview the video, confirm rights and publish or schedule. TikTok privacy is separate from the YouTube/Meta selector. To test an unaudited authorized app, choose SELF_ONLY only if offered and permitted. Public Direct Post is subject to eligibility and audit; internal personal upload utilities may not qualify.
5. Inbox: after processing, open TikTok inbox and finish editing/caption/publication. Direct: wait for TikTok's processing status; no manual TikTok step if authorized and successful. A local queue receipt is not a successful publish.
6. If Direct fails, inspect remote state. For a review row with no remote ID, verify no existing upload before editing and explicitly changing to Inbox or retrying Direct. If a remote ID exists, check status instead; never blindly retry. This version does not silently retry through another posting mode.

## Sources
- https://developers.tiktok.com/docs/en/content-posting-api-get-started
- https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post
- https://developers.tiktok.com/docs/en/content-posting-api-reference-query-creator-info
- https://developers.tiktok.com/docs/en/content-posting-api-reference-upload-video
- https://developers.tiktok.com/docs/en/content-sharing-guidelines

Local API: see LOCAL-API.md. Real account publishing and Windows launcher have not been verified in this environment.
