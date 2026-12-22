<#
  Creates the traq-app Android upload keystore and the base64 blob for CI.

  This key IS the app's identity on Google Play. Lose it and you cannot ship an
  update to the same listing ever again (Play App Signing enrollment softens
  that, but only if you enroll at first upload). Back up the .jks somewhere
  durable and offline the moment it exists.

  Output goes to $HOME\.android-signing — outside the repo, and .gitignore'd
  in case it ever wanders in.
#>
param(
  [string]$Alias = 'traq-upload',
  [Parameter(Mandatory)][string]$StorePassword,
  [string]$KeyPassword,
  [string]$Dname = 'CN=LRP Design and Mapping, OU=TRAQ, O=LRP Design and Mapping, L=, ST=, C=US'
)

$ErrorActionPreference = 'Stop'
if (-not $KeyPassword) { $KeyPassword = $StorePassword }

$dir = Join-Path $HOME '.android-signing'
New-Item -ItemType Directory -Force $dir | Out-Null
$jks = Join-Path $dir 'traq-release.jks'
if (Test-Path $jks) { throw "$jks already exists. Refusing to overwrite an existing signing key." }

$keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { 'keytool' }
if (-not (Get-Command $keytool -ErrorAction SilentlyContinue)) {
  throw "keytool not found. Install a JDK (winget install EclipseAdoptium.Temurin.21.JDK) and reopen the shell."
}

& $keytool -genkeypair -v `
  -keystore $jks `
  -alias $Alias `
  -keyalg RSA -keysize 2048 -validity 10000 `
  -storepass $StorePassword -keypass $KeyPassword `
  -dname $Dname

$b64 = Join-Path $dir 'traq-release.jks.base64.txt'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($jks)) | Set-Content -NoNewline $b64

Write-Output ""
Write-Output "keystore: $jks   <- BACK THIS UP NOW"
Write-Output "base64:   $b64   <- GitHub secret ANDROID_KEYSTORE"
Write-Output "alias:    $Alias <- GitHub secret ANDROID_KEY_ALIAS"
Write-Output ""
Write-Output "Fingerprint:"
& $keytool -list -v -keystore $jks -alias $Alias -storepass $StorePassword | Select-String 'SHA1:|SHA-256:'
