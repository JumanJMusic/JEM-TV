# Compiler et installer l'APK autonome sur Amazon Fire TV Stick

L'application Android dans `android-firestick/` est **100 % autonome** : elle embarque son interface TV localement (`app/src/main/assets/tv.html`) et résout les chaînes StreamFlix directement depuis votre Fire Stick, sans dépendre d'aucune URL externe de prévisualisation.

## Option 1 : Compiler l'APK via GitHub Actions (sans rien installer)
1. Poussez ce dépôt sur GitHub.
2. Ouvrez **Actions** → **Build Firestick APK** → **Run workflow**.
3. Téléchargez `regie-sport-tv-firestick-apk` (`app-debug.apk`).

## Option 2 : Compiler localement avec Android Studio ou Gradle
1. Ouvrez `android-firestick/` dans **Android Studio** ou exécutez :
   ```bash
   gradle assembleDebug
   ```
2. Récupérez l'APK dans `android-firestick/app/build/outputs/apk/debug/app-debug.apk`.

## Installer sur Fire TV Stick
1. Activez **Débogage ADB** et **Applications de sources inconnues** dans **Paramètres → Ma Fire TV → Options pour les développeurs**.
2. Installez via ADB :
   ```bash
   adb connect <IP_FIRESTICK>:5555
   adb install -r app-debug.apk
   ```
