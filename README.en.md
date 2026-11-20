<div align="center">

[Русский](README.md) · **English**

<img src="logo-ghost.svg" alt="" width="112" />

# TarnVeil

**Messaging, calls and communities for friends and teams.** Stay in touch through direct and group chats, voice rooms and video calls on Windows, Android and the web.

[![Download for Windows](https://img.shields.io/badge/Download-for%20Windows-0078d4?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Amesu-afk/TarnVeil/releases/latest/download/tarnveil-tauri-setup.exe)
&nbsp;
[![Download for Android](https://img.shields.io/badge/Download-for%20Android-7c5cff?style=for-the-badge&logo=android&logoColor=white)](https://amesu-afk.github.io/TarnVeil/)
&nbsp;
[![Open in browser](https://img.shields.io/badge/Open-in%20browser-27c06a?style=for-the-badge&logo=googlechrome&logoColor=white)](https://tarnveil.ru)

[![Latest release](https://img.shields.io/github/v/release/Amesu-afk/TarnVeil?style=flat-square&label=version&color=7c5cff)](https://github.com/Amesu-afk/TarnVeil/releases/latest)

</div>

---

## 📸 Screenshots

<div align="center">

<img src="screenshots/01_home.png" width="32%" />
<img src="screenshots/02_messages.png" width="32%" />
<img src="screenshots/04_communities.png" width="32%" />

<img src="screenshots/03_voice.png" width="32%" />
<img src="screenshots/05_privacy.png" width="32%" />

</div>

## ✨ Features

- 💬 Direct messages — regular and **secret** (secret chats are **end-to-end encrypted, E2EE**), plus group chats
- 🏘️ Communities with discussions, voice rooms, roles and moderation
- 🔎 Global search — people and open communities across the whole server; an open community joins in one click, no invite code needed
- 🎧 Voice and video calls — one-on-one or the whole group: a call started from a group chat rings every member at once; video quality adapts to each viewer's connection, and a call survives switching between Wi-Fi and mobile data
- 🌐 Spatial audio rooms — how loud someone is depends on where they "stand"
- 🔇 **Our own noise suppression** — on desktop it reduces noise, including mouse and keyboard clicks, entirely on the device. Clicks over speech may remain; results depend on the microphone and environment. On phones the system handles audio
- 🎙️ Voice messages and round video messages
- 🧵 Discussions and threads inside communities
- 😀 Reactions, replies and pinned messages; select several messages at once to copy, forward or delete them
- 🌍 Message translation into the reader's language — on the device, without sending the text to third-party servers (in Chrome, Edge and the Windows app)
- 📎 Attachments up to 50 MB: images and files (encrypted on the device in direct messages)
- 🔔 Push notifications
- 🔑 Recovery code — forgot your password? You can get back into your account yourself; secret chats have a separate code to move them to a new device, with your messages intact
- 🛡️ Blocking, reports, account deletion

The interface is available in Russian and English and follows your system language.

## 🧭 Architecture

```mermaid
flowchart LR
    W["Windows app"]
    A["Android app"]
    B["Web app<br/>tarnveil.ru"]
    API["API server<br/>Fastify + Socket.IO + Prisma"]
    DB[("PostgreSQL")]
    SFU["TarnMedia<br/>WebRTC SFU in Go"]

    W --- API
    A --- API
    B --- API
    API --- DB
    API -.->|"call JWTs"| SFU
    W <-->|"voice, video, screens"| SFU
    A <-->|"voice, video, screens"| SFU
    B <-->|"voice, video, screens"| SFU
```

Messages go through the API server: secret chats are encrypted on the devices (E2EE), and the server stores only ciphertext. Calls flow through the TarnMedia media server — no recording, no transcoding. The media server and the noise suppression are open repositories; the messenger's own code is not published.

## 📥 Install

**🪟 Windows** — download the [installer](https://github.com/Amesu-afk/TarnVeil/releases/latest/download/tarnveil-tauri-setup.exe) and run it. The installer is about 73 MB; the app uses the browser engine built into Windows and updates itself. If SmartScreen appears, click "More info" → "Run anyway" (usual for apps without a publisher signature).

**🤖 Android** — tap **[Download for Android](https://amesu-afk.github.io/TarnVeil/)**:
1. Open the downloaded `.apk` file.
2. If Android asks, allow **installs from this source**.
3. If Play Protect warns you, make sure the APK came from the official TarnVeil page.
4. Install the app, open TarnVeil and create an account.

**🌐 Browser** — just open [tarnveil.ru](https://tarnveil.ru), nothing to install.

> TarnVeil is not on Google Play or the Microsoft Store yet, so the system may warn you during a manual install. Android 7.0 or newer, APK size ~7.5 MB.

## 🔐 Security and privacy

- **Direct messages come in two kinds.** Regular ones are encrypted on the server (AES-256-GCM). Secret chats are protected with **end-to-end encryption (E2EE)**: the server stores only ciphertext and cannot read them on its own — the key is not available to the administrator. Attachments in secret chats are encrypted on the device too.
- **Account recovery.** So that a forgotten password doesn't mean losing every conversation, the server keeps a copy of the regular chats' key sealed to a separate administrator key whose private half is kept offline — a database leak alone does not expose messages. But the service operator, holding that key, can technically restore access — on the user's request and with a log entry. Secret chats cannot be restored by the administrator: they have their own recovery code for moving to a new device. Details are in the [privacy policy](https://tarnveil.ru/en/privacy.html).
- Passwords are stored only as bcrypt hashes — the password itself is never saved.
- Voice and video calls are transmitted in real time and **are not recorded**.
- The app asks only for the permissions it needs: microphone and camera for calls, notifications, and installing updates. Updates are downloaded only from the official repository's GitHub Releases and checked against SHA-256 before installing; update manifests are signed with a separate key. Attachments are picked through the system file dialog — the app does not ask for access to the whole phone storage.
- Official downloads: this page, [tarnveil.ru](https://tarnveil.ru), and the threads on [4PDA](https://4pda.to/forum/index.php?showtopic=1123988) and [Trashbox](https://trashbox.ru/topics/213245/tarnveil) (both in Russian). You can check the APK on VirusTotal; the SHA-256 of every build is listed in [Releases](https://github.com/Amesu-afk/TarnVeil/releases).
- 🔒 [Privacy policy](https://tarnveil.ru/en/privacy.html)

## 🧩 Open source

TarnVeil's media server and browser noise suppression are available as standalone components under Apache-2.0. Both include documentation and integration examples. The messenger's application source code is not published.

- **[tarnmedia](https://github.com/Amesu-afk/tarnmedia)** — the media server (a WebRTC SFU in Go on top of Pion) that carries every TarnVeil call and voice room. Includes deployment instructions, architecture documentation and known limitations.
- **[tarnveil-denoise](https://github.com/Amesu-afk/tarnveil-denoise)** — on-device microphone noise suppression for browser applications. Includes a compiled [npm package](https://www.npmjs.com/package/tarnveil-denoise) (`npm install tarnveil-denoise`) and a runnable recorder example. Hear model v54 on mixed, separately recorded speech and keyboard clicks: [demo](https://tarnveil.ru/en/remove-keyboard-noise.html).

## 🔗 Links

- 🌐 Website and web app: [tarnveil.ru](https://tarnveil.ru) · [about TarnVeil in English](https://tarnveil.ru/en/about.html)
- 📥 Download page: [amesu-afk.github.io/TarnVeil](https://amesu-afk.github.io/TarnVeil/)
- 📦 All builds and release notes: [Releases](https://github.com/Amesu-afk/TarnVeil/releases)
- 🧩 Open parts: [tarnmedia](https://github.com/Amesu-afk/tarnmedia) (media server) · [tarnveil-denoise](https://github.com/Amesu-afk/tarnveil-denoise) (noise suppression)
- 🔒 [Privacy policy](https://tarnveil.ru/en/privacy.html)

---

<div align="center">
<sub>© 2026 TarnVeil · <a href="LICENSE">terms of use</a></sub>
</div>
