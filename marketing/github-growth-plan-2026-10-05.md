# GitHub activity plan

Goal: help developers run the denoiser and obtain useful feedback, not manufacture contribution activity.

## Prepared in this change

- Compiled package and asset helper with model hash verification.
- Runnable microphone/file example; isolated tarball-consumer build check.
- Current v54 demo with explicit mixed-recording and native-rendering labels.
- EN/RU README corrections, practical contribution instructions and issue forms.
- Published npm package 0.4.0 and revised Show HN / Habr drafts with fixture-specific results.
- Published GitHub Release v0.4.0 with the same verified archive: https://github.com/Amesu-afk/tarnveil-denoise/releases/tag/v0.4.0.

## Next steps for the maintainer

1. Keep npm/GitHub versions and both READMEs aligned. Package 0.4.0 is published at https://www.npmjs.com/package/tarnveil-denoise; denoise/PUBLISHING.md documents later releases.
2. Collect Firefox/Safari results and one React/WebRTC integration contribution. Keep reports reproducible; no need to send personal speech publicly.
3. Post the Show HN draft yourself after reading it in your own voice. Respond to integration questions with concrete reproductions.
4. Write one technical article using the repository benchmark, aligned audio and limits. Avoid unsupported comparisons with Krisp/RNNoise or a universal spectral-mask ceiling.
5. For TarnVeil itself, recruit one small community for a real meeting and measure guest entry, first message/call and return rate. GitHub stars and clones are different metrics.

## Weekly measurements

Track unique repository visitors, example-start reports, confirmed integrations, actionable issues and repeated use. GitHub clones may include automated fetches; they are not user counts. Record 14-day traffic snapshots at the same cadence and annotate announcements/releases. No empty commits, star exchanges or upvote requests.

## Concrete contribution tasks

- Browser matrix: Chrome/Edge/Firefox/Safari desktop. Record model startup, sample rate, 12-second WAV processing, runtime failures, cleanup and an audible input/output check. Mobile results are separate.
- React/WebRTC example: create the 48 kHz context on a user action, send destination.stream, restore browser suppression on failure, release tracks/context on unmount; prove a production build.
- Accessibility pass: keyboard-only file selection/record-stop-play, status announcements, focus and high contrast in the recorder. Provide exact before/after steps.

External announcements have not been submitted by this change.
