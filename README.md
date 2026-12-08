# Licht, das zum Raum passt.

AR-Prototyp im Browser: Anker an die Wand setzen, Fotos mit Kamerapose aufnehmen, dann virtuelle Wandleuchten in den Fotos platzieren. Eine KI (Depth Anything V2, transformers.js) berechnet pro Foto die Tiefe, damit das Licht realistisch auf Wände und Möbel fällt.

- Landingpage: https://nastyffm.github.io/ar-licht/
- App: https://nastyffm.github.io/ar-licht/app/ (Android Chrome mit WebXR, oder überall: Fotos hochladen)

Upload-Modus: Depth Anything V2 Metric Indoor Small (selbst nach ONNX q8 exportiert, `app/models/`) liefert Tiefe in Metern, der Bildwinkel kommt aus EXIF (`FocalLengthIn35mmFilm`), die Kamerapositionen zwischen den Fotos aus ORB-Matches + PnP (OpenCV.js).

Lokal im WLAN testen (HTTPS nötig für Kamera/WebXR):

```bash
mkdir -p .cert && openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout .cert/key.pem -out .cert/cert.pem -subj "/CN=localhost"
python3 serve.py   # https://<deine-IP>:8443/app/
```
