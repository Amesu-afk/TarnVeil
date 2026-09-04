# TarnVeil Product Hunt gallery

Final deliverables:

- `00-thumbnail-240x240.png` — Product Hunt thumbnail
- `01-hero-1270x760.png` — launch hero
- `02-communities-1270x760.png` — discussions and communities
- `03-voice-1270x760.png` — voice rooms and spatial audio
- `04-smart-audio-1270x760.png` — noise suppression
- `05-devices-1270x760.png` — desktop and mobile
- `06-guest-1270x760.png` — instant guest entry without registration
- `07-language-1270x760.png` — English/Russian interface and on-device translation

The gallery uses the official Product Hunt recommended 1270×760 image size and a 240×240 square thumbnail. The UI images are live English-interface captures stored in `source-en`; generated art is used only as background texture. The guest slide uses a fresh production capture of the real TarnVeil login page and a real crop of its guest-entry card. The single untranslated production label `Забыли пароль?` is covered with its English equivalent, `Forgot password?`, in the promotional composition. Russian text that remains inside community names or posts is user-generated content and is intentionally not rewritten by the interface-localization layer.

To render the full set again:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\marketing\product-hunt\render.ps1
```
