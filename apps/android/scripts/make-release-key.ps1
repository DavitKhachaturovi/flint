# Makes Flint for Android's release key, once, and gives it to GitHub (D-165, docs/06 §7). For Davit
# to run: the password is typed into keytool and gh themselves, and shows nowhere.
#   powershell -ExecutionPolicy Bypass -File apps\android\scripts\make-release-key.ps1
# Keep a copy of the key's file and its password somewhere safe of your own outside this PC (Documents may be in a work OneDrive): without them no
# installed Flint can ever be updated again. Neither may ever be in the repository.
$ErrorActionPreference = 'Stop'
$repo = 'DavitKhachaturovi/flint'
$folder = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Flint release key'
$key = Join-Path $folder 'flint-release.keystore'
$keytool = Join-Path $env:ProgramFiles 'Android\Android Studio\jbr\bin\keytool.exe'
$gh = Join-Path $env:LOCALAPPDATA 'Programs\gh\bin\gh.exe'

if (Test-Path $key) { throw "There is a key already: $key. It is never made twice." }
New-Item -ItemType Directory -Force $folder | Out-Null

Write-Host 'Choose a long password and save it in your password manager first. It is asked twice.'
& $keytool -genkeypair -keystore $key -storetype PKCS12 -alias flint -keyalg RSA -keysize 4096 -validity 20000 -dname 'CN=Flint'
if ($LASTEXITCODE -ne 0) { throw 'The key was not made.' }

Write-Host ''
Write-Host 'The key to GitHub, as a secret of the repository:'
[Convert]::ToBase64String([IO.File]::ReadAllBytes($key)) | & $gh secret set ANDROID_KEYSTORE --repo $repo
if ($LASTEXITCODE -ne 0) { throw 'GitHub did not take the key.' }
Write-Host 'Its password to GitHub (paste it when asked):'
& $gh secret set ANDROID_KEYSTORE_PASSWORD --repo $repo
if ($LASTEXITCODE -ne 0) { throw 'GitHub did not take the password.' }

Write-Host ''
Write-Host 'The key''s fingerprint, which is no secret (the password once more):'
& $keytool -list -v -keystore $key -alias flint | Select-String 'SHA1:'
Write-Host ''
Write-Host "Done. Copy this file somewhere safe outside this PC: $key"
