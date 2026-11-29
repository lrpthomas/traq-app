<#
  iOS signing assets, generated on Windows (no Mac required).

  Stage 1 (csr):  makes a private key + CSR you upload to developer.apple.com
                  -> Certificates > + > Apple Distribution.
  Stage 2 (p12):  takes the distribution.cer Apple gives back, pairs it with the
                  key from stage 1, and emits a .p12 plus the base64 blob for the
                  GitHub secret IOS_CERTIFICATE_P12.

  Outputs land in $HOME\.apple-signing (NOT the repo). Never commit these.
#>
param(
  [ValidateSet('csr','p12')][string]$Stage = 'csr',
  [string]$Email = 'crta@lrpdm.com',
  [string]$CommonName = 'LRP Design and Mapping',
  [string]$Country = 'US',
  [string]$CerPath,
  [string]$P12Password
)

$ErrorActionPreference = 'Stop'
$dir = Join-Path $HOME '.apple-signing'
New-Item -ItemType Directory -Force $dir | Out-Null
$key = Join-Path $dir 'ios_distribution.key'
$csr = Join-Path $dir 'ios_distribution.csr'
$p12 = Join-Path $dir 'ios_distribution.p12'

if (-not (Get-Command openssl -ErrorAction SilentlyContinue)) {
  throw "openssl not on PATH. Git Bash ships one at C:\Program Files\Git\mingw64\bin\openssl.exe"
}

if ($Stage -eq 'csr') {
  openssl genrsa -out $key 2048
  openssl req -new -key $key -out $csr -subj "/emailAddress=$Email/CN=$CommonName/C=$Country"
  Write-Output "key: $key"
  Write-Output "csr: $csr   <- upload this at developer.apple.com > Certificates > + > Apple Distribution"
  return
}

# Stage p12
if (-not $CerPath) { throw "-CerPath <downloaded distribution.cer> is required for -Stage p12" }
if (-not (Test-Path $key)) { throw "Missing $key. Run -Stage csr first and keep the key." }
if (-not $P12Password) { throw "-P12Password is required; it becomes the GitHub secret IOS_CERTIFICATE_PASSWORD" }

$pem = Join-Path $dir 'ios_distribution.pem'
openssl x509 -inform DER -in $CerPath -out $pem

# OpenSSL 3 defaults to AES-256, which macOS `security import` rejects. -legacy keeps it importable.
$legacy = @()
if ((& openssl version) -match '^OpenSSL 3') { $legacy = @('-legacy') }
openssl pkcs12 -export @legacy -inkey $key -in $pem -out $p12 -name "Apple Distribution" -passout "pass:$P12Password"

$b64 = Join-Path $dir 'ios_distribution.p12.base64.txt'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($p12)) | Set-Content -NoNewline $b64
Write-Output "p12:    $p12"
Write-Output "base64: $b64   <- paste into GitHub secret IOS_CERTIFICATE_P12"
