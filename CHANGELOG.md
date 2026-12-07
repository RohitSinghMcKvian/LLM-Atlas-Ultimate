# Changelog

## [0.2.0](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/compare/v0.1.0...v0.2.0) (2026-12-07)


### Features

* Atlas Learn overhaul, plus the News feature and catalog sync ([34e78be](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/34e78be66dd9b378cf2a0c7d737703fcde97a4bc))
* **auth:** optional sign-in gate on the API routes that spend keys ([#29](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/29)) ([7a9e545](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/7a9e545a7e16827b5fbd637d7a4df9b42eb81ba6))
* **billing:** add Paddle and Razorpay adapters and the webhook route ([#38](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/38)) ([51b44a9](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/51b44a9578643867ac1df7446c48794cf03762e9))
* **billing:** per-user usage ledger with owner-only access ([#32](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/32)) ([f705d9a](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/f705d9a6acd3ad31eadbec208996d964680c9d8a))
* **billing:** plans config and an opt-in pricing page ([#31](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/31)) ([4693a5f](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/4693a5fd8aed772e3d8ad18564fb3f636f250f52))
* **billing:** subscriptions schema and a two-provider billing adapter ([#33](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/33)) ([1d8bb43](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/1d8bb43a318154b09c240697cfd924dd2d79b506))
* **chat:** web_fetch tool for reading public pages in Chat and Code ([#28](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/28)) ([a0ffcdb](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/a0ffcdb2deb7a5beab49e2e794254d06f29e451a))
* **chat:** wire Atlas's own tools into the chat page, add a voice mode ([ff4ffc6](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/ff4ffc6cd0cdb3d18e7079119e240bf9930422fa))
* **code:** grep/glob search, paged reads, longer runs and in-run compaction ([#27](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/27)) ([ff34ab8](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/ff34ab886dacfb5cd07367d4c8ad5674347d1621))
* **code:** open a GitHub repo or local folder, download workspace as .zip ([#30](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/30)) ([9fd3a66](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/9fd3a66f9011c27edd8e4215809849a32964644e))
* **code:** publish workspace changes to GitHub as a branch and pull request ([#34](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/34)) ([cc29d46](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/cc29d467fc08246a96e31d2793759fca6f399fab))
* **compare:** rewrite Compare into a session-based Arena; repair task-execution UI ([0ba2bb0](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/0ba2bb0528a1419ee1ffb82ab3b8f1a49ade35cc))
* **connectors:** sign in to MCP connectors with OAuth end to end ([#36](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/36)) ([33d69ca](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/33d69caf2352f99aaf775ff01533504f5fc4101e))
* **quota:** free-tier limits, usage metering and any-provider BYOK ([#24](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/24)) ([d725bea](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/d725beaab7e41db48af95dc65fd8779b9504654a))
* Terrain design system, auth, agentic chat, and artifact pipeline ([7ea2ab6](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/7ea2ab688c56ee4253208845d9f3e32bac6b533a))
* **voice:** let spoken commands operate Atlas, add a wake word ([#23](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/23)) ([06db922](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/06db9223ff6dc10f9bde87926af82c1f6a02fbed))


### Bug fixes

* cap router chat maxDuration to 300s for Vercel Hobby plan ([6f5e0b5](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/6f5e0b5d6e31b6db498482d7548dd8b043eb490a))
* **code:** fall back to a plain text editor when Monaco cannot load ([#37](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/37)) ([4bc0c73](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/4bc0c731ab158b2e4bbf0d118d519aa7bbe16f9a))
* move news/sync cron to daily schedule ([87bc95b](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/87bc95b27f1fe5029a50ee3fc8792292ceaa8058))
* **providers:** select a servable model and wire Atlas tools into chat ([88479b7](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/88479b73c941491b027f350b84010f67f299af7b))
* **providers:** stop reporting an unreachable local provider as connected ([bdfc2c7](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/bdfc2c7a500bcf01152cb1c851921689ee535ee9))


### Performance

* cut redundant work out of the chat, code, and playground hot paths ([4f6dded](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/4f6dded7b747fd6db1cd8d0fb7cce53f06744651))
* cut route payloads and boot /code in one load ([#22](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/issues/22)) ([1205e9e](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/1205e9e11c45113ee7adc65081a33c53ae5706fc))
* fix the per-route interaction hot spots ([3af6c2b](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/3af6c2bc4ea477b118097717df08a1529e399d03))
* index and memoize the hot pure-lib paths ([0173f71](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/0173f7133ba445dac5f0bcbc6d6236ef52b43d56))
* keep message identity stable and memoize the chat thread ([aa79145](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/aa79145fb030887ebbde0f6b59c9bd832373ff41))
* make workspace navigation instant ([197f970](https://github.com/RohitSinghMcKvian/LLM-Atlas-Ultimate/commit/197f9701911a03e8532d3c393a7efeaf1bc37e65))
